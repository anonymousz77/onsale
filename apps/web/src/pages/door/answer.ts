import { ApiError, type SectionLayout } from '../../lib/api';
import type { Signal } from '../../ui/signals';

/** What the gate says about one code. Each refusal code from the entry check has its own words. */
export type Answer =
  | { kind: 'yes'; seat: string; at: string }
  | { kind: 'used'; seat: string | null; at: string }
  | { kind: 'wrong'; event: { name: string; startsAt: string } | null }
  | { kind: 'forged' }
  | { kind: 'gone' }
  | { kind: 'offline' }
  | { kind: 'busy' };

export type Kind = Answer['kind'];

export const FLAG: Record<Kind, Signal> = { yes: 'C', used: 'N', wrong: 'N', forged: 'N', gone: 'N', offline: 'F', busy: 'F' };
/** The whole window commits to one colour: green for yes, red for no, sky when the gate could not check. */
export const TONE: Record<Kind, 'yes' | 'no' | 'sky'> = { yes: 'yes', used: 'no', wrong: 'no', forged: 'no', gone: 'no', offline: 'sky', busy: 'sky' };
export const HEADING: Record<Kind, string> = {
  yes: 'Come on in',
  used: 'Already scanned',
  wrong: 'Wrong night',
  forged: 'Not one of ours',
  gone: 'That ticket is gone',
  offline: 'The gate can’t check that right now',
  busy: 'Too many checks at once',
};

/** “Section 103, Row 4, Seat 8”, “Floor A, Row C, Seat 3”: the section’s name comes from the event layout. */
export function seatName(seat: { section: string; row: string; number: number }, layout: SectionLayout[] = []): string {
  const named = layout.find((l) => l.id === seat.section)?.name ?? (/^\d/.test(seat.section) ? `Section ${seat.section}` : seat.section);
  return `${named}, Row ${seat.row}, Seat ${seat.number}`;
}

/** 19:42:07, on the gate’s own clock. */
export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const count = (n: number, unit: string) => (n === 1 ? `${unit === 'hour' ? 'an' : 'a'} ${unit}` : `${WORDS[n] ?? n} ${unit}s`);

/** “three minutes ago”. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${count(s, 'second')} ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${count(m, 'minute')} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${count(h, 'hour')} ago`;
  return `${count(Math.floor(h / 24), 'day')} ago`;
}

/** The seat id inside a code the server has already called genuine. Reading it proves nothing; the server did that. */
export function seatIdOf(code: string): string | null {
  try {
    const body = code.split('.')[0] ?? '';
    const json = atob(body.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(body.length / 4) * 4, '='));
    const s = (JSON.parse(json) as { s?: unknown }).s;
    return typeof s === 'string' ? s : null;
  } catch {
    return null;
  }
}

/** A refusal or a failure, turned into what the gate says. The seat for “already scanned” is looked up by the caller. */
export function refusal(err: unknown): Answer {
  if (!(err instanceof ApiError)) return { kind: 'offline' };
  switch (err.code) {
    case 'already_used':
      return { kind: 'used', seat: null, at: String(err.body.firstScannedAt ?? '') };
    case 'wrong_event': {
      const ev = err.body.ticketEvent as { name?: unknown; startsAt?: unknown } | undefined;
      return { kind: 'wrong', event: ev && typeof ev.name === 'string' && typeof ev.startsAt === 'string' ? { name: ev.name, startsAt: ev.startsAt } : null };
    }
    case 'invalid_ticket':
    case 'validation_error':
      return { kind: 'forged' };
    case 'ticket_not_found':
      return { kind: 'gone' };
    default:
      return err.status === 429 ? { kind: 'busy' } : { kind: 'offline' };
  }
}
