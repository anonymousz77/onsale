import { useSyncExternalStore } from 'react';
import { soundOff, soundOn } from '../world/sound';

/** Sound is off until the visitor turns it on, and it is remembered. Browsers only allow it inside a click. */
const KEY = 'onsale.sound';
const subs = new Set<() => void>();
let on = (() => {
  try {
    return localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
})();

export function setSound(next: boolean) {
  on = next;
  try {
    if (next) localStorage.setItem(KEY, 'on');
    else localStorage.removeItem(KEY);
  } catch {
    /* private window: not remembered */
  }
  if (next) void soundOn();
  else soundOff();
  subs.forEach((f) => f());
}
export const useSound = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => on,
  );

/** Left on last time: wake the audio on the first click after a reload, because nothing earlier is allowed. */
if (on && typeof window !== 'undefined') {
  addEventListener('pointerdown', () => void soundOn(), { once: true, capture: true });
  addEventListener('keydown', () => void soundOn(), { once: true, capture: true });
}
