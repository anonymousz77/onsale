import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type QueueStatus } from '../../lib/api';
import { withUser } from '../../lib/auth';
import { loadSession, saveSession, takeSession, type BuyerSession } from '../../lib/session';

/** Polling is the heartbeat: a tab that stops asking loses its place. */
export const POLL_MS = 2000;

export type Waiting = Extract<QueueStatus, { state: 'waiting' }>;
export type LinePhase =
  | { kind: 'joining' }
  | { kind: 'waiting'; status: Waiting }
  | { kind: 'admitted'; noLine: boolean }
  | { kind: 'sold_out' }
  | { kind: 'expired' };

/**
 * One place per person: the place belongs to the user, so a tab without a queue token joins with the
 * user token and gets the same place every other tab has. Then it polls until it is let in.
 */
export function useLine(eventId: string | undefined) {
  const [phase, setPhase] = useState<LinePhase>({ kind: 'joining' });
  const [offline, setOffline] = useState(false);
  const [lastOk, setLastOk] = useState<number | null>(null);
  const [round, setRound] = useState(0);
  /** The place this tab first saw: the cloth covers most then, least when you are next. */
  const [start, setStart] = useState<number | null>(null);
  const stopped = useRef(false);

  useEffect(() => {
    if (!eventId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejoined = false;
    let waited = false;
    let session: BuyerSession | null = loadSession(eventId);

    const apply = (s: QueueStatus): boolean => {
      if (s.state === 'waiting') {
        waited = true;
        setStart((first) => first ?? s.position);
        setPhase({ kind: 'waiting', status: s });
        return true;
      }
      if (s.state === 'admitted') {
        if (session) saveSession({ ...session, accessToken: s.accessToken, accessExpiresAt: s.expiresAt });
        setPhase({ kind: 'admitted', noLine: !waited });
        return false;
      }
      if (s.state === 'sold_out') {
        setPhase({ kind: 'sold_out' });
        return false;
      }
      setPhase({ kind: 'expired' });
      return false;
    };

    const tick = async () => {
      let again = true;
      try {
        let s: QueueStatus;
        if (!session) {
          const { queueToken, ...status } = await withUser((userToken) => api.joinQueue(eventId, userToken));
          if (stop) return;
          session = { eventId, queueToken };
          saveSession(session);
          s = status as QueueStatus;
          // Joining answers "admitted" without the pass; only the status call issues it.
          if (s.state === 'admitted' && !s.accessToken) s = await api.queueStatus(eventId, queueToken);
        } else {
          s = await api.queueStatus(eventId, session.queueToken);
        }
        if (stop || stopped.current) return;
        rejoined = false;
        setOffline(false);
        setLastOk(Date.now());
        again = apply(s);
      } catch (err) {
        if (stop || stopped.current) return;
        // A token the server no longer accepts: join again. The place belongs to the user, so it is the same place.
        if (session && err instanceof ApiError && (err.status === 401 || err.status === 403) && !rejoined) {
          rejoined = true;
          takeSession();
          session = null;
          timer = setTimeout(() => void tick(), 0);
          return;
        }
        setOffline(true);
      }
      if (again && !stop) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [eventId, round]);

  /** After the place expired: a new place, at the back. */
  const again = useCallback(() => {
    takeSession();
    setStart(null);
    setLastOk(null);
    setPhase({ kind: 'joining' });
    setRound((r) => r + 1);
  }, []);

  /**
   * Leave the line. Before you are let in the server has no way to give a place back early, so this tab stops
   * asking and forgets its token; the place lapses with the heartbeat. Once let in, the shopping slot is released.
   */
  const leave = useCallback(() => {
    stopped.current = true;
    const s = takeSession();
    if (s?.accessToken) void api.leave(s.eventId, s.accessToken).catch(() => undefined);
  }, []);

  return { phase, offline, lastOk, start, again, leave };
}
