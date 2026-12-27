import { randomInt, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { ApiError } from '../../lib/errors.js';
import { NEAR_DUPLICATE_BITS } from './photo-hash.js';
import type { PaymentMethod } from '../payments/schema.js';
import {
  buyerShare, canMove, dealFee, fundedStatuses, dealSchema, dealTotals, termsHash,
  cameraOnlyKinds, type Actor, type CreateDeal, type EvidenceKind, type Deal, type DealStatus, type DeliveryCity, type DealDelivery, type InvitePreview, type Place, type ProviderCharge, type ProviderResult,
  type SafePayIntent, type SafePayRepository, type TermsBody, type SafePaySettings, DEFAULT_SETTINGS, type AdminQueue, type AdminDealSummary, type RiderJob, type RiderEvidenceUpload,
} from './schema.js';

type Row = {
  id: string; ref: string; created_by: string; buyer_id: string | null; seller_id: string | null;
  counterparty_name: string; counterparty_phone: string; title: string; description: string; category: string;
  price_kobo: string | number; fee_kobo: string | number; fee_paid_by: 'buyer'|'seller'|'split'; inspection_hours: number;
  pickup_area: string; dropoff_area: string; pickup: Place; dropoff: Place; delivery_scope: 'within_state'|'interstate'|null;
  delivery_method: 'vendo'|'own'; own_courier: string | null; own_tracking: string | null;
  distance_m: number | null; delivery_fee_kobo: string | number; delivery_paid_by: 'buyer'|'seller'|'split'; status: DealStatus; terms_version: number; inspection_ends_at: Date | null;
  hold_reason: string | null; shipment_code: string | null; pickup_city_id: string | null; dropoff_city_id: string | null; created_at: Date;
};
type Evidence = { id: string; kind: EvidenceKind; storage_path: string; mime: string; bytes: number; sha256: string; phash?: string | null; captured_at: string; location?: { lat: number; lng: number } | undefined; device_id?: string | undefined; in_app_capture: boolean };
type Client = pg.PoolClient;

const notFound = () => new ApiError(404, 'DEAL_NOT_FOUND', 'Deal not found.');
// Unknown, expired, revoked and used codes all get this same answer, so codes can't be probed.
const inviteGone = () => new ApiError(404, 'INVITE_NOT_FOUND', 'That invite code isn’t valid or has expired.');
// only the creator can get this answer, and they already know the code is theirs
const ownInvite = () => new ApiError(409, 'OWN_INVITE', 'This is the invite for your own deal. Send the code to the other person; they enter it in their Vendo app.');
const moved = () => new ApiError(409, 'DEAL_STATE_CHANGED', 'This deal has moved on. Refresh and try again.');
const REF_CHARS = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const newRef = () => `VP-${new Date().getUTCFullYear()}-${Array.from({ length: 8 }, () => REF_CHARS[randomInt(REF_CHARS.length)]).join('')}`;
const PAYMENT_ABANDON_MINUTES = 30;
const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
const newShipmentCode = () => Array.from({ length: 6 }, () => REF_CHARS[randomInt(REF_CHARS.length)]).join('');
/** deal statuses after which nothing more can happen; photo retention counts from the last of these events */
const CLOSED: readonly DealStatus[] = ['settled', 'refunded', 'cancelled', 'expired'];

const payment = (r: Record<string, unknown>): SafePayIntent => ({
  id: r.id as string, deal_id: r.deal_id as string, buyer_id: r.buyer_id as string, reference: r.reference as string,
  method: r.method as PaymentMethod, amount_kobo: Number(r.amount_kobo), email: r.email as string,
  status: r.status as SafePayIntent['status'], authorization_url: (r.authorization_url as string | null) ?? null, access_code: (r.access_code as string | null) ?? null,
});

export class PostgresSafePayRepository implements SafePayRepository {
  constructor(private readonly pool: pg.Pool) {}

  private async tx<T>(run: (client: Client) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await run(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }

  private async lock(client: Client, ref: string): Promise<Row> {
    const row = (await client.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE ref=$1 FOR UPDATE', [ref])).rows[0];
    if (!row) throw notFound();
    return row;
  }

  /** The deal as one of its two people; anyone else gets "not found". */
  private async lockAs(client: Client, userId: string, ref: string, role?: 'buyer'|'seller'): Promise<Row> {
    const row = await this.lock(client, ref);
    const mine = row.buyer_id === userId ? 'buyer' : row.seller_id === userId ? 'seller' : null;
    if (!mine) throw notFound();
    if (role && mine !== role) throw new ApiError(403, role === 'buyer' ? 'BUYER_ONLY' : 'SELLER_ONLY', `Only the ${role} can do this.`);
    return row;
  }

  /** The only way a status changes: checked against the transition table, audited in the same transaction. */
  private async move(client: Client, row: Row, to: DealStatus, actor: Actor, reason: string, extra: { inspection_ends_at?: Date } = {}) {
    if (!canMove(row.status, to)) throw moved();
    await client.query(`UPDATE vendo_internal.safepay_deals SET status=$2, updated_at=now(), inspection_ends_at=COALESCE($3, inspection_ends_at) WHERE id=$1`, [row.id, to, extra.inspection_ends_at ?? null]);
    await client.query('INSERT INTO vendo_internal.safepay_events(deal_id,from_status,to_status,actor_id,source,reason) VALUES($1,$2,$3,$4,$5,$6)', [row.id, row.status, to, actor.id, actor.source, reason]);
    const from = row.status;
    row.status = to;
    if (extra.inspection_ends_at) row.inspection_ends_at = extra.inspection_ends_at;
    await this.notify(client, row, from, actor, reason);
  }

  /**
   * Tells the buyer and seller what just happened, through the normal inbox, push and messaging outbox. The person
   * who made the change isn't told about their own action. Tapping opens the deal (`safepay_ref`).
   */
  private async notify(client: Client, row: Row, from: DealStatus, actor: Actor, reason: string) {
    const t = this.totals(row), item = row.title, hours = row.inspection_hours;
    const byDispute = reason.startsWith('dispute_decided');
    type Msg = [string | null, string, string];
    const buyer = (title: string, body: string): Msg => [row.buyer_id, title, body];
    const seller = (title: string, body: string): Msg => [row.seller_id, title, body];
    const messages: Msg[] = ({
      awaiting_payment: from !== 'awaiting_counterparty' ? [] : row.created_by === row.seller_id
        ? [seller('Your Vendo Pay deal was accepted', `The buyer accepted the terms for ${item}. Waiting for them to pay.`)]
        : [buyer('The seller accepted your deal', `Pay for ${item} to start. Vendo holds the money until you accept the item.`)],
      funded: [
        seller('Payment secured', `The buyer paid for ${item}. Vendo is holding ${naira(t.seller_gets_kobo)} for you. Pack the item now.`),
        buyer('Payment confirmed', `Vendo is holding your money for ${item} until you accept the item.`),
      ],
      ready_for_collection: [buyer('Your item is packed', `The seller packed ${item}.${row.delivery_scope === 'within_state' ? ' A rider will collect it soon.' : ''}`)],
      in_transit: row.delivery_method === 'own' ? [buyer('Your item was sent', `The seller sent ${item} with ${row.own_courier ?? 'their courier'}${row.own_tracking ? ` (tracking: ${row.own_tracking})` : ''}. When it arrives, tap “I’ve received it” in the app.`)] : [buyer('Your item is on its way', `${item} has been picked up and is on its way to you.`), seller('Item collected', `${item} was picked up from you.`)],
      delivered_inspection: [
        buyer('Delivered: check it now', `You have ${hours} hours to check ${item}. Accept it or report a problem; otherwise payment goes to the seller.`),
        seller('Item delivered', `${item} was delivered. You’re paid when the buyer accepts it, or after ${hours} hours.`),
      ],
      disputed: [
        seller('The buyer reported a problem', `Payment for ${item} is on hold while Vendo reviews it. You can add photos in the app.`),
        buyer('We got your report', `Payment for ${item} is on hold while Vendo reviews it.`),
      ],
      release_pending: byDispute
        ? [seller('Dispute decided in your favour', `Your payment for ${item} is being released.`), buyer('Dispute decided', `Vendo decided the seller is paid for ${item}. Open the deal to see why.`)]
        : reason === 'inspection_window_ended' ? [buyer('Checking time ended', `Payment for ${item} is being released to the seller.`)] : [],
      settled: [seller('Payment released', `${naira(t.seller_gets_kobo)} for ${item} is on its way to you.`)],
      refund_pending: byDispute
        ? [buyer('Dispute decided: refund', `Vendo is refunding ${naira(Number(row.price_kobo))} for ${item}.`), seller('Dispute decided', `Vendo decided to refund the buyer for ${item}. Open the deal to see why.`)]
        : [buyer('Refund on its way', `Your payment for ${item} is being refunded.`)],
      refunded: [buyer('Refund sent', `Your refund for ${item} has been sent.`)],
      cancelled: [buyer('Deal cancelled', `${item} was cancelled. No money was taken.`), seller('Deal cancelled', `${item} was cancelled.`)],
      expired: [[row.created_by, 'Invite expired', `Nobody joined ${item} in time. Start a new deal if you still want to.`] as Msg],
    } as Record<string, Msg[]>)[row.status] ?? [];
    for (const [to, title, body] of messages) {
      if (!to || to === actor.id) continue;
      const key = `safepay:${row.ref}:${row.status}`;
      await client.query('SELECT vendo_internal.notify($1,$2,$3,$4,$5)', [to, key, 'safepay', title, body]);
      await client.query('UPDATE public.notifications SET safepay_ref=$3 WHERE profile_id=$1 AND dedupe_key=$2', [to, key, row.ref]);
    }
  }

  /** One balanced journal. The deferred trigger rejects the commit if it doesn't balance. */
  private async post(client: Client, dealId: string, source: 'funding'|'release'|'refund', lines: { account: string; direction: 'debit'|'credit'; amount: number }[]) {
    const debits = lines.filter((l) => l.direction === 'debit').reduce((s, l) => s + l.amount, 0);
    const credits = lines.filter((l) => l.direction === 'credit').reduce((s, l) => s + l.amount, 0);
    if (debits !== credits) throw new Error('Unbalanced Vendo Pay journal');
    const journal = randomUUID();
    for (const l of lines.filter((x) => x.amount > 0)) {
      await client.query('INSERT INTO vendo_internal.safepay_ledger(journal_id,deal_id,account,direction,amount_kobo,source) VALUES($1,$2,$3,$4,$5,$6)', [journal, dealId, l.account, l.direction, l.amount, source]);
    }
  }

  private totals(row: Row) { return dealTotals(Number(row.price_kobo), Number(row.fee_kobo), row.fee_paid_by, Number(row.delivery_fee_kobo), row.delivery_paid_by); }

  /**
   * Delivery as `viewer` may see it. The rider and the person a place belongs to see the exact address
   * (the creator typed both, so sees both); everyone else sees only its city. `null` viewer: staff, sees all.
   */
  private deliveryView(row: Row, viewer: string | null) {
    // pickup belongs to the seller, drop-off to the buyer. Before the invitee joins, their side's id is still empty,
    // so "not the other party" identifies them.
    const own = (side: 'pickup'|'dropoff') => {
      if (viewer === null || viewer === row.created_by) return true;
      const owner = side === 'pickup' ? row.seller_id : row.buyer_id, other = side === 'pickup' ? row.buyer_id : row.seller_id;
      if (owner ? viewer === owner : viewer !== other) return true;
      // own delivery: the seller ships it, so they need the buyer's address once the buyer has paid
      return side === 'dropoff' && row.delivery_method === 'own' && viewer === row.seller_id && fundedStatuses.includes(row.status);
    };
    const place = (side: 'pickup'|'dropoff') => {
      const p = row[side], city = side === 'pickup' ? row.pickup_area : row.dropoff_area;
      return own(side) ? { city, address: p.address, note: p.note || null } : { city, address: null, note: null };
    };
    return { method: row.delivery_method, scope: row.delivery_scope, fee_kobo: Number(row.delivery_fee_kobo), paid_by: row.delivery_paid_by, distance_m: row.distance_m, pickup: place('pickup'), dropoff: place('dropoff'),
      courier: row.own_courier ? { name: row.own_courier, tracking: row.own_tracking } : null };
  }

  private async blockers(client: Client, row: Row): Promise<string[]> {
    const found: string[] = [];
    if (row.hold_reason) found.push('hold');
    if ((await client.query("SELECT 1 FROM vendo_internal.safepay_disputes WHERE deal_id=$1 AND status='under_review'", [row.id])).rows[0]) found.push('open_dispute');
    if ((await client.query("SELECT 1 FROM vendo_internal.safepay_instructions WHERE deal_id=$1 AND kind='refund' AND status NOT IN ('failed','cancelled')", [row.id])).rows[0]) found.push('refund');
    return found;
  }

  private async instruct(client: Client, row: Row, kind: 'release'|'refund', reason: string, requestedBy: string | null) {
    if (kind === 'release') {
      const blocked = await this.blockers(client, row);
      if (blocked.length) throw new ApiError(409, 'RELEASE_BLOCKED', `Payment can’t be released while there is: ${blocked.join(', ')}.`);
    }
    // automatic release after a clean inspection needs no approver; anything a person asked for, or any refund, does
    const status = requestedBy === null && kind === 'release' ? 'approved' : 'awaiting_approval';
    await client.query(`INSERT INTO vendo_internal.safepay_instructions(deal_id,kind,amount_kobo,idempotency_key,status,reason,requested_by) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [row.id, kind, this.instructionAmount(row, kind, reason), `vp-${kind}-${randomUUID()}`, status, reason, requestedBy]);
  }

  /**
   * A release pays the seller their share (fee and delivery stay with Vendo). A refund after a dispute returns the
   * item price only: the buyer's share of the Vendo Pay fee and of delivery is kept, because the service was provided.
   * Money that arrived after a cancellation goes back in full: nothing was provided.
   */
  private instructionAmount(row: Row, kind: 'release'|'refund', reason: string) {
    const t = this.totals(row);
    if (kind === 'release') return t.seller_gets_kobo;
    return reason.startsWith('dispute_decided') ? Number(row.price_kobo) : t.buyer_pays_kobo;
  }

  private async profile(client: Client, id: string) {
    return (await client.query<{ name: string | null; phone: string | null; email: string | null; status: string }>('SELECT name,phone,email,status FROM public.profiles WHERE id=$1', [id])).rows[0];
  }

  private termsBody(row: Row, version: number): TermsBody {
    const t = this.totals(row);
    return { version, policy: 'safepay-terms-2026-12', ref: row.ref, item: { title: row.title, description: row.description, category: row.category },
      price_kobo: Number(row.price_kobo), fee_kobo: Number(row.fee_kobo), fee_paid_by: row.fee_paid_by, buyer_pays_kobo: t.buyer_pays_kobo, seller_gets_kobo: t.seller_gets_kobo,
      inspection_hours: row.inspection_hours, pickup_area: row.pickup_area, dropoff_area: row.dropoff_area,
      delivery: { scope: row.delivery_scope, fee_kobo: Number(row.delivery_fee_kobo), paid_by: row.delivery_paid_by, distance_m: row.distance_m, pickup: row.pickup, dropoff: row.dropoff,
        ...(row.delivery_method === 'own' ? { method: 'own' as const } : {}) } };
  }

  private async serialize(client: Client | pg.Pool, row: Row, userId: string, staff = false): Promise<Deal> {
    const role = row.buyer_id === userId ? 'buyer' : 'seller';
    const otherId = role === 'buyer' ? row.seller_id : row.buyer_id;
    const other = otherId ? (await client.query<{ name: string | null; phone: string | null }>('SELECT name,phone FROM public.profiles WHERE id=$1', [otherId])).rows[0] : null;
    const terms = (await client.query<{ hash: string }>('SELECT hash FROM vendo_internal.safepay_terms WHERE deal_id=$1 AND version=$2', [row.id, row.terms_version])).rows[0]!;
    const accepted = (await client.query<{ user_id: string }>('SELECT user_id FROM vendo_internal.safepay_acceptances WHERE deal_id=$1 AND version=$2', [row.id, row.terms_version])).rows.map((r) => r.user_id);
    const invite = row.status === 'awaiting_counterparty' && row.created_by === userId
      ? (await client.query<{ expires_at: Date }>('SELECT expires_at FROM vendo_internal.safepay_invites WHERE deal_id=$1 AND revoked_at IS NULL AND accepted_at IS NULL', [row.id])).rows[0] : undefined;
    const dispute = (await client.query('SELECT reason,details,status,decision,opened_at FROM vendo_internal.safepay_disputes WHERE deal_id=$1', [row.id])).rows[0];
    const pay = role === 'buyer' ? (await client.query("SELECT reference,method,status,authorization_url FROM vendo_internal.safepay_payments WHERE deal_id=$1 ORDER BY (status='succeeded') DESC, created_at DESC LIMIT 1", [row.id])).rows[0] : undefined;
    const evidence = (await client.query<{ id: string; kind: EvidenceKind; captured_at: Date; received_at: Date; uploader_id: string; in_app_capture: boolean }>(
      'SELECT id,kind,captured_at,received_at,uploader_id,in_app_capture FROM vendo_internal.safepay_evidence WHERE deal_id=$1 ORDER BY received_at, id', [row.id])).rows;
    const events = (await client.query<{ occurred_at: Date; from_status: string | null; to_status: string; source: string; reason: string }>('SELECT occurred_at,from_status,to_status,source,reason FROM vendo_internal.safepay_events WHERE deal_id=$1 ORDER BY id', [row.id])).rows;
    const job = (await client.query<{ id: string; status: string; name: string | null; phone: string | null }>(
      'SELECT o.id,o.status,p.name,p.phone FROM public.orders o LEFT JOIN public.profiles p ON p.id=o.assigned_rider_id WHERE o.safepay_deal_id=$1', [row.id])).rows[0];
    const t = this.totals(row);
    return dealSchema.parse({
      ref: row.ref, role, status: row.status,
      item: { title: row.title, description: row.description, category: row.category },
      price_kobo: Number(row.price_kobo), fee_kobo: Number(row.fee_kobo), fee_paid_by: row.fee_paid_by, ...t,
      inspection_hours: row.inspection_hours, inspection_ends_at: row.inspection_ends_at?.toISOString() ?? null,
      counterparty: other ? { name: other.name ?? 'Vendo user', phone: other.phone ?? '' } : { name: row.counterparty_name, phone: row.counterparty_phone },
      pickup_area: row.pickup_area, dropoff_area: row.dropoff_area, delivery: this.deliveryView(row, staff ? null : userId),
      terms: { version: row.terms_version, hash: terms.hash, accepted_by_me: accepted.includes(userId), accepted_by_them: !!otherId && accepted.includes(otherId) },
      invite: invite ? { expires_at: invite.expires_at.toISOString() } : null,
      on_hold: !!row.hold_reason,
      rider_job: job ? { order_id: job.id, status: job.status, shipment_code: row.shipment_code, rider: job.phone ? { name: job.name ?? 'Vendo rider', phone: job.phone } : null } : null,
      evidence: evidence.map((e) => ({ id: e.id, kind: e.kind, captured_at: e.captured_at.toISOString(), received_at: e.received_at.toISOString(), mine: e.uploader_id === userId, in_app_capture: e.in_app_capture, check: 'pending' as const })),
      dispute: dispute ? { reason: dispute.reason, details: dispute.details, status: dispute.status, decision: dispute.decision ?? null, opened_at: (dispute.opened_at as Date).toISOString() } : null,
      payment: pay ? { reference: pay.reference, method: pay.method, status: pay.status, authorization_url: pay.authorization_url ?? null } : null,
      events: events.map((e) => ({ at: e.occurred_at.toISOString(), from: e.from_status, to: e.to_status, source: e.source, reason: e.reason })),
      created_at: row.created_at.toISOString(),
    });
  }

  async create(userId: string, input: CreateDeal, delivery: DealDelivery, invite: { codeHash: string; expiresAt: Date }) {
    return this.tx(async (client) => {
      const me = await this.profile(client, userId);
      if (me?.phone && me.phone === input.counterparty.phone) throw new ApiError(409, 'SELF_DEAL', 'You can’t start a deal with yourself.');
      const settings = await this.readSettings(client, true);
      if (input.price_kobo < settings.min_price_kobo) throw new ApiError(400, 'PRICE_OUT_OF_RANGE', `The lowest Vendo Pay price is ${naira(settings.min_price_kobo)}.`);
      if (settings.max_price_kobo !== null && input.price_kobo > settings.max_price_kobo)
        throw new ApiError(400, 'PRICE_OUT_OF_RANGE', `Vendo Pay deals must be between ${naira(settings.min_price_kobo)} and ${naira(settings.max_price_kobo)}.`);
      if (!settings.inspection_hours.includes(input.inspection_hours))
        throw new ApiError(400, 'INSPECTION_HOURS_NOT_OFFERED', `Choose a checking time of ${settings.inspection_hours.join(', ')} hours.`);
      const fee = dealFee(input.price_kobo, settings);
      const row = (await client.query<Row>(`INSERT INTO vendo_internal.safepay_deals(ref,created_by,buyer_id,seller_id,counterparty_name,counterparty_phone,title,description,category,
          price_kobo,fee_kobo,fee_paid_by,inspection_hours,pickup_area,dropoff_area,pickup,dropoff,pickup_city_id,dropoff_city_id,
          delivery_scope,distance_m,delivery_fee_kobo,delivery_paid_by,delivery_method,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,'awaiting_counterparty') RETURNING *`,
        [newRef(), userId, input.role === 'buyer' ? userId : null, input.role === 'seller' ? userId : null, input.counterparty.name, input.counterparty.phone,
          input.item.title, input.item.description, input.item.category, input.price_kobo, fee, input.fee_paid_by, input.inspection_hours, delivery.pickup_area, delivery.dropoff_area,
          JSON.stringify(input.pickup), JSON.stringify(input.dropoff), delivery.pickup_city_id, delivery.dropoff_city_id,
          delivery.scope, delivery.distance_m, delivery.fee_kobo, delivery.method === 'own' ? 'buyer' : input.delivery_paid_by, delivery.method])).rows[0]!;
      const body = this.termsBody(row, 1), hash = termsHash(body);
      await client.query('INSERT INTO vendo_internal.safepay_terms(deal_id,version,body,hash) VALUES($1,1,$2,$3)', [row.id, JSON.stringify(body), hash]);
      await client.query('INSERT INTO vendo_internal.safepay_acceptances(deal_id,version,user_id,hash) VALUES($1,1,$2,$3)', [row.id, userId, hash]);
      await client.query('INSERT INTO vendo_internal.safepay_invites(deal_id,code_hash,expires_at) VALUES($1,$2,$3)', [row.id, invite.codeHash, invite.expiresAt]);
      await client.query("INSERT INTO vendo_internal.safepay_events(deal_id,from_status,to_status,actor_id,source,reason) VALUES($1,NULL,'awaiting_counterparty',$2,'customer','deal_created')", [row.id, userId]);
      return this.serialize(client, row, userId);
    });
  }

  private async readSettings(client: Client | pg.Pool, share = false): Promise<SafePaySettings> {
    const r = (await client.query(`SELECT * FROM vendo_internal.safepay_settings WHERE id${share ? ' FOR SHARE' : ''}`)).rows[0];
    if (!r) return DEFAULT_SETTINGS;
    return { fee_bps: r.fee_bps, fee_min_kobo: Number(r.fee_min_kobo), fee_max_kobo: Number(r.fee_max_kobo), min_price_kobo: Number(r.min_price_kobo), max_price_kobo: r.max_price_kobo === null ? null : Number(r.max_price_kobo),
      inspection_hours: [...(r.inspection_hours as number[])].sort((a, b) => a - b) };
  }
  settings() { return this.readSettings(this.pool); }
  async saveSettings(adminId: string, s: SafePaySettings) {
    return this.tx(async (client) => {
      await this.adminCheck(client, adminId);
      const hours = [...s.inspection_hours].sort((a, b) => a - b);
      await client.query(`INSERT INTO vendo_internal.safepay_settings(id,fee_bps,fee_min_kobo,fee_max_kobo,min_price_kobo,max_price_kobo,inspection_hours,updated_by,updated_at)
        VALUES(true,$1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT(id) DO UPDATE SET fee_bps=$1,fee_min_kobo=$2,fee_max_kobo=$3,min_price_kobo=$4,max_price_kobo=$5,inspection_hours=$6,updated_by=$7,updated_at=now()`,
        [s.fee_bps, s.fee_min_kobo, s.fee_max_kobo, s.min_price_kobo, s.max_price_kobo, hours, adminId]);
      await client.query("INSERT INTO vendo_internal.admin_actions(actor_id,action,target_id,reason) VALUES($1,'safepay_settings_changed',$1,$2)", [adminId, `Vendo Pay fee ${s.fee_bps / 100}% (${naira(s.fee_min_kobo)}–${naira(s.fee_max_kobo)}), deals from ${naira(s.min_price_kobo)}${s.max_price_kobo === null ? ' (no largest)' : ` to ${naira(s.max_price_kobo)}`}, checking ${hours.join('/')} h`]);
      return this.readSettings(client);
    });
  }

  async payoutBank(userId: string) {
    const r = (await this.pool.query('SELECT bank_code,last_four,account_name,updated_at FROM vendo_internal.safepay_payout_banks WHERE profile_id=$1', [userId])).rows[0];
    return r ? { bank_code: r.bank_code, last_four: r.last_four, account_name: r.account_name, updated_at: (r.updated_at as Date).toISOString() } : null;
  }
  async savePayoutBank(userId: string, b: { bank_code: string; last_four: string; account_name: string; recipient_code: string }) {
    await this.pool.query(`INSERT INTO vendo_internal.safepay_payout_banks(profile_id,bank_code,last_four,account_name,recipient_code) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(profile_id) DO UPDATE SET bank_code=$2,last_four=$3,account_name=$4,recipient_code=$5,updated_at=now()`, [userId, b.bank_code, b.last_four, b.account_name, b.recipient_code]);
    return (await this.payoutBank(userId))!;
  }

  /** A failed release or refund (e.g. a closed bank account) is asked for again; a second admin must approve it. */
  async retryInstruction(adminId: string, id: string) {
    return this.tx(async (client) => {
      const ins = (await client.query<{ deal_id: string; kind: 'release'|'refund'; status: string; amount_kobo: string; reason: string }>('SELECT deal_id,kind,status,amount_kobo,reason FROM vendo_internal.safepay_instructions WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!ins) throw new ApiError(404, 'INSTRUCTION_NOT_FOUND', 'Instruction not found.');
      const row = (await client.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE id=$1 FOR UPDATE', [ins.deal_id])).rows[0]!;
      await this.adminCheck(client, adminId, row);
      if (ins.status !== 'failed') throw new ApiError(409, 'INSTRUCTION_STATE_CHANGED', 'Only a failed payment can be retried.');
      if ((await client.query("SELECT 1 FROM vendo_internal.safepay_instructions WHERE deal_id=$1 AND kind=$2 AND status NOT IN ('failed','cancelled')", [ins.deal_id, ins.kind])).rows[0])
        throw new ApiError(409, 'INSTRUCTION_STATE_CHANGED', 'This payment was already asked for again.');
      await client.query("UPDATE vendo_internal.safepay_instructions SET status='cancelled' WHERE id=$1", [id]);
      await client.query(`INSERT INTO vendo_internal.safepay_instructions(deal_id,kind,amount_kobo,idempotency_key,status,reason,requested_by) VALUES($1,$2,$3,$4,'awaiting_approval',$5,$6)`,
        [ins.deal_id, ins.kind, ins.amount_kobo, `vp-${ins.kind}-${randomUUID()}`, ins.reason, adminId]);
      await client.query("INSERT INTO vendo_internal.safepay_events(deal_id,from_status,to_status,actor_id,source,reason) VALUES($1,$2,$2,$3,'admin',$4)", [row.id, row.status, adminId, `${ins.kind}_retried`]);
      await this.audit(client, adminId, `safepay_${ins.kind}_retried`, row.id, `${row.ref}: asked again for the failed ${ins.kind} of ${naira(Number(ins.amount_kobo))}`);
      return { status: 'awaiting_approval' };
    });
  }

  async deliveryCities(): Promise<DeliveryCity[]> {
    return (await this.pool.query<DeliveryCity>('SELECT id,name,service_polygon,base_fare_kobo,per_km_rate_kobo,minimum_delivery_fee_kobo FROM public.cities WHERE is_active ORDER BY name')).rows;
  }

  async interstateRate(a: string, b: string) {
    const row = (await this.pool.query<{ fee_kobo: string }>('SELECT fee_kobo FROM vendo_internal.safepay_interstate_rates WHERE is_active AND least(from_city_id,to_city_id)=least($1::uuid,$2::uuid) AND greatest(from_city_id,to_city_id)=greatest($1::uuid,$2::uuid)', [a, b])).rows[0];
    return row ? Number(row.fee_kobo) : null;
  }

  async interstateRates() {
    return (await this.pool.query<{ id: string; from_id: string; from_name: string; to_id: string; to_name: string; fee_kobo: string; is_active: boolean; updated_at: Date }>(
      `SELECT r.id, f.id AS from_id, f.name AS from_name, t.id AS to_id, t.name AS to_name, r.fee_kobo, r.is_active, r.updated_at
       FROM vendo_internal.safepay_interstate_rates r JOIN public.cities f ON f.id=r.from_city_id JOIN public.cities t ON t.id=r.to_city_id ORDER BY f.name, t.name`)).rows
      .map((r) => ({ id: r.id, from_city: { id: r.from_id, name: r.from_name }, to_city: { id: r.to_id, name: r.to_name }, fee_kobo: Number(r.fee_kobo), is_active: r.is_active, updated_at: r.updated_at.toISOString() }));
  }

  async setInterstateRate(adminId: string, fromCityId: string, toCityId: string, feeKobo: number, active: boolean) {
    await this.tx(async (client) => {
      await this.adminCheck(client, adminId);
      if (fromCityId === toCityId) throw new ApiError(400, 'SAME_CITY', 'Choose two different cities.');
      if ((await client.query('SELECT id FROM public.cities WHERE id = ANY($1::uuid[])', [[fromCityId, toCityId]])).rows.length !== 2) throw new ApiError(400, 'CITY_NOT_FOUND', 'Choose existing cities.');
      await client.query(`INSERT INTO vendo_internal.safepay_interstate_rates(from_city_id,to_city_id,fee_kobo,is_active,updated_by) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT (least(from_city_id,to_city_id), greatest(from_city_id,to_city_id)) DO UPDATE SET fee_kobo=EXCLUDED.fee_kobo, is_active=EXCLUDED.is_active, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [fromCityId, toCityId, feeKobo, active, adminId]);
      const names = (await client.query<{ id: string; name: string }>('SELECT id,name FROM public.cities WHERE id = ANY($1::uuid[])', [[fromCityId, toCityId]])).rows;
      const name = (id: string) => names.find((c) => c.id === id)?.name ?? id;
      await this.audit(client, adminId, 'safepay_interstate_rate_set', fromCityId, `Vendo Pay delivery ${name(fromCityId)} ↔ ${name(toCityId)}: ${naira(feeKobo)}${active ? '' : ' (switched off)'}`);
    });
  }

  async list(userId: string) {
    const rows = (await this.pool.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE buyer_id=$1 OR seller_id=$1 ORDER BY created_at DESC LIMIT 100', [userId])).rows;
    return Promise.all(rows.map((r) => this.serialize(this.pool, r, userId)));
  }

  async get(userId: string, ref: string) {
    const row = (await this.pool.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE ref=$1 AND (buyer_id=$2 OR seller_id=$2)', [ref, userId])).rows[0];
    if (!row) throw notFound();
    return this.serialize(this.pool, row, userId);
  }

  async adminGet(ref: string) {
    const row = (await this.pool.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE ref=$1', [ref])).rows[0];
    if (!row) throw notFound();
    const viewer = row.buyer_id ?? row.created_by;
    const deal = await this.serialize(this.pool, row, viewer, true);
    const instructions = (await this.pool.query('SELECT id,kind,amount_kobo,status,reason,requested_by,approved_by,provider_ref,created_at,approved_at,confirmed_at FROM vendo_internal.safepay_instructions WHERE deal_id=$1 ORDER BY created_at', [row.id])).rows
      .map((i) => ({ ...i, amount_kobo: Number(i.amount_kobo) }));
    const ledger = (await this.pool.query('SELECT journal_id,account,direction,amount_kobo,source,posted_at FROM vendo_internal.safepay_ledger WHERE deal_id=$1 ORDER BY id', [row.id])).rows
      .map((l) => ({ ...l, amount_kobo: Number(l.amount_kobo) }));
    const person = async (id: string | null) => {
      if (!id) return null;
      const p = (await this.pool.query<{ name: string | null; phone: string | null }>('SELECT name,phone FROM public.profiles WHERE id=$1', [id])).rows[0];
      return { id, name: p?.name ?? 'Vendo user', phone: p?.phone ?? '' };
    };
    // who took each photo, and where (staff only); whether the file is still stored
    const photos = (await this.pool.query(`SELECT e.id,e.kind,e.uploader_id,e.captured_at,e.received_at,e.in_app_capture,e.capture_lat,e.capture_lng,e.bytes,
        (pu.evidence_id IS NOT NULL) AS deleted, pr.name AS uploader_name, pr.role AS uploader_role,
        e.similar_distance, se.id AS similar_id, se.kind AS similar_kind, sd.ref AS similar_ref
      FROM vendo_internal.safepay_evidence e JOIN public.profiles pr ON pr.id=e.uploader_id
      LEFT JOIN vendo_internal.safepay_evidence se ON se.id=e.similar_to LEFT JOIN vendo_internal.safepay_deals sd ON sd.id=se.deal_id
      LEFT JOIN vendo_internal.safepay_evidence_purges pu ON pu.evidence_id=e.id WHERE e.deal_id=$1 ORDER BY e.received_at, e.id`, [row.id])).rows
      .map((e) => ({ id: e.id, kind: e.kind, by: e.uploader_id === row.buyer_id ? 'buyer' : e.uploader_id === row.seller_id ? 'seller' : e.uploader_role === 'rider' ? 'rider' : 'staff',
        by_name: e.uploader_name ?? null, captured_at: (e.captured_at as Date).toISOString(), received_at: (e.received_at as Date).toISOString(),
        in_app_capture: e.in_app_capture, location: e.capture_lat === null ? null : { lat: e.capture_lat, lng: e.capture_lng }, bytes: e.bytes, deleted: e.deleted,
        similar_to: e.similar_id ? { evidence_id: e.similar_id, deal_ref: e.similar_ref, kind: e.similar_kind, distance: e.similar_distance } : null }));
    const dispute = (await this.pool.query('SELECT reason,details,status,decision,rationale,decided_by,decided_at,opened_at FROM vendo_internal.safepay_disputes WHERE deal_id=$1', [row.id])).rows[0] ?? null;
    return { ...deal, buyer_id: row.buyer_id, seller_id: row.seller_id, pickup_city_id: row.pickup_city_id, buyer: await person(row.buyer_id), seller: await person(row.seller_id),
      hold_reason: row.hold_reason, shipment_code: row.shipment_code, photos, dispute_detail: dispute, instructions, ledger,
      // paid by bank transfer to Vendo's account: a refund is sent back by hand, then recorded
      paid_by_bank_transfer: Boolean((await this.pool.query("SELECT 1 FROM vendo_internal.safepay_payments WHERE deal_id=$1 AND status='succeeded' AND provider_id LIKE 'manual:%'", [row.id])).rows[0]) };
  }

  async regenerateInvite(userId: string, ref: string, invite: { codeHash: string; expiresAt: Date }) {
    await this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref);
      if (row.created_by !== userId || row.status !== 'awaiting_counterparty') throw moved();
      await client.query('UPDATE vendo_internal.safepay_invites SET revoked_at=now() WHERE deal_id=$1 AND revoked_at IS NULL AND accepted_at IS NULL', [row.id]);
      await client.query('INSERT INTO vendo_internal.safepay_invites(deal_id,code_hash,expires_at) VALUES($1,$2,$3)', [row.id, invite.codeHash, invite.expiresAt]);
    });
  }

  private async liveInvite(client: Client | pg.Pool, codeHash: string, lock: boolean) {
    const invite = (await client.query<{ id: string; deal_id: string; expires_at: Date }>(
      `SELECT id,deal_id,expires_at FROM vendo_internal.safepay_invites WHERE code_hash=$1 AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>now()${lock ? ' FOR UPDATE' : ''}`, [codeHash])).rows[0];
    if (!invite) throw inviteGone();
    return invite;
  }

  async previewInvite(codeHash: string, userId: string): Promise<InvitePreview> {
    const invite = await this.liveInvite(this.pool, codeHash, false);
    const row = (await this.pool.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE id=$1', [invite.deal_id])).rows[0]!;
    if (row.created_by === userId && row.status === 'awaiting_counterparty') throw ownInvite();
    if (row.status !== 'awaiting_counterparty' || row.created_by === userId) throw inviteGone();
    const creator = (await this.pool.query<{ name: string | null }>('SELECT name FROM public.profiles WHERE id=$1', [row.created_by])).rows[0];
    const terms = (await this.pool.query<{ hash: string }>('SELECT hash FROM vendo_internal.safepay_terms WHERE deal_id=$1 AND version=$2', [row.id, row.terms_version])).rows[0]!;
    return {
      ref: row.ref, your_role: row.buyer_id ? 'seller' : 'buyer', from: { name: creator?.name ?? 'A Vendo user' },
      item: { title: row.title, description: row.description, category: row.category as InvitePreview['item']['category'] },
      price_kobo: Number(row.price_kobo), fee_kobo: Number(row.fee_kobo), fee_paid_by: row.fee_paid_by, ...this.totals(row),
      inspection_hours: row.inspection_hours, pickup_area: row.pickup_area, dropoff_area: row.dropoff_area, delivery: this.deliveryView(row, userId),
      terms: { version: row.terms_version, hash: terms.hash }, expires_at: invite.expires_at.toISOString(),
    };
  }

  async acceptInvite(codeHash: string, userId: string, hash: string, ip: string) {
    return this.tx(async (client) => {
      const invite = await this.liveInvite(client, codeHash, true);
      const row = (await client.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE id=$1 FOR UPDATE', [invite.deal_id])).rows[0]!;
      if (row.created_by === userId && row.status === 'awaiting_counterparty') throw ownInvite();
      if (row.status !== 'awaiting_counterparty' || row.created_by === userId) throw inviteGone();
      const terms = (await client.query<{ hash: string }>('SELECT hash FROM vendo_internal.safepay_terms WHERE deal_id=$1 AND version=$2', [row.id, row.terms_version])).rows[0]!;
      if (terms.hash !== hash) throw new ApiError(409, 'TERMS_CHANGED', 'The terms changed while you were reading. Open the invite again.');
      const column = row.buyer_id ? 'seller_id' : 'buyer_id';
      await client.query(`UPDATE vendo_internal.safepay_deals SET ${column}=$2 WHERE id=$1`, [row.id, userId]);
      row[column] = userId;
      await client.query('INSERT INTO vendo_internal.safepay_acceptances(deal_id,version,user_id,hash,ip) VALUES($1,$2,$3,$4,$5)', [row.id, row.terms_version, userId, hash, ip]);
      await client.query('UPDATE vendo_internal.safepay_invites SET accepted_at=now(), accepted_by=$2 WHERE id=$1', [invite.id, userId]);
      await this.move(client, row, 'awaiting_payment', { id: userId, source: 'customer' }, 'counterparty_accepted_terms');
      return this.serialize(client, row, userId);
    });
  }

  async preparePayment(userId: string, ref: string, key: string, method: PaymentMethod) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref, 'buyer');
      const same = (await client.query('SELECT * FROM vendo_internal.safepay_payments WHERE buyer_id=$1 AND idempotency_key=$2', [userId, key])).rows[0];
      if (same) {
        if (same.deal_id !== row.id || same.method !== method) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This key belongs to a different payment.');
        return { intent: payment(same), fresh: false };
      }
      if (row.status !== 'awaiting_payment' && row.status !== 'payment_processing') throw new ApiError(409, 'PAYMENT_NOT_ALLOWED', 'This deal can’t be paid now.');
      // one live checkout per deal, so a buyer can't be charged twice by starting over
      const live = (await client.query("SELECT * FROM vendo_internal.safepay_payments WHERE deal_id=$1 AND status IN ('initializing','pending') ORDER BY created_at DESC LIMIT 1", [row.id])).rows[0];
      if (live) return { intent: payment(live), fresh: false };
      const me = await this.profile(client, userId);
      if (!me?.email) throw new ApiError(409, 'EMAIL_REQUIRED', 'Add an email address to your account before paying.');
      const id = randomUUID();
      const saved = (await client.query(`INSERT INTO vendo_internal.safepay_payments(id,deal_id,buyer_id,reference,idempotency_key,method,amount_kobo,email)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [id, row.id, userId, `VD-SP-${id}`, key, method, this.totals(row).buyer_pays_kobo, me.email])).rows[0]!;
      if (row.status === 'awaiting_payment') await this.move(client, row, 'payment_processing', { id: userId, source: 'customer' }, 'payment_started');
      return { intent: payment(saved), fresh: true };
    });
  }

  async paymentStarted(paymentId: string, checkout: { reference: string; authorization_url: string; access_code: string }) {
    const saved = (await this.pool.query(`UPDATE vendo_internal.safepay_payments SET authorization_url=$2, access_code=$3, status=CASE WHEN status='initializing' THEN 'pending' ELSE status END
      WHERE id=$1 AND reference=$4 RETURNING *`, [paymentId, checkout.authorization_url, checkout.access_code, checkout.reference])).rows[0];
    if (!saved) throw new ApiError(409, 'PAYMENT_REFERENCE_MISMATCH', 'Checkout reference does not match.');
    return payment(saved);
  }

  async paymentReview(paymentId: string, reason: string) {
    await this.pool.query("UPDATE vendo_internal.safepay_payments SET status='review', review_reason=$2 WHERE id=$1 AND status<>'succeeded'", [paymentId, reason]);
  }

  async findPayment(reference: string) {
    const row = (await this.pool.query('SELECT * FROM vendo_internal.safepay_payments WHERE reference=$1', [reference])).rows[0];
    return row ? payment(row) : null;
  }

  /** The only path to "funded": a charge the server fetched from the provider itself, matched field by field. */
  async applyCharge(reference: string, charge: ProviderCharge) {
    return this.tx(async (client) => {
      const saved = (await client.query('SELECT * FROM vendo_internal.safepay_payments WHERE reference=$1 FOR UPDATE', [reference])).rows[0];
      if (!saved) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
      const p = payment(saved);
      if (p.status === 'succeeded' || p.status === 'review') return p;
      const row = (await client.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE id=$1 FOR UPDATE', [p.deal_id])).rows[0]!;
      const finish = () => client.query('UPDATE vendo_internal.safepay_webhooks SET processed_at=now() WHERE reference=$1 AND processed_at IS NULL', [reference]);
      if (charge.reference !== p.reference || charge.amount !== p.amount_kobo || charge.currency !== 'NGN' || charge.metadata.payment_id !== p.id
        || charge.metadata.customer_id !== p.buyer_id || charge.metadata.purpose !== 'safepay') {
        await client.query("UPDATE vendo_internal.safepay_payments SET status='review', review_reason='verification_mismatch', last_checked_at=now() WHERE id=$1", [p.id]);
        await finish();
        return { ...p, status: 'review' as const };
      }
      if (charge.status === 'failed') {
        await client.query("UPDATE vendo_internal.safepay_payments SET status='failed', last_checked_at=now() WHERE id=$1", [p.id]);
        await finish();
        if (row.status === 'payment_processing') await this.move(client, row, 'awaiting_payment', { id: null, source: 'provider' }, 'payment_failed');
        return { ...p, status: 'failed' as const };
      }
      if (charge.status !== 'success') { await client.query('UPDATE vendo_internal.safepay_payments SET last_checked_at=now() WHERE id=$1', [p.id]); return p; }

      if (!['payment_processing', 'awaiting_payment', 'cancelled'].includes(row.status)
        || (await client.query("SELECT 1 FROM vendo_internal.safepay_payments WHERE deal_id=$1 AND status='succeeded'", [row.id])).rows[0]) {
        // a second successful charge for a deal that's already paid: money to hand back, by a person
        await client.query("UPDATE vendo_internal.safepay_payments SET status='review', review_reason='duplicate_payment', provider_id=$2 WHERE id=$1", [p.id, charge.id]);
        await finish();
        return { ...p, status: 'review' as const };
      }
      await client.query("UPDATE vendo_internal.safepay_payments SET status='succeeded', provider_id=$2, verified_at=now(), last_checked_at=now(), review_reason=NULL WHERE id=$1", [p.id, charge.id]);
      await this.post(client, row.id, 'funding', [
        { account: 'provider_clearing', direction: 'debit', amount: p.amount_kobo },
        { account: 'customer_funds_held', direction: 'credit', amount: p.amount_kobo },
      ]);
      if (row.status === 'cancelled') {
        await this.move(client, row, 'refund_pending', { id: null, source: 'provider' }, 'paid_after_cancellation');
        await this.instruct(client, row, 'refund', 'paid_after_cancellation', null);
      } else {
        await this.move(client, row, 'funded', { id: null, source: 'provider' }, 'payment_confirmed');
      }
      await finish();
      return { ...p, status: 'succeeded' as const };
    });
  }

  async enqueueWebhook(digest: string, event: string, reference: string) {
    await this.pool.query('INSERT INTO vendo_internal.safepay_webhooks(digest,event,reference) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [digest, event, reference]);
  }

  async duePayments(limit: number) {
    // payments a webhook mentioned come first; others are polled at most once a minute, for a day
    const { rows } = await this.pool.query<{ reference: string }>(`WITH due AS (
        SELECT p.id FROM vendo_internal.safepay_payments p
        WHERE (p.status IN ('initializing','pending') OR (p.status='failed' AND p.created_at>now()-interval '1 day'))
          AND NOT (p.access_code IS NULL AND EXISTS (SELECT 1 FROM vendo_internal.bank_transfers b WHERE b.reference=p.reference))
          AND (p.last_checked_at IS NULL OR p.last_checked_at<now()-interval '1 minute'
            OR EXISTS (SELECT 1 FROM vendo_internal.safepay_webhooks w WHERE w.reference=p.reference AND w.processed_at IS NULL))
        ORDER BY p.last_checked_at NULLS FIRST, p.created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      UPDATE vendo_internal.safepay_payments p SET last_checked_at=now() FROM due WHERE p.id=due.id RETURNING p.reference`, [limit]);
    return rows.map((r) => r.reference);
  }

  private async step(userId: string, ref: string, role: 'buyer'|'seller', from: DealStatus, to: DealStatus, reason: string) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref, role);
      if (row.status !== from) throw moved();
      await this.move(client, row, to, { id: userId, source: 'customer' }, reason);
      return this.serialize(client, row, userId);
    });
  }

  sellerAcknowledge(userId: string, ref: string) { return this.step(userId, ref, 'seller', 'funded', 'preparing', 'seller_acknowledged'); }
  /** Needs at least one packed-item photo. When the AI checker exists, it will need a passed (or staff-approved) one. */
  /** the checks before the item leaves the seller, whichever way it's delivered */
  private async readyToLeave(client: Client, row: Row, userId: string) {
    if (row.status !== 'preparing') throw moved();
    if (!(await client.query("SELECT 1 FROM vendo_internal.safepay_evidence WHERE deal_id=$1 AND kind='seller_item_photo'", [row.id])).rows[0])
      throw new ApiError(409, 'PHOTO_REQUIRED', 'Take a photo of the packed item first.');
    if (!(await client.query('SELECT 1 FROM vendo_internal.safepay_payout_banks WHERE profile_id=$1', [userId])).rows[0])
      throw new ApiError(409, 'PAYOUT_BANK_REQUIRED', 'Add the bank account you want to be paid into first.');
  }

  async sellerSent(userId: string, ref: string, courier: string, tracking: string | null) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref, 'seller');
      if (row.delivery_method !== 'own') throw new ApiError(409, 'VENDO_DELIVERS', 'Vendo delivers this deal. Mark it ready for pickup instead.');
      await this.readyToLeave(client, row, userId);
      await client.query('UPDATE vendo_internal.safepay_deals SET own_courier=$2, own_tracking=$3 WHERE id=$1', [row.id, courier, tracking]);
      row.own_courier = courier; row.own_tracking = tracking;
      await this.move(client, row, 'in_transit', { id: userId, source: 'customer' }, 'seller_sent');
      return this.serialize(client, row, userId);
    });
  }

  async buyerReceived(userId: string, ref: string) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref, 'buyer');
      if (row.delivery_method !== 'own') throw new ApiError(409, 'VENDO_DELIVERS', 'Vendo records the delivery for this deal.');
      if (row.status !== 'in_transit') throw moved();
      await this.move(client, row, 'delivered_inspection', { id: userId, source: 'customer' }, 'buyer_confirmed_received', { inspection_ends_at: new Date(Date.now() + row.inspection_hours * 3_600_000) });
      return this.serialize(client, row, userId);
    });
  }

  async sellerReady(userId: string, ref: string, deliveryCode: (orderId: string) => { encrypted: string; hash: string }) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref, 'seller');
      if (row.delivery_method === 'own') throw new ApiError(409, 'OWN_DELIVERY', 'You’re delivering this yourself. Mark it as sent with the courier’s details instead.');
      await this.readyToLeave(client, row, userId);
      if (row.delivery_scope === 'within_state') await this.createRiderJob(client, row, deliveryCode);
      await this.move(client, row, 'ready_for_collection', { id: userId, source: 'customer' }, 'seller_marked_ready');
      return this.serialize(client, row, userId);
    });
  }

  /**
   * A within-state deal is delivered by an ordinary Vendo rider job: a dispatch order, already paid (the buyer paid
   * delivery inside the deal), offered to riders by the normal matching worker. The buyer is the order's customer, so
   * only they can read the handover code. Interstate deals stay with staff-recorded logistics for now.
   */
  private async createRiderJob(client: Client, row: Row, deliveryCode: (orderId: string) => { encrypted: string; hash: string }) {
    if ((await client.query('SELECT 1 FROM public.orders WHERE safepay_deal_id=$1', [row.id])).rows[0]) return;
    const buyer = await this.profile(client, row.buyer_id!), seller = await this.profile(client, row.seller_id!);
    if (!buyer?.phone || !seller?.phone) throw new ApiError(409, 'PROFILE_INCOMPLETE', 'Both people need a phone number on their Vendo account.');
    let code = newShipmentCode();
    while ((await client.query('SELECT 1 FROM vendo_internal.safepay_deals WHERE shipment_code=$1', [code])).rows[0]) code = newShipmentCode();
    const fee = Number(row.delivery_fee_kobo), distance = row.distance_m ?? 0;
    const place = (p: Place, note: string) => ({ lat: p.lat, lng: p.lng, address: p.address, landmark: '', note: note.slice(0, 500) });
    const snapshot = {
      type: 'dispatch', city_id: row.pickup_city_id,
      pickup: place(row.pickup, `Vendo Pay ${row.ref}. Collect from ${seller.name ?? 'the seller'} (${seller.phone}). Write ${code} on the package.${row.pickup.note ? ` ${row.pickup.note}` : ''}`),
      dropoff: place(row.dropoff, row.dropoff.note ?? ''),
      package: { size: row.category === 'documents' ? 'document' : 'small', description: `Vendo Pay: ${row.title}`, fragile: false, fits_size: true, prohibited_items_acknowledged: true },
      receiver: { name: buyer.name ?? 'Vendo customer', phone: buyer.phone },
      distance_m: distance, eta_minutes: Math.max(10, Math.ceil(distance / 1000 * 3)),
      base_fare_kobo: fee, distance_fee_kobo: 0, package_fee_kobo: 0, minimum_adjustment_kobo: 0, rounding_kobo: 0,
      delivery_fee_kobo: fee, discount_kobo: 0, promo: null, total_kobo: fee,
    };
    const quote = (await client.query<{ id: string }>(`INSERT INTO vendo_internal.dispatch_quotes(customer_id,city_id,snapshot,pricing_version,package_config,expires_at)
      VALUES($1,$2,$3,'safepay',$4,now()) RETURNING id`, [row.buyer_id, row.pickup_city_id, JSON.stringify(snapshot), JSON.stringify({ size: snapshot.package.size, source: 'safepay' })])).rows[0]!;
    const id = randomUUID(), protectedCode = deliveryCode(id);
    await client.query(`INSERT INTO public.orders(id,code,type,customer_id,dispatch_quote_id,payment_method,payment_status,status,quote,idempotency_key,safepay_deal_id)
      VALUES($1,$2,'dispatch',$3,$4,'transfer','paid','searching_rider',$5,$6,$7)`,
      [id, `VD-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`, row.buyer_id, quote.id, JSON.stringify(snapshot), `safepay:${row.id}`, row.id]);
    await client.query('INSERT INTO vendo_internal.dispatch_delivery_codes(order_id,encrypted_code,code_hash) VALUES($1,$2,$3)', [id, protectedCode.encrypted, protectedCode.hash]);
    await client.query("INSERT INTO public.order_events(order_id,actor_id,to_status,reason) VALUES($1,$2,'searching_rider','safepay_ready')", [id, row.seller_id]);
    await client.query('UPDATE vendo_internal.safepay_deals SET shipment_code=$2 WHERE id=$1', [row.id, code]);
    row.shipment_code = code;
  }

  /** The Vendo Pay side of a rider's job, for the assigned rider only. */
  private async riderDeal(client: Client | pg.Pool, riderId: string, orderId: string, lock = false) {
    const found = (await client.query<Row & { order_status: string }>(`SELECT d.*, o.status AS order_status FROM public.orders o JOIN vendo_internal.safepay_deals d ON d.id=o.safepay_deal_id
      WHERE o.id=$1 AND o.assigned_rider_id=$2${lock ? ' FOR UPDATE OF o, d' : ''}`, [orderId, riderId])).rows[0];
    return found;
  }

  private async riderJobView(client: Client | pg.Pool, row: Row & { order_status: string }, riderId: string): Promise<RiderJob> {
    const counts = (await client.query<{ kind: string; n: string }>("SELECT kind,count(*) n FROM vendo_internal.safepay_evidence WHERE deal_id=$1 AND uploader_id=$2 AND kind IN ('rider_coded_photo','delivery_photo') GROUP BY kind", [row.id, riderId])).rows;
    const coded = Number(counts.find((c) => c.kind === 'rider_coded_photo')?.n ?? 0), delivery = Number(counts.find((c) => c.kind === 'delivery_photo')?.n ?? 0);
    const needs = row.order_status === 'rider_assigned' && !coded ? 'rider_coded_photo' : row.order_status === 'on_the_way' && !delivery ? 'delivery_photo' : null;
    return { ref: row.ref, shipment_code: row.shipment_code ?? '', item: row.title, photos: { coded, delivery }, needs };
  }

  async riderJob(riderId: string, orderId: string) {
    const row = await this.riderDeal(this.pool, riderId, orderId);
    return row ? this.riderJobView(this.pool, row, riderId) : null;
  }

  /** coded photo before pickup (while assigned), delivery photo at the door (on the way); up to 3 of each */
  private async riderRules(client: Client | pg.Pool, riderId: string, orderId: string, kind: RiderEvidenceUpload['kind'], lock = false) {
    const row = await this.riderDeal(client, riderId, orderId, lock);
    if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    const stage = kind === 'rider_coded_photo' ? 'rider_assigned' : 'on_the_way';
    if (row.order_status !== stage) throw new ApiError(409, 'EVIDENCE_NOT_NOW', kind === 'rider_coded_photo' ? 'Take the coded photo before you pick up.' : 'Take the delivery photo when you arrive.');
    const n = Number((await client.query<{ n: string }>('SELECT count(*) n FROM vendo_internal.safepay_evidence WHERE deal_id=$1 AND kind=$2 AND uploader_id=$3', [row.id, kind, riderId])).rows[0]!.n);
    if (n >= 3) throw new ApiError(409, 'EVIDENCE_LIMIT', 'You can add up to 3 of these photos.');
    return row;
  }

  async riderEvidenceAllowed(riderId: string, orderId: string, kind: RiderEvidenceUpload['kind']) {
    return (await this.riderRules(this.pool, riderId, orderId, kind)).ref;
  }

  async addRiderEvidence(riderId: string, orderId: string, e: Evidence) {
    return this.tx(async (client) => {
      const row = await this.riderRules(client, riderId, orderId, e.kind as RiderEvidenceUpload['kind'], true);
      await this.insertEvidence(client, row, riderId, e);
      await client.query("INSERT INTO vendo_internal.safepay_events(deal_id,from_status,to_status,actor_id,source,reason) VALUES($1,$2,$2,$3,'rider',$4)", [row.id, row.status, riderId, `evidence_added:${e.kind}`]);
      return this.riderJobView(client, row, riderId);
    });
  }

  private async insertEvidence(client: Client, row: Row, uploaderId: string, e: Evidence) {
    if (cameraOnlyKinds.includes(e.kind) && !e.in_app_capture) throw new ApiError(400, 'CAMERA_REQUIRED', 'Take this photo with the camera in the Vendo app.');
    try {
      // the closest-looking photo on any other deal; flagged for staff when it's within NEAR_DUPLICATE_BITS
      const similar = e.phash ? (await client.query<{ id: string; distance: number }>(`SELECT id, bit_count((phash # $1::bigint)::bit(64))::int AS distance
        FROM vendo_internal.safepay_evidence WHERE phash IS NOT NULL AND deal_id<>$2 ORDER BY distance, received_at LIMIT 1`, [e.phash, row.id])).rows[0] : undefined;
      const match = similar && similar.distance <= NEAR_DUPLICATE_BITS ? similar : null;
      await client.query('SAVEPOINT evidence');
      await client.query(`INSERT INTO vendo_internal.safepay_evidence(id,deal_id,kind,uploader_id,storage_path,mime,bytes,sha256,captured_at,capture_lat,capture_lng,device_id,in_app_capture,phash,similar_to,similar_distance)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [e.id, row.id, e.kind, uploaderId, e.storage_path, e.mime, e.bytes, e.sha256, e.captured_at, e.location?.lat ?? null, e.location?.lng ?? null, e.device_id ?? null, e.in_app_capture,
          e.phash ?? null, match?.id ?? null, match?.distance ?? null]);
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
      await client.query('ROLLBACK TO SAVEPOINT evidence');
      throw new ApiError(409, 'DUPLICATE_EVIDENCE', 'This photo has already been used. Take a new one.');
    }
  }

  /**
   * Follows each linked rider job: picked up -> in transit; delivered (handover code + photo) -> inspection, timed
   * from the real handover. A cancelled or locked job puts the deal on hold for staff, once.
   */
  async syncRiderJobs(limit: number) {
    let collected = 0, delivered = 0, held = 0, assigned = 0;
    // Tell both people once per rider (a reassigned rider is announced again) while the item waits for collection.
    const fresh = (await this.pool.query<{ ref: string; title: string; buyer_id: string; seller_id: string; shipment_code: string | null; rider_id: string; name: string | null; phone: string | null }>(
      `SELECT d.ref,d.title,d.buyer_id,d.seller_id,d.shipment_code,o.assigned_rider_id AS rider_id,p.name,p.phone
         FROM vendo_internal.safepay_deals d JOIN public.orders o ON o.safepay_deal_id=d.id JOIN public.profiles p ON p.id=o.assigned_rider_id
        WHERE d.status='ready_for_collection' AND o.status='rider_assigned'
          AND NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.profile_id=d.seller_id AND n.dedupe_key='safepay:'||d.ref||':rider:'||o.assigned_rider_id)
        LIMIT $1`, [limit])).rows;
    for (const r of fresh) await this.tx(async (client) => {
      const key = `safepay:${r.ref}:rider:${r.rider_id}`, rider = r.name?.trim() || 'A Vendo rider';
      const messages: [string, string, string][] = [
        [r.seller_id, 'A rider is coming for your item', `${rider}${r.phone ? ` (${r.phone})` : ''} will collect ${r.title}.${r.shipment_code ? ` Make sure ${r.shipment_code} is written on the package.` : ''}`],
        [r.buyer_id, 'A rider was assigned', `${rider} will collect ${r.title} from the seller and bring it to you.`],
      ];
      for (const [to, title, body] of messages) {
        await client.query('SELECT vendo_internal.notify($1,$2,$3,$4,$5)', [to, key, 'safepay', title, body]);
        await client.query('UPDATE public.notifications SET safepay_ref=$3 WHERE profile_id=$1 AND dedupe_key=$2', [to, key, r.ref]);
      }
      assigned++;
    });
    const due = (await this.pool.query<{ ref: string }>(`SELECT d.ref FROM vendo_internal.safepay_deals d JOIN public.orders o ON o.safepay_deal_id=d.id
      WHERE (d.status='ready_for_collection' AND o.status IN ('picked_up','on_the_way','delivered'))
         OR (d.status='in_transit' AND o.status='delivered')
         OR (d.status IN ('ready_for_collection','in_transit') AND o.status IN ('cancelled','disputed')
             AND NOT EXISTS (SELECT 1 FROM vendo_internal.safepay_events e WHERE e.deal_id=d.id AND e.reason LIKE 'hold_placed:rider_job_%'))
      LIMIT $1`, [limit])).rows;
    for (const { ref } of due) await this.tx(async (client) => {
      const row = await this.lock(client, ref);
      const order = (await client.query<{ status: string; assigned_rider_id: string | null; picked_up_at: Date | null; delivered_at: Date | null }>(
        'SELECT status,assigned_rider_id,picked_up_at,delivered_at FROM public.orders WHERE safepay_deal_id=$1', [row.id])).rows[0];
      if (!order) return;
      const rider: Actor = { id: order.assigned_rider_id, source: 'rider' };
      if (['cancelled', 'disputed'].includes(order.status)) {
        if (!['ready_for_collection', 'in_transit'].includes(row.status)) return;
        const reason = `rider_job_${order.status === 'cancelled' ? 'cancelled' : 'handover_failed'}`;
        await client.query('UPDATE vendo_internal.safepay_deals SET hold_reason=$2, updated_at=now() WHERE id=$1', [row.id, reason]);
        await client.query("INSERT INTO vendo_internal.safepay_events(deal_id,from_status,to_status,actor_id,source,reason) VALUES($1,$2,$2,NULL,'system',$3)", [row.id, row.status, `hold_placed:${reason}`]);
        held++; return;
      }
      if (row.status === 'ready_for_collection' && ['picked_up', 'on_the_way', 'delivered'].includes(order.status)) {
        await this.move(client, row, 'in_transit', rider, 'collected_by_rider'); collected++;
      }
      if (row.status === 'in_transit' && order.status === 'delivered') {
        const at = order.delivered_at ?? new Date();
        await this.move(client, row, 'delivered_inspection', rider, 'delivered', { inspection_ends_at: new Date(at.getTime() + row.inspection_hours * 3_600_000) }); delivered++;
      }
    });
    return { collected, delivered, held, assigned };
  }

  /**
   * Retention: photo files of a deal closed more than `days` ago. Deals with an open dispute, a hold, or a
   * release/refund not yet confirmed are never "closed". The row and its hash stay; only the file goes.
   */
  async photosToPurge(days: number, limit: number, now: Date) {
    return (await this.pool.query<{ id: string; storage_path: string }>(`SELECT e.id, e.storage_path FROM vendo_internal.safepay_evidence e
      JOIN vendo_internal.safepay_deals d ON d.id=e.deal_id
      WHERE d.status = ANY($1::text[]) AND d.hold_reason IS NULL
        AND NOT EXISTS (SELECT 1 FROM vendo_internal.safepay_evidence_purges p WHERE p.evidence_id=e.id)
        AND (SELECT max(ev.occurred_at) FROM vendo_internal.safepay_events ev WHERE ev.deal_id=d.id AND ev.to_status=d.status) < $4::timestamptz - make_interval(days => $2)
      ORDER BY e.received_at LIMIT $3`, [CLOSED, days, limit, now])).rows;
  }

  async photoPurged(id: string, days: number) {
    await this.pool.query('INSERT INTO vendo_internal.safepay_evidence_purges(evidence_id,retention_days) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, days]);
  }

  async adminList(queue: AdminQueue, limit: number): Promise<AdminDealSummary[]> {
    const where = {
      disputes: "d.status='disputed'",
      approvals: "EXISTS (SELECT 1 FROM vendo_internal.safepay_instructions i WHERE i.deal_id=d.id AND i.status IN ('awaiting_approval','failed'))",
      holds: 'd.hold_reason IS NOT NULL',
      active: `d.status NOT IN ('${CLOSED.join("','")}')`,
      all: 'true',
    }[queue];
    const { rows } = await this.pool.query(`SELECT d.*, b.name AS buyer_name, s.name AS seller_name,
        x.reason AS dispute_reason, x.opened_at AS dispute_opened_at, x.status AS dispute_status,
        (SELECT count(*) FROM vendo_internal.safepay_instructions i WHERE i.deal_id=d.id AND i.status='awaiting_approval') AS awaiting,
        (SELECT count(*) FROM vendo_internal.safepay_evidence e WHERE e.deal_id=d.id) AS photos,
        (SELECT count(*) FROM vendo_internal.safepay_evidence e WHERE e.deal_id=d.id AND e.similar_to IS NOT NULL) AS similar
      FROM vendo_internal.safepay_deals d
      LEFT JOIN public.profiles b ON b.id=d.buyer_id LEFT JOIN public.profiles s ON s.id=d.seller_id
      LEFT JOIN vendo_internal.safepay_disputes x ON x.deal_id=d.id
      WHERE ${where}
      ORDER BY (d.status='disputed') DESC, COALESCE(x.opened_at, d.updated_at) ASC LIMIT $1`, [limit]);
    return rows.map((r) => ({
      ref: r.ref, status: r.status, title: r.title, price_kobo: Number(r.price_kobo), buyer_pays_kobo: this.totals(r).buyer_pays_kobo,
      buyer: r.buyer_name ?? null, seller: r.seller_name ?? null, on_hold: !!r.hold_reason, delivery_scope: r.delivery_scope, delivery_method: r.delivery_method,
      dispute: r.dispute_reason ? { reason: r.dispute_reason, opened_at: (r.dispute_opened_at as Date).toISOString(), status: r.dispute_status } : null,
      awaiting_approval: Number(r.awaiting), photos: Number(r.photos), similar_photos: Number(r.similar), updated_at: (r.updated_at as Date).toISOString(),
    }));
  }

  /** Who may add which photo, when, and how many. Checked before the upload and again when the row is written. */
  private async evidenceRules(client: Client | pg.Pool, row: Row, userId: string, kind: EvidenceKind) {
    const role = row.buyer_id === userId ? 'buyer' : row.seller_id === userId ? 'seller' : null;
    if (!role) throw notFound();
    const rule = kind === 'seller_item_photo' ? { role: 'seller', statuses: ['preparing'], max: 4 }
      : kind === 'buyer_unboxing' ? { role: 'buyer', statuses: ['delivered_inspection', 'disputed'], max: 6 }
      : kind === 'other' ? { role, statuses: ['disputed'], max: 6 } : null;
    if (!rule) throw new ApiError(403, 'EVIDENCE_KIND_NOT_ALLOWED', 'You can’t add that kind of photo.');
    if (rule.role !== role) throw new ApiError(403, role === 'buyer' ? 'SELLER_ONLY' : 'BUYER_ONLY', `Only the ${rule.role} can add this photo.`);
    if (!rule.statuses.includes(row.status)) throw new ApiError(409, 'EVIDENCE_NOT_NOW', 'Photos of this kind can’t be added at this stage of the deal.');
    const count = Number((await client.query<{ n: string }>('SELECT count(*) n FROM vendo_internal.safepay_evidence WHERE deal_id=$1 AND kind=$2 AND uploader_id=$3', [row.id, kind, userId])).rows[0]!.n);
    if (count >= rule.max) throw new ApiError(409, 'EVIDENCE_LIMIT', `You can add up to ${rule.max} of these photos.`);
  }

  async evidenceAllowed(userId: string, ref: string, kind: EvidenceKind) {
    const row = (await this.pool.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE ref=$1', [ref])).rows[0];
    if (!row) throw notFound();
    await this.evidenceRules(this.pool, row, userId, kind);
  }

  async addEvidence(userId: string, ref: string, e: Evidence) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref);
      await this.evidenceRules(client, row, userId, e.kind);
      await this.insertEvidence(client, row, userId, e);
      await client.query("INSERT INTO vendo_internal.safepay_events(deal_id,from_status,to_status,actor_id,source,reason) VALUES($1,$2,$2,$3,'customer',$4)", [row.id, row.status, userId, `evidence_added:${e.kind}`]);
      return this.serialize(client, row, userId);
    });
  }

  async evidenceForViewer(viewerId: string, evidenceId: string, ref: string | null) {
    return this.tx(async (client) => {
      const ev = (await client.query<{ storage_path: string; buyer_id: string | null; seller_id: string | null; ref: string }>(
        `SELECT e.storage_path, d.buyer_id, d.seller_id, d.ref FROM vendo_internal.safepay_evidence e JOIN vendo_internal.safepay_deals d ON d.id=e.deal_id WHERE e.id=$1`, [evidenceId])).rows[0];
      // a party sees their own deal's photos; staff (ref = null) see any, and every view is recorded
      const staff = ref === null;
      if (!ev || (staff ? false : ev.ref !== ref || (ev.buyer_id !== viewerId && ev.seller_id !== viewerId))) throw new ApiError(404, 'EVIDENCE_NOT_FOUND', 'Photo not found.');
      if (staff) await this.adminCheck(client, viewerId);
      if ((await client.query('SELECT 1 FROM vendo_internal.safepay_evidence_purges WHERE evidence_id=$1', [evidenceId])).rows[0])
        throw new ApiError(410, 'PHOTO_DELETED', 'This photo was deleted under Vendo’s retention schedule.');
      await client.query('INSERT INTO vendo_internal.safepay_evidence_views(evidence_id,viewer_id,as_staff) VALUES($1,$2,$3)', [evidenceId, viewerId, staff]);
      if (staff) await this.audit(client, viewerId, 'safepay_photo_viewed', evidenceId, `${ev.ref}: opened a deal photo`);
      return { storage_path: ev.storage_path };
    });
  }

  async acceptDelivery(userId: string, ref: string) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref, 'buyer');
      if (row.status !== 'delivered_inspection') throw moved();
      await this.instruct(client, row, 'release', 'buyer_accepted', null);
      await this.move(client, row, 'release_pending', { id: userId, source: 'customer' }, 'buyer_accepted');
      return this.serialize(client, row, userId);
    });
  }

  async openDispute(userId: string, ref: string, reason: string, details: string) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref, 'buyer');
      // own delivery: the buyer can also report a problem while it's on its way (e.g. it never arrives)
      if (row.status !== 'delivered_inspection' && !(row.status === 'in_transit' && row.delivery_method === 'own')) throw moved();
      if (row.status === 'delivered_inspection' && row.inspection_ends_at && row.inspection_ends_at.getTime() <= Date.now()) throw new ApiError(409, 'INSPECTION_ENDED', 'The time to report a problem has ended.');
      await client.query('INSERT INTO vendo_internal.safepay_disputes(deal_id,opened_by,reason,details) VALUES($1,$2,$3,$4)', [row.id, userId, reason, details]);
      await this.move(client, row, 'disputed', { id: userId, source: 'customer' }, `dispute_opened:${reason}`);
      return this.serialize(client, row, userId);
    });
  }

  async cancel(userId: string, ref: string) {
    return this.tx(async (client) => {
      const row = await this.lockAs(client, userId, ref);
      if (row.status !== 'awaiting_counterparty' && row.status !== 'awaiting_payment') throw new ApiError(409, 'CANCEL_NOT_ALLOWED', 'This deal can’t be cancelled now.');
      await client.query('UPDATE vendo_internal.safepay_invites SET revoked_at=now() WHERE deal_id=$1 AND revoked_at IS NULL AND accepted_at IS NULL', [row.id]);
      await this.move(client, row, 'cancelled', { id: userId, source: 'customer' }, 'cancelled_by_customer');
      return this.serialize(client, row, userId);
    });
  }

  /** Shown in the admin portal's audit log: who did what to which deal, and why. */
  private async audit(client: Client, adminId: string, action: string, targetId: string, reason: string) {
    await client.query('INSERT INTO vendo_internal.admin_actions(actor_id,action,target_id,reason) VALUES($1,$2,$3,$4)', [adminId, action, targetId, reason.padEnd(10, '.').slice(0, 1000)]);
  }

  private async adminCheck(client: Client, adminId: string, row?: Row) {
    if (!(await client.query("SELECT 1 FROM public.profiles WHERE id=$1 AND role='admin' AND status='active'", [adminId])).rows[0]) throw new ApiError(403, 'ADMIN_REQUIRED', 'Administrator access is required.');
    if (row && (row.buyer_id === adminId || row.seller_id === adminId)) throw new ApiError(403, 'CONFLICT_OF_INTEREST', 'You can’t act on a deal you are part of.');
  }

  // TODO(Phase 1/4): driven by the rider app's collection and delivery proof instead of ops
  async logistics(adminId: string, ref: string, step: 'collected'|'delivered') {
    return this.tx(async (client) => {
      const row = await this.lock(client, ref);
      await this.adminCheck(client, adminId, row);
      if (step === 'collected') {
        if (row.status !== 'ready_for_collection') throw moved();
        await this.move(client, row, 'in_transit', { id: adminId, source: 'admin' }, 'collected_by_rider');
      } else {
        if (row.status !== 'in_transit') throw moved();
        await this.move(client, row, 'delivered_inspection', { id: adminId, source: 'admin' }, 'delivered', { inspection_ends_at: new Date(Date.now() + row.inspection_hours * 3_600_000) });
      }
      await this.audit(client, adminId, `safepay_marked_${step}`, row.id, `${row.ref}: marked ${step === 'collected' ? 'collected from the seller' : 'delivered to the buyer'} by hand`);
      return this.serialize(client, row, row.buyer_id!);
    });
  }

  async setHold(adminId: string, ref: string, reason: string | null) {
    return this.tx(async (client) => {
      const row = await this.lock(client, ref);
      await this.adminCheck(client, adminId, row);
      await client.query('UPDATE vendo_internal.safepay_deals SET hold_reason=$2, updated_at=now() WHERE id=$1', [row.id, reason]);
      await client.query('INSERT INTO vendo_internal.safepay_events(deal_id,from_status,to_status,actor_id,source,reason) VALUES($1,$2,$2,$3,$4,$5)', [row.id, row.status, adminId, 'admin', reason ? `hold_placed:${reason}` : 'hold_removed']);
      row.hold_reason = reason;
      await this.audit(client, adminId, reason ? 'safepay_hold_placed' : 'safepay_hold_lifted', row.id, reason ? `${row.ref}: ${reason}` : `${row.ref}: hold lifted`);
      return this.serialize(client, row, row.buyer_id ?? row.created_by);
    });
  }

  async decideDispute(adminId: string, ref: string, decision: 'release'|'refund', rationale: string) {
    return this.tx(async (client) => {
      const row = await this.lock(client, ref);
      await this.adminCheck(client, adminId, row);
      if (row.status !== 'disputed') throw moved();
      const updated = await client.query("UPDATE vendo_internal.safepay_disputes SET status='decided', decision=$2, rationale=$3, decided_by=$4, decided_at=now() WHERE deal_id=$1 AND status='under_review'", [row.id, decision, rationale, adminId]);
      if (!updated.rowCount) throw moved();
      if (decision === 'release' && row.hold_reason) throw new ApiError(409, 'RELEASE_BLOCKED', 'Remove the hold before releasing payment.');
      await this.move(client, row, decision === 'release' ? 'release_pending' : 'refund_pending', { id: adminId, source: 'admin' }, `dispute_decided:${decision}`);
      await this.instruct(client, row, decision, `dispute_decided:${decision}`, adminId);
      await this.audit(client, adminId, `safepay_dispute_${decision}`, row.id, `${row.ref}: ${rationale}`);
      return this.serialize(client, row, row.buyer_id!);
    });
  }

  /** Maker-checker: the person who asked for a release or refund can't approve it. */
  async approveInstruction(adminId: string, id: string) {
    return this.tx(async (client) => {
      const ins = (await client.query<{ deal_id: string; kind: string; status: string; requested_by: string | null }>('SELECT deal_id,kind,status,requested_by FROM vendo_internal.safepay_instructions WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!ins) throw new ApiError(404, 'INSTRUCTION_NOT_FOUND', 'Instruction not found.');
      const row = (await client.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE id=$1 FOR UPDATE', [ins.deal_id])).rows[0]!;
      await this.adminCheck(client, adminId, row);
      if (ins.requested_by === adminId) throw new ApiError(403, 'SECOND_APPROVER_REQUIRED', 'A different person must approve this.');
      if (ins.status !== 'awaiting_approval') throw new ApiError(409, 'INSTRUCTION_STATE_CHANGED', 'This instruction is no longer waiting for approval.');
      if (ins.kind === 'release' && row.hold_reason) throw new ApiError(409, 'RELEASE_BLOCKED', 'Remove the hold before releasing payment.');
      await client.query("UPDATE vendo_internal.safepay_instructions SET status='approved', approved_by=$2, approved_at=now() WHERE id=$1", [id, adminId]);
      await this.audit(client, adminId, `safepay_${ins.kind}_approved`, row.id, `${row.ref}: approved the ${ins.kind} (second approver)`);
      return { status: 'approved' };
    });
  }

  async sweep(now: Date, limit: number) {
    let expired = 0, autoReleased = 0, reverted = 0;
    const system: Actor = { id: null, source: 'system' };
    const stale = (await this.pool.query<{ ref: string }>(`SELECT d.ref FROM vendo_internal.safepay_deals d WHERE d.status='awaiting_counterparty'
      AND NOT EXISTS (SELECT 1 FROM vendo_internal.safepay_invites i WHERE i.deal_id=d.id AND i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at>$1) LIMIT $2`, [now, limit])).rows;
    for (const { ref } of stale) await this.tx(async (client) => {
      const row = await this.lock(client, ref);
      if (row.status !== 'awaiting_counterparty') return;
      await client.query('UPDATE vendo_internal.safepay_invites SET revoked_at=now() WHERE deal_id=$1 AND revoked_at IS NULL AND accepted_at IS NULL', [row.id]);
      await this.move(client, row, 'expired', system, 'invite_expired'); expired++;
    });
    const due = (await this.pool.query<{ ref: string }>("SELECT ref FROM vendo_internal.safepay_deals WHERE status='delivered_inspection' AND inspection_ends_at<=$1 AND hold_reason IS NULL LIMIT $2", [now, limit])).rows;
    for (const { ref } of due) await this.tx(async (client) => {
      const row = await this.lock(client, ref);
      if (row.status !== 'delivered_inspection' || row.hold_reason || !row.inspection_ends_at || row.inspection_ends_at > now) return;
      if ((await this.blockers(client, row)).length) return;
      await this.instruct(client, row, 'release', 'inspection_window_ended', null);
      await this.move(client, row, 'release_pending', system, 'inspection_window_ended'); autoReleased++;
    });
    const abandoned = (await this.pool.query<{ ref: string }>(`SELECT d.ref FROM vendo_internal.safepay_deals d WHERE d.status='payment_processing'
      AND NOT EXISTS (SELECT 1 FROM vendo_internal.safepay_payments p WHERE p.deal_id=d.id AND (p.status IN ('succeeded','review') OR (p.status IN ('initializing','pending') AND p.created_at>$1::timestamptz-make_interval(mins=>$3))
        OR EXISTS (SELECT 1 FROM vendo_internal.bank_transfers b WHERE b.reference=p.reference AND b.status IN ('awaiting','confirming') AND b.sent_at>$1::timestamptz-interval '2 hours')))
      LIMIT $2`, [now, limit, PAYMENT_ABANDON_MINUTES])).rows;
    for (const { ref } of abandoned) await this.tx(async (client) => {
      const row = await this.lock(client, ref);
      if (row.status !== 'payment_processing') return;
      // a payment in review may hold real money, so those deals are left for a person (excluded above);
      // the old checkout is still polled for a day: a late success still funds the deal
      await client.query("UPDATE vendo_internal.safepay_payments SET status='failed', review_reason='abandoned' WHERE deal_id=$1 AND status IN ('initializing','pending')", [row.id]);
      await this.move(client, row, 'awaiting_payment', system, 'payment_abandoned'); reverted++;
    });
    return { expired, auto_released: autoReleased, payments_reverted: reverted };
  }

  async claimInstructions(limit: number) {
    const { rows } = await this.pool.query(`WITH due AS (
        SELECT i.id FROM vendo_internal.safepay_instructions i
        WHERE (i.status='approved' OR (i.status IN ('sent','unknown') AND (i.sent_at IS NULL OR i.sent_at<now()-interval '1 minute')))
          -- a release waits until the seller has a payout account
          AND (i.kind='refund' OR EXISTS (SELECT 1 FROM vendo_internal.safepay_deals d JOIN vendo_internal.safepay_payout_banks b ON b.profile_id=d.seller_id WHERE d.id=i.deal_id))
          -- a deal paid by bank transfer is refunded by hand (staff send it back and record it)
          AND NOT (i.kind='refund' AND EXISTS (SELECT 1 FROM vendo_internal.safepay_payments p WHERE p.deal_id=i.deal_id AND p.status='succeeded' AND p.provider_id LIKE 'manual:%'))
        ORDER BY i.created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      UPDATE vendo_internal.safepay_instructions i SET attempts=i.attempts+1, sent_at=now() FROM due WHERE i.id=due.id
      RETURNING i.id, i.kind, i.amount_kobo, i.idempotency_key, i.status, i.provider_ref,
        (SELECT ref FROM vendo_internal.safepay_deals d WHERE d.id=i.deal_id) AS deal_ref,
        (SELECT provider_id FROM vendo_internal.safepay_payments p WHERE p.deal_id=i.deal_id AND p.status='succeeded') AS payment_provider_id,
        (SELECT b.recipient_code FROM vendo_internal.safepay_deals d JOIN vendo_internal.safepay_payout_banks b ON b.profile_id=d.seller_id WHERE d.id=i.deal_id) AS recipient_code`, [limit]);
    return rows.map((r) => ({ id: r.id, kind: r.kind, deal_ref: r.deal_ref, amount_kobo: Number(r.amount_kobo), idempotency_key: r.idempotency_key, status: r.status, provider_ref: r.provider_ref,
      payment_provider_id: r.payment_provider_id ?? '', recipient_code: r.recipient_code ?? null }));
  }

  /** Records what the provider said. Money is only booked out when the provider confirms. */
  async instructionSent(id: string, result: ProviderResult | 'unknown') {
    await this.tx(async (client) => {
      const ins = (await client.query<{ deal_id: string; kind: 'release'|'refund'; status: string; amount_kobo: string }>('SELECT deal_id,kind,status,amount_kobo FROM vendo_internal.safepay_instructions WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!ins || ['confirmed', 'failed', 'cancelled'].includes(ins.status)) return;
      if (result === 'unknown') { await client.query("UPDATE vendo_internal.safepay_instructions SET status='unknown' WHERE id=$1", [id]); return; }
      if (result.status === 'pending') { await client.query("UPDATE vendo_internal.safepay_instructions SET status='sent', provider_ref=$2 WHERE id=$1", [id, result.provider_ref]); return; }
      if (result.status === 'failed') { await client.query("UPDATE vendo_internal.safepay_instructions SET status='failed', provider_ref=$2 WHERE id=$1", [id, result.provider_ref]); return; }
      const row = (await client.query<Row>('SELECT * FROM vendo_internal.safepay_deals WHERE id=$1 FOR UPDATE', [ins.deal_id])).rows[0]!;
      const t = this.totals(row), fee = Number(row.fee_kobo), delivery = Number(row.delivery_fee_kobo);
      await client.query("UPDATE vendo_internal.safepay_instructions SET status='confirmed', provider_ref=$2, confirmed_at=now() WHERE id=$1", [id, result.provider_ref]);
      if (ins.kind === 'release') {
        await this.post(client, row.id, 'release', [
          { account: 'customer_funds_held', direction: 'debit', amount: t.buyer_pays_kobo },
          { account: 'provider_clearing', direction: 'credit', amount: t.seller_gets_kobo },
          { account: 'vendo_fee_revenue', direction: 'credit', amount: fee },
          { account: 'delivery_revenue', direction: 'credit', amount: delivery },
        ]);
        await this.move(client, row, 'settled', { id: null, source: 'provider' }, 'release_confirmed');
      } else {
        const refunded = Number(ins.amount_kobo), kept = refunded < t.buyer_pays_kobo;
        await this.post(client, row.id, 'refund', [
          { account: 'customer_funds_held', direction: 'debit', amount: t.buyer_pays_kobo },
          { account: 'provider_clearing', direction: 'credit', amount: refunded },
          // a partial refund keeps exactly the buyer's share of the fee and of delivery (post() rejects anything that doesn't balance)
          { account: 'vendo_fee_revenue', direction: 'credit', amount: kept ? buyerShare(fee, row.fee_paid_by) : 0 },
          { account: 'delivery_revenue', direction: 'credit', amount: kept ? buyerShare(delivery, row.delivery_paid_by) : 0 },
        ]);
        await this.move(client, row, 'refunded', { id: null, source: 'provider' }, 'refund_confirmed');
      }
    });
  }
}
