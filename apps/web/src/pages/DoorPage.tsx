import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, type EventInfo } from '../lib/api';
import { formatDate, useEvent } from '../lib/hooks';
import { saysInline, useFly } from '../lib/signal';
import { say } from '../lib/say';
import { MastArena } from '../components/StatePage';
import { DemoLine } from '../components/Footer';
import { useWorld } from '../world/WorldStage';
import { FlagButton } from '../ui/FlagButton';
import { readCode } from '../ui/scan';
import { ago, clock, FLAG, HEADING, refusal, seatIdOf, seatName, TONE, type Answer } from './door/answer';
import { useMyTickets } from './door/myTickets';
import './door.css';

/** What the gate says under the heading, one line each. */
function lines(a: Answer, now: number): string[] {
  switch (a.kind) {
    case 'yes':
      return [a.seat, `First scan, ${clock(a.at)}`];
    case 'used':
      return [...(a.seat ? [a.seat] : []), a.at ? `Let in at ${clock(a.at)}, ${ago(a.at, now)}` : 'This ticket has already been let in.'];
    case 'wrong':
      return a.event ? [`This ticket is for ${a.event.name}`, `on ${formatDate(a.event.startsAt)}.`] : ['This ticket is for another night, and that night has left the demo.'];
    case 'forged':
      return ['The signature on this code isn’t ours, so the gate stays shut.'];
    case 'gone':
      return ['The demo resets itself now and then, and old tickets go with it. The gate stays shut.'];
    case 'offline':
      return ['Look at your connection, then scan it again.'];
    case 'busy':
      return ['Wait a few seconds, then scan it again.'];
  }
}

