// Reader contributions through international (Stripe), Nepali (eSewa, Khalti) and
// Indian UPI (Razorpay: PhonePe, Google Pay, BHIM and other UPI apps) gateways.
// Every provider is off until its secrets are configured on the server. Amounts and
// completion are decided here, from the stored record and the provider's own
// confirmation — never from values the browser sends back.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DB } from './db';
import { Failure } from './archive';
import type { User } from '../types';

export type Provider = 'stripe' | 'esewa' | 'khalti' | 'razorpay';
export interface ProviderInfo {
  id: Provider;
  name: string;
  currency: string;
  minimum: number;
  region: 'international' | 'nepal' | 'india';
}

let fetcher: typeof fetch = (...a) => fetch(...a);
/** Tests replace the outbound HTTP client; production uses global fetch. */
export function setPaymentFetch(f: typeof fetch) {
  fetcher = f;
}

const env = (k: string) => process.env[k]?.trim() || '';
const live = (k: string) => env(k) === 'live';
const MAX_MAJOR = 1_000_000;

export function providers(): ProviderInfo[] {
  const list: ProviderInfo[] = [];
  if (env('STRIPE_SECRET_KEY') && env('STRIPE_WEBHOOK_SECRET'))
    list.push({
      id: 'stripe',
      name: 'Card, Apple Pay, Google Pay (Stripe)',
      currency: (env('STRIPE_CURRENCY') || 'usd').toLowerCase(),
      minimum: 1,
      region: 'international',
    });
  if (env('ESEWA_PRODUCT_CODE') && env('ESEWA_SECRET_KEY'))
    list.push({
      id: 'esewa',
      name: 'eSewa',
      currency: 'npr',
      minimum: 10,
      region: 'nepal',
    });
  if (env('KHALTI_SECRET_KEY'))
    list.push({
      id: 'khalti',
      name: 'Khalti',
      currency: 'npr',
      minimum: 10,
      region: 'nepal',
    });
  if (env('RAZORPAY_KEY_ID') && env('RAZORPAY_KEY_SECRET'))
    list.push({
      id: 'razorpay',
      name: 'UPI: PhonePe, Google Pay, BHIM (Razorpay)',
      currency: 'inr',
      minimum: 10,
      region: 'india',
    });
  return list;
}

const esewaBase = () =>
  live('ESEWA_ENV')
    ? {
        form: 'https://epay.esewa.com.np/api/epay/main/v2/form',
        status: 'https://esewa.com.np/api/epay/transaction/status/',
      }
    : {
        form: 'https://rc-epay.esewa.com.np/api/epay/main/v2/form',
        status: 'https://rc.esewa.com.np/api/epay/transaction/status/',
      };
const khaltiBase = () =>
  live('KHALTI_ENV')
    ? 'https://khalti.com/api/v2/epayment/'
    : 'https://dev.khalti.com/api/v2/epayment/';

// Razorpay uses one API host; test or live mode comes from the key pair itself.
const RAZORPAY = 'https://api.razorpay.com/v1/payment_links';
const razorpayAuth = () =>
  'Basic ' +
  Buffer.from(
    `${env('RAZORPAY_KEY_ID')}:${env('RAZORPAY_KEY_SECRET')}`,
  ).toString('base64');

/** Razorpay Payment Link callback: hex HMAC-SHA256 of "link_id|reference_id|status|payment_id". */
export function razorpayLinkSignature(
  linkId: string,
  referenceId: string,
  status: string,
  paymentId: string,
  secret: string,
) {
  return createHmac('sha256', secret)
    .update(`${linkId}|${referenceId}|${status}|${paymentId}`)
    .digest('hex');
}

