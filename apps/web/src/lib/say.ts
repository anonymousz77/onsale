/** The one polite live region (#say in the shell). Everything screen readers hear that isn't a focus change goes here. */
let last = 0;
export function say(text: string, { atMostEveryMs = 0 } = {}) {
  const now = Date.now();
  if (atMostEveryMs && now - last < atMostEveryMs) return;
  last = now;
  const el = document.getElementById('say');
  if (!el) return;
  el.textContent = '';
  // A fresh text node, a frame later, so the same words twice are still read.
  requestAnimationFrame(() => {
    el.textContent = text;
  });
}
