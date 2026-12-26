import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useEvent, useNow, useStats } from '../lib/hooks';
import { useFly } from '../lib/signal';
import { say } from '../lib/say';
import { setSound, useSound } from '../lib/sound';
import { StatePage } from '../components/StatePage';
import { DemoLine } from '../components/Footer';
import { Icon } from '../components/Icon';
import { useCue, useWorld } from '../world/WorldStage';
import { bell, clothFall } from '../world/sound';
import { coverFor, placeSize } from '../ui/queue';
import { HoldButton } from '../ui/HoldButton';
import { SquashSwitch } from '../ui/SquashSwitch';
import { FlagButton } from '../ui/FlagButton';
import { POLL_MS, useLine, type LinePhase } from './line/useLine';
import { aboutEta, lostWords, perSecond } from './line/words';
import './line.css';

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** `/queue`: the whole screen is the Q flag. You stand in the line above it, and it walks at the real rate. */
export function QueuePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: event } = useEvent();
  const eventId = event?.id;
  const { phase, offline, lastOk, start, again, leave } = useLine(eventId);

  /** Start loading the seats the moment you are let in, so the page is ready when the cloth lands. */
  const prepare = useCallback(() => {
    if (!eventId) return Promise.resolve();
    return Promise.allSettled([
      import('./SeatsPage'),
      qc.prefetchQuery({ queryKey: ['catalog', eventId], queryFn: () => api.catalog(eventId), staleTime: Infinity }),
      qc.prefetchQuery({ queryKey: ['availability', eventId], queryFn: () => api.availability(eventId) }),
    ]);
  }, [eventId, qc]);

  const onLeave = useCallback(() => {
    leave();
    say('You left the line.');
    navigate('/', { state: { left: true } });
  }, [leave, navigate]);

  if (phase.kind === 'sold_out') {
    return (
      <StatePage
        flag="N"
        title="Sold out"
        heading="Every seat has been sold"
        action={
          <div className="qu-acts">
            <FlagButton onClick={() => navigate('/ops')}>See how it sold</FlagButton>
            <button type="button" className="btn2" onClick={() => navigate('/')}>
              Back to the arena
            </button>
          </div>
        }
      >
        <p>Thanks for waiting.</p>
      </StatePage>
    );
  }
  if (phase.kind === 'expired') {
    return (
      <StatePage flag="Y" title="Your place has expired" heading="Your place has expired" action={<FlagButton onClick={again}>Get back in line</FlagButton>}>
        <p>You were away for a while, so your spot went to someone who was still here.</p>
      </StatePage>
    );
  }
  return (
    <LineView
      phase={phase}
      offline={offline}
      lastOk={lastOk}
      start={start}
      eventId={eventId}
      prepare={prepare}
      onLeave={onLeave}
      onSeats={() => navigate('/seats')}
    />
  );
}

type Live = Extract<LinePhase, { kind: 'joining' | 'waiting' | 'admitted' }>;

