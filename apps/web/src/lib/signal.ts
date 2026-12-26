import { useEffect, useSyncExternalStore } from 'react';
import { SIGNALS, useSignal, type Signal } from '../ui/signals';

/** The flag the page is flying, for the header. One flag flies at a time. */
let flying: Signal = 'P';
const subs = new Set<() => void>();

/** Fly a page's flag: header, favicon and tab title. `title` is the words before " · onsale". */
export function useFly(s: Signal, title?: string) {
  useSignal(s, title ? `${title} · onsale` : 'onsale');
  useEffect(() => {
    flying = s;
    subs.forEach((f) => f());
  }, [s]);
}
export const useFlying = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => flying,
  );

/** The meaning at sea, as it reads in a sentence: “you are running into danger”, but “I require a tug”. */
export function saysInline(s: Signal): string {
  const says = SIGNALS[s].says;
  return /^I\b/.test(says) ? says : says[0]!.toLowerCase() + says.slice(1);
}
