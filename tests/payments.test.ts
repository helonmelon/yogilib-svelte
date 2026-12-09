import { beforeAll, afterEach, describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { database } from '../src/lib/server/db';
import { handleAPI } from '../src/lib/server/api';
import {
  esewaSignature,
  razorpayLinkSignature,
  setPaymentFetch,
  stripeSignatureValid,
} from '../src/lib/server/payments';

const jars: Record<string, Map<string, string>> = {};
async function call(
  path: string,
  method = 'GET',
  body?: any,
  who = 'public',
  headers: Record<string, string> = {},
) {
  const jar = (jars[who] ??= new Map());
  const request = new Request('http://localhost/api/' + path, {
    method,
    body:
      body === undefined
        ? undefined
        : typeof body === 'string'
          ? body
          : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
  });
  const result = await handleAPI({
    request,
    url: new URL(request.url),
    params: { path: path.split('?')[0] },
    cookies: {
      get: (k: string) => jar.get(k),
      set: (k: string, v: string) => jar.set(k, v),
      delete: (k: string) => jar.delete(k),
    },
    getClientAddress: () => who,
  } as any);
  let data: any;
  try {
    data = await result.clone().json();
  } catch {}
  return {
    status: result.status,
    data,
    location: result.headers.get('location'),
  };
}
const status = async (id: string) =>
  (
    await (
      await database()
    ).query('SELECT status FROM contributions WHERE id=$1', [id])
  ).rows[0]?.status;
const reply = (body: any, ok = true) =>
  new Response(JSON.stringify(body), { status: ok ? 200 : 400 });

const KEYS = [
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'ESEWA_PRODUCT_CODE',
  'ESEWA_SECRET_KEY',
  'KHALTI_SECRET_KEY',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
];
beforeAll(async () => {
  const temp = await mkdtemp(join(tmpdir(), 'yogilib-pay-'));
  process.env.YOGILIB_DATABASE = 'pglite';
  process.env.YOGILIB_LOCAL_DB = join(temp, 'db');
  await database();
  for (const role of ['viewer', 'admin'])
    expect((await call('demo', 'POST', { role }, role)).status).toBe(200);
});
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
  setPaymentFetch(() => Promise.reject(Error('no network in tests')));
});
function configure() {
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
  process.env.ESEWA_PRODUCT_CODE = 'EPAYTEST';
  process.env.ESEWA_SECRET_KEY = '8gBm/:&EnhH.1/q';
  process.env.KHALTI_SECRET_KEY = 'test_khalti';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
  process.env.RAZORPAY_KEY_SECRET = 'rzp_secret';
}
const age = async (id: string, minutes: number) =>
  (await database()).query(
    `UPDATE contributions SET created_at=now() - ($2::int * interval '1 minute') WHERE id=$1`,
    [id, minutes],
  );

describe('Signatures', () => {
  it('signs eSewa fields as "name=value,..." in signed_field_names order', () => {
    expect(
      esewaSignature(
        {
          total_amount: '100',
          transaction_uuid: '11-201-13',
          product_code: 'EPAYTEST',
        },
        'total_amount,transaction_uuid,product_code',
        '8gBm/:&EnhH.1/q',
      ),
    ).toBe(
      createHmac('sha256', '8gBm/:&EnhH.1/q')
        .update(
          'total_amount=100,transaction_uuid=11-201-13,product_code=EPAYTEST',
        )
        .digest('base64'),
    );
  });
  it('accepts fresh Stripe signatures and rejects stale or forged ones', () => {
    const now = 1_800_000_000_000;
    const t = String(now / 1000);
    const sig = createHmac('sha256', 'whsec')
      .update(`${t}.{"a":1}`)
      .digest('hex');
    expect(
      stripeSignatureValid('{"a":1}', `t=${t},v1=${sig}`, 'whsec', now),
    ).toBe(true);
    expect(
      stripeSignatureValid('{"a":2}', `t=${t},v1=${sig}`, 'whsec', now),
    ).toBe(false);
    expect(
      stripeSignatureValid(
        '{"a":1}',
        `t=${t},v1=${sig}`,
        'whsec',
        now + 600_000,
      ),
    ).toBe(false);
  });
});

