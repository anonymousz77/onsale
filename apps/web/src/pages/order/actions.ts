import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, type EventInfo, type OrderView } from '../../lib/api';
import { withUser } from '../../lib/auth';
import { useEvent } from '../../lib/hooks';
import { loadOrderToken } from '../../lib/orderTokens';
import { saveSession } from '../../lib/session';
import { say } from '../../lib/say';
import { orderNumber, seatWords } from './words';

/**
 * A private link carries the order token in the fragment, which browsers never send to a server.
 * The order page saves it and takes it out of the address bar.
 */
export function privateLink(orderId: string): string {
  const token = loadOrderToken(orderId);
  return `${location.origin}/orders/${orderId}${token ? `#k=${encodeURIComponent(token)}` : ''}`;
}
export function tokenFromHash(hash: string): string | null {
  const m = /[#&]k=([^&]+)/.exec(hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

/** Copies the private link. Says what happened either way. */
export async function copyPrivateLink(orderId: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(privateLink(orderId));
    say('Private link copied.');
    return true;
  } catch {
    say('That didn’t copy. Your browser kept the clipboard closed.');
    return false;
  }
}

const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
const icsTime = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** An .ics file for the night: the event's real start, the venue, the seats and the order number. No end time is invented. */
export function calendarFile(event: Pick<EventInfo, 'name' | 'venue' | 'startsAt'>, order: Pick<OrderView, 'orderId' | 'seats'>, name: (id: string) => string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//onsale//tickets//EN',
    'BEGIN:VEVENT',
    `UID:${order.orderId}@onsale`,
    `DTSTAMP:${icsTime(new Date())}`,
    `DTSTART:${icsTime(new Date(event.startsAt))}`,
    `SUMMARY:${icsText(event.name)}`,
    `LOCATION:${icsText(event.venue)}`,
    `DESCRIPTION:${icsText(`${seatWords(order.seats, name)}. Order ${orderNumber(order.orderId)}.`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
export function addToCalendar(event: Pick<EventInfo, 'name' | 'venue' | 'startsAt'>, order: Pick<OrderView, 'orderId' | 'seats'>, name: (id: string) => string) {
  const url = URL.createObjectURL(new Blob([calendarFile(event, order, name)], { type: 'text/calendar' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `midnight-signal-${orderNumber(order.orderId)}.ics`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  say('Calendar file downloaded.');
}

/** Join the line from anywhere, the way the landing page does, then go and stand in it. */
export function useJoinLine() {
  const navigate = useNavigate();
  const { data: event } = useEvent();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const join = async () => {
    if (!event) return;
    setBusy(true);
    setError(null);
    try {
      const res = await withUser((userToken) => api.joinQueue(event.id, userToken));
      saveSession({ eventId: event.id, queueToken: res.queueToken });
      navigate('/queue');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'We couldn’t get you in line. Try again.');
      setBusy(false);
    }
  };
  return { join, busy, error, ready: !!event };
}
