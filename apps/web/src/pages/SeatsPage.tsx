import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type CatalogSeat, type PaymentMethod } from '../lib/api';
import { bestAvailable } from '../lib/seats';
import { useEvent } from '../lib/hooks';
import { clearAccess, loadSession, saveSession } from '../lib/session';
import { saveOrderToken } from '../lib/orderTokens';
import { withUser } from '../lib/auth';
import { useFly } from '../lib/signal';
import { say } from '../lib/say';
import { useWorld } from '../world/WorldStage';
import type { Seat } from '../world/layout';
import type { SeatState } from '../world/seats';
import type { Signal } from '../ui/signals';
import { GlideTabs } from '../ui/GlideTabs';
import { SquashSwitch } from '../ui/SquashSwitch';
import { SeatSearch } from '../ui/SeatSearch';
import { FlagButton } from '../ui/FlagButton';
import { findSeats, parseSeatQuery, type Match } from '../ui/seatQuery';
import { StatePage } from '../components/StatePage';
import { Arena, type Room } from './seats/Arena';
import { Key } from './seats/parts';
import { SeatList, type ListSection } from './seats/SeatList';
import { Panel, type CartSeat, type Notice, type Progress } from './seats/Panel';
import { buildHouse, limitText, payOutcome, seatName, seatState, sectionTitle, SEATS_LOST, usdShort } from './seats/model';
import './seats.css';

/**
 * Moves focus to `ref` on the next frame, once the new phase has rendered, unless focus has moved since the call: an
 * answer that arrived first (a declined card's message takes focus) keeps it. Focus left on the page itself, because the
 * button that was pressed has gone, still moves.
 */
function focusNextFrame(ref: { current: HTMLElement | null }) {
  const was = document.activeElement;
  requestAnimationFrame(() => {
    const now = document.activeElement;
    if (now === was || now === document.body || now === null) ref.current?.focus({ preventScroll: true });
  });
}

/** How often the seat map and the cart are read again. */
const POLL_MS = 1500;
const TABS = [
  { value: 'arena' as const, label: 'Arena' },
  { value: 'plan' as const, label: 'Plan' },
  { value: 'list' as const, label: 'List' },
];
type Tab = (typeof TABS)[number]['value'];

const media = (q: string) => {
  const subscribe = (f: () => void) => {
    const m = matchMedia(q);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  };
  return () => useSyncExternalStore(subscribe, () => matchMedia(q).matches);
};
const useSheet = media('(max-width: 899px)');
const useNarrowPanel = media('(max-width: 1099px)');
const usePhone = media('(max-width: 599px), (pointer: coarse)');
const webgl = (() => {
  let ok: boolean | null = null;
  return () => {
    if (ok !== null) return ok;
    try {
      const c = (navigator as { connection?: { saveData?: boolean } }).connection;
      ok = !c?.saveData && !!document.createElement('canvas').getContext('webgl2');
    } catch {
      ok = false;
    }
    return ok;
  };
})();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function Fly({ s, title }: { s: Signal; title: string }) {
  useFly(s, title);
  return null;
}

