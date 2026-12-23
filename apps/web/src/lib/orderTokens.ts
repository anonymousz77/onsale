/**
 * Order tokens let this browser read its orders (and tickets) again later. localStorage,
 * unlike the per-tab buyer session, because a ticket has to outlive the tab it was bought in.
 */
const KEY = 'onsale.orders';
const KEEP = 20;

type Saved = { orderId: string; token: string }[];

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
    /* storage unavailable (private mode): the page still has the order in memory */
  }
}

export function loadOrderToken(orderId: string): string | null {
  return read().find((o) => o.orderId === orderId)?.token ?? null;
}
