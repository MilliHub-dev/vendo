"use client";

import Link from "next/link";
import { Camera, Handshake, ImageOff } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { request } from "@/api/client";
import { formatDateTime } from "@/lib/dates";
import { formatNaira } from "@/lib/money";

import { Badge, Button, Confirm, Empty, Input, Modal, Spinner, Textarea } from "./ui";

type Queue = "disputes" | "approvals" | "holds" | "active" | "all";
type Summary = {
  ref: string; status: string; title: string; price_kobo: number; buyer_pays_kobo: number; buyer: string | null; seller: string | null;
  on_hold: boolean; delivery_scope: "within_state" | "interstate" | null; delivery_method?: "vendo" | "own"; dispute: { reason: string; opened_at: string; status: string } | null;
  awaiting_approval: number; photos: number; similar_photos: number; updated_at: string;
};
type Person = { id: string; name: string; phone: string } | null;
type Photo = {
  id: string; kind: string; by: "buyer" | "seller" | "rider" | "staff"; by_name: string | null; captured_at: string; received_at: string;
  in_app_capture: boolean; location: { lat: number; lng: number } | null; bytes: number; deleted: boolean;
  /** the closest-looking photo on another deal, when it's close enough to be the same picture re-used */
  similar_to: { evidence_id: string; deal_ref: string; kind: string; distance: number } | null;
};
type Instruction = { id: string; kind: "release" | "refund"; amount_kobo: number; status: string; reason: string; requested_by: string | null; approved_by: string | null; created_at: string };
type Place = { city: string; address: string | null; note: string | null };
type Detail = {
  ref: string; status: string; item: { title: string; description: string; category: string };
  price_kobo: number; fee_kobo: number; buyer_pays_kobo: number; seller_gets_kobo: number; inspection_hours: number; inspection_ends_at: string | null;
  delivery: { method?: "vendo" | "own"; scope: "within_state" | "interstate" | null; courier?: { name: string; tracking: string | null } | null; fee_kobo: number; paid_by: string; distance_m: number | null; pickup: Place; dropoff: Place };
  rider_job: { order_id: string; status: string; shipment_code: string | null; rider: { name: string; phone: string } | null } | null;
  pickup_city_id: string | null;
  buyer: Person; seller: Person; hold_reason: string | null; shipment_code: string | null; photos: Photo[];
  dispute_detail: { reason: string; details: string; status: string; decision: string | null; rationale: string | null; decided_at: string | null; opened_at: string } | null;
  /** paid by bank transfer to Vendo's account: refunds are sent back by hand, then recorded here */
  paid_by_bank_transfer?: boolean;
  instructions: Instruction[]; ledger: { journal_id: string; account: string; direction: "debit" | "credit"; amount_kobo: number; source: string; posted_at: string }[];
  events: { at: string; from: string | null; to: string; source: string; reason: string }[];
};

const queues: { id: Queue; label: string }[] = [
  { id: "disputes", label: "Disputes" },
  { id: "approvals", label: "Waiting for approval" },
  { id: "holds", label: "On hold" },
  { id: "active", label: "Active" },
  { id: "all", label: "All" },
];
const statusLabel: Record<string, string> = {
  awaiting_counterparty: "Waiting for invitee", awaiting_payment: "Waiting for payment", payment_processing: "Payment processing", funded: "Paid", preparing: "Seller packing",
  ready_for_collection: "Ready for pickup", in_transit: "On the way", delivered_inspection: "Buyer checking", release_pending: "Releasing", settled: "Settled",
  disputed: "Disputed", refund_pending: "Refunding", refunded: "Refunded", cancelled: "Cancelled", expired: "Expired",
};
const reasonLabel: Record<string, string> = {
  not_delivered: "Not delivered", wrong_item: "Wrong item", damaged: "Damaged", not_as_described: "Not as described", missing_parts: "Missing parts", counterfeit: "Counterfeit", other: "Other",
};
// in the order they happen, so the pictures read left to right like the delivery did
const photoStages: { kind: string; label: string }[] = [
  { kind: "seller_item_photo", label: "Seller: packed item" },
  { kind: "rider_coded_photo", label: "Rider: coded package at pickup" },
  { kind: "delivery_photo", label: "Rider: handover" },
  { kind: "buyer_unboxing", label: "Buyer: what arrived" },
  { kind: "other", label: "Extra photos" },
];
const similarWhat: Record<string, string> = {
  seller_item_photo: "the seller’s packed-item photo", rider_coded_photo: "the rider’s pickup photo", delivery_photo: "the rider’s handover photo", buyer_unboxing: "the buyer’s photo", other: "a photo",
};
const tone = (status: string) => (status === "disputed" ? "danger" : ["settled", "refunded"].includes(status) ? "success" : ["cancelled", "expired"].includes(status) ? undefined : "primary");
const label = (status: string) => statusLabel[status] ?? status;
const eventText = (reason: string) => reason.replaceAll("_", " ").replace(":", ": ");

