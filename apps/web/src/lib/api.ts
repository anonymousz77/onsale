import { markApiUp } from './apiUp';

export const API_URL =(import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? 'http://localhost:4000';

export interface SectionLayout {
  id: string;
  name: string;
  tier: 'floor' | 'lower' | 'upper';
  priceCents: number;
  rows: number;
  seatsPerRow: number;
  x: number;
  y: number;
  rotate: number;
}

export interface EventInfo {
  id: string;
  slug: string;
  name: string;
  venue: string;
  startsAt: string;
  onsaleAt: string;
  layout: SectionLayout[];
  /** The real limits, so pages never print a made-up number. */
  rules: EventRules;
}

export interface EventRules {
  /** How long a hold keeps the seats. */
  holdSeconds: number;
  /** How long an admitted buyer may shop. */
  passSeconds: number;
  /** Seats one person may hold. */
  maxSeats: number;
  /** The configured let-in rate. */
  admitPerSecond: number;
}

export interface CatalogSeat {
  id: string;
  section: string;
  row: string;
  number: number;
  priceCents: number;
}

export interface Availability {
  /** one char per catalog seat: a = available, h = held, s = sold */
  states: string;
  available: number;
  sold: number;
  generatedAt: number;
}

export type QueueStatus =
  | { state: 'waiting'; position: number; ahead: number; etaSeconds: number; queueSize: number; letInPerSec: number }
  | { state: 'admitted'; expiresAt: number; accessToken: string }
  | { state: 'sold_out' }
  | { state: 'unknown' };

export interface Stats {
  queue: {
    waiting: number;
    active: number;
    joined: number;
    admitted: number;
    abandoned: number;
    admitRatePerSec: number;
    maxActive: number;
  };
  sales: {
    paidOrders: number;
    failedOrders: number;
    pendingOrders: number;
    revenueCents: number;
    ticketsSold: number;
    oversold: number;
    capacity: number;
    held: number;
  };
  simulator: {
    activeBots: number;
    /** Size of the current crowd run, 0 when none is running. */
    runTotal: number;
    /** When the next crowd may start (epoch ms), or null when it may start now. */
    nextRunAt: number | null;
    enabled: boolean;
    maxBots: number;
  };
  generatedAt: number;
}

export interface PaidOrder {
  orderId: string;
  status: 'paid';
  seatIds: string[];
  subtotalCents: number;
  feesCents: number;
  totalCents: number;
  paymentReference: string;
  /** Reads this order later with api.order(). */
  orderToken: string;
}

export interface OrderView {
  orderId: string;
  eventId: string;
  status: 'pending' | 'paid' | 'failed';
  seats: { id: string; section: string; row: string; number: number }[];
  subtotalCents: number;
  feesCents: number;
  totalCents: number;
  failureReason: string | null;
  createdAt: string;
  /** The test card used, or null before payment. */
  paymentMethod: PaymentMethod | null;
  tickets: { seatId: string; code: string }[];
  ticketsPending: boolean;
  ticketsFailed: boolean;
}

export interface User {
  id: string;
  email: string | null;
  guest: boolean;
  role: 'user' | 'admin';
}

export interface AuthSession {
  user: User;
  userAccessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
}

export interface OrderSummary {
  orderId: string;
  eventId: string;
  status: 'pending' | 'paid' | 'failed';
  createdAt: string;
  totalCents: number;
  seats: { id: string; section: string; row: string; number: number }[];
  ticketCount: number;
}

/** Admins send their password again on reset and simulate. */
export interface AdminProof {
  token: string;
  password: string;
}

/** The door's answer for a ticket let in. */
export interface Admitted {
  valid: true;
  ticketId: string;
  orderId: string;
  seat: { id: string; section: string; row: string; number: number };
  scannedAt: string;
}

/**
 * Refusals come back as ApiError with these codes: invalid_ticket (400), wrong_event (409, body.ticketEvent
 * { name, startsAt } when that event still exists), already_used (409, body.firstScannedAt) and
 * ticket_not_found (404, after a demo reset).
 */
export type DoorRefusal = 'invalid_ticket' | 'wrong_event' | 'already_used' | 'ticket_not_found';

export type PaymentMethod = 'pm_card_visa' | 'pm_card_chargeDeclined' | 'pm_card_visa_slow';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit & { token?: string; idempotencyKey?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, 'network_error', 'Can’t reach the box office. Check your connection; your place is kept.');
  }
  const text = await res.text();
  let body: Record<string, unknown> & { error?: { code?: string; message?: string } } = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // While the free host wakes it answers with an HTML holding page.
      throw new ApiError(503, 'waking', 'The box office is still opening. Give it a few seconds.');
    }
  }
  // A JSON answer, even an error, means the real API is up: the warm-up gate can open.
  if (text || res.ok) markApiUp();
  if (!res.ok) {
    const err = body?.error ?? {};
    throw new ApiError(
      res.status,
      err.code ?? 'error',
      err.message ?? `Request failed (${res.status})`,
      err as Record<string, unknown>,
    );
  }
  return body as T;
}

