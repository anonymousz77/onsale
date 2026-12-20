import type { EventsRepo } from '../events/eventsRepo.js';
import type { WaitingRoom } from './waitingRoom.js';

/**
 * Request-driven admission: called from queue joins, queue polls and the crowd simulator.
 * Admits only while the event's onsale window is open; the waiting room's script decides
 * whether a tick is due, so calling this on every request costs one cheap Redis call.
 */
export async function admitIfDue(
  s: { events: EventsRepo; room: WaitingRoom },
  eventId: string,
  now = Date.now(),
): Promise<string[]> {
  const event = await s.events.get(eventId);
  if (Date.parse(event.onsaleAt) > now || Date.parse(event.startsAt) <= now) return [];
  return s.room.admit(eventId, now);
}
