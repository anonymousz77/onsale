/**
 * How much of the window the Q flag covers: most when you join, least when you are next. It only ever reads your place in line.
 * `content` is the height in px of everything printed on the cloth, so nothing ever hangs off its edge on a short window.
 */
export function coverFor(position: number, start: number, windowHeight: number, content: number) {
  const p = Math.max(0, Math.min(1, (position - 1) / Math.max(1, Math.max(start, 2) - 1)));
  const least = Math.min(0.74, Math.max(0.42, (content + 40) / windowHeight)), most = Math.max(least, Math.min(0.78, 1 - 260 / windowHeight));
  return least + (most - least) * p;
}
/** The largest size, in rem, at which your place still fits. Dela Gothic One digits are 0.9em wide. */
export function placeSize(position: number, width: number, phone: boolean) {
  const digits = String(position).length, rem = width / 16;
  return phone ? Math.min(12.5, (rem - 2.25) / (0.9 * digits)) : Math.min(20, (rem * 0.4) / (0.9 * digits));
}