function LineView({ phase, offline, lastOk, start, eventId, prepare, onLeave, onSeats }: {
  phase: Live;
  offline: boolean;
  lastOk: number | null;
  start: number | null;
  eventId: string | undefined;
  prepare: () => Promise<unknown>;
  onLeave: () => void;
  onSeats: () => void;
}) {
  const w = useWorld();
  const world = useRef(w);
  useEffect(() => {
    world.current = w;
  });
  const status = phase.kind === 'waiting' ? phase.status : null;
  const position = status?.position ?? null;
  const placed = position !== null;
  const [width, setWidth] = useState(() => innerWidth);
  // Stacked below 900 px (line.css), the place number sized for a phone, and never taller than a third of a short window.
  const phone = width < 900;
  const [tall, setTall] = useState(() => innerHeight);

  const title = offline ? 'Connection lost' : phase.kind === 'admitted' ? 'It’s your turn' : position !== null ? `${position} in line` : 'Finding your place';
  useFly(offline ? 'F' : 'Q', title);

  // Say the place when it changes, at most every 10 seconds.
  useEffect(() => {
    if (position !== null) say(`${position} in line.`, { atMostEveryMs: 10_000 });
  }, [position]);
  useEffect(() => {
    if (offline) say('Connection lost. Retrying.');
  }, [offline]);

  // ---- the arena: you stand in the line, and it walks at the rate people are really let in ----
  const last = useRef<number | null>(null);
  const standing = useRef(false);
  const placedNow = useRef(false);
  useEffect(() => {
    placedNow.current = position !== null;
  });
  useCue((k) => {
    k.reset();
    k.setBunting(false);
    // Until the place is known, look at the line; once it is, the camera stands beside you (below).
    if (!placedNow.current) void k.cue('queue');
    else standing.current = false;
  });
  useEffect(() => {
    if (!w) return;
    w.setAmbient(!offline);
    return () => w.setAmbient(true);
  }, [w, offline]);
  useEffect(() => {
    if (!status) return;
    const moved = last.current === null ? 0 : Math.max(0, last.current - status.position);
    last.current = status.position;
    if (!w) return;
    w.setLine(Math.max(status.queueSize, status.position), status.position - 1, moved, POLL_MS / 1000);
    if (!standing.current) {
      standing.current = true;
      void w.standInLine();
    }
  }, [w, status]);
  const you = useRef<HTMLDivElement>(null);
  useEffect(() => (w && you.current ? w.pin(you.current, 'you') : undefined), [w]);

  // ---- how much of the window the cloth covers: it only ever reads your place ----
  const box = useRef<HTMLElement>(null);
  const head = useRef<HTMLElement>(null);
  const say2 = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const [content, setContent] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      setWidth(innerWidth);
      setTall(innerHeight);
      // On phones the sentence and the fold sit just below the first screen.
      box.current?.style.setProperty('--more', `${more.current?.offsetHeight ?? 0}px`);
      const tops = [head.current, say2.current, more.current].filter((e): e is HTMLElement => !!e).map((e) => e.getBoundingClientRect().top + scrollY);
      if (tops.length) setContent(Math.max(0, innerHeight - Math.min(...tops)));
    };
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const e of [box.current, head.current, more.current, say2.current]) if (e) ro?.observe(e);
    addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      removeEventListener('resize', measure);
    };
  }, [phase.kind, placed]);
  const [cover, setCover] = useState(0);
  useEffect(() => {
    const H = innerHeight;
    let c: number;
    if (phase.kind === 'admitted') c = phase.noLine ? 1 : cover;
    else if (position === null) c = coverFor(2, 2, H, content + 24);
    else c = coverFor(position, start ?? position, H, content + 24);
    if (c !== cover) setCover(c);
    w?.setCover(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w, phase, position, start, content]);
  // The flat cloth arrives at its height; only later changes of place move it.
  const [clothSet, setClothSet] = useState(false);
  useEffect(() => {
    if (clothSet || cover === 0) return;
    let id = requestAnimationFrame(() => (id = requestAnimationFrame(() => setClothSet(true))));
    return () => cancelAnimationFrame(id);
  }, [cover, clothSet]);

  // ---- your turn: the bell, the cloth lets go, the camera flies to the seats ----
  const ring = useSound();
  const admitted = phase.kind === 'admitted';
  const noLine = admitted && phase.noLine;
  const [dropping, setDropping] = useState(false);
  const go = useRef(onSeats);
  useEffect(() => {
    go.current = onSeats;
  });
  useEffect(() => {
    if (!admitted) return;
    let dead = false;
    say(noLine ? 'No line right now. It’s your turn.' : 'It’s your turn.');
    if (ring) bell();
    void (async () => {
      await Promise.race([Promise.all([prepare(), sleep(noLine ? 700 : 900)]), sleep(3000)]);
      if (dead) return;
      const k = world.current;
      if (k) {
        setDropping(true);
        if (ring) clothFall();
        await k.dropCloth();
      }
      if (!dead) go.current();
    })();
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admitted]);

  const turn = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (admitted) turn.current?.focus();
  }, [admitted]);

  return (
    <section ref={box} className="qu" data-phase={phase.kind} data-dropping={dropping || undefined} aria-busy={phase.kind === 'joining' || undefined}>
      {!w && <div className="cloth-flat" data-still={!clothSet || undefined} style={{ transform: `translateY(min(${(1 - cover) * 100}%, calc(100% - 14px)))` }} aria-hidden />}
      <div ref={you} className="you pin" hidden={!w || position === null || admitted} aria-hidden>
        You
      </div>
      {admitted ? (
        <div ref={(e) => { head.current = e; }} className="qu-turn">
          {noLine && <p className="qu-pre">No line right now.</p>}
          <h1 ref={turn} tabIndex={-1}>
            It’s your turn
          </h1>
        </div>
      ) : position === null ? (
        <h1 ref={(e) => { head.current = e; }} className="qu-finding">
          Finding your place in line…
        </h1>
      ) : (
        <p ref={(e) => { head.current = e; }} className="num qu-place" data-stale={offline || undefined} aria-hidden style={{ fontSize: `${phone ? Math.min(placeSize(position, width, phone), (tall * 0.32) / 16) : placeSize(position, width, phone)}rem` }}>
          {position}
        </p>
      )}
      {!admitted && (
        <div ref={say2} className="qu-say">
          {position !== null && (
            <h1>
              <span className="sr">{position}</span> in line{offline && <>{' '}<span className="qu-stale">when we last heard</span></>}
            </h1>
          )}
          {offline ? (
            <Lost lastOk={lastOk} />
          ) : (
            status && (
              <ul className="qu-facts">
                <li>
                  <b className="tnum">{aboutEta(status.etaSeconds)}</b> <span>until it’s your turn</span>
                </li>
                <li>
                  <b className="tnum">{perSecond(status.letInPerSec)}</b> <span>are being let in</span>
                </li>
                <SeatsLeft eventId={eventId} />
              </ul>
            )
          )}
          <div className="qu-ring">
            <SquashSwitch label="Ring when it’s my turn" checked={ring} onChange={setSound} />
          </div>
        </div>
      )}
      {!admitted && (
        <div className="qu-side">
          <HoldButton onConfirm={onLeave}>Hold to leave the line</HoldButton>
          {/* On phones the short demo line has to be inside the first screen, so it sits under the hold there. */}
          <DemoLine className="qu-demo qu-demo-first" />
        </div>
      )}
      {!admitted && (
        <div ref={more} className="qu-more">
          <p className="qu-note">You don’t need to refresh. This page moves you up by itself, and your place is the same in every tab.</p>
          <Fold />
          <DemoLine className="qu-demo" />
        </div>
      )}
    </section>
  );
}