/** eSewa ePay v2: base64 HMAC-SHA256 over "name=value,..." in signed_field_names order. */
export function esewaSignature(
  fields: Record<string, string>,
  names: string,
  secret: string,
) {
  const message = names
    .split(',')
    .map((n) => `${n}=${fields[n] ?? ''}`)
    .join(',');
  return createHmac('sha256', secret).update(message).digest('base64');
}

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Stripe-Signature: "t=<unix>,v1=<hex hmac of `${t}.${payload}`>", five-minute tolerance. */
export function stripeSignatureValid(
  payload: string,
  header: string,
  secret: string,
  now = Date.now(),
) {
  const parts = header.split(',').map((p) => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1] || '';
  if (!/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const expected = createHmac('sha256', secret)
    .update(`${t}.${payload}`)
    .digest('hex');
  return parts.some(([k, v]) => k === 'v1' && !!v && same(v, expected));
}

const rupees = (minor: number | string) => String(Number(minor) / 100);

async function settle(
  db: DB,
  id: string,
  status: 'paid' | 'failed',
  providerRef?: string,
) {
  const r = await db.query(
    `UPDATE contributions SET status=$2,completed_at=now(),provider_ref=COALESCE($3,provider_ref) WHERE id=$1 AND status='pending' RETURNING id`,
    [id, status, providerRef ?? null],
  );
  return r.rows.length > 0;
}

async function pending(db: DB, id: string, provider: Provider) {
  const r = await db.query(
    'SELECT id,amount_minor,currency,status,provider_ref FROM contributions WHERE id=$1 AND provider=$2',
    [id, provider],
  );
  return r.rows[0] as
    | {
        id: string;
        amount_minor: string | number;
        currency: string;
        status: string;
        provider_ref: string | null;
      }
    | undefined;
}

export type Start =
  | { redirect: string }
  | { form: { action: string; fields: Record<string, string> } };

export async function startContribution(
  db: DB,
  body: Record<string, unknown>,
  user: User | null,
  origin: string,
): Promise<Start> {
  const provider = providers().find((p) => p.id === body.provider);
  if (!provider) throw new Failure(400, 'This payment method is not available');
  const amount = Number(body.amount);
  if (
    !Number.isInteger(amount) ||
    amount < provider.minimum ||
    amount > MAX_MAJOR
  )
    throw new Failure(400, 'Enter a whole amount within the allowed range');
  const id = randomUUID();
  const minor = amount * 100;
  await db.query(
    'INSERT INTO contributions(id,provider,amount_minor,currency,user_id) VALUES($1,$2,$3,$4,$5)',
    [id, provider.id, minor, provider.currency, user?.id ?? null],
  );
  const back = `${origin}/api/support/${provider.id}/return?ref=${id}`;
  try {
    if (provider.id === 'esewa') {
      const fields: Record<string, string> = {
        amount: String(amount),
        tax_amount: '0',
        total_amount: String(amount),
        transaction_uuid: id,
        product_code: env('ESEWA_PRODUCT_CODE'),
        product_service_charge: '0',
        product_delivery_charge: '0',
        success_url: back,
        failure_url: `${back}&failed=1`,
        signed_field_names: 'total_amount,transaction_uuid,product_code',
      };
      fields.signature = esewaSignature(
        fields,
        fields.signed_field_names,
        env('ESEWA_SECRET_KEY'),
      );
      return { form: { action: esewaBase().form, fields } };
    }
    if (provider.id === 'khalti') {
      const r = await fetcher(khaltiBase() + 'initiate/', {
        method: 'POST',
        headers: {
          Authorization: `Key ${env('KHALTI_SECRET_KEY')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          return_url: back,
          website_url: origin,
          amount: minor,
          purchase_order_id: id,
          purchase_order_name: 'Yogilib archive contribution',
        }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.pidx || !data.payment_url)
        throw new Failure(502, 'Khalti could not start the payment');
      await db.query('UPDATE contributions SET provider_ref=$2 WHERE id=$1', [
        id,
        String(data.pidx),
      ]);
      return { redirect: String(data.payment_url) };
    }
    if (provider.id === 'razorpay') {
      const r = await fetcher(RAZORPAY, {
        method: 'POST',
        headers: {
          Authorization: razorpayAuth(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: minor,
          currency: 'INR',
          accept_partial: false,
          reference_id: id,
          description: 'Yogilib archive contribution',
          callback_url: back,
          callback_method: 'get',
        }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.id || !data.short_url)
        throw new Failure(502, 'Razorpay could not start the payment');
      await db.query('UPDATE contributions SET provider_ref=$2 WHERE id=$1', [
        id,
        String(data.id),
      ]);
      return { redirect: String(data.short_url) };
    }
    const form = new URLSearchParams({
      mode: 'payment',
      success_url: `${origin}/support?result=thanks`,
      cancel_url: `${origin}/support?result=cancelled`,
      client_reference_id: id,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': provider.currency,
      'line_items[0][price_data][unit_amount]': String(minor),
      'line_items[0][price_data][product_data][name]':
        'Yogilib archive contribution',
    });
    const r = await fetcher('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env('STRIPE_SECRET_KEY')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': id,
      },
      body: form,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.id || !data.url)
      throw new Failure(502, 'Stripe could not start the payment');
    await db.query('UPDATE contributions SET provider_ref=$2 WHERE id=$1', [
      id,
      String(data.id),
    ]);
    return { redirect: String(data.url) };
  } catch (e) {
    await settle(db, id, 'failed');
    if (e instanceof Failure) throw e;
    throw new Failure(502, 'The payment provider could not be reached');
  }
}

type Row = NonNullable<Awaited<ReturnType<typeof pending>>>;
type Outcome = 'paid' | 'failed' | 'pending';

/**
 * Asks the provider about a stored contribution, using only our own record (amount,
 * id, provider reference). Never trusts anything the browser sent. Network or parse
 * errors leave it pending so a later check can decide.
 */
async function confirm(provider: Provider, row: Row): Promise<Outcome> {
  if (provider === 'esewa') {
    const q = new URLSearchParams({
      product_code: env('ESEWA_PRODUCT_CODE'),
      total_amount: rupees(row.amount_minor),
      transaction_uuid: row.id,
    });
    const status = await (await fetcher(`${esewaBase().status}?${q}`)).json();
    if (status.status === 'COMPLETE') return 'paid';
    if (['PENDING', 'AMBIGUOUS'].includes(status.status)) return 'pending';
    // NOT_FOUND also covers readers who never reached eSewa; the caller decides
    // whether enough time has passed to call that a failure.
    return status.status === 'NOT_FOUND' ? 'pending' : 'failed';
  }
  if (!row.provider_ref) return 'failed';
  if (provider === 'khalti') {
    const r = await fetcher(khaltiBase() + 'lookup/', {
      method: 'POST',
      headers: {
        Authorization: `Key ${env('KHALTI_SECRET_KEY')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pidx: row.provider_ref }),
    });
    const data = await r.json();
    if (data.status === 'Completed')
      return Number(data.total_amount) === Number(row.amount_minor)
        ? 'paid'
        : 'failed';
    if (['Pending', 'Initiated'].includes(data.status)) return 'pending';
    return data.status ? 'failed' : 'pending';
  }
  if (provider === 'razorpay') {
    const r = await fetcher(
      `${RAZORPAY}/${encodeURIComponent(row.provider_ref)}`,
      { headers: { Authorization: razorpayAuth() } },
    );
    const data = await r.json();
    if (data.id !== row.provider_ref) return 'pending';
    if (data.status === 'paid')
      return Number(data.amount_paid) === Number(row.amount_minor) &&
        String(data.currency).toLowerCase() === row.currency &&
        data.reference_id === row.id
        ? 'paid'
        : 'failed';
    if (['expired', 'cancelled'].includes(data.status)) return 'failed';
    return 'pending';
  }
  // Stripe: same rules as the webhook, read from the Checkout Session itself.
  const r = await fetcher(
    `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(row.provider_ref)}`,
    { headers: { Authorization: `Bearer ${env('STRIPE_SECRET_KEY')}` } },
  );
  const session = await r.json();
  if (session.id !== row.provider_ref) return 'pending';
  if (session.status === 'complete' && session.payment_status === 'paid')
    return Number(session.amount_total) === Number(row.amount_minor) &&
      String(session.currency).toLowerCase() === row.currency &&
      session.client_reference_id === row.id
      ? 'paid'
      : 'failed';
  if (session.status === 'expired') return 'failed';
  return 'pending';
}

/** Handles the browser returning from eSewa, Khalti or Razorpay. Returns the /support result to show. */
export async function completeReturn(
  db: DB,
  provider: Provider,
  url: URL,
): Promise<'thanks' | 'failed' | 'pending'> {
  if (provider === 'stripe' || !providers().some((p) => p.id === provider))
    return 'failed';
  const ref = url.searchParams.get('ref') || '';
  const row = await pending(db, ref, provider);
  if (!row) return 'failed';
  if (row.status === 'paid') return 'thanks';
  if (row.status === 'failed') return 'failed';
  if (url.searchParams.get('failed')) {
    await settle(db, row.id, 'failed');
    return 'failed';
  }
  // The returned values only decide whether to ask the provider at all.
  const q = (k: string) => url.searchParams.get(k) || '';
  let providerRef: string | undefined;
  try {
    if (provider === 'esewa') {
      const data = JSON.parse(
        Buffer.from(q('data'), 'base64').toString('utf8'),
      );
      const names = String(data.signed_field_names || '');
      if (
        !names ||
        !same(
          String(data.signature || ''),
          esewaSignature(data, names, env('ESEWA_SECRET_KEY')),
        ) ||
        data.transaction_uuid !== row.id
      )
        return 'failed';
      providerRef = String(data.transaction_code || '') || undefined;
    }
    if (provider === 'khalti' && (!q('pidx') || q('pidx') !== row.provider_ref))
      return 'failed';
    if (provider === 'razorpay') {
      const linkId = q('razorpay_payment_link_id');
      if (
        !linkId ||
        linkId !== row.provider_ref ||
        q('razorpay_payment_link_reference_id') !== row.id ||
        !same(
          q('razorpay_signature'),
          razorpayLinkSignature(
            linkId,
            q('razorpay_payment_link_reference_id'),
            q('razorpay_payment_link_status'),
            q('razorpay_payment_id'),
            env('RAZORPAY_KEY_SECRET'),
          ),
        )
      )
        return 'failed';
    }
  } catch {
    return 'failed';
  }
  let outcome: Outcome;
  try {
    outcome = await confirm(provider, row);
  } catch {
    return 'pending';
  }
  if (outcome === 'pending') return 'pending';
  await settle(
    db,
    row.id,
    outcome,
    outcome === 'paid' ? providerRef : undefined,
  );
  return outcome === 'paid' ? 'thanks' : 'failed';
}

/**
 * Re-checks contributions still pending after `minutes` (readers who closed the tab,
 * lost connection, or a webhook that never arrived). Anything still unknown after
 * `expireHours` is marked failed so totals stay honest; a paid result always wins.
 */
export async function reconcilePending(
  db: DB,
  { minutes = 15, expireHours = 48, limit = 50 } = {},
) {
  const configured = new Set(providers().map((p) => p.id));
  const r = await db.query(
    `SELECT id,provider,amount_minor,currency,status,provider_ref,created_at FROM contributions
     WHERE status='pending' AND created_at < now() - ($1::int * interval '1 minute')
     ORDER BY created_at LIMIT $2`,
    [minutes, limit],
  );
  const summary = { checked: 0, paid: 0, failed: 0, pending: 0, skipped: 0 };
  for (const row of r.rows as (Row & {
    provider: Provider;
    created_at: Date;
  })[]) {
    if (!configured.has(row.provider)) {
      summary.skipped++;
      continue;
    }
    summary.checked++;
    let outcome: Outcome;
    try {
      outcome = await confirm(row.provider, row);
    } catch {
      outcome = 'pending';
    }
    const age = Date.now() - new Date(row.created_at).getTime();
    if (outcome === 'pending' && age > expireHours * 3_600_000)
      outcome = 'failed';
    if (outcome !== 'pending' && !(await settle(db, row.id, outcome)))
      outcome = 'pending';
    summary[outcome]++;
  }
  return summary;
}

/** Stripe webhook: only checkout.session.completed with a matching session, amount and currency counts. */
export async function stripeWebhook(db: DB, payload: string, header: string) {
  const secret = env('STRIPE_WEBHOOK_SECRET');
  if (!secret || !stripeSignatureValid(payload, header, secret))
    throw new Failure(400, 'Invalid signature');
  let event: any;
  try {
    event = JSON.parse(payload);
  } catch {
    throw new Failure(400, 'Invalid JSON');
  }
  const session = event?.data?.object;
  if (
    !['checkout.session.completed', 'checkout.session.expired'].includes(
      event?.type,
    ) ||
    !session?.client_reference_id
  )
    return { received: true };
  const row = await pending(db, String(session.client_reference_id), 'stripe');
  if (!row || row.provider_ref !== session.id) return { received: true };
  if (
    event.type === 'checkout.session.completed' &&
    session.payment_status === 'paid' &&
    Number(session.amount_total) === Number(row.amount_minor) &&
    String(session.currency).toLowerCase() === row.currency
  )
    await settle(db, row.id, 'paid');
  else if (event.type === 'checkout.session.expired')
    await settle(db, row.id, 'failed');
  return { received: true };
}

export async function recentContributions(db: DB) {
  const r = await db.query(
    `SELECT id,provider,amount_minor::text,currency,status,created_at,completed_at FROM contributions ORDER BY created_at DESC LIMIT 100`,
  );
  return r.rows.map((x) => ({ ...x, amount: Number(x.amount_minor) / 100 }));
}