/** Vendo Pay operations: work queues, and a deal's evidence side by side with the decision tools. */
export function VendoPayDeals() {
  const [queue, setQueue] = useState<Queue>("disputes");
  const [open, setOpen] = useState<string | null>(null);
  const [lookup, setLookup] = useState("");
  const list = useQuery({ queryKey: ["safepay-deals", queue], queryFn: () => request<{ items: Summary[] }>(`/v1/admin/safepay/deals?queue=${queue}&limit=100`), refetchInterval: 30_000 });
  const findRef = lookup.trim().toUpperCase();

  return (
    <div className="stack">
      <p className="muted page-intro">
        Vendo Pay deals that need a person: disputes to decide, releases and refunds waiting for a second admin, and deals on hold. Every photo you open is recorded. Set delivery prices between
        cities under <Link href="/vendo-pay/prices/">Interstate prices</Link>, and the Vendo Pay fee and deal limits under <Link href="/vendo-pay/settings/">Fee and limits</Link>.
      </p>
      <div className="row">
        <Link className="btn btn--secondary" href="/vendo-pay/settings/">Fee and limits</Link>
        <Link className="btn btn--secondary" href="/vendo-pay/prices/">Interstate prices</Link>
      </div>
      <section className="card filters">
        <div className="segmented" role="tablist" aria-label="Queue">
          {queues.map((q) => (
            <button key={q.id} type="button" role="tab" aria-selected={queue === q.id} onClick={() => setQueue(q.id)}>
              {q.label}
            </button>
          ))}
        </div>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (/^VP-\d{4}-[0-9A-Z]{8}$/.test(findRef)) setOpen(findRef);
          }}>
          <Input label="Find a deal" placeholder="VP-2026-…" value={lookup} onChange={(e) => setLookup(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={!/^VP-\d{4}-[0-9A-Z]{8}$/.test(findRef)}>
            Open
          </Button>
        </form>
      </section>
      {list.error ? <p className="text-danger">{list.error.message}</p> : null}
      {list.isPending ? (
        <Spinner />
      ) : !list.data?.items.length ? (
        <Empty icon={<Handshake />} title={queue === "disputes" ? "No open disputes" : "Nothing here"}>
          {queue === "disputes" ? "When a buyer reports a problem, the deal appears here with its photos." : "No deals match this queue right now."}
        </Empty>
      ) : (
        <section className="card card--flush">
          <div className="table-wrap">
            <table className="table table--data">
              <thead>
                <tr>
                  <th>Deal</th>
                  <th>Buyer → seller</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Photos</th>
                  <th>{queue === "disputes" ? "Reported" : "Updated"}</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((d) => (
                  <tr key={d.ref}>
                    <td>
                      <strong>{d.title}</strong>
                      <br />
                      <span className="muted">{d.ref}</span>
                    </td>
                    <td>
                      {d.buyer ?? "—"} → {d.seller ?? "—"}
                    </td>
                    <td>{formatNaira(d.price_kobo)}</td>
                    <td>
                      <Badge tone={tone(d.status)}>{label(d.status)}</Badge> {d.dispute && d.status === "disputed" ? <span className="muted">{reasonLabel[d.dispute.reason] ?? d.dispute.reason}</span> : null}
                      {d.on_hold ? <> <Badge tone="warning">On hold</Badge></> : null}
                      {d.awaiting_approval ? <> <Badge tone="warning">{d.awaiting_approval} to approve</Badge></> : null}
                      {d.similar_photos ? <> <Badge tone="danger">Re-used photo?</Badge></> : null}
                    </td>
                    <td>{d.photos}</td>
                    <td className="muted">{formatDateTime(d.dispute && queue === "disputes" ? d.dispute.opened_at : d.updated_at)}</td>
                    <td style={{ textAlign: "right" }}>
                      <Button size="sm" variant={d.status === "disputed" ? "primary" : "secondary"} onClick={() => setOpen(d.ref)}>
                        {d.status === "disputed" ? "Review" : "Open"}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open ? <DealPanel ref_={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function DealPanel({ ref_, onClose }: { ref_: string; onClose: () => void }) {
  const client = useQueryClient();
  const deal = useQuery({
    queryKey: ["safepay-deal", ref_],
    queryFn: () => request<Detail>(`/v1/admin/safepay/deals/${ref_}`),
    // follow an approved release or refund until the payment partner confirms it
    refetchInterval: (q) => (q.state.data?.instructions.some((i) => ["approved", "sent", "unknown"].includes(i.status)) ? 5000 : false),
  });
  const [decision, setDecision] = useState<"release" | "refund" | null>(null);
  const [rationale, setRationale] = useState("");
  const [holdText, setHoldText] = useState("");
  const [confirmStep, setConfirmStep] = useState<"collected" | "delivered" | "lift" | null>(null);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["safepay-deal", ref_] });
    void client.invalidateQueries({ queryKey: ["safepay-deals"] });
  };
  const [refundRef, setRefundRef] = useState("");
  const act = useMutation({
    mutationFn: (v: { path: string; body?: unknown }) => request(`/v1/admin/safepay/${v.path}`, "POST", v.body ?? {}),
    onSuccess: () => {
      refresh();
      setDecision(null);
      setRationale("");
      setHoldText("");
      setConfirmStep(null);
      setRefundRef("");
    },
  });

  const d = deal.data;
  return (
    <Modal title={d ? d.item.title : ref_} onClose={onClose} side>
      {deal.error ? <p className="text-danger">{deal.error.message}</p> : null}
      {!d ? (
        deal.isPending ? <Spinner /> : null
      ) : (
        <div className="stack">
          <div className="between">
            <span className="muted">{d.ref}</span>
            <span>
              <Badge tone={tone(d.status)}>{label(d.status)}</Badge> {d.hold_reason ? <Badge tone="warning">On hold</Badge> : null}
            </span>
          </div>

          {d.dispute_detail ? (
            <section className="card stack">
              <h3>
                Problem reported: {reasonLabel[d.dispute_detail.reason] ?? d.dispute_detail.reason}
                <span className="muted"> · {formatDateTime(d.dispute_detail.opened_at)}</span>
              </h3>
              <p>“{d.dispute_detail.details}”</p>
              {d.dispute_detail.decision ? (
                <p className="muted">
                  Decided: <strong>{d.dispute_detail.decision === "release" ? "pay the seller" : "refund the buyer"}</strong>
                  {d.dispute_detail.decided_at ? ` on ${formatDateTime(d.dispute_detail.decided_at)}` : ""}. {d.dispute_detail.rationale}
                </p>
              ) : null}
            </section>
          ) : null}

          <Photos photos={d.photos} />

          {d.status === "disputed" ? (
            <section className="card stack">
              <h3>Decide this dispute</h3>
              <p className="muted">
                Paying the seller releases {formatNaira(d.seller_gets_kobo)}. A refund returns the item price, {formatNaira(d.price_kobo)}, to the buyer; the Vendo Pay fee and delivery are kept. Either way a
                second admin must approve before money moves.
              </p>
              <div className="segmented" role="radiogroup" aria-label="Decision">
                <button type="button" role="radio" aria-checked={decision === "release"} aria-pressed={decision === "release"} onClick={() => setDecision("release")}>
                  Pay the seller
                </button>
                <button type="button" role="radio" aria-checked={decision === "refund"} aria-pressed={decision === "refund"} onClick={() => setDecision("refund")}>
                  Refund the buyer
                </button>
              </div>
              <Textarea
                label="Why"
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                rows={3}
                hint="Both people see the outcome. Point to the evidence, e.g. “The handover photo shows the screen already cracked.” At least 10 characters."
              />
              {d.hold_reason && decision === "release" ? <p className="text-danger">Lift the hold before paying the seller.</p> : null}
              <Button
                disabled={!decision || rationale.trim().length < 10 || (decision === "release" && !!d.hold_reason)}
                loading={act.isPending && !!decision}
                onClick={() => act.mutate({ path: `deals/${d.ref}/decision`, body: { decision, rationale: rationale.trim() } })}>
                Record decision
              </Button>
            </section>
          ) : null}

          {d.instructions.length ? (
            <section className="card stack">
              <h3>Releases and refunds</h3>
              {d.instructions.map((i) => (
                <div key={i.id} className="between">
                  <span>
                    <strong>{i.kind === "release" ? "Pay seller" : "Refund buyer"}</strong> {formatNaira(i.amount_kobo)}
                    <br />
                    <span className="muted">
                      {eventText(i.reason)} · {formatDateTime(i.created_at)}
                    </span>
                  </span>
                  {i.status === "awaiting_approval" ? (
                    <Button size="sm" loading={act.isPending} onClick={() => act.mutate({ path: `instructions/${i.id}/approve` })}>
                      Approve
                    </Button>
                  ) : i.kind === "refund" && i.status === "approved" && d.paid_by_bank_transfer ? (
                    <span className="row" style={{ alignItems: "flex-end" }}>
                      <Input label="Bank reference of the refund" value={refundRef} onChange={(e) => setRefundRef(e.target.value)} />
                      <Button size="sm" disabled={refundRef.trim().length < 4} loading={act.isPending}
                        onClick={() => act.mutate({ path: `instructions/${i.id}/bank-transfer`, body: { bank_reference: refundRef.trim() } })}>
                        Mark sent
                      </Button>
                    </span>
                  ) : i.status === "failed" && !d.instructions.some((o) => o.kind === i.kind && o.created_at > i.created_at) ? (
                    <span className="row">
                      <Badge tone="danger">failed</Badge>
                      <Button size="sm" variant="secondary" loading={act.isPending} onClick={() => act.mutate({ path: `instructions/${i.id}/retry` })}>
                        Retry
                      </Button>
                    </span>
                  ) : (
                    <Badge tone={i.status === "confirmed" ? "success" : i.status === "failed" ? "danger" : undefined}>{i.status.replaceAll("_", " ")}</Badge>
                  )}
                </div>
              ))}
              <p className="muted">You can’t approve a release or refund you asked for yourself. A failed one can be retried; a different admin then approves it again.</p>
              {d.paid_by_bank_transfer ? (
                <p className="muted">
                  The buyer paid by bank transfer to Vendo’s account, so an approved refund isn’t sent automatically: send it back from that account, then enter the transfer’s reference and mark it sent.
                </p>
              ) : null}
            </section>
          ) : null}

          {act.isError ? <p className="text-danger">{act.error.message}</p> : null}

          <section className="card">
            <dl className="kv">
              <div>
                <dt>Buyer</dt>
                <dd>{d.buyer ? `${d.buyer.name} · ${d.buyer.phone}` : "Not joined"}</dd>
              </div>
              <div>
                <dt>Seller</dt>
                <dd>{d.seller ? `${d.seller.name} · ${d.seller.phone}` : "Not joined"}</dd>
              </div>
              <div>
                <dt>Item</dt>
                <dd>{d.item.description}</dd>
              </div>
              <div>
                <dt>Price</dt>
                <dd>
                  {formatNaira(d.price_kobo)} · buyer paid {formatNaira(d.buyer_pays_kobo)} · seller gets {formatNaira(d.seller_gets_kobo)}
                </dd>
              </div>
              <div>
                <dt>Delivery</dt>
                <dd>
                  {d.delivery.method === "own" ? (
                    <>
                      Arranged by the seller (not through Vendo)
                      {d.delivery.courier ? ` · sent with ${d.delivery.courier.name}${d.delivery.courier.tracking ? `, tracking ${d.delivery.courier.tracking}` : ""}` : " · not sent yet"}
                    </>
                  ) : (
                    <>
                      {d.delivery.scope === "interstate" ? "Interstate" : "Within the state"} · {formatNaira(d.delivery.fee_kobo)}, paid by {d.delivery.paid_by}
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>Pickup</dt>
                <dd>
                  {d.delivery.pickup.address ?? d.delivery.pickup.city}
                  {d.delivery.pickup.note ? <span className="muted"> · {d.delivery.pickup.note}</span> : null}
                </dd>
              </div>
              <div>
                <dt>Drop-off</dt>
                <dd>
                  {d.delivery.dropoff.address ?? d.delivery.dropoff.city}
                  {d.delivery.dropoff.note ? <span className="muted"> · {d.delivery.dropoff.note}</span> : null}
                </dd>
              </div>
              {d.rider_job ? (
                <div>
                  <dt>Rider job</dt>
                  <dd>
                    {d.rider_job.rider ? `${d.rider_job.rider.name} · ${d.rider_job.rider.phone}` : "No rider yet"} · {d.rider_job.status.replaceAll("_", " ")}
                    {d.shipment_code ? <span className="muted"> · code on package {d.shipment_code}</span> : null}
                  </dd>
                </div>
              ) : null}
              {d.inspection_ends_at ? (
                <div>
                  <dt>Checking ends</dt>
                  <dd>{formatDateTime(d.inspection_ends_at)}</dd>
                </div>
              ) : null}
              {d.hold_reason ? (
                <div>
                  <dt>Hold</dt>
                  <dd>{eventText(d.hold_reason)}</dd>
                </div>
              ) : null}
            </dl>
          </section>

          <section className="card stack">
            <h3>Hold</h3>
            {d.hold_reason ? (
              <Button variant="secondary" onClick={() => setConfirmStep("lift")}>
                Lift the hold
              </Button>
            ) : (
              <>
                <Input label="Reason" value={holdText} onChange={(e) => setHoldText(e.target.value)} hint="Blocks payment to the seller until lifted. Both people see that the deal is paused, not the reason." />
                <Button variant="secondary" disabled={holdText.trim().length < 3} loading={act.isPending && !!holdText} onClick={() => act.mutate({ path: `deals/${d.ref}/hold`, body: { reason: holdText.trim() } })}>
                  Place a hold
                </Button>
              </>
            )}
            {d.rider_job && ["searching_rider", "rider_assigned"].includes(d.rider_job.status) ? (
              <AssignRider orderId={d.rider_job.order_id} cityId={d.pickup_city_id} current={d.rider_job.rider?.name ?? null} onDone={refresh} />
            ) : null}
            {/* interstate deals, or a rider job that failed, are moved along by hand */}
            {d.status === "ready_for_collection" || d.status === "in_transit" ? (
              <>
                <h3>Pickup and delivery</h3>
                <p className="muted">{d.delivery.method === "own"
                    ? "The seller arranged delivery. The buyer confirms when it arrives; mark it delivered only if you have proof it arrived and the buyer hasn't confirmed."
                    : d.rider_job
                      ? "The rider app records these. Use this only if the rider job failed and the item moved another way."
                      : "Interstate deals are recorded here by the logistics team."}</p>
                <Button variant="secondary" onClick={() => setConfirmStep(d.status === "ready_for_collection" ? "collected" : "delivered")}>
                  {d.status === "ready_for_collection" ? "Mark collected from seller" : "Mark delivered to buyer"}
                </Button>
              </>
            ) : null}
          </section>

          <details className="card">
            <summary>History ({d.events.length})</summary>
            <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
              {d.events.map((e, i) => (
                <li key={i}>
                  <span className="muted">{formatDateTime(e.at)}</span> · {eventText(e.reason)} <span className="muted">({e.source})</span>
                </li>
              ))}
            </ul>
          </details>
          <details className="card">
            <summary>Money record ({d.ledger.length} lines)</summary>
            <table className="table">
              <tbody>
                {d.ledger.map((l, i) => (
                  <tr key={i}>
                    <td className="muted">{formatDateTime(l.posted_at)}</td>
                    <td>{l.account.replaceAll("_", " ")}</td>
                    <td>{l.direction}</td>
                    <td style={{ textAlign: "right" }}>{formatNaira(l.amount_kobo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}
      {d && confirmStep ? (
        <Confirm
          title={confirmStep === "lift" ? "Lift the hold?" : confirmStep === "collected" ? "Mark collected?" : "Mark delivered?"}
          message={
            confirmStep === "lift"
              ? "Payment to the seller can go ahead once nothing else blocks it."
              : confirmStep === "collected"
                ? "Confirms the item left the seller. The buyer sees it as on the way."
                : `Confirms the buyer has the item. Their ${d.inspection_hours}-hour checking time starts now.`
          }
          confirmLabel={confirmStep === "lift" ? "Lift hold" : "Confirm"}
          loading={act.isPending}
          onClose={() => setConfirmStep(null)}
          onConfirm={() => act.mutate(confirmStep === "lift" ? { path: `deals/${d.ref}/hold`, body: { reason: null } } : { path: `deals/${d.ref}/logistics`, body: { step: confirmStep } })}
        />
      ) : null}
    </Modal>
  );
}

/** Photos grouped by stage, side by side. Opening a photo asks the server for a 60-second link, which it records. */
function Photos({ photos }: { photos: Photo[] }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState<{ url: string; photo: Photo } | null>(null);
  const open = async (p: Photo) => {
    try {
      const { url } = await request<{ url: string }>(`/v1/admin/safepay/evidence/${p.id}/view`, "POST", {});
      setUrls((u) => ({ ...u, [p.id]: url }));
    } catch (e) {
      setFailed((f) => ({ ...f, [p.id]: e instanceof Error ? e.message : "Couldn’t open this photo." }));
    }
  };
  const groups = photoStages.map((s) => ({ ...s, items: photos.filter((p) => p.kind === s.kind) })).filter((g) => g.items.length);
  const closed = photos.filter((p) => !p.deleted && !urls[p.id]);

  return (
    <section className="card stack">
      <div className="between">
        <h3>Photos ({photos.length})</h3>
        {closed.length ? (
          <Button size="sm" variant="secondary" onClick={() => closed.forEach((p) => void open(p))}>
            Show all
          </Button>
        ) : null}
      </div>
      {!photos.length ? <p className="muted">No photos on this deal.</p> : null}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
        {groups.map((g) => (
          <div key={g.kind} className="stack">
            <strong style={{ fontSize: 13 }}>{g.label}</strong>
            {g.items.map((p) => (
              <figure key={p.id} style={{ margin: 0 }}>
                {p.deleted ? (
                  <div className="empty" style={{ aspectRatio: "3 / 4", padding: 8 }}>
                    <ImageOff />
                    <span className="muted">Deleted under the retention schedule</span>
                  </div>
                ) : urls[p.id] ? (
                  <button type="button" onClick={() => setZoom({ url: urls[p.id]!, photo: p })} style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in", width: "100%" }} aria-label={`Enlarge ${g.label}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed link, not optimisable */}
                    <img src={urls[p.id]} alt={g.label} style={{ width: "100%", aspectRatio: "3 / 4", objectFit: "cover", borderRadius: 8 }} />
                  </button>
                ) : (
                  <button type="button" className="empty" style={{ aspectRatio: "3 / 4", width: "100%", padding: 8, cursor: "pointer" }} onClick={() => void open(p)}>
                    <Camera />
                    <span>Show photo</span>
                  </button>
                )}
                <figcaption className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                  {p.by_name ?? p.by} · {formatDateTime(p.captured_at)}
                  {!p.in_app_capture ? " · from gallery" : ""}
                  {failed[p.id] ? <span className="text-danger"> · {failed[p.id]}</span> : null}
                  {p.similar_to ? (
                    <span className="text-danger" style={{ display: "block" }}>
                      Looks like {similarWhat[p.similar_to.kind] ?? "a photo"} on deal {p.similar_to.deal_ref}
                    </span>
                  ) : null}
                </figcaption>
              </figure>
            ))}
          </div>
        ))}
      </div>
      {zoom ? (
        <Modal title={photoStages.find((s) => s.kind === zoom.photo.kind)?.label ?? "Photo"} onClose={() => setZoom(null)} wide>
          {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed link */}
          <img src={zoom.url} alt="" style={{ width: "100%", maxHeight: "70vh", objectFit: "contain" }} />
          <p className="muted">
            Taken by {zoom.photo.by_name ?? zoom.photo.by} ({zoom.photo.by}) on {formatDateTime(zoom.photo.captured_at)}; received {formatDateTime(zoom.photo.received_at)}.
            {zoom.photo.in_app_capture ? " Taken with the Vendo camera." : " Chosen from the phone’s gallery."}
            {zoom.photo.location ? ` Approximate location ${zoom.photo.location.lat.toFixed(3)}, ${zoom.photo.location.lng.toFixed(3)}.` : ""}
          </p>
        </Modal>
      ) : null}
    </section>
  );
}

type RiderOption = { id: string; name: string; city_id: string; approval: string; online: boolean; vehicle_type: string; plate_number: string; captured_at: string | null };

/**
 * Sends a chosen rider to the deal's pickup instead of waiting for matching. Only before pickup. The server checks
 * the rider is approved, online, free and has a recent location near the pickup.
 */
function AssignRider({ orderId, cityId, current, onDone }: { orderId: string; cityId: string | null; current: string | null; onDone: () => void }) {
  const [rider, setRider] = useState("");
  const [reason, setReason] = useState("");
  const riders = useQuery({
    queryKey: ["admin-riders", cityId],
    queryFn: () => request<RiderOption[]>(`/v1/admin/riders?limit=50${cityId ? `&city_id=${cityId}` : ""}`),
  });
  const assign = useMutation({
    mutationFn: () => request(`/v1/admin/orders/${orderId}/reassign`, "POST", { rider_id: rider, reason: reason.trim() }),
    onSuccess: () => {
      setRider("");
      setReason("");
      onDone();
    },
  });
  const options = (riders.data ?? []).filter((r) => r.approval === "approved").sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return (
    <>
      <h3>{current ? "Change the rider" : "Assign a rider"}</h3>
      <p className="muted">
        {current ? `${current} has this pickup. ` : "No rider has accepted this pickup yet. "}
        Choose an online rider to send them straight to it. They must be free, with a recent location near the pickup.
      </p>
      {riders.isError ? <p className="text-danger">{riders.error.message}</p> : null}
      <select className="select" value={rider} onChange={(e) => setRider(e.target.value)} disabled={riders.isPending}>
        <option value="">{riders.isPending ? "Loading riders…" : options.length ? "Choose a rider…" : "No approved riders in this city"}</option>
        {options.map((r) => (
          <option key={r.id} value={r.id} disabled={!r.online}>
            {r.name} · {r.vehicle_type} {r.plate_number} · {r.online ? (r.captured_at ? `online, seen ${formatDateTime(r.captured_at)}` : "online") : "offline"}
          </option>
        ))}
      </select>
      <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} hint="At least 10 characters. Recorded in the audit log." />
      {assign.isError ? <p className="text-danger">{assign.error.message}</p> : null}
      <Button variant="secondary" disabled={!rider || reason.trim().length < 10} loading={assign.isPending} onClick={() => assign.mutate()}>
        {current ? "Change rider" : "Assign rider"}
      </Button>
    </>
  );
}
