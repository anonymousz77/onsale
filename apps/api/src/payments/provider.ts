import Stripe from 'stripe';

/** A payment as recorded in the `payments` table: the provider is told only this. */
export interface PaymentRecord {
  orderId: string;
  /** Null only between our insert and the provider's create returning. */
  providerRef: string | null;
  /** Opaque payment method reference from the client (a Stripe test PaymentMethod id, or a mock token). */
  method: string;
  status: 'created' | 'confirming' | 'succeeded' | 'failed' | 'canceled';
  amountCents: number;
  currency: string;
}

export type ChargeResult = { status: 'succeeded'; reference: string } | { status: 'declined'; reason: string };

/** What the provider says about a payment now. `unconfirmed`: created, never confirmed. Null: still deciding. */
export type RetrieveResult = ChargeResult | { status: 'unconfirmed' } | null;

/**
 * Two-step charging (docs/design/payments.md, section 4): create without confirming,
 * save the reference, then confirm. Every method is safe to repeat.
 */
export interface PaymentProvider {
  readonly name: string;
  /** Create the payment without charging. Keyed on the order id, so a replay returns the same payment. */
  create(p: PaymentRecord): Promise<{ reference: string }>;
  /** Charge. Throws when the outcome is unknown (network error, still processing): the order stays pending. */
  confirm(p: PaymentRecord & { providerRef: string }): Promise<ChargeResult>;
  /** Look the payment up by its reference. Strongly consistent. */
  retrieve(p: PaymentRecord & { providerRef: string }): Promise<RetrieveResult>;
  /**
   * Make sure the payment can never succeed. Resolves 'canceled', or 'not_found' when
   * there is no reference. Throws when it can't be canceled (for example it already
   * succeeded), so the caller keeps the order pending and looks again.
   */
  cancel(p: PaymentRecord): Promise<'canceled' | 'not_found'>;
  /**
   * For orders from before payments were recorded, which have no reference: find the
   * charge the old one-step checkout made for this order, if any. Search is eventually
   * consistent, which is fine for orders minutes old. Providers with nothing to find omit it.
   */
  findLegacy?(orderId: string): Promise<RetrieveResult | 'not_found'>;
}

/**
 * Deterministic provider for local dev, tests and the public demo. Stateless: every
 * answer comes from the payment record alone, so any server instance gives the same one.
 * Mirrors Stripe's test PaymentMethod ids so the frontend works with either provider:
 *   pm_card_visa                  → succeeds
 *   pm_card_chargeDeclined        → declined
 *   pm_card_visa_slow             → succeeds after a delay (exercise timeouts/UX)
 * No card numbers are ever collected.
 *
 * One difference from Stripe: after a crash between the `confirming` update and confirm,
 * it assumes confirm ran. Crash-window tests use a stubbed Stripe client instead.
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';

  constructor(private readonly latencyMs = 150) {}

  async create(p: PaymentRecord): Promise<{ reference: string }> {
    return { reference: `mock_pi_${p.orderId}` };
  }

  async confirm(p: PaymentRecord & { providerRef: string }): Promise<ChargeResult> {
    if (p.status !== 'confirming') throw new Error(`payment for order ${p.orderId} is ${p.status}, not confirming`);
    await sleep(p.method === 'pm_card_visa_slow' ? 2500 : this.latencyMs);
    return MockPaymentProvider.outcome(p);
  }

  async retrieve(p: PaymentRecord & { providerRef: string }): Promise<RetrieveResult> {
    switch (p.status) {
      case 'created':
        return { status: 'unconfirmed' };
      case 'confirming':
        return MockPaymentProvider.outcome(p);
      case 'succeeded':
        return { status: 'succeeded', reference: p.providerRef };
      case 'failed':
        return { status: 'declined', reason: 'Your card was declined.' };
      case 'canceled':
        return { status: 'declined', reason: 'Payment canceled' };
    }
  }

  async cancel(p: PaymentRecord): Promise<'canceled' | 'not_found'> {
    if (p.status === 'succeeded') throw new Error(`payment for order ${p.orderId} already succeeded`);
    return p.providerRef ? 'canceled' : 'not_found';
  }

  private static outcome(p: PaymentRecord & { providerRef: string }): ChargeResult {
    return p.method === 'pm_card_chargeDeclined'
      ? { status: 'declined', reason: 'Your card was declined.' }
      : { status: 'succeeded', reference: p.providerRef };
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
    // Retries are safe: every create carries an idempotency key, and the rest act on one intent by id.
    this.stripe = client ?? new Stripe(secretKey, { timeout: timeoutMs, maxNetworkRetries });
  }

  async create(p: PaymentRecord): Promise<{ reference: string }> {
    // The same key and the same parameters on a replay return the saved PaymentIntent.
    const pi = await this.stripe.paymentIntents.create(
      {
        amount: p.amountCents,
        currency: p.currency,
        payment_method: p.method.replace(/_slow$/, ''),
        confirm: false,
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        metadata: { orderId: p.orderId },
      },
      { idempotencyKey: `order-${p.orderId}` },
    );
    return { reference: pi.id };
  }

  async confirm(p: PaymentRecord & { providerRef: string }): Promise<ChargeResult> {
    try {
      const pi = await this.stripe.paymentIntents.confirm(p.providerRef);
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
      if (err instanceof Stripe.errors.StripeCardError) return { status: 'declined', reason: err.message };
      throw err; // network / 5xx: unknown, the reconciler settles it
    }
  }

  async retrieve(p: PaymentRecord & { providerRef: string }): Promise<RetrieveResult> {
    return StripePaymentProvider.result(await this.stripe.paymentIntents.retrieve(p.providerRef));
  }

  async findLegacy(orderId: string): Promise<RetrieveResult | 'not_found'> {
    const { data } = await this.stripe.paymentIntents.search({ query: `metadata['orderId']:'${orderId}'` });
    if (data.length === 0) return 'not_found';
    return StripePaymentProvider.result(data.find((pi) => pi.status === 'succeeded') ?? data[0]!);
  }

  private static result(pi: Stripe.PaymentIntent): RetrieveResult {
    if (pi.status === 'succeeded') return { status: 'succeeded', reference: pi.id };
    if (pi.status === 'canceled' || pi.status === 'requires_payment_method') {
      return { status: 'declined', reason: pi.last_payment_error?.message ?? pi.status.replace(/_/g, ' ') };
    }
    if (pi.status === 'requires_confirmation') return { status: 'unconfirmed' };
    return null;
  }

  async cancel(p: PaymentRecord): Promise<'canceled' | 'not_found'> {
    if (!p.providerRef) return 'not_found';
    const pi = await this.stripe.paymentIntents.retrieve(p.providerRef);
    if (pi.status === 'canceled') return 'canceled';
    // Stripe refuses to cancel a succeeded payment; that error propagates to the caller.
    await this.stripe.paymentIntents.cancel(pi.id);
    return 'canceled';
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