/** What happens next, with the real shopping time from the event’s rules. */
function Fold() {
  const { data } = useEvent();
  const s = data?.rules.passSeconds;
  if (!s) return null;
  const m = Math.round(s / 60);
  const pass = s % 60 === 0 || s >= 120 ? `${m} minute${m === 1 ? '' : 's'}` : `${s} seconds`;
  return (
    <details className="qu-fold">
      <summary>
        What happens next
        <Icon name="chevron" />
      </summary>
      <p>The flag drops when it’s your turn. Then you have {pass} to choose seats. If you leave the line, you lose this place.</p>
    </details>
  );
}

/** Counting down from the last answer that got through. */
function Lost({ lastOk }: { lastOk: number | null }) {
  const now = useNow(1000);
  return (
    <p className="qu-lost tnum" role="status">
      {lostWords(lastOk, now)}
    </p>
  );
}

/** Its own small component, so the stats poll re-renders only this. */
function SeatsLeft({ eventId }: { eventId: string | undefined }) {
  const { data } = useStats(eventId, 5000);
  if (!data) return <li className="qu-bone sk-bone" aria-hidden />;
  const left = Math.max(0, data.sales.capacity - data.sales.ticketsSold);
  return (
    <li>
      <b className="tnum">
        {left} seat{left === 1 ? '' : 's'} left
      </b>
    </li>
  );
}
