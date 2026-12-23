import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import { createWhopGateway, paymentState, verifyWhopSignature, type WhopLookup } from '../src/integrations/whop.js';
import { readEnv } from '../src/config/env.js';
import type { Intent } from '../src/modules/payments/schema.js';

const intent = (): Intent => ({ id: randomUUID(), reference: `VD-P-${randomUUID()}`, purpose: 'top_up', order_id: null, method: 'card', amount_kobo: 250_050, currency: 'NGN',
  status: 'initializing', authorization_url: null, access_code: null, created_at: new Date().toISOString(), verified_at: null, customer_id: randomUUID(), email: 'ada@example.com', idempotency_key: 'k' } as unknown as Intent);
const saved = (i: Intent, extra: Partial<WhopLookup> = {}): WhopLookup => ({ id: i.id, reference: i.reference, customer_id: i.customer_id, order_id: null, purpose: 'top_up', email: i.email,
  method: 'card', amount_kobo: i.amount_kobo, checkout_id: 'ch_abc', created_at: new Date(), payment_hint: null, ...extra });
const payment = (i: Intent, extra: Record<string, unknown> = {}) => ({ id: 'pay_1', status: 'paid', substatus: 'succeeded', currency: 'ngn', total: { amount: '2500.50', currency: 'ngn' },
  refunded_amount: 0, checkout_configuration_id: 'ch_abc', metadata: { reference: i.reference, payment_id: i.id, customer_id: i.customer_id, order_id: '', purpose: 'top_up' }, ...extra });

test('Whop checkout: naira amount in major units, our reference in metadata, hosted page returned', async (t) => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const i = intent(), calls: { url: string; init: RequestInit | undefined }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return Response.json({ id: 'ch_abc', purchase_url: 'https://whop.com/checkout/ch_abc' }); }) as typeof fetch;
  const gateway = createWhopGateway({ apiKey: 'apik_x', accountId: 'biz_1', sandbox: true, redirectUrl: 'https://vendo.example/paid', lookup: async () => null });
  const started = await gateway.initialize(i);
  assert.deepEqual(started, { reference: i.reference, authorization_url: 'https://whop.com/checkout/ch_abc', access_code: 'ch_abc' });
  assert.equal(calls[0]!.url, 'https://sandbox-api.whop.com/api/v1/checkout_configurations');
  const headers = calls[0]!.init!.headers as Record<string, string>, body = JSON.parse(String(calls[0]!.init!.body));
  assert.equal(headers.authorization, 'Bearer apik_x'); assert.equal(headers['idempotency-key'], `vendo-${i.reference}`);
  assert.deepEqual(body.variant, { currency: 'ngn', initial_price: 2500.5, billing_type: 'one_time', title: 'Vendo wallet top-up' });
  assert.equal(body.metadata.reference, i.reference); assert.equal(body.redirect_url, 'https://vendo.example/paid'); assert.equal(body.account_id, 'biz_1');
  globalThis.fetch = (async () => Response.json({ id: 'ch_abc', purchase_url: 'http://insecure.example' })) as typeof fetch;
  await assert.rejects(() => gateway.initialize(i), /invalid checkout/);
  globalThis.fetch = (async () => Response.json({ error: { message: 'apik_x broke' } }, { status: 500 })) as typeof fetch;
  await assert.rejects(() => gateway.initialize(i), (e: Error) => !e.message.includes('apik_x') && /temporarily unavailable/.test(e.message));
});

test('Whop verify: only a payment on our checkout with our reference counts; unpaid reads as pending', async (t) => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const i = intent();
  let list: unknown[] = [];
  globalThis.fetch = (async (url: string) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/payments')) return Response.json({ data: list, page_info: { has_next_page: false } });
    if (u.pathname.endsWith('/payments/pay_hint')) return Response.json(payment(i, { id: 'pay_hint' }));
    if (u.pathname.endsWith('/payments/pay_other')) return Response.json(payment(i, { id: 'pay_other', metadata: { reference: 'VD-P-someone-else' } }));
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const gw = (s: WhopLookup) => createWhopGateway({ apiKey: 'k', accountId: 'biz_1', sandbox: false, lookup: async () => s });

  const unpaid = await gw(saved(i)).verify(i.reference);
  assert.deepEqual([unpaid.status, unpaid.amount, unpaid.id, unpaid.domain], ['pending', i.amount_kobo, '', 'live'], 'nothing paid yet');

  list = [payment(i, { id: 'pay_x', checkout_configuration_id: 'ch_other' }), payment(i, { id: 'pay_failed', status: 'open', substatus: 'failed' }), payment(i, { id: 'pay_ok' })];
  const paid = await gw(saved(i)).verify(i.reference);
  assert.deepEqual([paid.id, paid.status, paid.amount, paid.currency], ['pay_ok', 'success', 250_050, 'NGN'], 'the successful attempt on our checkout wins; a different checkout is ignored');
  assert.deepEqual(paid.metadata, { payment_id: i.id, customer_id: i.customer_id, order_id: null, purpose: 'top_up' });

  const hinted = await gw(saved(i, { payment_hint: 'pay_hint' })).verify(i.reference);
  assert.equal(hinted.id, 'pay_hint', 'the webhook hint is used when it checks out');
  list = [];
  const forged = await gw(saved(i, { payment_hint: 'pay_other' })).verify(i.reference);
  assert.equal(forged.status, 'pending', 'a hint pointing at someone else’s payment is ignored');

  assert.equal(paymentState({ id: 'pay_1', status: 'paid', substatus: 'auto_refunded' }), 'failed');
  assert.equal(paymentState({ id: 'pay_1', status: 'pending', substatus: 'pending' }), 'pending');
});