describe('Contributions', () => {
  it('stays closed until a gateway is configured', async () => {
    expect((await call('support')).data.providers).toEqual([]);
    expect(
      (await call('support', 'POST', { provider: 'esewa', amount: 100 }))
        .status,
    ).toBe(400);
  });
  it('validates amounts on the server', async () => {
    configure();
    for (const amount of [5, 10.5, -1, 'x', 2_000_000])
      expect(
        (await call('support', 'POST', { provider: 'khalti', amount })).status,
      ).toBe(400);
  });
  it('completes eSewa only after a valid signature and eSewa confirmation', async () => {
    configure();
    const start = await call('support', 'POST', {
      provider: 'esewa',
      amount: 250,
    });
    expect(start.status).toBe(200);
    const f = start.data.form.fields;
    expect(start.data.form.action).toContain('rc-epay.esewa.com.np');
    expect(f.total_amount).toBe('250');
    const id = f.transaction_uuid;
    const signed = (extra: Record<string, string>) => {
      const d: Record<string, string> = {
        transaction_code: '000AWEO',
        status: 'COMPLETE',
        total_amount: '250.0',
        transaction_uuid: id,
        product_code: 'EPAYTEST',
        signed_field_names:
          'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names',
        ...extra,
      };
      d.signature = esewaSignature(d, d.signed_field_names, '8gBm/:&EnhH.1/q');
      return Buffer.from(JSON.stringify(d)).toString('base64');
    };
    // A forged payload is refused without asking eSewa.
    const forged = JSON.parse(Buffer.from(signed({}), 'base64').toString());
    forged.total_amount = '1.0';
    let asked = false;
    setPaymentFetch((async () => {
      asked = true;
      return reply({ status: 'COMPLETE' });
    }) as any);
    const bad = await call(
      `support/esewa/return?ref=${id}&data=${encodeURIComponent(Buffer.from(JSON.stringify(forged)).toString('base64'))}`,
    );
    expect(bad.location).toBe('http://localhost/support?result=failed');
    expect(asked).toBe(false);
    expect(await status(id)).toBe('pending');
    let query = '';
    setPaymentFetch((async (u: string) => {
      query = u;
      return reply({ status: 'COMPLETE', ref_id: 'R1' });
    }) as any);
    const ok = await call(
      `support/esewa/return?ref=${id}&data=${encodeURIComponent(signed({}))}`,
    );
    expect(ok.location).toBe('http://localhost/support?result=thanks');
    expect(query).toContain('total_amount=250');
    expect(await status(id)).toBe('paid');
  });
  it('completes Khalti only when lookup confirms the stored amount', async () => {
    configure();
    const sent: any[] = [];
    setPaymentFetch((async (u: string, o: any) => {
      sent.push({ u, body: JSON.parse(o.body) });
      if (u.endsWith('initiate/'))
        return reply({
          pidx: 'PX1',
          payment_url: 'https://test-pay.khalti.com/?pidx=PX1',
        });
      return reply({ pidx: 'PX1', status: 'Completed', total_amount: 1 });
    }) as any);
    const start = await call(
      'support',
      'POST',
      { provider: 'khalti', amount: 100 },
      'viewer',
    );
    expect(start.data.redirect).toContain('pidx=PX1');
    expect(sent[0].u).toContain('dev.khalti.com');
    expect(sent[0].body.amount).toBe(10000);
    const id = sent[0].body.purchase_order_id;
    // Lookup reporting a different amount does not mark it paid.
    const mismatch = await call(`support/khalti/return?ref=${id}&pidx=PX1`);
    expect(mismatch.location).toContain('result=failed');
    expect(await status(id)).toBe('failed');
  });
  it('marks Stripe paid only from a signed webhook with matching session and amount', async () => {
    configure();
    setPaymentFetch((async () =>
      reply({ id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' })) as any);
    const start = await call('support', 'POST', {
      provider: 'stripe',
      amount: 15,
    });
    expect(start.data.redirect).toContain('checkout.stripe.com');
    const id = (
      await (
        await database()
      ).query("SELECT id FROM contributions WHERE provider_ref='cs_1'")
    ).rows[0].id;
    const hook = (object: any) => {
      const payload = JSON.stringify({
        type: 'checkout.session.completed',
        data: { object },
      });
      const t = String(Math.floor(Date.now() / 1000));
      const v1 = createHmac('sha256', 'whsec_test')
        .update(`${t}.${payload}`)
        .digest('hex');
      return { payload, header: `t=${t},v1=${v1}` };
    };
    const session = {
      id: 'cs_1',
      client_reference_id: id,
      payment_status: 'paid',
      amount_total: 1500,
      currency: 'usd',
    };
    const unsigned = await call(
      'support/stripe/webhook',
      'POST',
      JSON.stringify({}),
      'public',
      {
        'stripe-signature': 't=1,v1=00',
      },
    );
    expect(unsigned.status).toBe(400);
    const wrong = hook({ ...session, amount_total: 100 });
    await call('support/stripe/webhook', 'POST', wrong.payload, 'public', {
      'stripe-signature': wrong.header,
    });
    expect(await status(id)).toBe('pending');
    const good = hook(session);
    const r = await call(
      'support/stripe/webhook',
      'POST',
      good.payload,
      'public',
      {
        'stripe-signature': good.header,
      },
    );
    expect(r.status).toBe(200);
    expect(await status(id)).toBe('paid');
  });
  it('completes Razorpay UPI only with a valid signature and a paid link for the stored amount', async () => {
    configure();
    const sent: any[] = [];
    let link: any = {};
    setPaymentFetch((async (u: string, o: any = {}) => {
      sent.push({
        u,
        method: o.method || 'GET',
        headers: o.headers,
        body: o.body && JSON.parse(o.body),
      });
      if (o.method === 'POST')
        return reply({ id: 'plink_1', short_url: 'https://rzp.io/i/abc' });
      return reply(link);
    }) as any);
    expect(
      (await call('support')).data.providers.map((p: any) => p.id),
    ).toContain('razorpay');
    const start = await call('support', 'POST', {
      provider: 'razorpay',
      amount: 300,
    });
    expect(start.data.redirect).toBe('https://rzp.io/i/abc');
    const body = sent[0].body;
    expect(body).toMatchObject({
      amount: 30000,
      currency: 'INR',
      callback_method: 'get',
    });
    expect(sent[0].headers.Authorization).toBe(
      'Basic ' + Buffer.from('rzp_test_id:rzp_secret').toString('base64'),
    );
    const id = body.reference_id;
    const back = (sig?: string, linkId = 'plink_1') => {
      const s =
        sig ?? razorpayLinkSignature(linkId, id, 'paid', 'pay_1', 'rzp_secret');
      return `support/razorpay/return?ref=${id}&razorpay_payment_id=pay_1&razorpay_payment_link_id=${linkId}&razorpay_payment_link_reference_id=${id}&razorpay_payment_link_status=paid&razorpay_signature=${s}`;
    };
    // Forged signature: refused without asking Razorpay, and the record stays pending.
    sent.length = 0;
    expect((await call(back('00'.repeat(32)))).location).toContain(
      'result=failed',
    );
    expect(sent).toHaveLength(0);
    expect(await status(id)).toBe('pending');
    // Signed, but Razorpay has not seen payment yet: still pending.
    link = {
      id: 'plink_1',
      status: 'created',
      amount_paid: 0,
      currency: 'INR',
      reference_id: id,
    };
    expect((await call(back())).location).toContain('result=pending');
    expect(sent[0].u).toBe('https://api.razorpay.com/v1/payment_links/plink_1');
    expect(await status(id)).toBe('pending');
    link = { ...link, status: 'paid', amount_paid: 30000 };
    expect((await call(back())).location).toContain('result=thanks');
    expect(await status(id)).toBe('paid');
  });
  it('reconciles stale pending contributions with the providers', async () => {
    configure();
    const db = await database();
    setPaymentFetch((async (u: string) => {
      if (u.endsWith('initiate/'))
        return reply({
          pidx: 'PX9',
          payment_url: 'https://test-pay.khalti.com/?pidx=PX9',
        });
      if (u.includes('checkout/sessions'))
        return reply({ id: 'cs_9', url: 'https://checkout.stripe.com/c/cs_9' });
      return reply({});
    }) as any);
    await call('support', 'POST', { provider: 'khalti', amount: 100 });
    await call('support', 'POST', { provider: 'stripe', amount: 5 });
    await call('support', 'POST', { provider: 'esewa', amount: 50 });
    const ids = Object.fromEntries(
      (
        await db.query(
          `SELECT provider,id FROM contributions WHERE status='pending' AND (provider_ref IN ('PX9','cs_9') OR provider='esewa')`,
        )
      ).rows.map((r: any) => [r.provider, r.id]),
    );
    expect(Object.keys(ids).sort()).toEqual(['esewa', 'khalti', 'stripe']);
    // Fresh payments are left alone.
    expect(
      (await call('support/reconcile', 'POST', {}, 'admin')).data.checked,
    ).toBe(0);
    for (const id of Object.values(ids)) await age(id as string, 30);
    await age(ids.esewa, 60 * 72); // older than the expiry window
    setPaymentFetch((async (u: string) => {
      if (u.includes('lookup'))
        return reply({ status: 'Completed', total_amount: 10000 });
      if (u.includes('checkout/sessions/cs_9'))
        return reply({ id: 'cs_9', status: 'open', payment_status: 'unpaid' });
      return reply({ status: 'NOT_FOUND' });
    }) as any);
    expect((await call('support/reconcile', 'POST', {}, 'viewer')).status).toBe(
      403,
    );
    const r = await call('support/reconcile', 'POST', {}, 'admin');
    expect(r.data).toMatchObject({ paid: 1, failed: 1, pending: 1 });
    expect(await status(ids.khalti)).toBe('paid');
    expect(await status(ids.stripe)).toBe('pending');
    expect(await status(ids.esewa)).toBe('failed');
  });
  it('shows the contribution ledger to admins only', async () => {
    expect(
      (await call('support/contributions', 'GET', undefined, 'viewer')).status,
    ).toBe(403);
    const r = await call('support/contributions', 'GET', undefined, 'admin');
    expect(r.status).toBe(200);
    expect(r.data.some((c: any) => c.status === 'paid')).toBe(true);
    expect(Object.keys(r.data[0])).not.toContain('user_id');
  });
});
