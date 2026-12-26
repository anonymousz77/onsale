import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { shared, initShared, posterMaterial } from './poster';
import { buildArena } from './arena';
import { Seats, type SeatState } from './seats';
import { buildBunting } from './bunting';
import { buildStage } from './stage';
import { QueueLine } from './line';
import { buildBeams } from './lights';
import { QFlag } from './qflag';
import { buildDoor } from './door';
import { CUES, type CueName, type Pose } from './cues';
import { FOCUS } from './layout';
import { INK } from './inks';
import { Quads } from './geom';

export type WorldOptions = { quality?: 'high' | 'low'; reducedMotion?: boolean; /** A lower ceiling for the pixel ratio, e.g. 1 where WebGL is drawn in software. */ maxPixelRatio?: number };
const HEAD = 60;                                                        // height of the page header in px
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export async function createWorld(canvas: HTMLCanvasElement, opts: WorldOptions = {}) {
  const low = opts.quality === 'low'; let still = !!opts.reducedMotion;
  const breathe = () => new Promise<void>((done) => setTimeout(done));    // built in slices, so a slow phone can still scroll and tap meanwhile
  initShared();
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  r.toneMapping = THREE.NoToneMapping; r.setClearColor(0, 0); r.autoClear = false;
  r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.shadowMap.autoUpdate = false; r.shadowMap.needsUpdate = true;
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(34, 1, 1, 260);

  const sun = new THREE.DirectionalLight(0xffffff, Math.PI);          // intensity π makes directDiffuse equal N·L
  sun.position.set(-26, 44, 26); sun.target.position.set(4, 2, -2); sun.castShadow = true;
  const size = low ? 1024 : 2048; sun.shadow.mapSize.set(size, size); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.12;
  Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 120 });
  scene.add(sun, sun.target);

  await breathe(); const arena = buildArena(); await breathe(); const seats = new Seats(); await breathe();
  const line = new QueueLine(), beams = buildBeams(), cloth = new QFlag(); await breathe();
  seats.addMarks();
  const stage = buildStage('P'), door = buildDoor(line.gate);
  const bunting = buildBunting([
    { word: 'MIDNIGHT', from: V(-19, 25.5, -13), to: V(19, 25.5, -13), sag: 1.1, size: 3.3 },
    { word: 'SIGNAL', from: V(-19, 20.4, -13), to: V(19, 20.4, -13), sag: 1.1, size: 3.3 },
  ]);
  scene.add(arena.group, seats.group, line.group, beams.group, stage.group, bunting, door.group);

  // the seat cursor: a frame on the floor around whichever seat is hovered or focused from the keyboard
  const frame = new Quads(), F = 0.46, T = 0.09;
  for (const [a, b, c, d] of [[-F, -F, F, -F + T], [-F, F - T, F, F], [-F, -F, -F + T, F], [F - T, -F, F, F]] as const) frame.box(a, 0.02, b, c, 0.16, d, INK.you);
  const cursor = new THREE.Mesh(frame.build(), posterMaterial()); cursor.visible = false; cursor.scale.set(1, 1, 1.05); scene.add(cursor);

  const orbit = new OrbitControls(cam, canvas);
  Object.assign(orbit, { enabled: false, enableDamping: true, dampingFactor: 0.09, minDistance: 9, maxDistance: 74, minPolarAngle: 0.12, maxPolarAngle: 1.18, minAzimuthAngle: -1.15, maxAzimuthAngle: 1.15, zoomToCursor: true, rotateSpeed: 0.55 });
  const grip = (on: boolean) => { canvas.style.touchAction = on ? 'none' : 'pan-y'; }; grip(false);   // OrbitControls blocks touch scrolling for good; give it back until a page asks for the camera

  // ---- camera flights -------------------------------------------------------------------------------------
  let W = 1, H = 1, off: [number, number] = [0, 0], cover = 0, coverGoal = 0;
  let flight: { a: THREE.Vector3; b: THREE.Vector3; ta: THREE.Vector3; tb: THREE.Vector3; fa: number; fb: number; oa: [number, number]; ob: [number, number]; t: number; d: number; done: () => void } | null = null;
  const at = V(0, 2, 0), lean = V(0, 0, 0), side = V(0, 0, 0), eye = V(0, 0, 0), feet = V(0, 0, 0); let looking = false, inLine = false;
  // a mouse moves your head a little, so the arena never reads as a flat picture
  const sway = { x: 0, y: 0, gx: 0, gy: 0 }; let swaying = true;
  const upright = () => { cam.position.sub(lean); lean.set(0, 0, 0); };
  const apply = () => {
    cam.lookAt(at);
    const oy = off[1] + cover * 0.5 - (Math.min(1, cover * 4) * HEAD) / (2 * H);   // centre the scene between the header and the edge of the cloth
    if (off[0] || oy) cam.setViewOffset(W, H, -off[0] * W, oy * H, W, H); else cam.clearViewOffset();
    cam.updateProjectionMatrix();
  };
  const fly = (p: Pose, seconds: number) => new Promise<void>((done) => {
    flight?.done(); if (orbit.enabled) at.copy(orbit.target); orbit.enabled = false; looking = inLine = false; grip(false); upright();
    const ob = p.off ?? [0, 0];
    if (still || seconds <= 0) { cam.position.set(...p.pos); at.set(...p.at); cam.fov = p.fov; off = ob; flight = null; apply(); wake(); return done(); }
    flight = { a: cam.position.clone(), b: V(...p.pos), ta: at.clone(), tb: V(...p.at), fa: cam.fov, fb: p.fov, oa: off, ob, t: 0, d: seconds, done };
    wake();
  });
  /** Where the camera stands beside you in the line, relative to your feet. */
  const berth = () => (W / H < 0.9 ? [8, 8.6, 17, 0.4, 1.6, 0.6] : [9, 8.6, 13, 0.4, 1.6, 0.6]) as [number, number, number, number, number, number];
  // the part of the window that no header, panel or sheet covers, as px taken off each edge
  const room = { top: HEAD, right: 0, bottom: 0, left: 0 }, probe = new THREE.PerspectiveCamera(), inv = new THREE.Matrix4(), q3 = V(0, 0, 0);
  /** Field of view and shift that make these points exactly fill that free part, whatever the window or the panel measures. */
  const fit = (pos: THREE.Vector3, look: THREE.Vector3, pts: Iterable<{ x: number; y: number; z: number }>, pad = 0.05): { fov: number; off: [number, number] } => {
    probe.position.copy(pos); probe.lookAt(look); probe.updateMatrixWorld(); inv.copy(probe.matrixWorld).invert(); let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
    for (const p of pts) { q3.set(p.x, p.y, p.z).applyMatrix4(inv); const x = q3.x / -q3.z, y = q3.y / -q3.z; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const w = Math.max(80, W - room.left - room.right), h = Math.max(80, H - room.top - room.bottom), k = Math.max((x1 - x0) / (w * (1 - pad * 2)), (y1 - y0) / (h * (1 - pad * 2)));
    return { fov: (Math.atan((k * H) / 2) * 360) / Math.PI, off: [(room.left + w / 2 - (x0 + x1) / 2 / k) / W - 0.5, 0.5 - (room.top + h / 2 + (y0 + y1) / 2 / k) / H] };
  };
  const cue = (name: CueName, seconds = 1.4) => {
    const tall = W / H < 0.9, p = CUES[name][tall ? 'tall' : 'wide'];
    if (name === 'bowl') return fly({ ...p, ...fit(V(...p.pos), V(...p.at), [...seats.seats, V(-10, 1.5, -15), V(10, 1.5, -15), V(0, 7, -15)], tall ? 0.03 : 0.045) }, seconds);
    if (name === 'ops') return fly({ ...p, ...fit(V(...p.pos), V(...p.at), [...seats.seats, V(32.6, 0, -14), V(32.6, 2, 11), V(-12, 13, -8), V(12, 13, -8)], 0.03) }, seconds);
    const least = tall ? 0.46 : 1.5, half = Math.tan((p.fov * Math.PI) / 360) * Math.max(1, least / (W / H));      // narrower than it was composed for: open the lens instead of cropping the sides
    return fly({ ...p, fov: (Math.atan(half) * 360) / Math.PI }, seconds);
  };

  // ---- loop: draws only while something is moving, at a pixel ratio the machine can hold --------------------
  let raf = 0, last = 0, idle = 0, restAt = 0, ticking = false, ratio = Math.min(devicePixelRatio, low ? 1.5 : 2, opts.maxPixelRatio ?? 2), slow = 0, night = 0, nightGoal = 0, drop = -1, dropDone = () => {}, ambient = !still;
  const draw = () => { r.clear(); r.render(scene, cam); if (cover > 0.001) { r.clearDepth(); r.render(cloth.scene, cloth.cam); } };
  let calm = false;                                                     // only flags are moving: 30 frames a second is plenty
  const tick = (now: number) => {
    if (calm && now - last < 30) { raf = requestAnimationFrame(tick); return; }
    raf = 0; ticking = true; const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now; let busy = false; upright();
    const windy = ambient && now < restAt; if (windy) shared.uTime.value += dt;
    if (flight) {
      const f = flight; f.t = Math.min(1, f.t + dt / f.d); const k = easeInOut(f.t);
      cam.position.lerpVectors(f.a, f.b, k); at.lerpVectors(f.ta, f.tb, k); cam.fov = f.fa + (f.fb - f.fa) * k;
      off = [f.oa[0] + (f.ob[0] - f.oa[0]) * k, f.oa[1] + (f.ob[1] - f.oa[1]) * k]; apply(); busy = true;
      if (f.t >= 1) { flight = null; f.done(); }
    }
    if (orbit.enabled && orbit.update()) busy = true;
    if (line.animate(dt)) { if (!low) r.shadowMap.needsUpdate = true; busy = true; if (line.here <= line.goal) r.shadowMap.needsUpdate = true; }
    if (inLine && !flight) {                                            // you are in the line, so you move when it moves
      line.where(line.here, feet); const k = 1 - Math.exp(-dt * 5), [px, py, pz, ax, ay, az] = berth();
      eye.set(feet.x + px, py, feet.z + pz); if (cam.position.distanceToSquared(eye) > 1e-4) { cam.position.lerp(eye, k); at.lerp(eye.set(feet.x + ax, ay, feet.z + az), k); apply(); busy = true; }
    }
    if (Math.abs(night - nightGoal) > 0.001) { night += Math.sign(nightGoal - night) * Math.min(dt / 1.2, Math.abs(nightGoal - night)); shared.uNight.value = night; busy = true; }
    if (Math.abs(cover - coverGoal) > 0.0005) { cover += (coverGoal - cover) * (1 - Math.exp(-dt * 3)); cloth.setCover(cover); apply(); busy = true; }
    if (drop >= 0) { drop = Math.min(1, drop + dt / 0.95); cloth.u.uDrop.value = drop; busy = true; if (drop >= 1) { drop = -1; cover = coverGoal = 0; cloth.u.uDrop.value = 0; apply(); dropDone(); } }
    if (seats.animate(dt)) busy = true;
    if (door.animate(dt)) { r.shadowMap.needsUpdate = true; busy = true; }
    if (seats.dirty) { seats.flush(); r.shadowMap.needsUpdate = true; busy = true; }
    const free = swaying && !still && !orbit.enabled && !looking, sx = free ? sway.gx : 0, sy = free ? sway.gy : 0, ease = 1 - Math.exp(-dt * 4);
    if (Math.abs(sx - sway.x) + Math.abs(sy - sway.y) > 0.002) { sway.x += (sx - sway.x) * ease; sway.y += (sy - sway.y) * ease; busy = true; }
    if (free) {
      const d = cam.position.distanceTo(at); cam.updateMatrix(); side.setFromMatrixColumn(cam.matrix, 0).multiplyScalar(sway.x * d * 0.035); lean.copy(side);
      lean.add(side.setFromMatrixColumn(cam.matrix, 1).multiplyScalar(-sway.y * d * 0.022)); cam.position.add(lean); cam.lookAt(at);
    }
    draw(); place();
    slow = !calm && dt > 0.024 ? slow + 1 : Math.max(0, slow - 1);    // under ~42 fps for a while: draw fewer pixels
    if (slow > 40 && ratio > 1) { ratio = Math.max(1, ratio - 0.25); slow = 0; r.setPixelRatio(ratio); r.setSize(W, H, false); }
    calm = !busy && windy; idle = busy || windy ? 0 : idle + 1; ticking = false; if (idle < 3) raf = requestAnimationFrame(tick);
  };
  /** Anything that changes calls this. Thirty seconds after the last change or touch the wind drops and drawing stops, which saves the battery. */
  const wake = () => { idle = 0; calm = false; restAt = performance.now() + 30000; if (!raf && !ticking && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(tick); } };   // never a second frame from inside a frame: orbit 'change' events arrive mid-tick
  const onVis = () => { if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else wake(); };
  document.addEventListener('visibilitychange', onVis); orbit.addEventListener('change', wake); orbit.addEventListener('start', wake);
  const resize = () => {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight; if (w === W && h === H) return; W = w; H = h; pins.forEach((p) => { p.w = 0; }); cam.aspect = W / H; r.setPixelRatio(ratio); r.setSize(W, H, false); cloth.resize(W / H); apply(); wake(); };
  addEventListener('resize', resize);

  // ---- DOM labels that stay on something in the arena --------------------------------------------------------
  type Spot = number | 'you'; const pins = new Map<HTMLElement, { on: Spot; lift: number; near: number; stay: boolean; w: number }>(), spot = V(0, 0, 0);
  const place = () => {
    for (const [el, p] of pins) {
      if (p.on === 'you') line.where(line.here, spot).setY(2.5); else { const k = seats.seats[p.on]!; spot.set(k.x, k.y + p.lift, k.z); }
      const gone = cam.position.distanceTo(spot) < p.near; spot.project(cam); const off = gone || spot.z > 1 || Math.abs(spot.x) > 1.02 || Math.abs(spot.y) > 1.02;
      let x = ((spot.x + 1) / 2) * W; if (p.stay) { const h = (p.w ||= el.offsetWidth) / 2 + 6; x = Math.max(room.left + h, Math.min(W - room.right - h, x)); }
      el.style.translate = `${x.toFixed(1)}px ${(((1 - spot.y) / 2) * H).toFixed(1)}px`; el.toggleAttribute('data-off', off);
    }
  };
  const nod = (e: PointerEvent) => { if (e.pointerType !== 'mouse') return; sway.gx = (e.clientX / innerWidth) * 2 - 1; sway.gy = (e.clientY / innerHeight) * 2 - 1; if (!orbit.enabled && !still) wake(); };
  addEventListener('pointermove', nod, { passive: true }); addEventListener('scroll', wake, { passive: true });

  // ---- picking --------------------------------------------------------------------------------------------
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), tmp = V(0, 0, 0);
  const project = (i: number) => { const s = seats.seats[i]!, b = canvas.getBoundingClientRect(); tmp.set(s.x, s.y + 0.9, s.z).project(cam); return { x: b.left + ((tmp.x + 1) / 2) * b.width, y: b.top + ((1 - tmp.y) / 2) * b.height, behind: tmp.z > 1 }; };
  const pick = (cx: number, cy: number, reach = 22) => {
    const b = canvas.getBoundingClientRect(); ndc.set(((cx - b.left) / b.width) * 2 - 1, 1 - ((cy - b.top) / b.height) * 2);
    ray.setFromCamera(ndc, cam); const hit = seats.pick(ray); if (hit !== null) return hit;
    let best = -1, bd = reach;                                          // thumbs are wide: fall back to the nearest seat
    for (let i = 0; i < seats.seats.length; i++) { const p = project(i), d = Math.hypot(p.x - cx, p.y - cy); if (!p.behind && d < bd) { bd = d; best = i; } }
    return best < 0 ? null : best;
  };

  const tapped = (cb: (seat: number | null, x: number, y: number) => void) => {
    let sx = 0, sy = 0, id = -1, t = 0;                                 // a drag that ends on a seat is not a choice of seat
    const down = (e: PointerEvent) => { if (!e.isPrimary) { id = -1; return; } id = e.pointerId; sx = e.clientX; sy = e.clientY; t = e.timeStamp; };
    const up = (e: PointerEvent) => { if (e.pointerId !== id || Math.hypot(e.clientX - sx, e.clientY - sy) > 7 || e.timeStamp - t > 600) return; cb(pick(e.clientX, e.clientY, e.pointerType === 'mouse' ? 14 : 28), e.clientX, e.clientY); };
    canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointerup', up);
    return () => { canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointerup', up); };
  };
  const hovered = (cb: (seat: number | null) => void) => {
    let q = 0, seen: number | null = null;
    const mv = (e: PointerEvent) => { if (e.pointerType !== 'mouse' || e.buttons || q) return; q = requestAnimationFrame(() => { q = 0; const i = pick(e.clientX, e.clientY, 10); if (i !== seen) { seen = i; cb(i); } }); };
    const out = () => { if (seen !== null) { seen = null; cb(null); } };
    canvas.addEventListener('pointermove', mv); canvas.addEventListener('pointerleave', out);
    return () => { cancelAnimationFrame(q); canvas.removeEventListener('pointermove', mv); canvas.removeEventListener('pointerleave', out); };
  };

  // sitting down: a drag turns your head instead of moving your seat
  const look = (dx: number, dy: number) => {
    if (!looking) return; const v = at.clone().sub(cam.position), s = new THREE.Spherical().setFromVector3(v), home = Math.atan2(-cam.position.x, -12 - cam.position.z);
    s.theta = home + Math.max(-1.1, Math.min(1.1, Math.atan2(Math.sin(s.theta - home), Math.cos(s.theta - home)) + dx)); s.phi = Math.max(1.0, Math.min(2.0, s.phi + dy)); s.makeSafe();
    at.copy(cam.position).add(v.setFromSpherical(s)); apply(); wake();
  };
  let hx = 0, hy = 0; const grab = (e: PointerEvent) => { hx = e.clientX; hy = e.clientY; };
  const turn = (e: PointerEvent) => { if (!looking || !e.buttons) return; look((e.clientX - hx) * 0.0032, (hy - e.clientY) * 0.0026); hx = e.clientX; hy = e.clientY; };
  canvas.addEventListener('pointerdown', grab); canvas.addEventListener('pointermove', turn);

  let filled = false;
  resize(); await cue('landing', 0); if (r.extensions.has('KHR_parallel_shader_compile')) await r.compileAsync(scene, cam); draw();   // compile shaders off the main thread where the browser can
  const api = {
    cue, fly, resize, pick, project, seats, orbit, cloth, renderer: r, scene, camera: cam,
    /** Draw one frame now and move the pinned labels. Only tests and still pictures need it. */
    draw() { draw(); place(); },
    /** Pass every seat's state each time availability refreshes; only changes are written. The first call seats the house over about a second. */
    setSeats(next: ArrayLike<SeatState>) { for (let i = 0; i < seats.seats.length; i++) seats.set(i, next[i] ?? 'available', !still, filled ? 0 : 0.9); filled = true; wake(); },
    /**
     * People waiting, and your place (0 = next through the gate). `moved` = how many were let in since the last call; the line
     * walks that far in `seconds`, so give it your polling interval and it moves at the rate the server is really letting people in.
     */
    setLine(count: number, you = -1, moved = 0, seconds = 2) { line.set(count, you, moved, still ? 0 : seconds); r.shadowMap.needsUpdate = true; wake(); },
    /** 1 = the cloth fills the window, 0 = gone. Drive it with position / startPosition. */
    setCover(c: number, now = false) { coverGoal = c; if (now || still) { cover = c; cloth.setCover(c); apply(); } wake(); },
    dropCloth() { return new Promise<void>((done) => { if (still || cover < 0.01) { cover = coverGoal = 0; apply(); wake(); return done(); } dropDone = done; drop = 0; wake(); }); },
    setHouseLights(up: boolean, now = false) { nightGoal = up ? 0 : 1; if (now || still) { night = nightGoal; shared.uNight.value = night; } wake(); },
    follow(i: number | null, radius = 2.2) { const s = i === null ? null : seats.seats[i]!; if (s) beams.follow(s.x, s.y + 0.5, s.z, radius); else beams.follow(0, 0, 0, 0); wake(); },
    /** Fly a flag from the mast by the gate: C or N after a scan, or the flag of a full-page state. null lowers it. */
    raise(ch: string | null) { door.raise(ch, still); r.shadowMap.needsUpdate = true; wake(); },
    setFlag(ch: string) { stage.setFlag(ch); wake(); },
    /** Tell the camera how much of the window your panels cover, in px. `bowl`, `ops`, `toSection` and `overSeat` compose themselves into what is left. */
    setRoom(r: Partial<typeof room>) { Object.assign(room, { top: HEAD, right: 0, bottom: 0, left: 0 }, r); },
    /** Fly to one section so its rows fill the free part of the window. On a phone this is the first tap; the seats are the second. */
    toSection(name: string, seconds = 1) {
      const list = seats.seats.filter((s) => s.section === name); if (!list.length) return Promise.resolve();
      const c = V(0, 0, 0); list.forEach((s) => c.add(tmp.set(s.x, s.y, s.z))); c.divideScalar(list.length);
      const a = list[0]!.tier === 'floor' ? 0 : Math.atan2(c.x - FOCUS.x, c.z - FOCUS.z), up = 0.92, d = 27, pos = V(c.x + Math.sin(a) * Math.cos(up) * d, c.y + Math.sin(up) * d, c.z + Math.cos(a) * Math.cos(up) * d);
      return fly({ pos: pos.toArray() as [number, number, number], at: [c.x, c.y, c.z], ...fit(pos, c, list, 0.07) }, seconds);
    },
    /** Mark one seat as hovered or focused. */
    point(i: number | null) { const s = i === null ? null : seats.seats[i]!; cursor.visible = !!s; if (s) { cursor.position.set(s.x, s.y, s.z); cursor.rotation.y = s.rot; } wake(); },
    /** Search results or "only open seats": everything else fades to concrete. null clears it. */
    only(list: Iterable<number> | null) { seats.spotlight(list ? new Set(list) : null); wake(); },
    onTap: tapped, onHover: hovered,
    /** Sit down in a seat and look at the stage. Dragging then turns your head; look() does the same from the arrow keys. */
    async sit(i: number, seconds = 1.6) { const s = seats.seats[i]!, a = Math.atan2(s.x, s.z + 11); await fly({ pos: [s.x + Math.sin(a) * 0.3, s.y + 1.75, s.z + Math.cos(a) * 0.3], at: [0, 5.2, -12], fov: 56 }, seconds); looking = true; grip(true); },
    look,
    /** Hover just behind and above a seat, with the stage beyond it. Used while paying and on the order page. */
    overSeat(i: number, seconds = 1.4, shift: [number, number] = [0, 0]) {
      const s = seats.seats[i]!, a = Math.atan2(s.x - FOCUS.x, s.z - FOCUS.z), k = (s.tier === 'floor' ? 0.8 : 1) * (W / H < 0.9 ? 1.45 : 1);
      return fly({ pos: [s.x + Math.sin(a) * 8.5 * k + Math.cos(a) * 3, s.y + 8.2 * k, s.z + Math.cos(a) * 8.5 * k - Math.sin(a) * 3], at: [s.x * 0.74, s.y * 0.8 + 0.8, s.z + (-10 - s.z) * 0.26], fov: 42, off: [shift[0] + (room.left - room.right) / 2 / W, shift[1] + (room.bottom - room.top + HEAD) / 2 / H] }, seconds);
    },
    /** Show or hide the big name in flags (hide it close to the gate). */
    setBunting(on: boolean) { bunting.visible = on; wake(); },
    /** Stand beside yourself in the line. From then on the camera moves up with you on every setLine. */
    async standInLine(seconds = 1.2) {
      line.where(line.goal, feet); const [px, py, pz, ax, ay, az] = berth();
      await fly({ pos: [feet.x + px, py, feet.z + pz], at: [feet.x + ax, ay, feet.z + az], fov: W / H < 0.9 ? 40 : 38 }, seconds); if (!orbit.enabled) { inLine = true; wake(); }
    },
    /**
     * Keep a DOM element on a seat, or on you in the line. Give it the class `pin`. `near` hides it when the camera is closer than that many
     * metres; `stay` keeps it from sliding under a panel or off the side. Returns a function that lets go.
     */
    pin(el: HTMLElement, on: Spot, { lift = 0.9, near = 0, stay = false } = {}) { pins.set(el, { on, lift, near, stay, w: 0 }); wake(); return () => { pins.delete(el); }; },
    /** Hand the camera to the visitor (drag, wheel, pinch). */
    free(on: boolean) { upright(); orbit.target.copy(at); orbit.enabled = on && !flight; if (orbit.enabled) inLine = false; grip(orbit.enabled); wake(); },
    /** Turn the small mouse sway off, for example while somebody is typing. */
    setSway(on: boolean) { swaying = on; wake(); },
    setAmbient(on: boolean) { ambient = on && !still; wake(); },
    setReducedMotion(on: boolean) { still = on; ambient = !on; wake(); },
    wake,
    /** Every page calls this first: panels, cloth, line, mast, spotlight and cursor back to nothing. Seats stay as they are, so nobody stands up between pages. */
    reset() { api.setRoom({}); api.setCover(0); api.setLine(0); api.raise(null); api.follow(null); api.point(null); api.only(null); api.setBunting(true); api.setFlag('P'); },
    dispose() {
      cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', onVis); removeEventListener('resize', resize); removeEventListener('pointermove', nod); removeEventListener('scroll', wake); pins.clear(); orbit.dispose();
      canvas.removeEventListener('pointerdown', grab); canvas.removeEventListener('pointermove', turn);
      for (const sc of [scene, cloth.scene]) sc.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); const k = m.material as THREE.Material | undefined; k?.dispose?.(); }); r.dispose();
    },
  };
  return api;
}
export type World = Awaited<ReturnType<typeof createWorld>>;
