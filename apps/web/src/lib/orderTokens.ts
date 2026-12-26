/**
 * Order tokens let this browser read its orders (and tickets) again later. localStorage,
 * unlike the per-tab buyer session, because a ticket has to outlive the tab it was bought in.
 */
const KEY = 'onsale.orders';
const KEEP = 20;

type Saved = { orderId: string; token: string }[];

/** Orders this page couldn't store, so one just bought still opens when storage refuses writes. */
const inMemory = new Map<string, string>();

function read(): Saved {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as Saved) : [];
  } catch {
    return [];
  }
}

export function saveOrderToken(orderId: string, token: string): void {
  try {
    const kept = read().filter((o) => o.orderId !== orderId);
    kept.push({ orderId, token });
    localStorage.setItem(KEY, JSON.stringify(kept.slice(-KEEP)));
  } catch {
    inMemory.set(orderId, token); // storage unavailable or full: this copy covers this visit
  }
}

export function loadOrderToken(orderId: string): string | null {
  return inMemory.get(orderId) ?? read().find((o) => o.orderId === orderId)?.token ?? null;
}

/** Every order this browser kept a token for, oldest first, with anything malformed left out. */
export function savedOrders(): Saved {
  return read().filter((o) => o && typeof o.orderId === 'string' && typeof o.token === 'string');
}