test('Whop refunds: partial amounts, idempotency key, and no second refund on retry', async (t) => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const i = intent();
  let refunded = 0; const posts: { url: string; key: string | undefined; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)); posts.push({ url, key: (init.headers as Record<string, string>)['idempotency-key'], body });
      refunded += body.partial_amount !== undefined ? Math.round(body.partial_amount * 100) : 250_050;
      return Response.json(payment(i));
    }
    return Response.json(payment(i, { refunded_amount: { amount: String(refunded / 100) }, substatus: refunded >= 250_050 ? 'refunded' : refunded ? 'partially_refunded' : 'succeeded' }));
  }) as typeof fetch;
  const gateway = createWhopGateway({ apiKey: 'k', accountId: 'biz_1', sandbox: true, lookup: async () => null });
  const first = await gateway.refund!({ payment_provider_id: 'pay_1', amount_kobo: 200_000, note: 'Vendo Pay VP-2026-AAAAAAAA' }, 'vp-refund-key-1');
  assert.deepEqual(first, { provider_ref: 'pay_1:200000', status: 'confirmed' });
  assert.equal(posts[0]!.url, 'https://sandbox-api.whop.com/api/v1/payments/pay_1/refund');
  assert.equal(posts[0]!.key, 'vp-refund-key-1'); assert.equal(posts[0]!.body.partial_amount, 2000);
  const again = await gateway.refund!({ payment_provider_id: 'pay_1', amount_kobo: 200_000, note: 'Vendo Pay VP-2026-AAAAAAAA' }, 'vp-refund-key-1');
  assert.equal(again.status, 'confirmed'); assert.equal(posts.length, 1, 'already refunded: not sent again');
  assert.equal(await gateway.refundStatus!('pay_1:200000'), 'confirmed');
  assert.equal(await gateway.refundStatus!('pay_1:300000'), 'pending');
});

test('Whop webhook signatures: whole ws_ secret as the key, 5-minute window, constant-time compare', () => {
  const secret = 'ws_0123456789abcdef', raw = Buffer.from('{"type":"payment.succeeded"}'), now = 1_786_381_404_000, ts = String(now / 1000);
  const sign = (s: string, id = 'msg_1', t = ts) => `v1,${createHmac('sha256', Buffer.from(s, 'utf8')).update(`${id}.${t}.${raw}`).digest('base64')}`;
  const headers = (sig: string, t = ts) => ({ 'webhook-id': 'msg_1', 'webhook-timestamp': t, 'webhook-signature': sig });
  assert.equal(verifyWhopSignature(secret, headers(sign(secret)), raw, now), true);
  assert.equal(verifyWhopSignature(secret, headers(`v1,bad v1,${sign(secret).slice(3)}`), raw, now), true, 'any listed signature may match');
  assert.equal(verifyWhopSignature(secret, headers(sign('ws_other')), raw, now), false);
  assert.equal(verifyWhopSignature(secret, headers(sign(Buffer.from(secret).toString('base64'))), raw, now), false);
  assert.equal(verifyWhopSignature(secret, headers(sign(secret, 'msg_1', String(now / 1000 - 301)), String(now / 1000 - 301)), raw, now), false, 'too old');
  assert.equal(verifyWhopSignature(secret, headers(sign(secret)), Buffer.from('{"type":"payment.failed"}'), now), false, 'body changed');
  assert.equal(verifyWhopSignature(secret, {}, raw, now), false);
});

test('Whop settings: all three values required when Whop is chosen', () => {
  assert.equal(readEnv({ NODE_ENV: 'test' }).PAYMENT_PROVIDER, 'paystack');
  assert.throws(() => readEnv({ NODE_ENV: 'test', PAYMENT_PROVIDER: 'whop', WHOP_API_KEY: 'k' }), /PAYMENT_PROVIDER/);
  assert.throws(() => readEnv({ NODE_ENV: 'test', WHOP_ACCOUNT_ID: 'acct_1' }), /WHOP_ACCOUNT_ID/);
  assert.equal(readEnv({ NODE_ENV: 'test', PAYMENT_PROVIDER: 'whop', WHOP_API_KEY: 'k', WHOP_ACCOUNT_ID: 'biz_1', WHOP_WEBHOOK_SECRET: 'ws_abc' }).PAYMENT_PROVIDER, 'whop');
});

