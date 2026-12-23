/** Three sounds, made on the spot, no files. Everything stays silent until the visitor turns sound on. */
let ctx: AudioContext | null = null;
export const soundOn = async () => { ctx ??= new AudioContext(); await ctx.resume(); };
export const soundOff = () => { void ctx?.suspend(); };
type Any = BaseAudioContext;
const env = (c: Any, t: number, peak: number, decay: number) => { const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + decay); g.connect(c.destination); return g; };
const hiss = (c: Any, seconds: number) => { const b = c.createBuffer(1, Math.ceil(c.sampleRate * seconds), c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const s = c.createBufferSource(); s.buffer = b; return s; };

/** A ship's bell, struck twice: it is your turn. */
export function bell(c: Any | null = ctx, at = 0) {
  if (!c) return; for (const strike of [0, 0.34]) for (const [ratio, level, decay] of [[1, 0.16, 2.6], [2.01, 0.09, 1.9], [2.74, 0.07, 1.3], [5.42, 0.035, 0.6]] as const) {
    const t = (at || c.currentTime) + strike, o = c.createOscillator(); o.frequency.value = 622 * ratio; o.connect(env(c, t, level, decay)); o.start(t); o.stop(t + decay + 0.1);
  }
}
/** One bank of house lights going out. Call it five times, 240 ms apart. */
export function clunk(c: Any | null = ctx, at = 0) {
  if (!c) return; const t = at || c.currentTime, o = c.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(48, t + 0.09); o.connect(env(c, t, 0.32, 0.16)); o.start(t); o.stop(t + 0.2);
  const n = hiss(c, 0.05), f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1900; n.connect(f).connect(env(c, t, 0.12, 0.05)); n.start(t);
}
/** Cloth letting go and falling. */
export function clothFall(c: Any | null = ctx, at = 0) {
  if (!c) return; const t = at || c.currentTime, n = hiss(c, 1), f = c.createBiquadFilter(), g = c.createGain(); f.type = 'lowpass'; f.frequency.setValueAtTime(400, t); f.frequency.linearRampToValueAtTime(2600, t + 0.35); f.frequency.linearRampToValueAtTime(220, t + 0.95);
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.22, t + 0.3); g.gain.linearRampToValueAtTime(0.0001, t + 0.95); n.connect(f).connect(g).connect(c.destination); n.start(t);
}
/** Five banks, one after another, in time with the house lights. */
export function lightsOut() { if (ctx && ctx.state === 'running') for (let i = 0; i < 5; i++) clunk(ctx, ctx.currentTime + 0.02 + i * 0.24); }
