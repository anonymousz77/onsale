/**
 * Seconds until a buyer at `position` is let in. The configured admission rate is a
 * ceiling: once the store is full, people get in only as fast as others leave, so the wait
 * follows the rate we have actually seen. A stalled rate is floored at 1/50 of the
 * configured one, so the estimate stays finite and keeps moving.
 */
export function etaSeconds(position: number, observedPerSec: number | null, configuredPerSec: number): number {
  const rate =
    observedPerSec === null ? configuredPerSec : Math.max(configuredPerSec / 50, Math.min(observedPerSec, configuredPerSec));
  return Math.ceil(position / rate);
}
