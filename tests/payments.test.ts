import { beforeAll, afterEach, describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { database } from '../src/lib/server/db';
import { handleAPI } from '../src/lib/server/api';
import {
  esewaSignature,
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
}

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
