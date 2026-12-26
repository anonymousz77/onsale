import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { api, type SectionLayout } from '../../lib/api';
import { savedOrders } from '../../lib/orderTokens';
import { seatName } from './answer';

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
    // Within an order, in reading order: section, row, seat number.
    const n = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
    return order.tickets
      .flatMap((t) => {
        const seat = order.seats.find((s) => s.id === t.seatId);
        return seat ? [{ seat, code: t.code }] : [];
      })
      .sort((a, b) => n(a.seat.section, b.seat.section) || n(a.seat.row, b.seat.row) || a.seat.number - b.seat.number)
      .map(({ seat, code }) => ({ code, seat: seatName(seat, layout), orderId: order.orderId }));
  });
  return { tickets, loading };
}
