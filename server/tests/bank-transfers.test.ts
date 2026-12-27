import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { buildApp } from '../src/app.js';
import { readEnv } from '../src/config/env.js';
import { PostgresProfileRepository } from '../src/modules/users/repository.js';
import { PostgresPaymentRepository } from '../src/modules/payments/repository.js';
import { PaymentService } from '../src/modules/payments/service.js';
import { PostgresBankTransferRepository } from '../src/modules/bank-transfers/repository.js';
import type { PaymentGateway } from '../src/modules/payments/schema.js';
import { fixtures, alice, bob } from './helpers.js';

const bank = { BANK_TRANSFER_BANK_NAME: 'Moniepoint MFB', BANK_TRANSFER_ACCOUNT_NUMBER: '0123456789', BANK_TRANSFER_ACCOUNT_NAME: 'Vendo Ltd' };

test('Bank transfer settings: all three together, a 10-digit account number', () => {
  assert.doesNotThrow(() => readEnv({ NODE_ENV: 'test', ...bank }));
  assert.doesNotThrow(() => readEnv({ NODE_ENV: 'test' }), 'off when none are set');
  assert.throws(() => readEnv({ NODE_ENV: 'test', BANK_TRANSFER_ACCOUNT_NUMBER: '0123456789' }), /together/);
  assert.throws(() => readEnv({ NODE_ENV: 'test', ...bank, BANK_TRANSFER_ACCOUNT_NUMBER: '12345' }), /10-digit/);
});

