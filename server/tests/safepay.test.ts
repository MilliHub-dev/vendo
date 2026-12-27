import sharp from 'sharp';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { buildApp } from '../src/app.js';
import { readEnv } from '../src/config/env.js';
import { PostgresProfileRepository } from '../src/modules/users/repository.js';
import { PostgresBankTransferRepository } from '../src/modules/bank-transfers/repository.js';
import { PostgresSafePayRepository } from '../src/modules/safepay/repository.js';
import { SafePayService, createSafePayProvider } from '../src/modules/safepay/service.js';
import { createPaystackGateway } from '../src/integrations/paystack.js';
import { PostgresOrderRepository } from '../src/modules/orders/repository.js';
import { PostgresDispatchRepository } from '../src/modules/dispatch/repository.js';
import { DeliveryCodes } from '../src/modules/dispatch/codes.js';
import { canMove, dealFee, dealTotals, statuses, type ProviderCharge, type SafePayIntent, type SafePayProvider } from '../src/modules/safepay/schema.js';
import { fixtures, alice, bob } from './helpers.js';

const HOUR = 3_600_000;

test('Vendo Pay: env gate keeps it off by default and needs a Paystack key', () => {
  assert.equal(readEnv({ NODE_ENV: 'test' }).SAFEPAY_ENABLED, 'false');
  assert.throws(() => readEnv({ NODE_ENV: 'test', SAFEPAY_ENABLED: 'true' }), /Paystack key/);
  assert.equal(readEnv({ NODE_ENV: 'test', SAFEPAY_ENABLED: 'true', PAYSTACK_SECRET_KEY: 'sk_live_abc123' }).SAFEPAY_ENABLED, 'true', 'live on Paystack');
  assert.equal(readEnv({ NODE_ENV: 'test', SAFEPAY_ENABLED: 'true', PAYSTACK_SECRET_KEY: 'sk_test_abc123' }).SAFEPAY_ENABLED, 'true');
});

test('Vendo Pay on Paystack: payouts and refunds are never sent twice', async (t) => {
  // transfers: a reference Paystack already has is reported, not resent
  const submitted: string[] = [], known = new Map<string, string>();
  const transfers = { configured: true, resolve: async () => ({ account_number: '', account_name: '' }), recipient: async () => '',
    async submit(i: { reference: string }) { submitted.push(i.reference); known.set(i.reference, 'pending'); },
    async verify(ref: string) { const st = known.get(ref); if (!st) throw new Error('not found'); return { reference: ref, amount: 1, currency: 'NGN', status: st, domain: 'test' as const, transfer_code: 'TRF_x', recipient_code: 'RCP_x' }; } };
  // refunds: Paystack's REST API, faked
  const refunds: { id: number; amount: number; status: string; transaction: string }[] = [];
  const realFetch = globalThis.fetch; t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const u = new URL(url), ok = (data: unknown) => new Response(JSON.stringify({ status: true, data }), { status: 200 });
    if (u.pathname === '/refund' && init?.body) { const b = JSON.parse(init.body); const r = { id: refunds.length + 1, amount: b.amount, status: 'pending', transaction: String(b.transaction) }; refunds.push(r); return ok(r); }
    if (u.pathname === '/refund') return ok(refunds.filter((r) => r.transaction === u.searchParams.get('transaction')));
    const one = refunds.find((r) => `/refund/${r.id}` === u.pathname); return one ? ok(one) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  const p = createSafePayProvider(createPaystackGateway('sk_test_x'), transfers as never);
  const first = await p.release({ deal_ref: 'VP-2026-AAAAAAAA', amount_kobo: 500_000, recipient_code: 'RCP_x' }, 'vp-release-key-0001');
  assert.deepEqual(first, { provider_ref: 'vp-release-key-0001', status: 'pending' });
  await p.release({ deal_ref: 'VP-2026-AAAAAAAA', amount_kobo: 500_000, recipient_code: 'RCP_x' }, 'vp-release-key-0001');
  assert.equal(submitted.length, 1, 'a retry doesn’t send the money again');
  known.set('vp-release-key-0001', 'success');
  assert.equal(await p.fetchStatus('release', 'vp-release-key-0001'), 'confirmed');
  const refund = await p.refund({ deal_ref: 'VP-2026-AAAAAAAA', payment_provider_id: '987', amount_kobo: 300_000 }, 'k');
  await p.refund({ deal_ref: 'VP-2026-AAAAAAAA', payment_provider_id: '987', amount_kobo: 300_000 }, 'k');
  assert.equal(refunds.length, 1, 'an existing refund on the charge is reused');
  refunds[0]!.status = 'processed';
  assert.equal(await p.fetchStatus('refund', refund.provider_ref), 'confirmed');
});

test('Vendo Pay: transition table and fee arithmetic', () => {
  for (const s of statuses) assert.equal(canMove(s, s), false, `${s} must not move to itself`);
  assert.equal(canMove('awaiting_payment', 'settled'), false);
  assert.equal(canMove('delivered_inspection', 'refund_pending'), false, 'a refund only comes through a dispute decision');
  assert.equal(canMove('settled', 'refunded'), false);
  assert.equal(dealFee(100_000), 10_000); // ₦100 minimum
  assert.equal(dealFee(6_500_000), 97_500);
  assert.equal(dealFee(50_000_000), 200_000); // ₦2,000 cap
  assert.equal(dealFee(6_500_000, { fee_bps: 200, fee_min_kobo: 0, fee_max_kobo: 1_000_000 }), 130_000, 'admin-set rate');
  const split = dealTotals(3_800_000, 57_000, 'split');
  assert.equal(split.buyer_pays_kobo - split.seller_gets_kobo, 57_000);
  // delivery has its own payer; Vendo keeps fee + delivery whoever pays them
  const d = dealTotals(3_800_000, 57_000, 'buyer', 750_000, 'seller');
  assert.deepEqual(d, { buyer_pays_kobo: 3_857_000, seller_gets_kobo: 3_050_000 });
  const ds = dealTotals(3_800_000, 57_000, 'split', 180_000, 'split');
  assert.equal(ds.buyer_pays_kobo - ds.seller_gets_kobo, 57_000 + 180_000);
});

