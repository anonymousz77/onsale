import { waitUntil } from '@vercel/functions';

/** Run work after the response, without delaying it. */
export type Background = (work: Promise<unknown>) => void;

/**
 * On Vercel, waitUntil keeps the function alive until the work settles (up to the
 * function's maxDuration). Elsewhere waitUntil is a no-op and the promise simply runs
 * in the long-lived process. Failures are logged, never thrown.
 */
export function createBackground(log: { error: (o: object, msg: string) => void }): Background {
  return (work) => {
    const settled = work.then(
      () => undefined,
      (err: unknown) => log.error({ err }, 'background work failed'),
    );
    waitUntil(settled);
  };
}