test('Wallet top-up by bank transfer: staff confirm, wallet credited once, never from the customer’s word', async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role; GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;`);
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(file, dir), 'utf8'));
  const query = (sql: string, values?: unknown[]) => db.query(sql, values), pool = { query, connect: async () => ({ query, release() {} }) } as unknown as pg.Pool;
  const profiles = new PostgresProfileRepository(pool), payments = new PostgresPaymentRepository(pool);
  const admin = { id: randomUUID(), phone: '+2348011111111' };
  for (const user of [alice, bob, admin]) {
    await db.query('INSERT INTO auth.users(id) VALUES($1)', [user.id]);
    await profiles.bootstrap(user.id, user.phone); await profiles.setName(user.id, user === alice ? 'Ada' : 'Ops'); await profiles.setEmail(user.id, `${user.id}@example.com`);
  }
  await db.query("UPDATE public.profiles SET role='admin' WHERE id=$1", [admin.id]);

  // the online provider: counts how often it's asked, and never has a payment
  let verifies = 0, checkouts = 0;
  const gateway: PaymentGateway = {
    name: 'test',
    async initialize(intent) { checkouts++; return { reference: intent.reference, authorization_url: 'https://checkout.test/x', access_code: 'ac' }; },
    async verify() { verifies++; throw new Error('not paid'); },
    async verifyRefund() { throw new Error('unused'); },
  };
  const fixture = fixtures(), authenticate = fixture.dependencies.auth.authenticate;
  fixture.dependencies.auth.authenticate = async (token) => token === 'admin' ? admin : authenticate(token);
  const deps = { ...fixture.dependencies, profiles, payments, paymentGateway: gateway, bankTransfers: new PostgresBankTransferRepository(pool) };
  const off = await buildApp(readEnv({ NODE_ENV: 'test' }), deps); t.after(() => off.close());
  assert.deepEqual((await off.inject({ url: '/v1/bank-transfers/account', headers: { authorization: 'Bearer alice' } })).json(), { enabled: false, account: null });
  assert.equal((await off.inject({ method: 'POST', url: '/v1/payments/bank-transfers', headers: { authorization: 'Bearer alice', 'idempotency-key': 'bank_topup_0' }, payload: { amount_kobo: 500_000 } })).json().error.code, 'BANK_TRANSFER_NOT_AVAILABLE');

  const app = await buildApp(readEnv({ NODE_ENV: 'test', ...bank }), deps); t.after(() => app.close());
  const call = (user: string, method: 'GET'|'POST', url: string, payload?: object, extra: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${user}`, ...extra }, ...(payload ? { payload } : {}) });
  assert.equal((await call('alice', 'GET', '/v1/bank-transfers/account')).json().account.account_number, '0123456789');

  const opened = await call('alice', 'POST', '/v1/payments/bank-transfers', { amount_kobo: 500_000 }, { 'idempotency-key': 'bank_topup_1' });
  assert.equal(opened.statusCode, 200, opened.body);
  const tr = opened.json();
  assert.deepEqual([tr.status, tr.purpose, tr.amount_kobo], ['awaiting', 'top_up', 500_000]);
  assert.equal(checkouts, 0, 'no online checkout');
  assert.equal((await call('alice', 'POST', '/v1/payments/bank-transfers', { amount_kobo: 500_000 }, { 'idempotency-key': 'bank_topup_1' })).json().id, tr.id, 'retrying returns the same transfer');
  assert.equal((await call('bob', 'GET', `/v1/bank-transfers/${tr.id}`)).statusCode, 404);

  // the worker doesn't ask the online provider about it
  await new PaymentService(payments, gateway).process();
  assert.equal(verifies, 0);

  // time runs out before "I've sent it": expired for the customer, and in staff's expired list, not the waiting one
  await db.query("UPDATE vendo_internal.bank_transfers SET expires_at=now()-interval '1 minute' WHERE id=$1", [tr.id]);
  assert.equal((await call('alice', 'GET', `/v1/bank-transfers/${tr.id}`)).json().status, 'expired');
  assert.deepEqual((await call('admin', 'GET', '/v1/admin/bank-transfers')).json().items, []);
  assert.equal((await call('admin', 'GET', '/v1/admin/bank-transfers?queue=expired')).json().items[0].id, tr.id);
  // coming back gives the same code with fresh time
  const again = (await call('alice', 'POST', '/v1/payments/bank-transfers', { amount_kobo: 500_000 }, { 'idempotency-key': 'bank_topup_1' })).json();
  assert.deepEqual([again.id, again.code, again.status], [tr.id, tr.code, 'awaiting']);

  assert.equal((await call('alice', 'POST', `/v1/bank-transfers/${tr.id}/sent`, { sender_name: 'Ada Lovelace' })).json().status, 'checking');
  const wallet = async () => (await call('alice', 'GET', '/v1/wallet')).json().balance_kobo as number;
  assert.equal(await wallet(), 0, 'saying it was sent credits nothing');
  const [item] = (await call('admin', 'GET', '/v1/admin/bank-transfers')).json().items;
  assert.deepEqual([item.code, item.item, item.sender_name, item.customer.name, item.paid_elsewhere], [tr.code, 'Wallet top-up', 'Ada Lovelace', 'Ada', false]);

  assert.equal((await call('alice', 'POST', `/v1/admin/bank-transfers/${tr.id}/confirm`, { amount_kobo: 500_000, bank_reference: 'MNP-1' })).json().error.code, 'ADMIN_REQUIRED');
  assert.equal((await call('admin', 'POST', `/v1/admin/bank-transfers/${tr.id}/confirm`, { amount_kobo: 400_000, bank_reference: 'MNP-1' })).json().error.code, 'AMOUNT_MISMATCH');
  const ok = await call('admin', 'POST', `/v1/admin/bank-transfers/${tr.id}/confirm`, { amount_kobo: 500_000, bank_reference: 'MNP-1' });
  assert.equal(ok.statusCode, 200, ok.body); assert.match(ok.json().outcome, /wallet was credited/);
  assert.equal(await wallet(), 500_000);
  assert.equal((await call('alice', 'GET', `/v1/bank-transfers/${tr.id}`)).json().status, 'confirmed');
  assert.equal((await call('admin', 'POST', `/v1/admin/bank-transfers/${tr.id}/confirm`, { amount_kobo: 500_000, bank_reference: 'MNP-1' })).json().error.code, 'ALREADY_CONFIRMED');
  assert.equal(await wallet(), 500_000, 'credited once');
  assert.equal((await call('alice', 'POST', '/v1/payments/bank-transfers', { amount_kobo: 500_000 }, { 'idempotency-key': 'bank_topup_1' })).json().error.code, 'ALREADY_PAID');

  // one bank transfer can't pay for two things
  const second = (await call('alice', 'POST', '/v1/payments/bank-transfers', { amount_kobo: 200_000 }, { 'idempotency-key': 'bank_topup_2' })).json();
  assert.notEqual(second.code, tr.code);
  assert.equal((await call('admin', 'POST', `/v1/admin/bank-transfers/${second.id}/confirm`, { amount_kobo: 200_000, bank_reference: 'MNP-1' })).json().error.code, 'BANK_REFERENCE_USED');
  assert.equal((await call('admin', 'POST', `/v1/admin/bank-transfers/${second.id}/reject`, { reason: 'Nothing arrived with this code.' })).json().status, 'rejected');
  assert.equal((await call('alice', 'GET', `/v1/bank-transfers/${second.id}`)).json().reject_reason, 'Nothing arrived with this code.');
  assert.equal((await call('alice', 'POST', `/v1/bank-transfers/${second.id}/sent`, {})).json().error.code, 'TRANSFER_REJECTED');
  assert.equal(await wallet(), 500_000);

  const audited = (await db.query<{ action: string }>("SELECT action FROM vendo_internal.admin_actions WHERE action LIKE 'bank_transfer_%' ORDER BY created_at")).rows.map((r) => r.action);
  assert.deepEqual(audited, ['bank_transfer_confirmed', 'bank_transfer_rejected']);
});