export const api = {
  event: (slug: string) => request<EventInfo>(`/events/${slug}`),
  catalog: (eventId: string) => request<{ seats: CatalogSeat[] }>(`/events/${eventId}/seats`),
  availability: (eventId: string) => request<Availability>(`/events/${eventId}/availability`),
  cart: (eventId: string, token: string) =>
    request<{ seatIds: string[]; expiresAt: number | null; remaining: number }>(`/events/${eventId}/cart`, { token }),
  stats: (eventId: string) => request<Stats>(`/events/${eventId}/stats`),

  guest: () => request<AuthSession>('/auth/guest', { method: 'POST', body: '{}' }),
  signup: (email: string, password: string, guestToken?: string) =>
    request<AuthSession>('/auth/signup', { method: 'POST', body: JSON.stringify({ email, password, guestToken }) }),
  signin: (email: string, password: string, guestToken?: string) =>
    request<AuthSession>('/auth/signin', { method: 'POST', body: JSON.stringify({ email, password, guestToken }) }),
  refresh: (refreshToken: string) =>
    request<AuthSession>('/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken }) }),
  signoutEverywhere: (userToken: string) =>
    request<void>('/auth/signout-everywhere', { method: 'POST', body: '{}', token: userToken }),
  me: (userToken: string) => request<User>('/me', { token: userToken }),
  myOrders: (userToken: string) => request<{ orders: OrderSummary[] }>('/me/orders', { token: userToken }),

  /** Joining again, from any tab, keeps the same place: the place belongs to the user. */
  joinQueue: (eventId: string, userToken: string) =>
    request<{ queueToken: string } & QueueStatus>(`/events/${eventId}/queue`, {
      method: 'POST',
      body: '{}',
      token: userToken,
    }),
  queueStatus: (eventId: string, queueToken: string) =>
    request<QueueStatus>(`/events/${eventId}/queue/status`, { token: queueToken }),
  leave: (eventId: string, token: string) =>
    request<{ released: number }>(`/events/${eventId}/queue/leave`, { method: 'POST', body: '{}', token }),

  hold: (eventId: string, token: string, seatIds: string[]) =>
    request<{ seatIds: string[]; expiresAt: number }>(`/events/${eventId}/cart`, {
      method: 'PUT',
      body: JSON.stringify({ seatIds }),
      token,
    }),
  /** An order and its tickets, read with the token checkout returned. */
  order: (orderId: string, orderToken: string) => request<OrderView>(`/orders/${orderId}`, { token: orderToken }),
  checkout: (eventId: string, token: string, idempotencyKey: string, seatIds: string[], paymentMethod: PaymentMethod) =>
    request<PaidOrder>(`/events/${eventId}/checkout`, {
      method: 'POST',
      body: JSON.stringify({ seatIds, paymentMethod }),
      token,
      idempotencyKey,
    }),

  /** The door: lets a ticket in once; every later scan is refused as already_used. */
  verify: (code: string, eventId: string) =>
    request<Admitted>('/tickets/verify', { method: 'POST', body: JSON.stringify({ code, eventId }) }),

  /** In the demo anyone may; otherwise pass an admin's user token and password. */
  simulate: (eventId: string, bots: number, admin?: AdminProof) =>
    request<{ spawned: number }>(`/events/${eventId}/simulate`, {
      method: 'POST',
      body: JSON.stringify({ bots, password: admin?.password }),
      token: admin?.token,
    }),
  reset: (eventId: string, admin?: AdminProof) =>
    request<{ ok: true }>(`/events/${eventId}/reset`, {
      method: 'POST',
      body: JSON.stringify({ password: admin?.password }),
      token: admin?.token,
    }),
};

export const money = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(
    cents / 100,
  );