test('Vendo Pay API/SQL: invite, verified funding, maker-checker refunds, auto-release and an append-only balanced ledger', async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;`);
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(file, dir), 'utf8'));
  const query = (sql: string, values?: unknown[]) => db.query(sql, values), pool = { query, connect: async () => ({ query, release() {} }) } as unknown as pg.Pool;
  const profiles = new PostgresProfileRepository(pool), safepay = new PostgresSafePayRepository(pool);
  const admin = { id: randomUUID(), phone: '+2348011111111' }, admin2 = { id: randomUUID(), phone: '+2348022222222' }, rider = { id: randomUUID(), phone: '+2348033333333' };
  for (const user of [alice, bob, admin, admin2, rider]) {
    await db.query('INSERT INTO auth.users(id) VALUES($1)', [user.id]);
    await profiles.bootstrap(user.id, user.phone); await profiles.setName(user.id, user === alice ? 'Alice Seller' : user === bob ? 'Bob Buyer' : 'Ops');
    await profiles.setEmail(user.id, `${user.id}@example.com`);
  }
  await db.query("UPDATE public.profiles SET role='admin' WHERE id IN ($1,$2)", [admin.id, admin2.id]);
  await db.query("UPDATE public.profiles SET role='rider' WHERE id=$1", [rider.id]);
  // service areas as boxes; dispatch rates ₦1,500 base + ₦200/km, ₦1,000 minimum (the routing double says 1.5 km)
  const box = (lat0: number, lat1: number, lng0: number, lng1: number) => JSON.stringify([{ lat: lat0, lng: lng0 }, { lat: lat0, lng: lng1 }, { lat: lat1, lng: lng1 }, { lat: lat1, lng: lng0 }]);
  const city = async (name: string, polygon: string) => (await db.query<{ id: string }>(`INSERT INTO public.cities(name,is_active,base_fare_kobo,per_km_rate_kobo,minimum_delivery_fee_kobo,service_polygon)
    VALUES($1,true,150000,20000,100000,$2::jsonb) ON CONFLICT (name) DO UPDATE SET is_active=true, base_fare_kobo=150000, per_km_rate_kobo=20000,
    minimum_delivery_fee_kobo=100000, service_polygon=EXCLUDED.service_polygon RETURNING id`, [name, polygon])).rows[0]!.id;
  const abuja = await city('Abuja', box(8.8, 9.3, 7.1, 7.7)), lagos = await city('Lagos', box(6.4, 6.7, 3.1, 3.7)); await city('Kano', box(11.9, 12.1, 8.4, 8.6));
  const wuse = { lat: 9.08, lng: 7.47, address: '12 Aminu Kano Crescent, Wuse 2', note: 'Blue gate' }, gwarinpa = { lat: 9.11, lng: 7.40, address: '3rd Avenue, Gwarinpa' };
  const ikeja = { lat: 6.6, lng: 3.35, address: '5 Allen Avenue, Ikeja' }, kanoPlace = { lat: 12.0, lng: 8.5, address: 'Zoo Road, Kano' };

  // provider double: records checkouts, answers verify from `charges`, settles instructions on request
  const started = new Map<string, SafePayIntent>(), charges = new Map<string, ProviderCharge>();
  let createCalls = 0, failRefund = false; const released: string[] = [], refunded: string[] = [];
  const provider: SafePayProvider = {
    name: 'test',
    async createIntent(intent) { createCalls++; started.set(intent.reference, intent); return { reference: intent.reference, authorization_url: 'https://checkout.paystack.com/test', access_code: 'ac' }; },
    async verifyCharge(ref) { const c = charges.get(ref); if (!c) throw new Error('not paid'); return c; },
    async release(_i, key) { released.push(key); return { provider_ref: `r-${key}`, status: 'confirmed' }; },
    async refund(_i, key) { if (failRefund) { failRefund = false; return { provider_ref: `x-${key}`, status: 'failed' }; } refunded.push(key); return { provider_ref: `f-${key}`, status: 'confirmed' }; },
    async fetchStatus() { return 'confirmed'; },
  };
  const pay = (ref: string, overrides: Partial<ProviderCharge> = {}) => {
    const s = started.get(ref)!;
    charges.set(ref, { id: String(Math.floor(Math.random() * 1e9)), reference: ref, status: 'success', amount: s.amount_kobo, currency: 'NGN', metadata: { payment_id: s.id, customer_id: s.buyer_id, purpose: 'safepay' }, ...overrides });
  };
  const codeSecret = 'test-delivery-code-secret-0123456789abcdef', codes = new DeliveryCodes(codeSecret);
  const service = new SafePayService(safepay, provider, { codeSecret }), secret = 'sk_test_example';
  const fixture = fixtures(), authenticate = fixture.dependencies.auth.authenticate;
  fixture.dependencies.auth.authenticate = async (token) => token === 'admin' ? admin : token === 'admin2' ? admin2 : token === 'rider' ? rider : authenticate(token);
  const env = (on: boolean) => readEnv({ NODE_ENV: 'test', PAYSTACK_SECRET_KEY: secret, SAFEPAY_ENABLED: on ? 'true' : 'false', DISPATCH_DELIVERY_CODE_SECRET: codeSecret,
    BANK_TRANSFER_BANK_NAME: 'Moniepoint MFB', BANK_TRANSFER_ACCOUNT_NUMBER: '0123456789', BANK_TRANSFER_ACCOUNT_NAME: 'Vendo Ltd' });

  const off = await buildApp(env(false), { ...fixture.dependencies, profiles, safepay, safepayProvider: provider }); t.after(() => off.close());
  assert.equal((await off.inject({ url: '/v1/safepay/deals', headers: { authorization: 'Bearer alice' } })).json().error.code, 'SAFEPAY_NOT_AVAILABLE');
  // switched off, admins can still prepare the fee, limits and interstate prices
  const offSetup = await buildApp(env(false), { ...fixture.dependencies, profiles, safepaySetup: safepay }); t.after(() => offSetup.close());
  const offSettings = await offSetup.inject({ url: '/v1/admin/safepay/settings', headers: { authorization: 'Bearer admin' } });
  assert.equal(offSettings.statusCode, 200, offSettings.body);
  assert.equal(offSettings.json().fee_bps, 150);
  assert.equal((await offSetup.inject({ url: '/v1/admin/safepay/interstate-rates', headers: { authorization: 'Bearer admin' } })).statusCode, 200);
  assert.equal((await offSetup.inject({ url: '/v1/admin/safepay/settings', headers: { authorization: 'Bearer alice' } })).json().error.code, 'ADMIN_REQUIRED');
  assert.equal((await offSetup.inject({ url: '/v1/admin/safepay/deals?queue=all', headers: { authorization: 'Bearer admin' } })).json().error.code, 'SAFEPAY_NOT_AVAILABLE');

  // private storage double: keeps the bytes, signs with a fake URL
  const stored = new Map<string, Buffer>();
  const storage = { configured: true, async put(path: string, data: Buffer, _m: string, privateFile: boolean) { assert.equal(privateFile, true, 'evidence is private'); stored.set(path, data); },
    async download(path: string) { return stored.get(path)!; }, async signed(path: string) { return `https://storage.test/signed/${path}?token=x`; }, publicUrl() { throw new Error('never public'); } };
  // Paystack bank verification double
  const transferGateway = { configured: true, async resolve(i: { account_number: string }) { return { account_number: i.account_number, account_name: 'AMINA BELLO' }; },
    async recipient() { return 'RCP_test123'; }, async submit() {}, async verify(): Promise<never> { throw new Error('unused'); } };
  const app = await buildApp(env(true), { ...fixture.dependencies, profiles, safepay, safepayProvider: provider, safepayStorage: storage, transferGateway, bankTransfers: new PostgresBankTransferRepository(pool) }); t.after(() => app.close());
  const h = (user: string) => ({ authorization: `Bearer ${user}` });
  const call = (user: string, method: 'GET'|'POST'|'PUT', url: string, payload?: object, extra: Record<string, string> = {}) => app.inject({ method, url, headers: { ...h(user), ...extra }, ...(payload ? { payload } : {}) });
  const newDeal = (body: Partial<Record<string, unknown>> = {}) => call('alice', 'POST', '/v1/safepay/deals', {
    role: 'seller', item: { title: 'PS5 controller', description: 'White, barely used, both triggers work.', category: 'electronics' },
    price_kobo: 6_500_000, fee_paid_by: 'buyer', inspection_hours: 24, counterparty: { name: 'Bob', phone: '0814 045 4988' }, pickup: wuse, dropoff: gwarinpa, delivery_paid_by: 'buyer', ...body,
  });
  // a real JPEG of random blocks, so every photo decodes and looks different from every other
  const jpeg = async () => {
    const px = Buffer.alloc(8 * 8 * 3); for (let i = 0; i < px.length; i++) px[i] = randomInt(256);
    return (await sharp(px, { raw: { width: 8, height: 8, channels: 3 } }).resize(64, 64, { kernel: 'nearest' }).jpeg().toBuffer()).toString('base64');
  };
  const photo = async (user: string, ref: string, kind: string, extra: Record<string, unknown> = {}) => call(user, 'POST', `/v1/safepay/deals/${ref}/evidence`,
    { kind, mime: 'image/jpeg', data_base64: await jpeg(), captured_at: new Date().toISOString(), in_app_capture: true, location: { lat: 9.08, lng: 7.47 }, ...extra });
  const deal = async (ref: string, user = 'bob') => (await call(user, 'GET', `/v1/safepay/deals/${ref}`)).json();
  const ledgerSum = async (ref: string, account: string) => Number((await db.query<{ s: string }>(`SELECT coalesce(sum(CASE WHEN direction='credit' THEN amount_kobo ELSE -amount_kobo END),0) s
    FROM vendo_internal.safepay_ledger l JOIN vendo_internal.safepay_deals d ON d.id=l.deal_id WHERE d.ref=$1 AND account=$2`, [ref, account])).rows[0]!.s);

  // --- delivery pricing ---
  const quote = (pickup: object, dropoff: object) => call('alice', 'POST', '/v1/safepay/delivery-quote', { pickup, dropoff });
  const within = (await quote(wuse, gwarinpa)).json();
  assert.deepEqual([within.scope, within.fee_kobo, within.distance_m, within.pickup_city.name], ['within_state', 180_000, 1500, 'Abuja'], 'distance-priced with the city dispatch rates');
  assert.equal((await quote(wuse, { lat: 10.5, lng: 7.4, address: 'Somewhere in Kaduna' })).json().error.code, 'OUTSIDE_SERVICE_AREA');
  assert.equal((await quote(wuse, wuse)).json().error.code, 'SAME_LOCATION');
  const edge = (await quote(wuse, { lat: 9.5, lng: 7.4, address: 'Outside the Abuja service area, about 22 km north' })).json();
  assert.deepEqual([edge.scope, edge.dropoff_city.name], ['within_state', 'Abuja'], 'outside the drawn area but near Abuja still counts as within the state');
  assert.equal((await quote(wuse, kanoPlace)).json().error.code, 'INTERSTATE_ROUTE_UNAVAILABLE', 'no price set for this route');
  assert.equal((await call('alice', 'PUT', '/v1/admin/safepay/interstate-rates', { from_city_id: abuja, to_city_id: lagos, fee_kobo: 750_000 })).statusCode, 403, 'admins only');
  const rates = await call('admin', 'PUT', '/v1/admin/safepay/interstate-rates', { from_city_id: lagos, to_city_id: abuja, fee_kobo: 700_000 });
  assert.equal(rates.statusCode, 200, rates.body);
  await call('admin', 'PUT', '/v1/admin/safepay/interstate-rates', { from_city_id: abuja, to_city_id: lagos, fee_kobo: 750_000 });
  assert.equal((await call('admin', 'GET', '/v1/admin/safepay/interstate-rates')).json().items.length, 1, 'one price per pair, both directions');
  const inter = (await quote(wuse, ikeja)).json();
  assert.deepEqual([inter.scope, inter.fee_kobo, inter.distance_m, inter.dropoff_city.name], ['interstate', 750_000, null, 'Lagos']);
  assert.equal((await newDeal({ price_kobo: 500_000, pickup: wuse, dropoff: ikeja, delivery_paid_by: 'seller' })).json().error.code, 'DELIVERY_EXCEEDS_PRICE');

  // --- admin-set fee and limits ---
  const settings = (await call('bob', 'GET', '/v1/safepay/settings')).json();
  assert.deepEqual(settings, { fee_bps: 150, fee_min_kobo: 10_000, fee_max_kobo: 200_000, min_price_kobo: 100_000, max_price_kobo: null, inspection_hours: [24, 48, 72] }, 'no largest deal by default');
  assert.equal((await call('bob', 'PUT', '/v1/admin/safepay/settings', settings)).statusCode, 403);
  assert.equal((await call('admin', 'PUT', '/v1/admin/safepay/settings', { ...settings, fee_min_kobo: 500_000 })).statusCode, 400, 'minimum fee above the maximum');
  const changed = (await call('admin', 'PUT', '/v1/admin/safepay/settings', { ...settings, fee_bps: 200, max_price_kobo: 5_000_000, inspection_hours: [48, 12] })).json();
  assert.deepEqual(changed.inspection_hours, [12, 48]);
  // from another address, so these don't use up the deal-creation rate limit the rest of the test relies on
  const tryDeal = (body: object) => app.inject({ method: 'POST', url: '/v1/safepay/deals', remoteAddress: '10.9.9.9', headers: h('alice'), payload: {
    role: 'seller', item: { title: 'PS5 controller', description: 'White, barely used, both triggers work.', category: 'electronics' }, price_kobo: 6_500_000, fee_paid_by: 'buyer',
    inspection_hours: 24, counterparty: { name: 'Bob', phone: '0814 045 4988' }, pickup: wuse, dropoff: gwarinpa, delivery_paid_by: 'buyer', ...body } });
  assert.equal((await tryDeal({})).json().error.code, 'PRICE_OUT_OF_RANGE', '₦65,000 is over the new ₦50,000 limit');
  assert.equal((await tryDeal({ price_kobo: 50_000 })).json().error.code, 'PRICE_OUT_OF_RANGE', 'still a smallest deal');
  assert.equal((await tryDeal({ price_kobo: 4_000_000 })).json().error.code, 'INSPECTION_HOURS_NOT_OFFERED', '24 hours is no longer offered');
  const pricier = (await tryDeal({ price_kobo: 4_000_000, inspection_hours: 12 })).json();
  assert.equal(pricier.deal.fee_kobo, 80_000, '2% of ₦40,000');
  await call('alice', 'POST', `/v1/safepay/deals/${pricier.deal.ref}/cancel`);
  await call('admin', 'PUT', '/v1/admin/safepay/settings', settings);
  const big = await tryDeal({ price_kobo: 2_500_000_000 });
  assert.equal(big.statusCode, 200, big.body); // ₦25m: no largest deal
  await call('alice', 'POST', `/v1/safepay/deals/${big.json().deal.ref}/cancel`);

  // --- create and invite ---
  assert.equal((await newDeal({ counterparty: { name: 'Me', phone: alice.phone } })).json().error.code, 'SELF_DEAL');
  assert.equal((await newDeal({ price_kobo: 99_999 })).statusCode, 400);
  const created = await newDeal(); assert.equal(created.statusCode, 200, created.body);
  const { deal: d1, invite } = created.json();
  assert.equal(d1.status, 'awaiting_counterparty'); assert.equal(d1.role, 'seller'); assert.equal(d1.fee_kobo, 97_500); assert.equal(d1.buyer_pays_kobo, 6_777_500);
  assert.equal(d1.terms.accepted_by_me, true); assert.equal(d1.invite.expires_at, invite.expires_at); assert.equal(d1.invite.code, undefined, 'the code is never returned again');
  assert.equal((await db.query('SELECT 1 FROM vendo_internal.safepay_invites WHERE code_hash=$1', [invite.code])).rows.length, 0, 'only a hash is stored');
  assert.equal((await call('bob', 'GET', `/v1/safepay/deals/${d1.ref}`)).statusCode, 404, 'not a party yet');
  assert.equal((await call('alice', 'GET', `/v1/safepay/invites/${invite.code}`)).json().error.code, 'OWN_INVITE', 'the creator is told it’s their own invite');
  assert.deepEqual((await call('bob', 'GET', '/v1/safepay/invites/ZZZZZZZZ')).json().error.code, 'INVITE_NOT_FOUND');
  const preview = (await call('bob', 'GET', `/v1/safepay/invites/${invite.code.toLowerCase()}`)).json();
  assert.equal(preview.your_role, 'buyer'); assert.equal(preview.from.name, 'Alice Seller'); assert.equal(preview.buyer_pays_kobo, 6_777_500);
  assert.deepEqual(preview.delivery.pickup, { city: 'Abuja', address: null, note: null }, 'the buyer never sees the seller’s exact address');
  assert.equal(preview.delivery.dropoff.address, gwarinpa.address, 'but checks their own');
  assert.equal(d1.delivery.pickup.address, wuse.address); assert.equal(d1.delivery.dropoff.address, gwarinpa.address, 'the creator typed both');
  assert.deepEqual([d1.delivery.scope, d1.delivery.fee_kobo, d1.delivery.paid_by], ['within_state', 180_000, 'buyer']);
  assert.equal((await call('bob', 'POST', `/v1/safepay/invites/${invite.code}/accept`, { terms_hash: 'a'.repeat(64) })).json().error.code, 'TERMS_CHANGED');
  const accepted = await call('bob', 'POST', `/v1/safepay/invites/${invite.code}/accept`, { terms_hash: preview.terms.hash });
  assert.equal(accepted.statusCode, 200, accepted.body); assert.equal(accepted.json().status, 'awaiting_payment'); assert.equal(accepted.json().terms.accepted_by_them, true);
  assert.equal((await call('bob', 'GET', `/v1/safepay/invites/${invite.code}`)).json().error.code, 'INVITE_NOT_FOUND', 'a used code is gone');

  // --- funding: only from the provider's own answer ---
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${d1.ref}/pay`, { method: 'transfer' }, { 'idempotency-key': 'pay_key_one' })).json().error.code, 'BUYER_ONLY');
  const checkout = await call('bob', 'POST', `/v1/safepay/deals/${d1.ref}/pay`, { method: 'transfer' }, { 'idempotency-key': 'pay_key_one' });
  assert.equal(checkout.statusCode, 200, checkout.body); assert.equal(checkout.json().amount_kobo, 6_777_500); assert.equal(checkout.json().status, 'pending');
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${d1.ref}/pay`, { method: 'transfer' }, { 'idempotency-key': 'pay_key_one' })).json().reference, checkout.json().reference);
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${d1.ref}/pay`, { method: 'card' }, { 'idempotency-key': 'pay_key_two' })).json().reference, checkout.json().reference, 'one live checkout per deal');
  assert.equal(createCalls, 1);
  assert.equal((await deal(d1.ref)).status, 'payment_processing');
  const reference = checkout.json().reference as string;
  const raw = JSON.stringify({ event: 'charge.success', data: { reference } });
  const hook = (body = raw) => app.inject({ method: 'POST', url: '/v1/hooks/paystack', headers: { 'content-type': 'application/json', 'x-paystack-signature': createHmac('sha512', secret).update(body).digest('hex') }, payload: body });
  assert.equal((await hook()).statusCode, 200); assert.equal((await hook()).statusCode, 200);
  assert.equal((await db.query('SELECT * FROM vendo_internal.safepay_webhooks')).rows.length, 1, 'replayed webhook stored once');
  await service.process(); assert.equal((await deal(d1.ref)).status, 'payment_processing', 'a webhook alone never funds a deal');
  pay(reference, { amount: 1 }); await service.process();
  assert.equal((await db.query<{ review_reason: string }>("SELECT status,review_reason FROM vendo_internal.safepay_payments WHERE reference=$1", [reference])).rows[0]!.review_reason, 'verification_mismatch');
  assert.equal((await deal(d1.ref)).status, 'payment_processing');
  // ops clears the review and the provider now reports the right amount
  await db.query("UPDATE vendo_internal.safepay_payments SET status='pending', review_reason=NULL, last_checked_at=NULL WHERE reference=$1", [reference]);
  pay(reference);
  assert.equal((await call('alice', 'POST', `/v1/safepay/payments/${reference}/verify`)).statusCode, 404, 'only the buyer can check their payment');
  assert.equal((await call('bob', 'POST', `/v1/safepay/payments/${reference}/verify`)).json().status, 'succeeded');
  const run = await service.process(); assert.equal(run.payments_verified, 0, 'already verified by the buyer\'s check');
  assert.equal((await deal(d1.ref)).status, 'funded');
  assert.equal(await ledgerSum(d1.ref, 'customer_funds_held'), 6_777_500);
  await service.process(); await db.query('UPDATE vendo_internal.safepay_payments SET last_checked_at=NULL'); await service.process();
  assert.equal(await ledgerSum(d1.ref, 'customer_funds_held'), 6_777_500, 'verified twice, booked once');

  // --- fulfilment ---
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${d1.ref}/acknowledge`)).json().error.code, 'SELLER_ONLY');
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${d1.ref}/ready`)).json().error.code, 'DEAL_STATE_CHANGED');
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${d1.ref}/acknowledge`)).json().status, 'preparing');
  // --- photo evidence ---
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${d1.ref}/ready`)).json().error.code, 'PHOTO_REQUIRED', 'no packed-item photo yet');
  assert.equal((await photo('bob', d1.ref, 'seller_item_photo')).json().error.code, 'SELLER_ONLY');
  assert.equal((await photo('alice', d1.ref, 'seller_item_photo', { in_app_capture: false })).json().error.code, 'CAMERA_REQUIRED', 'no gallery photos for this kind');
  assert.equal((await photo('alice', d1.ref, 'seller_item_photo', { captured_at: new Date(Date.now() - 3 * HOUR).toISOString() })).json().error.code, 'PHOTO_TOO_OLD');
  assert.equal((await photo('alice', d1.ref, 'seller_item_photo', { mime: 'image/png' })).json().error.code, 'INVALID_PHOTO', 'bytes must match the type');
  const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('not really a photo')]).toString('base64');
  assert.equal((await photo('alice', d1.ref, 'seller_item_photo', { data_base64: fakeJpeg })).json().error.code, 'INVALID_PHOTO', 'a JPEG header alone isn’t a photo');
  assert.equal((await photo('alice', d1.ref, 'buyer_unboxing')).json().error.code, 'BUYER_ONLY');
  const withPhoto = await photo('alice', d1.ref, 'seller_item_photo');
  assert.equal(withPhoto.statusCode, 200, withPhoto.body);
  const ev = withPhoto.json().evidence;
  assert.equal(ev.length, 1); assert.deepEqual([ev[0].kind, ev[0].mine, ev[0].check, ev[0].in_app_capture], ['seller_item_photo', true, 'pending', true]);
  const evRow = (await db.query<{ sha256: string; storage_path: string; capture_lat: number }>('SELECT sha256,storage_path,capture_lat FROM vendo_internal.safepay_evidence WHERE id=$1', [ev[0].id])).rows[0]!;
  assert.equal(evRow.sha256, createHash('sha256').update(stored.get(evRow.storage_path)!).digest('hex'), 'the server hashed exactly what it stored');
  assert.equal(evRow.capture_lat, 9.08);
  const dup = await call('alice', 'POST', `/v1/safepay/deals/${d1.ref}/evidence`, { kind: 'seller_item_photo', mime: 'image/jpeg', data_base64: stored.get(evRow.storage_path)!.toString('base64'), captured_at: new Date().toISOString(), in_app_capture: true });
  assert.equal(dup.json().error.code, 'DUPLICATE_EVIDENCE', 'the same photo can’t be used twice');
  const buyerView = (await deal(d1.ref)).evidence[0];
  assert.equal(buyerView.mine, false, 'the buyer sees the seller’s photo'); assert.equal(buyerView.location, undefined, 'but never where it was taken');
  const link = (await call('bob', 'POST', `/v1/safepay/deals/${d1.ref}/evidence/${ev[0].id}/view`)).json();
  assert.match(link.url, /signed/); assert.equal(link.expires_in, 60);
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/VP-2026-ZZZZZZZZ/evidence/${ev[0].id}/view`)).json().error.code, 'EVIDENCE_NOT_FOUND', 'only through its own deal');
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/evidence/${ev[0].id}/view`)).statusCode, 200);
  assert.deepEqual((await db.query<{ as_staff: boolean }>('SELECT as_staff FROM vendo_internal.safepay_evidence_views ORDER BY id')).rows.map((v) => v.as_staff), [false, true], 'every view is recorded');
  await assert.rejects(() => db.query('DELETE FROM vendo_internal.safepay_evidence'), /append-only/);
  // the seller must have a verified payout account before the item goes out
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${d1.ref}/ready`)).json().error.code, 'PAYOUT_BANK_REQUIRED');
  assert.equal((await call('alice', 'GET', '/v1/safepay/payout-bank')).json(), null);
  assert.equal((await call('alice', 'PUT', '/v1/safepay/payout-bank', { bank_code: '058', account_number: '0123' })).statusCode, 400);
  const bank = (await call('alice', 'PUT', '/v1/safepay/payout-bank', { bank_code: '058', account_number: '0123456789' })).json();
  assert.deepEqual([bank.account_name, bank.last_four], ['AMINA BELLO', '6789'], 'name checked with the bank; only the last four digits are kept');
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${d1.ref}/ready`)).json().status, 'ready_for_collection');
  assert.equal((await photo('alice', d1.ref, 'seller_item_photo')).json().error.code, 'EVIDENCE_NOT_NOW', 'not after it’s marked ready');
  assert.equal((await call('bob', 'POST', `/v1/admin/safepay/deals/${d1.ref}/logistics`, { step: 'collected' })).json().error.code, 'ADMIN_REQUIRED');
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/deals/${d1.ref}/logistics`, { step: 'collected' })).json().status, 'in_transit');
  const delivered = (await call('admin', 'POST', `/v1/admin/safepay/deals/${d1.ref}/logistics`, { step: 'delivered' })).json();
  assert.equal(delivered.status, 'delivered_inspection'); assert.ok(new Date(delivered.inspection_ends_at).getTime() > Date.now() + 23 * HOUR, String(delivered.inspection_ends_at));

  // --- dispute, then refund with maker-checker ---
  const unboxing = await photo('bob', d1.ref, 'buyer_unboxing', { in_app_capture: false, captured_at: new Date(Date.now() - 2 * HOUR).toISOString() });
  assert.equal(unboxing.statusCode, 200, 'the buyer may add photos from the gallery'); assert.equal(unboxing.json().evidence.length, 2);
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${d1.ref}/dispute`, { reason: 'damaged', details: 'The left trigger is broken.' })).json().status, 'disputed');
  await service.process(); assert.equal((await deal(d1.ref)).status, 'disputed', 'nothing moves while disputed');
  const queue = (await call('admin', 'GET', '/v1/admin/safepay/deals?queue=disputes')).json().items;
  assert.deepEqual(queue.map((q: { ref: string }) => q.ref), [d1.ref]); assert.equal(queue[0].buyer, 'Bob Buyer'); assert.equal(queue[0].photos, 2);
  assert.equal((await call('bob', 'GET', '/v1/admin/safepay/deals')).statusCode, 403);
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/deals/${d1.ref}/decision`, { decision: 'refund', rationale: 'Photos at delivery show the trigger snapped.' })).json().status, 'refund_pending');
  assert.equal((await call('admin', 'GET', '/v1/admin/safepay/deals?queue=approvals')).json().items[0].awaiting_approval, 1, 'the refund waits for a second admin');
  const [ins] = (await db.query<{ id: string; status: string; amount_kobo: number }>("SELECT id,status,amount_kobo FROM vendo_internal.safepay_instructions")).rows;
  assert.equal(ins!.status, 'awaiting_approval'); assert.equal(Number(ins!.amount_kobo), 6_500_000, 'a dispute refund returns the item price only');
  await service.process(); assert.equal(refunded.length, 0, 'nothing is sent before a second approval');
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/instructions/${ins!.id}/approve`)).json().error.code, 'SECOND_APPROVER_REQUIRED');
  assert.equal((await call('admin2', 'POST', `/v1/admin/safepay/instructions/${ins!.id}/approve`)).json().status, 'approved');
  // the provider refuses it once: it shows as failed, and a person asks again (a second admin approves again)
  failRefund = true; await service.process();
  assert.equal((await call('admin', 'GET', `/v1/admin/safepay/deals/${d1.ref}`)).json().instructions[0].status, 'failed');
  assert.equal((await call('admin', 'GET', '/v1/admin/safepay/deals?queue=approvals')).json().items[0].ref, d1.ref, 'failed payouts need attention');
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/instructions/${ins!.id}/retry`)).json().status, 'awaiting_approval');
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/instructions/${ins!.id}/retry`)).json().error.code, 'INSTRUCTION_STATE_CHANGED');
  const again = (await call('admin', 'GET', `/v1/admin/safepay/deals/${d1.ref}`)).json().instructions.find((i: { status: string }) => i.status === 'awaiting_approval');
  assert.equal((await call('admin2', 'POST', `/v1/admin/safepay/instructions/${again.id}/approve`)).json().status, 'approved');
  await service.process(); await service.process();
  assert.equal(refunded.length, 1, 'sent exactly once');
  assert.equal((await deal(d1.ref)).status, 'refunded');
  assert.equal(await ledgerSum(d1.ref, 'customer_funds_held'), 0);
  assert.equal(await ledgerSum(d1.ref, 'vendo_fee_revenue'), 97_500, 'the buyer’s fee is kept');
  assert.equal(await ledgerSum(d1.ref, 'delivery_revenue'), 180_000, 'and so is the delivery they paid for');
  assert.equal(await ledgerSum(d1.ref, 'provider_clearing'), 0 - 6_777_500 + 6_500_000);

  // --- a clean deal: auto-release when the inspection time ends, unless on hold ---
  const second = (await newDeal({ fee_paid_by: 'split', price_kobo: 3_800_000, dropoff: ikeja, delivery_paid_by: 'seller' })).json();
  assert.deepEqual([second.deal.delivery.scope, second.deal.dropoff_area, second.deal.seller_gets_kobo], ['interstate', 'Lagos', 3_800_000 - 28_500 - 750_000]);
  const p2 = (await call('bob', 'GET', `/v1/safepay/invites/${second.invite.code}`)).json();
  await call('bob', 'POST', `/v1/safepay/invites/${second.invite.code}/accept`, { terms_hash: p2.terms.hash });
  const c2 = (await call('bob', 'POST', `/v1/safepay/deals/${second.deal.ref}/pay`, { method: 'card' }, { 'idempotency-key': 'pay_key_three' })).json();
  pay(c2.reference); await service.process();
  await call('alice', 'POST', `/v1/safepay/deals/${second.deal.ref}/acknowledge`); await photo('alice', second.deal.ref, 'seller_item_photo'); await call('alice', 'POST', `/v1/safepay/deals/${second.deal.ref}/ready`);
  await call('admin', 'POST', `/v1/admin/safepay/deals/${second.deal.ref}/logistics`, { step: 'collected' }); await call('admin', 'POST', `/v1/admin/safepay/deals/${second.deal.ref}/logistics`, { step: 'delivered' });
  await call('admin', 'POST', `/v1/admin/safepay/deals/${second.deal.ref}/hold`, { reason: 'Seller under review' });
  await service.process(50, new Date(Date.now() + 25 * HOUR));
  assert.equal((await deal(second.deal.ref)).status, 'delivered_inspection', 'a hold blocks release');
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${second.deal.ref}/accept-delivery`)).json().error.code, 'RELEASE_BLOCKED');
  await call('admin', 'POST', `/v1/admin/safepay/deals/${second.deal.ref}/hold`, { reason: null });
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${second.deal.ref}/dispute`, { reason: 'damaged', details: 'Box arrived dented on one side.' })).statusCode, 200, 'still inside the window in real time');
  // decide it in the seller's favour: release also needs a second approver
  await call('admin2', 'POST', `/v1/admin/safepay/deals/${second.deal.ref}/decision`, { decision: 'release', rationale: 'Item matches the agreed description.' });
  const rel = (await db.query<{ id: string }>("SELECT id FROM vendo_internal.safepay_instructions WHERE kind='release'")).rows[0]!;
  await call('admin', 'POST', `/v1/admin/safepay/instructions/${rel.id}/approve`);
  await service.process();
  const settled = await deal(second.deal.ref, 'alice');
  assert.equal(settled.status, 'settled');
  assert.equal(await ledgerSum(second.deal.ref, 'customer_funds_held'), 0);
  assert.equal(await ledgerSum(second.deal.ref, 'vendo_fee_revenue'), settled.fee_kobo, 'the fee is Vendo revenue, the rest went to the seller');
  assert.equal(await ledgerSum(second.deal.ref, 'delivery_revenue'), 750_000, 'delivery is booked separately');
  assert.equal((await deal(second.deal.ref)).delivery.pickup.address, null, 'the buyer sees only the seller’s city');
  assert.equal(await ledgerSum(second.deal.ref, 'provider_clearing'), 0 - settled.buyer_pays_kobo + settled.seller_gets_kobo);

  // --- auto-release without a dispute ---
  const third = (await newDeal()).json();
  const p3 = (await call('bob', 'GET', `/v1/safepay/invites/${third.invite.code}`)).json();
  await call('bob', 'POST', `/v1/safepay/invites/${third.invite.code}/accept`, { terms_hash: p3.terms.hash });
  const c3 = (await call('bob', 'POST', `/v1/safepay/deals/${third.deal.ref}/pay`, { method: 'ussd' }, { 'idempotency-key': 'pay_key_four' })).json();
  pay(c3.reference); await service.process();
  await call('alice', 'POST', `/v1/safepay/deals/${third.deal.ref}/acknowledge`); await photo('alice', third.deal.ref, 'seller_item_photo'); await call('alice', 'POST', `/v1/safepay/deals/${third.deal.ref}/ready`);

  // --- the rider job: a within-state deal gets a normal, already-paid dispatch order once the seller marks it ready ---
  const ready3 = await deal(third.deal.ref, 'alice');
  assert.equal(ready3.status, 'ready_for_collection');
  const job = ready3.rider_job;
  assert.match(job.shipment_code, /^[0-9A-HJ-NP-Z]{6}$/); assert.equal(job.status, 'searching_rider'); assert.equal(job.rider, null);
  const order = (await db.query<{ customer_id: string; payment_status: string; quote: { total_kobo: number; delivery_fee_kobo: number; receiver: { phone: string }; pickup: { note: string } } }>('SELECT * FROM public.orders WHERE id=$1', [job.order_id])).rows[0]!;
  assert.deepEqual([order.customer_id, order.payment_status, order.quote.total_kobo, order.quote.receiver.phone], [bob.id, 'paid', ready3.delivery.fee_kobo, bob.phone], 'the buyer is the customer; delivery is already paid');
  assert.match(order.quote.pickup.note, new RegExp(`Write ${job.shipment_code} on the package`));
  assert.equal((await call('bob', 'GET', '/v1/orders')).statusCode, 200);
  const orders = new PostgresOrderRepository(pool), dispatch = new PostgresDispatchRepository(pool);
  assert.equal((await orders.cancellation(bob.id, job.order_id)).reason, 'SAFEPAY_DELIVERY', 'the buyer can’t cancel the delivery order for a refund');
  // a rider accepts (matching is tested elsewhere): assign directly
  await db.query("UPDATE public.orders SET assigned_rider_id=$2, status='rider_assigned' WHERE id=$1", [job.order_id, rider.id]);
  assert.equal((await service.process()).rider_assigned_notices, 1);
  assert.equal((await service.process()).rider_assigned_notices, 0, 'told once per rider');
  const told = (await db.query<{ profile_id: string; title: string; body: string; safepay_ref: string }>("SELECT profile_id,title,body,safepay_ref FROM public.notifications WHERE dedupe_key=$1 ORDER BY title", [`safepay:${third.deal.ref}:rider:${rider.id}`])).rows;
  assert.deepEqual(told.map((n) => [n.profile_id, n.title, n.safepay_ref]), [[alice.id, 'A rider is coming for your item', third.deal.ref], [bob.id, 'A rider was assigned', third.deal.ref]]);
  assert.match(told[0]!.body, new RegExp(job.shipment_code), 'the seller is reminded of the shipment code');
  const riderPhoto = async (kind: string, extra: Record<string, unknown> = {}) => call('rider', 'POST', `/v1/rider/safepay/jobs/${job.order_id}/evidence`, { kind, mime: 'image/jpeg', data_base64: await jpeg(), captured_at: new Date().toISOString(), in_app_capture: true, ...extra });
  assert.deepEqual((await call('rider', 'GET', `/v1/rider/safepay/jobs/${job.order_id}`)).json(), { ref: third.deal.ref, shipment_code: job.shipment_code, item: 'PS5 controller', photos: { coded: 0, delivery: 0 }, needs: 'rider_coded_photo' });
  assert.equal((await call('alice', 'GET', `/v1/rider/safepay/jobs/${job.order_id}`)).json().error.code, 'FORBIDDEN', 'riders only');
  await assert.rejects(() => orders.riderAction(rider.id, job.order_id, 'picked_up'), /coded photo/, 'no pickup without the coded photo');
  assert.equal((await riderPhoto('delivery_photo')).json().error.code, 'EVIDENCE_NOT_NOW');
  assert.equal((await riderPhoto('rider_coded_photo', { in_app_capture: false })).statusCode, 400, 'camera only');
  // near-duplicate: the seller's photo from the first deal, shrunk, re-saved and brightened, is flagged (not refused)
  const original = stored.get(evRow.storage_path)!;
  const reused = (await sharp(original).resize(48, 48).modulate({ brightness: 1.1 }).jpeg({ quality: 60 }).toBuffer()).toString('base64');
  assert.notEqual(reused, original.toString('base64'));
  assert.equal((await riderPhoto('rider_coded_photo', { data_base64: reused })).json().needs, null, 'a look-alike is accepted');
  const flagged = (await call('admin', 'GET', `/v1/admin/safepay/deals/${third.deal.ref}`)).json().photos as { kind: string; similar_to: { deal_ref: string; kind: string; distance: number } | null }[];
  const coded = flagged.find((p) => p.kind === 'rider_coded_photo')!;
  assert.equal(coded.similar_to?.deal_ref, d1.ref, 'staff see which deal it looks like');
  assert.equal(coded.similar_to?.kind, 'seller_item_photo');
  assert.ok(coded.similar_to!.distance <= 6);
  assert.ok(flagged.filter((p) => p.kind !== 'rider_coded_photo').every((p) => p.similar_to === null), 'different photos aren’t flagged');
  const listed = (await call('admin', 'GET', '/v1/admin/safepay/deals?queue=all')).json().items as { ref: string; similar_photos: number }[];
  assert.equal(listed.find((d) => d.ref === third.deal.ref)?.similar_photos, 1);
  assert.equal(listed.find((d) => d.ref === d1.ref)?.similar_photos, 0, 'the earlier photo isn’t marked; the new one points to it');
  await orders.riderAction(rider.id, job.order_id, 'picked_up');
  assert.equal((await service.process()).rider_jobs_collected, 1);
  const transit = await deal(third.deal.ref);
  assert.equal(transit.status, 'in_transit'); assert.equal(transit.rider_job.rider.phone, rider.phone);
  await orders.riderAction(rider.id, job.order_id, 'on_the_way');
  const handover = codes.decrypt(job.order_id, (await db.query<{ encrypted_code: string }>('SELECT encrypted_code FROM vendo_internal.dispatch_delivery_codes WHERE order_id=$1', [job.order_id])).rows[0]!.encrypted_code);
  await assert.rejects(() => dispatch.complete(rider.id, job.order_id, codes.hash(job.order_id, handover)), /delivery photo/, 'no handover without the delivery photo');
  assert.equal((await riderPhoto('delivery_photo')).statusCode, 200);
  assert.equal(await dispatch.complete(rider.id, job.order_id, codes.hash(job.order_id, handover)), 'delivered');
  assert.equal((await service.process()).rider_jobs_delivered, 1);
  const arrived = await deal(third.deal.ref);
  assert.equal(arrived.status, 'delivered_inspection'); assert.ok(arrived.inspection_ends_at);
  assert.deepEqual(arrived.evidence.map((e: { kind: string }) => e.kind), ['seller_item_photo', 'rider_coded_photo', 'delivery_photo']);
  const staffView = (await call('admin', 'GET', `/v1/admin/safepay/deals/${third.deal.ref}`)).json();
  assert.deepEqual(staffView.photos.map((p: { by: string }) => p.by), ['seller', 'rider', 'rider'], 'staff see who took each photo');
  assert.equal(staffView.shipment_code, job.shipment_code);
  const before = released.length;
  const swept = await service.process(50, new Date(Date.now() + 25 * HOUR));
  assert.equal(swept.auto_released, 1); assert.equal(released.length, before + 1);
  assert.equal((await deal(third.deal.ref)).status, 'settled');
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${third.deal.ref}/dispute`, { reason: 'other', details: 'Changed my mind about this.' })).json().error.code, 'DEAL_STATE_CHANGED');

  // --- photo retention: off unless a period is set; then files of closed deals go, rows and hashes stay ---
  const removed: string[] = [];
  const purgeStorage = { ...storage, async remove(path: string) { removed.push(path); stored.delete(path); } };
  assert.equal(await new SafePayService(safepay, provider, { storage: purgeStorage, codeSecret }).purgePhotos(50, new Date(Date.now() + 400 * 24 * HOUR)), 0, 'no period set: nothing is deleted');
  const keeper = new SafePayService(safepay, provider, { storage: purgeStorage, codeSecret, photoRetentionDays: 90 });
  assert.equal(await keeper.purgePhotos(50, new Date(Date.now() + 30 * 24 * HOUR)), 0, 'not yet 90 days');
  const gone = await keeper.purgePhotos(50, new Date(Date.now() + 91 * 24 * HOUR));
  assert.ok(gone >= 3, 'the settled deal’s photos'); assert.equal(removed.length, gone);
  const purgedId = (await db.query<{ evidence_id: string }>('SELECT evidence_id FROM vendo_internal.safepay_evidence_purges LIMIT 1')).rows[0]!.evidence_id;
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/evidence/${purgedId}/view`)).json().error.code, 'PHOTO_DELETED');
  assert.equal((await db.query('SELECT 1 FROM vendo_internal.safepay_evidence WHERE id=$1', [purgedId])).rows.length, 1, 'the record and hash stay');
  assert.equal(await keeper.purgePhotos(50, new Date(Date.now() + 91 * 24 * HOUR)), 0, 'each file once');

  // --- cancel, expiry, late payment after cancel ---
  const fourth = (await newDeal()).json();
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${fourth.deal.ref}/cancel`)).json().status, 'cancelled');
  assert.equal((await call('bob', 'GET', `/v1/safepay/invites/${fourth.invite.code}`)).json().error.code, 'INVITE_NOT_FOUND');
  const fifth = (await newDeal()).json();
  assert.equal((await service.process(50, new Date(Date.now() + 73 * HOUR))).expired, 1);
  assert.equal((await deal(fifth.deal.ref, 'alice')).status, 'expired');
  const sixth = (await newDeal()).json();
  const p6 = (await call('bob', 'GET', `/v1/safepay/invites/${sixth.invite.code}`)).json();
  await call('bob', 'POST', `/v1/safepay/invites/${sixth.invite.code}/accept`, { terms_hash: p6.terms.hash });
  const c6 = (await call('bob', 'POST', `/v1/safepay/deals/${sixth.deal.ref}/pay`, { method: 'card' }, { 'idempotency-key': 'pay_key_five' })).json();
  assert.equal((await service.process(50, new Date(Date.now() + 31 * 60_000))).payments_reverted, 1, 'abandoned checkout goes back to waiting for payment');
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${sixth.deal.ref}/cancel`)).json().status, 'cancelled');
  pay(c6.reference); await db.query('UPDATE vendo_internal.safepay_payments SET last_checked_at=NULL'); await service.process();
  const late = await deal(sixth.deal.ref);
  assert.equal(late.status, 'refund_pending', 'money that arrives after a cancel is refunded, not lost');
  const lateIns = (await db.query<{ status: string; amount_kobo: string }>("SELECT i.status,i.amount_kobo FROM vendo_internal.safepay_instructions i JOIN vendo_internal.safepay_deals d ON d.id=i.deal_id WHERE d.ref=$1", [sixth.deal.ref])).rows[0]!;
  assert.deepEqual([lateIns.status, Number(lateIns.amount_kobo)], ['awaiting_approval', late.buyer_pays_kobo], 'nothing was provided, so everything goes back');

  // --- own delivery: the seller sends it another way, anywhere, with no Vendo delivery fee ---
  const maiduguri = { lat: 11.83, lng: 13.15, address: 'Baga Road, Maiduguri, Borno, Nigeria' }; // far from every Vendo city
  const ownCreated = await app.inject({ method: 'POST', url: '/v1/safepay/deals', remoteAddress: '10.9.9.8', headers: h('alice'), payload: {
    role: 'seller', item: { title: 'Ankara fabric', description: 'Six yards, cotton, never cut.', category: 'fashion' }, price_kobo: 2_000_000, fee_paid_by: 'buyer',
    inspection_hours: 24, counterparty: { name: 'Bob', phone: '0814 045 4988' }, pickup: wuse, dropoff: maiduguri, delivery_paid_by: 'seller', delivery_method: 'own' } });
  assert.equal(ownCreated.statusCode, 200, ownCreated.body);
  const { deal: own, invite: ownInvite } = ownCreated.json();
  assert.deepEqual([own.delivery.method, own.delivery.scope, own.delivery.fee_kobo, own.delivery.paid_by], ['own', null, 0, 'buyer'], 'no Vendo delivery fee, even outside Vendo’s cities');
  assert.equal(own.dropoff_area, 'Maiduguri, Borno', 'an area from the address where there’s no Vendo city');
  assert.equal(own.buyer_pays_kobo, 2_000_000 + own.fee_kobo);
  const ownPreview = (await call('bob', 'GET', `/v1/safepay/invites/${ownInvite.code}`)).json();
  assert.equal(ownPreview.delivery.method, 'own');
  assert.equal((await call('bob', 'POST', `/v1/safepay/invites/${ownInvite.code}/accept`, { terms_hash: ownPreview.terms.hash })).json().status, 'awaiting_payment');
  assert.equal((await call('alice', 'GET', `/v1/safepay/deals/${own.ref}`)).json().delivery.dropoff.address, maiduguri.address, 'the creator typed it');
  const ownCheckout = (await call('bob', 'POST', `/v1/safepay/deals/${own.ref}/pay`, { method: 'card' }, { 'idempotency-key': 'pay_key_own' })).json();
  pay(ownCheckout.reference); await call('bob', 'POST', `/v1/safepay/payments/${ownCheckout.reference}/verify`);
  assert.equal((await deal(own.ref)).status, 'funded');
  await call('alice', 'POST', `/v1/safepay/deals/${own.ref}/acknowledge`);
  assert.equal((await photo('alice', own.ref, 'seller_item_photo')).statusCode, 200);
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${own.ref}/ready`)).json().error.code, 'OWN_DELIVERY');
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${d1.ref}/sent`, { courier: 'GIG Logistics' })).json().error.code, 'VENDO_DELIVERS');
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${own.ref}/sent`, { courier: 'GIG Logistics' })).json().error.code, 'SELLER_ONLY');
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${own.ref}/received`)).json().error.code, 'DEAL_STATE_CHANGED', 'not sent yet');
  const sent = (await call('alice', 'POST', `/v1/safepay/deals/${own.ref}/sent`, { courier: 'GIG Logistics', tracking: 'GIG-55012' })).json();
  assert.equal(sent.status, 'in_transit'); assert.deepEqual(sent.delivery.courier, { name: 'GIG Logistics', tracking: 'GIG-55012' });
  assert.equal((await db.query('SELECT 1 FROM public.orders o JOIN vendo_internal.safepay_deals d ON d.id=o.safepay_deal_id WHERE d.ref=$1', [own.ref])).rows.length, 0, 'no Vendo rider job');
  assert.deepEqual((await deal(own.ref)).delivery.courier, { name: 'GIG Logistics', tracking: 'GIG-55012' }, 'the buyer sees how it was sent');
  assert.equal((await call('alice', 'POST', `/v1/safepay/deals/${own.ref}/received`)).json().error.code, 'BUYER_ONLY');
  const ownArrived = (await call("bob", "POST", `/v1/safepay/deals/${own.ref}/received`)).json();
  assert.equal(ownArrived.status, "delivered_inspection"); assert.ok(new Date(ownArrived.inspection_ends_at).getTime() > Date.now() + 23 * HOUR);
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${own.ref}/accept-delivery`)).json().status, 'release_pending');
  const ownSummary = (await call('admin', 'GET', '/v1/admin/safepay/deals?queue=all')).json().items.find((i: { ref: string }) => i.ref === own.ref);
  assert.deepEqual([ownSummary.delivery_method, ownSummary.delivery_scope], ['own', null]);

  // --- paid by bank transfer to Vendo's account: staff confirm what they see in the bank app ---
  const transferDeal = async (title: string) => {
    // started by the buyer this time; the seller accepts
    const made = (await app.inject({ method: 'POST', url: '/v1/safepay/deals', remoteAddress: '10.9.9.7', headers: h('bob'), payload: {
      role: 'buyer', item: { title, description: 'Brand new, sealed in the box.', category: 'electronics' }, price_kobo: 2_000_000, fee_paid_by: 'buyer',
      inspection_hours: 24, counterparty: { name: 'Alice', phone: '0814 446 1726' }, pickup: wuse, dropoff: maiduguri, delivery_paid_by: 'seller', delivery_method: 'own' } })).json();
    assert.ok(made.invite, JSON.stringify(made));
    // invite lookups are limited per address; these come from their own
    const preview = (await app.inject({ url: `/v1/safepay/invites/${made.invite.code}`, remoteAddress: '10.9.9.6', headers: h('alice') })).json();
    assert.ok(preview.terms, JSON.stringify(preview));
    await call('alice', 'POST', `/v1/safepay/invites/${made.invite.code}/accept`, { terms_hash: preview.terms.hash });
    return made.deal as { ref: string; buyer_pays_kobo: number };
  };
  const t1 = await transferDeal('Bluetooth speaker');
  const checkoutsBefore = createCalls;
  const opened = await call('bob', 'POST', `/v1/safepay/deals/${t1.ref}/bank-transfer`, undefined, { 'idempotency-key': 'bank_key_one' });
  assert.equal(opened.statusCode, 200, opened.body);
  const tr = opened.json();
  assert.match(tr.code, /^VD[A-Z0-9]{6}$/); assert.equal(tr.status, 'awaiting'); assert.equal(tr.amount_kobo, t1.buyer_pays_kobo);
  assert.deepEqual(tr.account, { bank_name: 'Moniepoint MFB', account_number: '0123456789', account_name: 'Vendo Ltd' });
  assert.equal(createCalls, checkoutsBefore, 'no online checkout for a transfer');
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${t1.ref}/bank-transfer`, undefined, { 'idempotency-key': 'bank_key_two' })).json().code, tr.code, 'one open transfer per payment');
  assert.equal((await call('alice', 'GET', `/v1/bank-transfers/${tr.id}`)).statusCode, 404, 'only the payer sees it');
  assert.equal((await call('bob', 'POST', `/v1/bank-transfers/${tr.id}/sent`, { sender_name: 'Bob Buyer' })).json().status, 'checking');
  await service.process(50, new Date(Date.now() + 31 * 60_000));
  assert.equal((await deal(t1.ref)).status, 'payment_processing', 'a transfer the buyer says they sent isn’t abandoned while staff check');
  const transferQueue = (await call('admin', 'GET', '/v1/admin/bank-transfers')).json().items as { id: string; code: string; item: string; deal_ref: string; sender_name: string }[];
  assert.deepEqual(transferQueue.map((q) => [q.code, q.item, q.deal_ref, q.sender_name]), [[tr.code, 'Bluetooth speaker', t1.ref, 'Bob Buyer']]);
  assert.equal((await call('bob', 'GET', '/v1/admin/bank-transfers')).json().error.code, 'ADMIN_REQUIRED');
  assert.equal((await call('admin', 'POST', `/v1/admin/bank-transfers/${tr.id}/confirm`, { amount_kobo: tr.amount_kobo - 100, bank_reference: 'MNP-000111' })).json().error.code, 'AMOUNT_MISMATCH');
  assert.equal((await deal(t1.ref)).status, 'payment_processing', 'nothing changes on a wrong amount');
  const ok = await call('admin', 'POST', `/v1/admin/bank-transfers/${tr.id}/confirm`, { amount_kobo: tr.amount_kobo, bank_reference: 'MNP-000111' });
  assert.equal(ok.statusCode, 200, ok.body); assert.match(ok.json().outcome, /deal is paid/);
  assert.equal((await deal(t1.ref)).status, 'funded');
  assert.equal((await call('bob', 'GET', `/v1/bank-transfers/${tr.id}`)).json().status, 'confirmed');
  assert.equal((await call('admin', 'POST', `/v1/admin/bank-transfers/${tr.id}/confirm`, { amount_kobo: tr.amount_kobo, bank_reference: 'MNP-000111' })).json().error.code, 'ALREADY_CONFIRMED');

  // the same bank transfer can't pay twice; money that arrives after a cancel is sent back by hand
  const t2 = await transferDeal('Phone case');
  const tr2 = (await call('bob', 'POST', `/v1/safepay/deals/${t2.ref}/bank-transfer`, undefined, { 'idempotency-key': 'bank_key_three' })).json();
  assert.equal((await service.process(50, new Date(Date.now() + 31 * 60_000))).payments_reverted, 1, 'not sent in time: back to waiting for payment');
  assert.equal((await call('bob', 'POST', `/v1/safepay/deals/${t2.ref}/cancel`)).json().status, 'cancelled');
  assert.equal((await call('admin', 'POST', `/v1/admin/bank-transfers/${tr2.id}/confirm`, { amount_kobo: tr2.amount_kobo, bank_reference: 'MNP-000111' })).json().error.code, 'BANK_REFERENCE_USED');
  const late2 = (await call('admin', 'POST', `/v1/admin/bank-transfers/${tr2.id}/confirm`, { amount_kobo: tr2.amount_kobo, bank_reference: 'MNP-000222' })).json();
  assert.match(late2.outcome, /refund was set up/);
  assert.equal((await deal(t2.ref)).status, 'refund_pending');
  const ins2 = (await db.query<{ id: string }>("SELECT i.id FROM vendo_internal.safepay_instructions i JOIN vendo_internal.safepay_deals d ON d.id=i.deal_id WHERE d.ref=$1", [t2.ref])).rows[0]!;
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/instructions/${ins2.id}/bank-transfer`, { bank_reference: 'MNP-R-1' })).json().error.code, 'INSTRUCTION_NOT_APPROVED');
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/instructions/${ins2.id}/approve`)).statusCode, 200);
  const refundsBefore = refunded.length; await service.process();
  assert.equal(refunded.length, refundsBefore, 'a transfer payment isn’t refunded through the card provider');
  assert.equal((await call('admin', 'POST', `/v1/admin/safepay/instructions/${ins2.id}/bank-transfer`, { bank_reference: 'MNP-R-1' })).json().status, 'confirmed');
  assert.equal((await deal(t2.ref)).status, 'refunded');

  // a transfer that never arrived: rejected, and the buyer is told
  const t3 = await transferDeal('Desk lamp');
  const tr3 = (await call('bob', 'POST', `/v1/safepay/deals/${t3.ref}/bank-transfer`, undefined, { 'idempotency-key': 'bank_key_four' })).json();
  await call('bob', 'POST', `/v1/bank-transfers/${tr3.id}/sent`, {});
  assert.equal((await call('admin', 'POST', `/v1/admin/bank-transfers/${tr3.id}/reject`, { reason: 'No transfer with this code reached the account.' })).json().status, 'rejected');
  assert.equal((await call('bob', 'GET', `/v1/bank-transfers/${tr3.id}`)).json().status, 'rejected');
  assert.equal((await db.query("SELECT 1 FROM public.notifications WHERE profile_id=$1 AND dedupe_key=$2", [bob.id, `bank-transfer-rejected:${tr3.id}`])).rows.length, 1);
  // and the buyer can still pay online for the same payment
  const online = (await call('bob', 'POST', `/v1/safepay/deals/${t3.ref}/pay`, { method: 'card' }, { 'idempotency-key': 'pay_key_after_transfer' })).json();
  assert.ok(online.authorization_url, 'switching to online payment gets a checkout');

  // --- every admin action shows in the audit log ---
  const audited = new Set((await db.query<{ action: string }>("SELECT action FROM vendo_internal.admin_actions WHERE action LIKE 'safepay_%'")).rows.map((a) => a.action));
  for (const action of ['safepay_settings_changed', 'safepay_interstate_rate_set', 'safepay_marked_collected', 'safepay_marked_delivered', 'safepay_dispute_refund', 'safepay_refund_approved', 'safepay_refund_retried', 'safepay_photo_viewed'])
    assert.ok(audited.has(action), `${action} is in the audit log`);

  // --- the ledger is append-only and every journal balances ---
  await assert.rejects(() => db.query("UPDATE vendo_internal.safepay_ledger SET amount_kobo=1"), /append-only/);
  await assert.rejects(() => db.query("DELETE FROM vendo_internal.safepay_events"), /append-only/);
  const dealId = (await db.query<{ id: string }>('SELECT id FROM vendo_internal.safepay_deals LIMIT 1')).rows[0]!.id;
  await assert.rejects(() => db.exec(`BEGIN; INSERT INTO vendo_internal.safepay_ledger(journal_id,deal_id,account,direction,amount_kobo,source) VALUES('${randomUUID()}','${dealId}','provider_clearing','debit',5,'reversal'); COMMIT;`), /does not balance/);
  await db.exec('ROLLBACK').catch(() => {});
  const unbalanced = (await db.query('SELECT journal_id FROM vendo_internal.safepay_ledger GROUP BY journal_id HAVING sum(CASE WHEN direction=\'debit\' THEN amount_kobo ELSE -amount_kobo END)<>0')).rows;
  assert.equal(unbalanced.length, 0);
  // --- notifications: both people hear about each step, never about their own action; tapping opens the deal ---
  const inbox = async (id: string, ref: string) => (await db.query<{ title: string; safepay_ref: string }>("SELECT title,safepay_ref FROM public.notifications WHERE profile_id=$1 AND kind='safepay' AND safepay_ref=$2 ORDER BY created_at", [id, ref])).rows.map((n) => n.title);
  const sellerHeard = await inbox(alice.id, third.deal.ref), buyerHeard = await inbox(bob.id, third.deal.ref);
  for (const title of ['Your Vendo Pay deal was accepted', 'Payment secured', 'Item collected', 'Item delivered', 'Payment released']) assert.ok(sellerHeard.includes(title), `seller: ${title}`);
  for (const title of ['Payment confirmed', 'Your item is packed', 'Your item is on its way', 'Delivered: check it now', 'Checking time ended']) assert.ok(buyerHeard.includes(title), `buyer: ${title}`);
  assert.ok(!sellerHeard.includes('Your item is packed'), 'the seller isn’t told about their own step');
  const disputeHeard = await inbox(alice.id, d1.ref);
  assert.ok(disputeHeard.includes('The buyer reported a problem') && disputeHeard.includes('Dispute decided'));
  assert.ok((await inbox(bob.id, d1.ref)).includes('Dispute decided: refund'));
  const outbox = (await db.query<{ n: number }>("SELECT count(*)::int n FROM vendo_internal.notification_outbox o JOIN public.notifications n ON n.id=o.notification_id WHERE n.kind='safepay'")).rows[0]!.n;
  assert.ok(outbox > 0, 'queued for delivery');
  // every status change is audited
  const events = (await db.query<{ n: number }>('SELECT count(*)::int n FROM vendo_internal.safepay_events')).rows[0]!.n;
  assert.ok(events > 30);
  // an unknown Vendo Pay reference in a signed webhook is ignored, not stored
  const stray = JSON.stringify({ event: 'charge.success', data: { reference: `VD-SP-${randomUUID()}` } });
  assert.equal((await hook(stray)).statusCode, 200);
  assert.equal((await db.query('SELECT * FROM vendo_internal.safepay_webhooks')).rows.length, 1);
});
