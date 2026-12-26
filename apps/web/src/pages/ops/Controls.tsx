import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type AdminProof, type Stats } from '../../lib/api';
import { formatCountdown, useNow } from '../../lib/hooks';
import { useAuth, withUser } from '../../lib/auth';
import { saveSession } from '../../lib/session';
import { say } from '../../lib/say';
import { FlagButton } from '../../ui/FlagButton';
import { HoldButton } from '../../ui/HoldButton';
import { TiltSlider } from '../../ui/TiltSlider';
import { crowdState, running, type Crowd } from './model';

const MIN = 10;
const MOST = 300;
/** How long "All 250 are through" stays before the button turns to the cooldown. */
const THROUGH_MS = 4000;

type Note = { text: string; bad: boolean } | null;

function refusal(err: unknown, admin: boolean): string {
  if (!(err instanceof ApiError)) return 'That didn’t work. Try again.';
  if (admin && err.code === 'admin_required') return 'That password didn’t work. Try again.';
  if (err.code === 'sold_out') return 'The sale is sold out. Reset it to release another crowd.';
  return err.message;
}

/** The label the release button wears in each state. Steps only move when the server has answered. */
function look(c: Crowd, size: number, now: number) {
  switch (c.kind) {
    case 'sending':
      return { progress: { step: 0, of: c.total, label: `Releasing ${c.total.toLocaleString('en-US')} buyers` } };
    case 'running':
      return {
        progress: {
          step: c.total - c.left,
          of: c.total,
          label: `${c.left.toLocaleString('en-US')} ${c.left === 1 ? 'buyer' : 'buyers'} still at it`,
        },
      };
    case 'through':
      return { done: `All ${c.total.toLocaleString('en-US')} are through` };
    case 'cooldown':
      return { off: `Next crowd in ${formatCountdown(c.until - now)}` };
    case 'soldout':
      return { off: 'Sold out' };
    default:
      return { label: `Release ${size.toLocaleString('en-US')} buyers` };
  }
}

/**
 * The bottom of the panel: how many buyers, release them, and (for those allowed) reset the sale.
 * In the demo anyone may release a crowd, and reset once 90% is sold; outside it, an admin does both with their password.
 */
export function Controls({ eventId, stats, onReset, onResetting }: { eventId: string; stats: Stats; onReset: () => void; onResetting: (on: boolean) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const admin = useAuth()?.user.role === 'admin';
  const demo = stats.simulator.enabled;
  const most = Math.max(MIN, Math.min(MOST, stats.simulator.maxBots));
  const [picked, setPicked] = useState(250);
  const size = Math.min(picked, most);
  const [password, setPassword] = useState('');
  const [sending, setSending] = useState<number | null>(null);
  const [launched, setLaunched] = useState<{ total: number; polls: number } | null>(null);
  const [through, setThrough] = useState<{ total: number; until: number } | null>(null);
  const [joining, setJoining] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const seen = useRef(0);
  const now = useNow(1000);

  // Follow the run from poll to poll: remember how big it was, and say when it is through.
  const at = stats.generatedAt;
  useEffect(() => {
    const sim = stats.simulator;
    if (running(sim)) {
      seen.current = Math.max(seen.current, sim.runTotal, sim.activeBots);
      setLaunched(null);
      return;
    }
    const total = seen.current || (launched && launched.polls >= 2 ? launched.total : 0);
    if (total) {
      seen.current = 0;
      setLaunched(null);
      setThrough({ total, until: Date.now() + THROUGH_MS });
      say(`All ${total} buyers are through.`);
    } else if (launched) setLaunched({ ...launched, polls: launched.polls + 1 });
    // Once per poll, not per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  const soldOut = stats.sales.ticketsSold >= stats.sales.capacity;
  const crowd = crowdState({ simulator: stats.simulator, soldOut, now, sending, launched: launched?.total, through });
  const allowed = demo || admin;
  const proven = !admin || password.length > 0;
  const mayReset = admin || (demo && stats.sales.ticketsSold >= stats.sales.capacity * 0.9);
  const crowdWaiting = (crowd.kind === 'running' || crowd.kind === 'sending') && stats.queue.waiting > 0;

  // An admin proves it with their password on every destructive call, demo or not.
  const asAdmin = <T,>(call: (proof?: AdminProof) => Promise<T>) => (admin ? withUser((token) => call({ token, password })) : call());

  async function release() {
    const n = size;
    setSending(n);
    setNote(null);
    try {
      const { spawned } = await asAdmin((proof) => api.simulate(eventId, n, proof));
      setLaunched({ total: spawned, polls: 0 });
      say(`${spawned} buyers joined the line.`);
    } catch (err) {
      setNote({ text: refusal(err, admin), bad: true });
    } finally {
      setSending(null);
      void queryClient.invalidateQueries({ queryKey: ['stats', eventId] });
    }
  }

  async function reset() {
    onResetting(true);
    setNote(null);
    try {
      await asAdmin((proof) => api.reset(eventId, proof));
      seen.current = 0;
      setLaunched(null);
      setThrough(null);
      onReset();
      setNote({ text: 'Reset. The sale is open again.', bad: false });
      await queryClient.invalidateQueries();
    } catch (err) {
      setNote({ text: refusal(err, admin), bad: true });
    } finally {
      onResetting(false);
    }
  }

  async function join() {
    setJoining(true);
    setNote(null);
    try {
      const res = await withUser((token) => api.joinQueue(eventId, token));
      saveSession({ eventId, queueToken: res.queueToken });
      navigate('/queue');
    } catch (err) {
      setNote({ text: err instanceof ApiError ? err.message : 'Couldn’t get you in line. Try again.', bad: true });
      setJoining(false);
    }
  }

  if (!allowed) {
    return (
      <div className="op-ctl solid">
        <p className="op-off">Only an admin can release buyers or reset the sale here.</p>
      </div>
    );
  }

  const face = look(crowd, size, now);
  const sliderOn = crowd.kind === 'ready';
  return (
    <div className="op-ctl solid">
      {admin && (
        <label className="op-pw">
          <span>Your admin password</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
      )}
      {/* A disabled fieldset turns the slider's range input off for keyboards; CSS stops the pointer. */}
      <fieldset className="op-slide" disabled={!sliderOn} data-off={sliderOn ? undefined : ''}>
        <TiltSlider label="How many buyers?" value={size} onChange={setPicked} min={MIN} max={most} step={10} />
      </fieldset>
      <div className="op-acts">
        <FlagButton
          wide
          className="op-go"
          progress={face.progress ?? null}
          done={face.done ?? null}
          disabled={!!face.off || (crowd.kind === 'ready' && !proven)}
          onClick={() => void release()}
        >
          {face.off ?? face.label}
        </FlagButton>
        {crowdWaiting && (
          <button type="button" className="btn2 op-join" disabled={joining} onClick={() => void join()}>
            Get in line with them
          </button>
        )}
        {mayReset && (
          <HoldButton tone="danger" disabled={!proven} onConfirm={() => void reset()}>
            Hold to reset the sale
          </HoldButton>
        )}
      </div>
      {note && (
        <p className="op-note" role={note.bad ? 'alert' : 'status'} data-bad={note.bad || undefined}>
          {note.text}
        </p>
      )}
    </div>
  );
}
