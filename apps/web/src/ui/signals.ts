import { useEffect } from 'react';

/**
 * The signals this site flies. `says` is the meaning in the International Code of Signals (checked against NGA Pub. 102);
 * `here` is what it means on this site. One is up at a time: header, favicon and, where there is one, the mast or backdrop.
 */
export const SIGNALS = {
  P: { says: 'All persons should report on board as the vessel is about to proceed to sea', here: 'Tickets are on sale' },
  Q: { says: 'My vessel is healthy and I request free pratique', here: 'You are in line, asking to be let in' },
  H: { says: 'I have a pilot on board', here: 'You are choosing seats' },
  X: { says: 'Stop carrying out your intentions and watch for my signals', here: 'Seats are held, for you alone' },
  C: { says: 'Yes', here: 'Paid, valid, come in' },
  N: { says: 'No', here: 'Sold out, refused or not valid' },
  A: { says: 'I have a diver down; keep well clear at slow speed', here: 'You are under the surface, in Live ops' },
  D: { says: 'Keep clear of me; I am maneuvering with difficulty', here: 'Still being confirmed or issued' },
  K: { says: 'I wish to communicate with you', here: 'Sign in' },
  Y: { says: 'I am dragging my anchor', here: 'Your place or your time ran out' },
  F: { says: 'I am disabled; communicate with me', here: 'The connection is lost' },
  O: { says: 'Man overboard', here: 'You left the line, or the order is gone' },
  Z: { says: 'I require a tug', here: 'The box office is waking up' },
  U: { says: 'You are running into danger', here: 'There is no page here' },
  V: { says: 'I require assistance', here: 'A ticket got stuck' },
  J: { says: 'I am on fire and have dangerous cargo on board: keep well clear of me', here: 'The page crashed' },
  L: { says: 'You should stop your vessel instantly', here: 'This link does not work any more' },
  B: { says: 'I am taking in, or discharging, or carrying dangerous goods', here: 'Resetting the sale' },
} as const;
export type Signal = keyof typeof SIGNALS;

/** Fly a page's signal: swaps the favicon (public/flags/*.svg, written by scripts/make-flags.mjs) and the tab title. */
export function useSignal(s: Signal, title: string) {
  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]'); if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.append(link); }
    link.type = 'image/svg+xml'; link.href = `/flags/${s.toLowerCase()}.svg`; document.title = title;
  }, [s, title]);
}
