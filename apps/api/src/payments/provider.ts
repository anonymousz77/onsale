import Stripe from 'stripe';

export interface ChargeRequest {
  /** Our order id. Also used as the provider idempotency key, so a retried charge can never double-bill. */
  orderId: string;
  amountCents: number;
  currency: string;
  /** Opaque payment method reference from the client (a Stripe test PaymentMethod id, or a mock token). */
  paymentMethod: string;
}

export type ChargeResult =
  | { status: 'succeeded'; reference: string }
  | { status: 'declined'; reason: string };

export interface PaymentProvider {
  readonly name: string;
  charge(req: ChargeRequest): Promise<ChargeResult>;
  /** Used by the reconciler to settle orders whose outcome is unknown (e.g. process crashed mid-charge). */
  lookup(orderId: string): Promise<ChargeResult | null>;
  /**
   * Make sure an order's payment can never succeed. Resolves 'canceled' when a payment
   * existed and is now canceled, 'not_found' when none was ever created. Throws when
   * the payment can't be canceled (for example it already succeeded), so the caller
   * keeps the order pending and looks again.
   */
  cancel(orderId: string): Promise<'canceled' | 'not_found'>;
}

/**
 * Deterministic provider for local dev, tests and the public demo.
 * Mirrors Stripe's test PaymentMethod ids so the frontend works with either provider:
 *   pm_card_visa                  → succeeds
 *   pm_card_chargeDeclined        → declined
 *   pm_card_visa_slow             → succeeds after a delay (exercise timeouts/UX)
 * No card numbers are ever collected.
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';
  private readonly results = new Map<string, ChargeResult>();

  constructor(private readonly latencyMs = 150) {}

  async charge(req: ChargeRequest): Promise<ChargeResult> {
    const prior = this.results.get(req.orderId);
    if (prior) return prior; // idempotent, like a real provider keyed on orderId
    await sleep(req.paymentMethod === 'pm_card_visa_slow' ? 2500 : this.latencyMs);
    const result: ChargeResult =
      req.paymentMethod === 'pm_card_chargeDeclined'
        ? { status: 'declined', reason: 'Your card was declined.' }
        : { status: 'succeeded', reference: `mock_pi_${req.orderId.slice(0, 8)}` };
    this.results.set(req.orderId, result);
    return result;
  }

  async lookup(orderId: string): Promise<ChargeResult | null> {
    return this.results.get(orderId) ?? null;
  }

  async cancel(orderId: string): Promise<'canceled' | 'not_found'> {
    const prior = this.results.get(orderId);
    if (prior?.status === 'succeeded') throw new Error(`payment for order ${orderId} already succeeded`);
    // Remember the cancellation so a late charge for this order can't succeed afterwards.
    this.results.set(orderId, { status: 'declined', reason: 'Payment canceled' });
    return prior ? 'canceled' : 'not_found';
  }
}

/** Stripe PaymentIntents, test mode only (config refuses live keys). */
export class StripePaymentProvider implements PaymentProvider {
  readonly name = 'stripe';
  private readonly stripe: Stripe;

  /** @param client an already configured client (tests pass a stub); built from `secretKey` otherwise. */
  constructor(
    secretKey: string,
    client?: Stripe,
    { timeoutMs = 10_000, maxNetworkRetries = 2 }: { timeoutMs?: number; maxNetworkRetries?: number } = {},
  ) {
    // Retries are safe: every create carries an idempotency key, and reads are idempotent.
    this.stripe = client ?? new Stripe(secretKey, { timeout: timeoutMs, maxNetworkRetries });
  }

  async charge(req: ChargeRequest): Promise<ChargeResult> {
    try {
      const pi = await this.stripe.paymentIntents.create(
        {
          amount: req.amountCents,
          currency: req.currency,
          payment_method: req.paymentMethod.replace(/_slow$/, ''),
          confirm: true,
          automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
          metadata: { orderId: req.orderId },
        },
        { idempotencyKey: `order-${req.orderId}` },
      );
      if (pi.status === 'succeeded') return { status: 'succeeded', reference: pi.id };
      // The bank hasn't decided yet: the outcome is unknown, not a decline. Throwing keeps
      // the order pending for the reconciler, so a late success is never thrown away.
      if (pi.status === 'processing' || pi.status === 'requires_capture') {
        throw new Error(`Payment ${pi.id} is ${pi.status}; outcome not known yet`);
      }
      // Anything else (e.g. requires_action: this flow can't run 3-D Secure) can't complete
      // here. Cancel it so it can never succeed later, then report a decline.
      if (pi.status !== 'canceled') await this.stripe.paymentIntents.cancel(pi.id);
      return { status: 'declined', reason: `Payment ${pi.status.replace(/_/g, ' ')}` };
    } catch (err) {
      if (err instanceof Stripe.errors.StripeCardError) {
        return { status: 'declined', reason: err.message };
      }
      throw err; // network / 5xx: surface as unknown, reconciler will settle it
    }
  }

  async lookup(orderId: string): Promise<ChargeResult | null> {
    const pi = await this.find(orderId);
    if (!pi) return null;
    if (pi.status === 'succeeded') return { status: 'succeeded', reference: pi.id };
    if (pi.status === 'canceled' || pi.status === 'requires_payment_method') {
      return { status: 'declined', reason: pi.last_payment_error?.message ?? pi.status };
    }
    return null;
  }

  async cancel(orderId: string): Promise<'canceled' | 'not_found'> {
    const pi = await this.find(orderId);
    if (!pi) return 'not_found';
    if (pi.status === 'canceled') return 'canceled';
    // Stripe refuses to cancel a succeeded payment; that error propagates to the caller.
    await this.stripe.paymentIntents.cancel(pi.id);
    return 'canceled';
  }

  private async find(orderId: string): Promise<Stripe.PaymentIntent | undefined> {
    const res = await this.stripe.paymentIntents.search({ query: `metadata['orderId']:'${orderId}'` });
    return res.data[0];
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