test('Whop end to end: top-up checkout, signed webhook, verified from Whop, wallet credited once', async (t) => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { readFile, readdir } = await import('node:fs/promises');
  const { buildApp } = await import('../src/app.js');
  const { PostgresProfileRepository } = await import('../src/modules/users/repository.js');
  const { PostgresPaymentRepository } = await import('../src/modules/payments/repository.js');
  const { PaymentService } = await import('../src/modules/payments/service.js');
  const { whopStore } = await import('../src/integrations/whop-store.js');
  const { fixtures, alice } = await import('./helpers.js');
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role; GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;`);
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(file, dir), 'utf8'));
  const query = (sql: string, values?: unknown[]) => db.query(sql, values), pool = { query, connect: async () => ({ query, release() {} }) } as unknown as import('pg').Pool;
  const profiles = new PostgresProfileRepository(pool), payments = new PostgresPaymentRepository(pool), store = whopStore(pool);
  await db.query('INSERT INTO auth.users(id) VALUES($1)', [alice.id]); await profiles.bootstrap(alice.id, alice.phone); await profiles.setName(alice.id, 'Ada'); await profiles.setEmail(alice.id, 'ada@example.com');

  // a fake Whop: checkouts are remembered, and the customer "pays" by adding a payment
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const checkouts = new Map<string, Record<string, string>>(), whopPayments = new Map<string, Record<string, unknown>>();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/checkout_configurations')) { const b = JSON.parse(String(init!.body)); const id = `ch_${checkouts.size + 1}`; checkouts.set(id, { ...b.metadata, price: b.variant.initial_price }); return Response.json({ id, purchase_url: `https://whop.com/checkout/${id}` }); }
    if (u.pathname.endsWith('/payments')) return Response.json({ data: [...whopPayments.values()], page_info: { has_next_page: false } });
    const p = whopPayments.get(u.pathname.split('/').pop()!); return p ? Response.json(p) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  const secret = 'ws_testsecret', gateway = createWhopGateway({ apiKey: 'k', accountId: 'biz_1', sandbox: true, lookup: store.lookup });
  const fixture = fixtures();
  const env = readEnv({ NODE_ENV: 'test', PAYMENT_PROVIDER: 'whop', WHOP_API_KEY: 'k', WHOP_ACCOUNT_ID: 'biz_1', WHOP_WEBHOOK_SECRET: secret, WHOP_SANDBOX: 'true' });
  const app = await buildApp(env, { ...fixture.dependencies, profiles, payments, paymentGateway: gateway, whopStore: store }); t.after(() => app.close());
  const headers = { authorization: 'Bearer alice' };

  const started = await app.inject({ method: 'POST', url: '/v1/wallet/top-ups', headers: { ...headers, 'idempotency-key': 'whop_topup_1' }, payload: { amount_kobo: 500_000, method: 'card' } });
  assert.equal(started.statusCode, 200, started.body);
  const { reference, authorization_url } = started.json() as { reference: string; authorization_url: string };
  assert.equal(authorization_url, 'https://whop.com/checkout/ch_1'); assert.equal(checkouts.get('ch_1')!.reference, reference);

  const hook = (body: object, s = secret) => {
    const raw = JSON.stringify(body), ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', Buffer.from(s, 'utf8')).update(`msg_1.${ts}.${raw}`).digest('base64');
    return app.inject({ method: 'POST', url: '/v1/hooks/whop', headers: { 'content-type': 'application/json', 'webhook-id': 'msg_1', 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` }, payload: raw });
  };
  const paid = { id: 'pay_9', status: 'paid', substatus: 'succeeded', currency: 'ngn', total: { amount: '5000.00' }, checkout_configuration_id: 'ch_1', metadata: checkouts.get('ch_1') };
  assert.equal((await hook({ type: 'payment.succeeded', data: paid }, 'ws_wrong')).statusCode, 401, 'unsigned hooks are refused');
  assert.equal((await hook({ type: 'payment.succeeded', data: { ...paid, metadata: { reference: 'VD-P-not-ours' } } })).statusCode, 200, 'other payments are acknowledged and ignored');

  // the webhook alone credits nothing: the payment must exist at Whop
  assert.equal((await hook({ type: 'payment.succeeded', data: paid })).statusCode, 200);
  const service = new PaymentService(payments, gateway);
  await service.process();
  const balance = async () => (await app.inject({ url: '/v1/wallet', headers })).json().balance_kobo as number;
  assert.equal(await balance(), 0, 'not credited from the webhook body');
  whopPayments.set('pay_9', paid);
  await db.query('UPDATE vendo_internal.payment_intents SET last_checked_at=NULL'); // skip the worker's one-minute pause
  await service.process(); await db.query('UPDATE vendo_internal.payment_intents SET last_checked_at=NULL'); await service.process();
  assert.equal(await balance(), 500_000, 'credited once after Whop confirms');
  const check = await app.inject({ method: 'POST', url: `/v1/payments/${reference}/verify`, headers });
  assert.equal(check.json().status, 'succeeded'); assert.equal(await balance(), 500_000);
});