export function SeatsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const world = useWorld();
  const { data: event } = useEvent();
  const session = event ? loadSession(event.id) : null;
  const token = session?.accessToken;
  const passEnds = session?.accessExpiresAt ?? null;

  const { data: catalog } = useQuery({
    queryKey: ['catalog', event?.id],
    queryFn: () => api.catalog(event!.id),
    enabled: !!event,
    staleTime: Infinity,
  });
  const avail = useQuery({
    queryKey: ['availability', event?.id],
    queryFn: () => api.availability(event!.id),
    enabled: !!event,
    refetchInterval: POLL_MS,
  });
  // This buyer's own held seats need their access pass, so they come from the cart.
  const cartQuery = useQuery({
    queryKey: ['cart', event?.id, token],
    queryFn: () => api.cart(event!.id, token!),
    enabled: !!event && !!token,
    refetchInterval: POLL_MS,
    retry: false,
  });
  const cart = cartQuery.data;
  const availData = avail.data;
  const stale = avail.isError;
  const loadingDone = !!event && !!catalog && !!availData && (!token || !!cart);

  const maxSeats = event?.rules.maxSeats ?? 0;
  // Seats already bought (or being paid for) for this event count against the limit.
  const allowance = Math.max(0, Math.min(maxSeats, cart?.remaining ?? maxSeats));

  const [picked, setPicked] = useState<string[]>([]);
  const [phase, setPhase] = useState<'pick' | 'pay'>('pick');
  const [expired, setExpired] = useState(false);
  const [notice, setNoticeState] = useState<Notice>(null);
  const [flag, setFlag] = useState<Signal | null>(null);
  const [card, setCard] = useState<PaymentMethod>('pm_card_visa');
  const [holding, setHolding] = useState<Progress>(null);
  const [holdDone, setHoldDone] = useState<string | null>(null);
  const [paying, setPaying] = useState<Progress>(null);
  const [payDone, setPayDone] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('arena');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [found, setFound] = useState<number[] | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [near, setNear] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetH, setSheetH] = useState(220);
  const [lost3d, setLost3d] = useState(false);
  const idempotencyKey = useRef<string | null>(null);
  const inFlight = useRef(false);
  const decided = useRef(false);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const viewRef = useRef<HTMLHeadingElement>(null);
  const panelBox = useRef<HTMLDivElement>(null);
  const sheet = useSheet();
  const narrowPanel = useNarrowPanel();
  const phone = usePhone();

  const setNotice = useCallback((n: Notice, f: Signal | null = null) => {
    setNoticeState(n);
    setFlag(f);
  }, []);
  useEffect(() => {
    const el = noticeRef.current;
    if (!notice || !el) return;
    el.focus({ preventScroll: true });
    // Bring it into the panel's own view without moving the page.
    const box = el.closest<HTMLElement>('.sx-panel');
    if (!box) return;
    const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (a.bottom > b.bottom - 8) box.scrollTop += a.bottom - b.bottom + 16;
    else if (a.top < b.top + 8) box.scrollTop -= b.top - a.top + 16;
  }, [notice]);

  // No pass from the line: back to the start. (Not when the pass just ran out: that has its own page.)
  useEffect(() => {
    if (event && !token && !expired) navigate('/', { replace: true });
  }, [event, token, expired, navigate]);

  const endShopping = useCallback(() => {
    if (inFlight.current) return;
    if (event) clearAccess(event.id);
    setExpired(true);
  }, [event]);
  // The shopping window ended while on this page.
  useEffect(() => {
    if (cartQuery.error instanceof ApiError && cartQuery.error.status === 401) endShopping();
  }, [cartQuery.error, endShopping]);
  useEffect(() => {
    if (passEnds === null || expired) return;
    const t = setTimeout(endShopping, Math.max(0, passEnds - Date.now()));
    return () => clearTimeout(t);
  }, [passEnds, expired, endShopping]);

  // Coming back to seats that are already held: straight to paying.
  useEffect(() => {
    if (!cart || decided.current) return;
    decided.current = true;
    if (cart.seatIds.length > 0) setPhase('pay');
  }, [cart]);

  const layout = useMemo(() => new Map((event?.layout ?? []).map((s) => [s.id, s])), [event]);
  const seats = useMemo(() => catalog?.seats ?? [], [catalog]);
  const catIndex = useMemo(() => new Map(seats.map((s, i) => [s.id, i])), [seats]);
  const byId = useMemo(() => new Map(seats.map((s) => [s.id, s])), [seats]);
  const house = useMemo(() => (seats.length ? buildHouse(seats) : null), [seats]);
  const mine = useMemo(() => new Set(cart?.seatIds ?? []), [cart?.seatIds]);
  const pickedSet = useMemo(() => new Set(picked), [picked]);
  const nameOf = useCallback((s: CatalogSeat) => seatName(sectionTitle(layout.get(s.section), s.section), s), [layout]);

  const stateOf = useCallback(
    (id: string): SeatState => seatState(availData?.states[catIndex.get(id) ?? -1], pickedSet.has(id), mine.has(id)),
    [availData?.states, catIndex, pickedSet, mine],
  );
  const states = useMemo(() => (house ? house.ids.map(stateOf) : []), [house, stateOf]);

  // The arena loses its graphics context: carry on with Plan and List.
  const hadWorld = useRef(false);
  useEffect(() => {
    if (world) hadWorld.current = true;
    else if (hadWorld.current) setLost3d(true);
  }, [world]);
  const can3d = !!house && webgl() && !lost3d;
  const shownTab: Tab = !house && tab !== 'list' ? 'list' : !can3d && tab === 'arena' ? 'plan' : tab;

  // A picked seat someone else took first leaves the list, and the panel says so.
  useEffect(() => {
    if (!availData || phase !== 'pick' || holding) return;
    const gone = picked.filter((id) => {
      const st = seatState(availData.states[catIndex.get(id) ?? -1], false, mine.has(id));
      return st === 'sold' || st === 'theirs';
    });
    if (!gone.length) return;
    const left = picked.length - gone.length;
    setPicked((cur) => cur.filter((id) => !gone.includes(id)));
    setNotice({ tone: 'error', text: takenText(nameOf(byId.get(gone[0]!)!), left) });
  }, [availData, phase, holding, picked, catIndex, mine, byId, nameOf, setNotice]);

  // The hold ran out while paying: back to choosing.
  useEffect(() => {
    if (phase === 'pay' && cart && cart.seatIds.length === 0 && !inFlight.current && !paying && !payDone && !holding && !holdDone) {
      setPhase('pick');
      setNotice({ tone: 'error', text: SEATS_LOST });
    }
  }, [phase, cart, paying, payDone, holding, holdDone, setNotice]);

  const toggle = useCallback(
    (id: string) => {
      if (phase !== 'pick' || holding || holdDone) return;
      const st = stateOf(id);
      if (st === 'sold' || st === 'theirs') return;
      if (pickedSet.has(id)) {
        setPicked((cur) => cur.filter((x) => x !== id));
        setNotice(null);
        return;
      }
      if (picked.length >= allowance) {
        setNotice({ tone: 'info', text: limitText(allowance, maxSeats) });
        return;
      }
      setNotice(null);
      setPicked((cur) => [...cur, id]);
    },
    [phase, holding, holdDone, stateOf, pickedSet, picked.length, allowance, maxSeats, setNotice],
  );
  const toggleAt = useCallback((i: number) => house && toggle(house.ids[i]!), [house, toggle]);

  /** Add a group of seats found for the visitor, all or none. */
  const addGroup = (ids: string[], section?: string) => {
    if (!ids.length) return setNotice({ tone: 'info', text: 'No open seats match that. Try a different section or fewer seats.' });
    const fresh = ids.filter((id) => !pickedSet.has(id));
    if (picked.length + fresh.length > allowance) return setNotice({ tone: 'info', text: limitText(allowance, maxSeats) });
    setNotice(null);
    setPicked((cur) => [...cur, ...fresh]);
    say(`${fresh.length} ${fresh.length === 1 ? 'seat' : 'seats'} picked.`);
    if (world && section && shownTab === 'arena') void world.toSection(section).then(() => world.free(true));
  };
  const find = (what: 'together' | 'cheapest' | 'floor') => {
    if (!event || !catalog) return;
    if (allowance === 0) return setNotice({ tone: 'info', text: limitText(0, maxSeats) });
    const n = Math.min(2, allowance), free = (s: CatalogSeat) => stateOf(s.id) === 'available';
    let ids: string[] | null;
    if (what === 'together') ids = bestAvailable(event.layout, catalog.seats, free, n);
    else if (what === 'floor') {
      const floor = event.layout.filter((l) => l.tier === 'floor'), ids0 = new Set(floor.map((l) => l.id));
      ids = bestAvailable(floor, catalog.seats.filter((s) => ids0.has(s.section)), free, n);
    } else {
      // Cheapest first: rank the sections by their real price instead of by tier.
      const prices = [...new Set(event.layout.map((l) => l.priceCents))].sort((a, b) => a - b);
      const tiers = ['floor', 'lower', 'upper'] as const;
      const byPrice = event.layout.map((l) => ({ ...l, tier: tiers[Math.min(2, prices.indexOf(l.priceCents))]! }));
      ids = bestAvailable(byPrice, catalog.seats, free, n);
    }
    addGroup(ids ?? [], ids?.[0] ? sectionOfSeat(ids[0]) : undefined);
  };
  const sectionOfSeat = (id: string) => (house ? house.seats[house.at.get(id)!]!.section : undefined);

  async function hold() {
    if (!event || !token || inFlight.current || !picked.length) return;
    inFlight.current = true;
    const ids = picked;
    setNotice(null);
    setHolding({ step: 0, of: 2, label: 'Holding your seats' });
    try {
      const res = await api.hold(event.id, token, ids);
      setHolding({ step: 1, of: 2, label: 'Holding your seats' });
      queryClient.setQueryData(['cart', event.id, token], (c: typeof cart) => ({ seatIds: res.seatIds, expiresAt: res.expiresAt, remaining: c?.remaining ?? allowance }));
      await cartQuery.refetch();
      setHolding(null);
      setHoldDone('Held for you');
      say('Your seats are held. Pay for your seats.');
      await wait(450);
      setHoldDone(null);
      setPicked([]);
      idempotencyKey.current = null;
      setPhase('pay');
      setTab('arena');
      setSheetOpen(false);
      focusNextFrame(headingRef);
    } catch (err) {
      setHolding(null);
      if (err instanceof ApiError && err.status === 401) {
        inFlight.current = false;
        return endShopping();
      }
      if (err instanceof ApiError && err.code === 'limit_reached') {
        setNotice({ tone: 'error', text: err.message });
      } else if (err instanceof ApiError && err.status === 409) {
        const lost = String(err.body.seatId ?? '');
        const s = byId.get(lost);
        setPicked((cur) => cur.filter((id) => id !== lost));
        setNotice({ tone: 'error', text: s ? takenText(nameOf(s), ids.length - 1) : err.message });
      } else if (err instanceof ApiError && err.code === 'network_error') {
        setNotice({ tone: 'error', text: 'We lost the connection. Press the button again to hold your seats.' });
      } else {
        setNotice({ tone: 'error', text: 'We couldn’t hold those seats. Press the button again.' });
      }
      void avail.refetch();
      void cartQuery.refetch();
    } finally {
      inFlight.current = false;
    }
  }

  async function pay() {
    if (!event || !token || inFlight.current || !cart?.seatIds.length) return;
    inFlight.current = true;
    // One key per payment attempt. A retry of the same attempt (double press, lost connection)
    // reuses it, so the server replays the first answer instead of charging again.
    idempotencyKey.current ??= crypto.randomUUID();
    setNotice(null);
    setPaying({ step: 0, of: 3, label: 'Paying…' });
    const slow = setTimeout(() => setPaying((p) => (p && p.step === 0 ? { ...p, label: 'Still with the bank…' } : p)), 3000);
    try {
      const order = await api.checkout(event.id, token, idempotencyKey.current, [...cart.seatIds], card);
      clearTimeout(slow);
      saveOrderToken(order.orderId, order.orderToken);
      setPaying({ step: 1, of: 3, label: 'Paid. Getting your tickets…' });
      // The tickets get a second; after that the order page has its own state for them.
      const ready = await ticketsWithin(order.orderId, order.orderToken, order.seatIds.length, 1000);
      if (ready) {
        setPaying(null);
        setPayDone('Paid');
        await wait(420);
      }
      queryClient.removeQueries({ queryKey: ['availability'] });
      queryClient.removeQueries({ queryKey: ['cart'] });
      navigate(`/orders/${order.orderId}`);
    } catch (err) {
      clearTimeout(slow);
      setPaying(null);
      const out = payOutcome(err);
      if (!out.keepKey) idempotencyKey.current = null;
      if (out.expired) {
        inFlight.current = false;
        return endShopping();
      }
      if (out.lost) {
        setPhase('pick');
        setPicked([]);
        await Promise.all([avail.refetch(), cartQuery.refetch()]);
      }
      setNotice({ tone: 'error', text: out.text }, out.flag ?? null);
    } finally {
      inFlight.current = false;
    }
  }

  async function giveBack() {
    if (!event || !token || inFlight.current) return;
    inFlight.current = true;
    try {
      await api.hold(event.id, token, []);
      queryClient.setQueryData(['cart', event.id, token], (c: typeof cart) => ({ seatIds: [], expiresAt: null, remaining: c?.remaining ?? allowance }));
      idempotencyKey.current = null;
      setPhase('pick');
      setNotice(null);
      say('Your seats are back on sale. Choose again whenever you like.');
      focusNextFrame(headingRef);
      void avail.refetch();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        inFlight.current = false;
        return endShopping();
      }
      setNotice({ tone: 'error', text: 'We couldn’t give the seats back just now. Try again.' });
    } finally {
      inFlight.current = false;
    }
  }

  async function leave() {
    if (event && token) await api.leave(event.id, token).catch(() => undefined);
    if (event) clearAccess(event.id);
    navigate('/', { replace: true });
  }

  async function backInLine() {
    if (!event) return;
    try {
      const res = await withUser((userToken) => api.joinQueue(event.id, userToken));
      saveSession({ eventId: event.id, queueToken: res.queueToken });
      navigate('/queue');
    } catch {
      navigate('/');
    }
  }

  async function ticketsWithin(orderId: string, orderToken: string, count: number, ms: number) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const o = await api.order(orderId, orderToken).catch(() => null);
      if (o && !o.ticketsPending && o.tickets.length >= count) return true;
      await wait(Math.min(250, Math.max(0, end - Date.now())));
    }
    return false;
  }

  // ---- what the arena and the panel show -------------------------------------------------------------------
  const heldIds = cart?.seatIds;
  const cartIds = useMemo(() => (phase === 'pay' ? (heldIds ?? []) : picked), [phase, heldIds, picked]);
  const cartSeats: CartSeat[] = useMemo(
    () =>
      cartIds
        .map((id) => byId.get(id))
        .filter((s): s is CatalogSeat => !!s)
        .map((s) => {
          const title = sectionTitle(layout.get(s.section), s.section);
          return { id: s.id, section: title, plate: title.replace(/^Section /, ''), row: s.row, number: s.number, priceCents: s.priceCents };
        }),
    [cartIds, byId, layout],
  );
  const totalCents = cartSeats.reduce((t, s) => t + s.priceCents, 0);
  const faceCents = cartIds.reduce((t, id) => t + (layout.get(byId.get(id)?.section ?? '')?.priceCents ?? 0), 0);

  const openSet = useMemo(() => {
    if (!onlyOpen) return null;
    const s = new Set<number>();
    states.forEach((st, i) => {
      if (st === 'available' || st === 'selected' || st === 'held') s.add(i);
    });
    return s;
  }, [onlyOpen, states]);
  const lit = useMemo(() => (found ? new Set(found) : openSet), [found, openSet]);

  const dollars = useCallback((s: Seat) => (byId.get(house?.ids[s.index] ?? '')?.priceCents ?? 0) / 100, [byId, house]);
  const nameAt = useCallback((i: number) => {
    const s = byId.get(house?.ids[i] ?? '');
    return s ? nameOf(s) : '';
  }, [byId, house, nameOf]);
  const priceAt = useCallback((i: number) => usdShort(byId.get(house?.ids[i] ?? '')?.priceCents ?? 0), [byId, house]);
  const isOpen = useCallback((i: number) => states[i] === 'available', [states]);

  const listSections: ListSection[] = useMemo(() => {
    if (!event) return [];
    return event.layout.map((l) => {
      const rows = new Map<string, CatalogSeat[]>();
      for (const s of seats) if (s.section === l.id) (rows.get(s.row) ?? rows.set(s.row, []).get(s.row)!).push(s);
      return { id: l.id, name: l.name, rows: [...rows].map(([row, list]) => ({ row, seats: [...list].sort((a, b) => a.number - b.number) })) };
    });
  }, [event, seats]);

  // Search: light every match as you type; arrows and hover narrow it to one.
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!house || !query.trim()) return setFound(null);
    const hits = findSeats(parseSeatQuery(query), house.seats, isOpen, dollars);
    setFound(hits.flatMap((m) => m.seats));
  }, [query, house, isOpen, dollars]);
  // Read the field natively, a moment after React has handled it, so the kit's own state is never disturbed.
  const findBox = useRef<HTMLDivElement>(null);
  const hasHouse = !!house;
  useEffect(() => {
    const el = findBox.current;
    if (!el) return;
    let t = 0;
    const read = (e: Event) => {
      const v = (e.target as HTMLInputElement).value;
      clearTimeout(t);
      t = window.setTimeout(() => setQuery(v));
    };
    el.addEventListener('input', read);
    return () => {
      clearTimeout(t);
      el.removeEventListener('input', read);
    };
  }, [hasHouse, phase, viewing, loadingDone]);
  const preview = (m: Match | null) => {
    if (m) setFound(m.seats);
    else setQuery('');
  };
  const pickMatch = (m: Match) => {
    if (!house) return;
    addGroup(
      m.seats.map((i) => house.ids[i]!),
      m.section,
    );
  };

  const panelW = narrowPanel ? 360 : 396;
  useEffect(() => {
    const el = panelBox.current?.querySelector<HTMLElement>('.sx-panel');
    if (!el || !sheet) return;
    const ro = new ResizeObserver(() => setSheetH(Math.round(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [sheet, catalog, phase]);
  const viewingNow = viewing !== null && !!world;
  const room: Room = viewingNow ? {} : sheet ? { top: 112, bottom: sheetOpen ? 0 : sheetH } : { right: panelW, bottom: phase === 'pick' ? 84 : 0 };
  const mode = viewingNow ? 'view' : phase;
  const payingSeat = useMemo(() => {
    if (!house || phase !== 'pay' || !cart?.seatIds.length) return null;
    const idx = cart.seatIds.map((id) => house.at.get(id)!).sort((a, b) => a - b);
    return idx[idx.length >> 1] ?? null;
  }, [house, phase, cart?.seatIds]);

  const view = (id: string) => {
    const i = house?.at.get(id);
    if (i === undefined || !world) return;
    setNear(null);
    setTab('arena');
    setViewing(i);
    focusNextFrame(viewRef);
  };
  const endView = () => {
    setViewing(null);
    focusNextFrame(headingRef);
  };

  if (expired) {
    return (
      <StatePage
        flag="Y"
        heading="Your time to shop ran out"
        action={
          <FlagButton onClick={() => void backInLine()}>Get back in line</FlagButton>
        }
      >
        <p>The seats you hadn’t paid for went back on sale.</p>
      </StatePage>
    );
  }

  const loading = !loadingDone;
  const pageFlag: Signal = stale ? 'F' : (flag ?? (phase === 'pay' ? 'X' : 'H'));
  const title = phase === 'pay' ? 'Pay for your seats' : 'Choose your seats';

  if (loading || !event) {
    return (
      <section className="sx" aria-busy="true">
        <Fly s="H" title="Choose your seats" />
        {/* Seen as well as heard: the arena stays empty until the seats arrive, so it says why. */}
        <p className="sx-wait" role="status">
          Loading the seats…
        </p>
        <aside className="sx-panel solid sx-bones" aria-hidden>
          <div className="sk-bone sx-bone-clock" />
          <div className="sk-bone sx-bone-h" />
          <div className="sk-bone sx-bone-row" />
          <div className="sk-bone sx-bone-row" />
        </aside>
      </section>
    );
  }

  const nearSeat = near !== null && house ? byId.get(house.ids[near]!) : undefined;
  const viewSeat = viewing !== null && house ? byId.get(house.ids[viewing]!) : undefined;

  return (
    <section className="sx" data-phase={phase} data-view={viewingNow ? 'seat' : shownTab} ref={panelBox} style={{ ['--sheet' as string]: `${sheetH}px` }}>
      <Fly s={pageFlag} title={title} />

      {house && (
        <Arena
          seats={house.seats}
          states={states}
          price={dollars}
          priceText={priceAt}
          name={nameAt}
          mode={mode}
          focusSeat={viewingNow ? viewing : payingSeat}
          room={room}
          tab={shownTab}
          only={lit}
          phone={phone}
          onToggle={toggleAt}
          onNear={setNear}
          onEscape={endView}
        />
      )}

      {phase === 'pick' && !viewingNow && (
        <>
          {shownTab === 'list' && <SeatList sections={listSections} stateOf={stateOf} onToggle={toggle} onlyOpen={onlyOpen} />}
          {!sheet && <Key />}
          {stale && (
            <p className="sx-stale solid" role="status">
              We can’t see the latest seats. Trying again.
            </p>
          )}
          <div className="sx-dock">
            <div className="sx-tabs solid">
              <GlideTabs label="How to see the seats" value={shownTab} onChange={setTab} items={can3d ? TABS : TABS.filter((t) => t.value !== 'arena' && (house || t.value === 'list'))} />
            </div>
            {!sheet && (
              <div className="sx-only solid">
                <SquashSwitch label="Only open seats" checked={onlyOpen} onChange={setOnlyOpen} />
              </div>
            )}
            {house && (
              <div className="sx-find solid" ref={findBox}>
                <SeatSearch seats={house.seats} open={isOpen} price={dollars} onPreview={preview} onPick={pickMatch} />
              </div>
            )}
          </div>
          {sheet && nearSeat && !sheetOpen && (
            <div className="sx-strip solid">
              <p>
                {nameOf(nearSeat)}
                <small>{usdShort(nearSeat.priceCents)}, fees included</small>
              </p>
              {world && (
                <button type="button" className="sx-strip-view" onClick={() => view(nearSeat.id)}>
                  View
                </button>
              )}
              <button type="button" className="sx-strip-add" onClick={() => toggle(nearSeat.id)} aria-pressed={pickedSet.has(nearSeat.id)}>
                {pickedSet.has(nearSeat.id) ? 'Remove' : 'Add'}
              </button>
            </div>
          )}
        </>
      )}

      {viewingNow && viewSeat && (
        <section className="sx-viewcard solid" aria-labelledby="sx-view-h">
          <div>
            <h2 id="sx-view-h" ref={viewRef} tabIndex={-1}>
              The view from Seat {viewSeat.number}
            </h2>
            <p>
              {sectionTitle(layout.get(viewSeat.section), viewSeat.section)}, Row {viewSeat.row}. {usdShort(viewSeat.priceCents)}, fees included. Drag to look around.
            </p>
          </div>
          <div className="sx-viewacts">
            <FlagButton
              onClick={() => {
                if (!pickedSet.has(viewSeat.id)) toggle(viewSeat.id);
                endView();
              }}
            >
              Take this seat
            </FlagButton>
            <button type="button" className="btn2 sx-back" onClick={endView}>
              Back to the arena
            </button>
          </div>
        </section>
      )}

      {!viewingNow && (
        <Panel
          phase={phase}
          seats={cartSeats}
          faceCents={faceCents}
          totalCents={totalCents}
          clock={
            phase === 'pay'
              ? { endsAt: cart?.expiresAt ?? null, totalMs: event.rules.holdSeconds * 1000, label: 'held for you' }
              : { endsAt: passEnds, totalMs: event.rules.passSeconds * 1000, label: 'left to shop' }
          }
          maxSeats={maxSeats}
          notice={notice}
          noticeRef={noticeRef}
          headingRef={headingRef}
          stale={stale}
          onFind={find}
          onRemove={(id) => toggle(id)}
          onView={can3d && world ? view : null}
          onHold={() => void hold()}
          holding={holding}
          holdDone={holdDone}
          card={card}
          onCard={(c) => {
            setCard(c);
            idempotencyKey.current = null; // another card is another attempt
            if (flag === 'N') setNotice(null);
          }}
          onPay={() => void pay()}
          paying={paying}
          payDone={payDone}
          onGiveBack={() => void giveBack()}
          onLeave={() => void leave()}
          sheet={sheet}
          open={sheetOpen}
          onOpen={setSheetOpen}
          onlyOpen={onlyOpen}
          onOnlyOpen={setOnlyOpen}
        />
      )}
    </section>
  );
}

function takenText(name: string, left: number) {
  const rest = left === 0 ? '' : left === 1 ? ' Your other seat is still picked.' : ` Your other ${left} seats are still picked.`;
  return `Someone else got ${name} first.${rest}`;
}
