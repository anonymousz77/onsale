import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { api, type SectionLayout } from '../../lib/api';
import { seatName } from './answer';

/** The order tokens this browser kept (lib/orderTokens.ts writes them under this key). */
const KEY = 'onsale.orders';

function savedOrders(): { orderId: string; token: string }[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as { orderId: string; token: string }[]).filter((o) => o && typeof o.orderId === 'string' && typeof o.token === 'string') : [];
  } catch {
    return [];
  }
}

export interface MyTicket {
  code: string;
  seat: string;
  orderId: string;
}

/** This browser’s own tickets, newest order first: nobody can scan the screen they are looking at. */
export function useMyTickets(layout: SectionLayout[] | undefined) {
  const saved = useMemo(() => savedOrders().reverse(), []);
  const results = useQueries({
    queries: saved.map((o) => ({
      queryKey: ['door-order', o.orderId],
      queryFn: () => api.order(o.orderId, o.token),
      retry: false,
      staleTime: 60_000,
    })),
  });
  const loading = results.some((r) => r.isPending);
  const tickets: MyTicket[] = results.flatMap((r) => {
    const order = r.data;
    if (!order || order.status !== 'paid') return [];
    return order.tickets.flatMap((t) => {
      const seat = order.seats.find((s) => s.id === t.seatId);
      return seat ? [{ code: t.code, seat: seatName(seat, layout), orderId: order.orderId }] : [];
    });
  });
  return { tickets, loading };
}