/** `/door`: the staff check-in. Scan a code, the sky turns green or red, a flag goes up the mast and C lifts the barrier. */
export function DoorPage() {
  const { data: event } = useEvent();
  const qc = useQueryClient();
  const w = useWorld();
  const [answer, setAnswer] = useState<{ a: Answer; now: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const [cam, setCam] = useState<'off' | 'on' | 'none'>('off');
  const [wantCam, setWantCam] = useState(false);
  const [params] = useSearchParams();
  const [code, setCode] = useState(() => params.get('code') ?? '');
  const fromCamera = useRef(false);
  const video = useRef<HTMLVideoElement>(null);
  const abort = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const busy = useRef(false);

  const kind = answer?.a.kind ?? null;
  useFly(kind ? FLAG[kind] : 'P', kind ? HEADING[kind] : 'The door');

  // The answer takes the whole window, at once, with no fade.
  useEffect(() => {
    const html = document.documentElement;
    html.dataset.door = kind ? TONE[kind] : 'wait';
    return () => {
      delete html.dataset.door;
    };
  }, [kind]);
  useEffect(() => () => abort.current?.abort(), []);

  /** The seat named on a ticket the server called already used: from this browser’s list, or the event’s seat list. */
  const seatFor = useCallback(
    async (c: string, ev: EventInfo, hint?: string): Promise<string | null> => {
      if (hint) return hint;
      const id = seatIdOf(c);
      if (!id) return null;
      try {
        const { seats } = await qc.fetchQuery({ queryKey: ['catalog', ev.id], queryFn: () => api.catalog(ev.id), staleTime: Infinity });
        const s = seats.find((x) => x.id === id);
        return s ? seatName(s, ev.layout) : null;
      } catch {
        return null;
      }
    },
    [qc],
  );

  const check = useCallback(
    async (raw: string, hint?: string) => {
      const c = raw.trim();
      if (!c || !event || busy.current) return;
      busy.current = true;
      setChecking(true);
      let a: Answer;
      try {
        const ok = await api.verify(c, event.id);
        a = { kind: 'yes', seat: seatName(ok.seat, event.layout), at: ok.scannedAt };
      } catch (err) {
        a = refusal(err);
        if (a.kind === 'used') a = { ...a, seat: await seatFor(c, event, hint) };
      }
      busy.current = false;
      setChecking(false);
      const now = Date.now();
      setAnswer({ a, now });
      say(`${HEADING[a.kind]}. ${lines(a, now).join(' ')}`);
    },
    [event, seatFor],
  );

  // The answer takes the whole window: back to the top, wherever the ticket was tapped.
  useEffect(() => {
    if (!answer) return;
    scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [answer]);

  /** readCode opens the camera, gives back one code and lets the camera go. */
  const scan = useCallback(async () => {
    const el = video.current;
    if (!el) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setCam('on');
    try {
      const text = await readCode(el, ctrl.signal);
      setCam('off');
      fromCamera.current = true;
      await check(text);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      setCam('none');
      say('No camera. Paste a code instead, or use one of your tickets.');
    }
  }, [check]);

  // Start the camera once the panel is on the page (after "Scan the next ticket" it has to come back first).
  useEffect(() => {
    if (!wantCam || answer) return;
    setWantCam(false);
    void scan();
  }, [wantCam, answer, scan]);

  const stop = () => {
    abort.current?.abort();
    setCam('off');
  };
  const next = () => {
    setAnswer(null);
    setCode('');
    if (fromCamera.current) setWantCam(true);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    fromCamera.current = false;
    void check(code);
  };

  return (
    <section className="dr" data-tone={kind ? TONE[kind] : undefined}>
      {answer && !w && <div className="dr-ground" aria-hidden />}
      <MastArena flag={kind ? FLAG[kind] : null} />
      {answer ? (
        <div className="dr-out">
          <div className="dr-res">
            <h1 ref={heading} tabIndex={-1}>
              {HEADING[answer.a.kind]}
            </h1>
            <p className="dr-lines tnum">
              {lines(answer.a, answer.now).map((l, i) => (
                <span key={i}>{l}</span>
              ))}
            </p>
            <FlagButton onClick={next}>Scan the next ticket</FlagButton>
            <DemoLine className="dr-demo-res" />
          </div>
          <p className="cap solid">
            Flag {FLAG[answer.a.kind]} means “{saysInline(FLAG[answer.a.kind])}”
          </p>
        </div>
      ) : (
        <Panel
          event={event}
          cam={cam}
          video={video}
          checking={checking}
          code={code}
          setCode={setCode}
          onStart={() => setWantCam(true)}
          onStop={stop}
          onSubmit={submit}
          onTicket={(c, seat) => {
            fromCamera.current = false;
            void check(c, seat);
          }}
        />
      )}
    </section>
  );
}

function Panel({ event, cam, video, checking, code, setCode, onStart, onStop, onSubmit, onTicket }: {
  event: EventInfo | undefined;
  cam: 'off' | 'on' | 'none';
  video: React.RefObject<HTMLVideoElement | null>;
  checking: boolean;
  code: string;
  setCode: (c: string) => void;
  onStart: () => void;
  onStop: () => void;
  onSubmit: (e: FormEvent) => void;
  onTicket: (code: string, seat: string) => void;
}) {
  const { tickets, loading } = useMyTickets(event?.layout);
  return (
    <div className="dr-panel solid">
      <h1>Scan a ticket</h1>
      <div className="dr-cam" data-on={cam === 'on' || undefined}>
        <video ref={video} muted playsInline aria-label="Camera view" />
        <p className="dr-cam-say" aria-live="polite">
          {cam === 'on' ? 'Hold a ticket’s code up to the camera.' : 'The camera is off.'}
        </p>
      </div>
      <div className="dr-cam-act">
        {cam === 'on' ? (
          <button type="button" className="btn2" onClick={onStop}>
            Stop the camera
          </button>
        ) : cam === 'none' ? (
          // No camera here: the yellow button would point at nothing, so the tickets and the code field lead.
          <button type="button" className="btn2" onClick={onStart} disabled={!event}>
            Try the camera again
          </button>
        ) : (
          <FlagButton onClick={onStart} disabled={!event}>
            Start the camera
          </FlagButton>
        )}
      </div>
      {cam === 'none' && (
        <p className="dr-warn" role="alert">
          No camera. Paste a code instead, or use one of your tickets.
        </p>
      )}

      <h2 className="dr-h2">Use one of my tickets</h2>
      <p className="dr-fine">You can’t scan the screen you’re looking at, so pick one here.</p>
      {loading ? (
        <div className="dr-tks" aria-busy="true">
          <span className="sr">Loading your tickets…</span>
          {[0, 1].map((i) => (
            <span key={i} className="dr-bone sk-bone" />
          ))}
        </div>
      ) : tickets.length ? (
        <ul className="dr-tks">
          {tickets.map((t) => (
            <li key={t.code}>
              <button type="button" className="dr-tk" disabled={checking || !event} onClick={() => onTicket(t.code, t.seat)}>
                {t.seat}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dr-empty">
          No tickets in this browser yet. <Link to="/">Get in line</Link>
        </p>
      )}

      <form className="dr-paste" onSubmit={onSubmit}>
        <label htmlFor="dr-code" className="dr-h2">
          Or paste a code
        </label>
        <div className="dr-row">
          <input id="dr-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} />
          <button type="submit" className="btn2" disabled={checking || !event || !code.trim()}>
            {checking ? 'Checking…' : 'Check it'}
          </button>
        </div>
      </form>
      <DemoLine className="dr-demo" />
    </div>
  );
}
