/** Words for the line. Every number comes from the queue status; these only say it. */

/** “About 2 seconds”, “About 4 minutes”: the server’s own estimate, never a made-up one. */
export function aboutEta(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `About ${s} second${s === 1 ? '' : 's'}`;
  const m = Math.round(s / 60);
  if (m < 60) return `About ${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.round(m / 6) / 10;
  return `About ${h} hour${h === 1 ? '' : 's'}`;
}

/** “25 a second”, “0.5 a second”. The server rounds the rate to a tenth. */
export function perSecond(rate: number): string {
  const r = Math.max(0, rate);
  const text = Number.isInteger(r) ? String(r) : r >= 10 ? String(Math.round(r)) : r.toFixed(1);
  return `${text} a second`;
}

/** How long the server keeps a place for a tab that stops asking (the heartbeat). */
export const KEPT_SECONDS = 20;

/** Counting down from the last answer that got through. */
export function lostWords(lastOk: number | null, now: number): string {
  if (lastOk === null) return 'Connection lost. Retrying.';
  const left = Math.max(0, KEPT_SECONDS - Math.floor((now - lastOk) / 1000));
  if (left === 0) return 'Connection lost. Retrying. Your place may have gone to the next person. You’ll know as soon as we’re back.';
  return `Connection lost. Retrying. Your place is kept for ${left} second${left === 1 ? '' : 's'}.`;
}
