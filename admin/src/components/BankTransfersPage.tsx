"use client";

import { Landmark } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { request } from "@/api/client";
import { formatDateTime } from "@/lib/dates";
import { formatNaira } from "@/lib/money";

import { Badge, Button, Empty, Input, Modal, Spinner, Textarea } from "./ui";

type Queue = "waiting" | "expired" | "confirmed" | "rejected" | "all";
type Transfer = {
  id: string; code: string; status: "awaiting" | "confirming" | "confirmed" | "rejected"; expired: boolean; amount_kobo: number;
  purpose: "order" | "top_up" | "safepay"; reference: string; order_id: string | null; deal_ref: string | null; item: string | null;
  customer: { id: string; name: string | null; phone: string | null }; sender_name: string | null;
  created_at: string; expires_at: string; sent_at: string | null; bank_reference: string | null; decided_by: string | null; decided_at: string | null;
  reject_reason: string | null; paid_elsewhere: boolean;
};

const queues: { id: Queue; label: string }[] = [
  { id: "waiting", label: "Waiting" },
  { id: "expired", label: "Not sent in time" },
  { id: "confirmed", label: "Confirmed" },
  { id: "rejected", label: "Rejected" },
  { id: "all", label: "All" },
];
const purposeLabel = { order: "Order", top_up: "Wallet top-up", safepay: "Vendo Pay" } as const;
/** "₦12,500.50" or "12500.5" → kobo; NaN if it isn't an amount */
const toKobo = (v: string) => (/^\s*₦?\s*[\d,]+(\.\d{1,2})?\s*$/.test(v) ? Math.round(Number(v.replace(/[₦,\s]/g, "")) * 100) : NaN);

/**
 * Customers who chose "Pay by bank transfer" send money to Vendo's account with a code in the narration.
 * Staff confirm here only what they can see in the bank app: never a screenshot or the customer's word.
 */
export function BankTransfersPage() {
  const [queue, setQueue] = useState<Queue>("waiting");
  const [confirming, setConfirming] = useState<Transfer | null>(null);
  const [rejecting, setRejecting] = useState<Transfer | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const list = useQuery({ queryKey: ["bank-transfers", queue], queryFn: () => request<{ items: Transfer[] }>(`/v1/admin/bank-transfers?queue=${queue}&limit=200`), refetchInterval: 20_000 });

  return (
    <div className="stack">
      <p className="muted page-intro">
        Payments made by bank transfer to Vendo’s account. Open the bank app, find a transfer with the customer’s code (VD…) in the narration and the exact amount, then confirm it here with the
        bank’s transaction reference. <strong>Never confirm from a screenshot or a receipt the customer sends</strong>: fake transfer receipts are common. Only confirm money you can see in the account.
      </p>
      {done ? (
        <section className="card" role="status">
          <strong>Confirmed.</strong> {done}
        </section>
      ) : null}
      <section className="card filters">
        <div className="segmented" role="tablist" aria-label="Queue">
          {queues.map((q) => (
            <button key={q.id} type="button" role="tab" aria-selected={queue === q.id} onClick={() => setQueue(q.id)}>
              {q.label}
            </button>
          ))}
        </div>
      </section>
      {list.error ? <p className="text-danger">{list.error.message}</p> : null}
      {list.isPending ? (
        <Spinner />
      ) : !list.data?.items.length ? (
        <Empty icon={<Landmark />} title={queue === "waiting" ? "No transfers waiting" : "Nothing here"}>
          {queue === "waiting" ? "When a customer chooses bank transfer, it appears here. Ones they’ve marked as sent come first." : "No transfers in this list."}
        </Empty>
      ) : (
        <section className="card card--flush">
          <div className="table-wrap">
            <table className="table table--data">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Amount</th>
                  <th>For</th>
                  <th>Customer</th>
                  <th>Status</th>
                  <th>{queue === "confirmed" || queue === "rejected" ? "Decided" : "Started"}</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <strong style={{ fontFamily: "var(--font-mono, monospace)", letterSpacing: "0.04em" }}>{t.code}</strong>
                    </td>
                    <td>
                      <strong>{formatNaira(t.amount_kobo)}</strong>
                    </td>
                    <td>
                      {purposeLabel[t.purpose]}
                      <br />
                      <span className="muted">{t.item ?? "—"}{t.deal_ref ? ` · ${t.deal_ref}` : ""}</span>
                    </td>
                    <td>
                      {t.customer.name ?? "—"}
                      <br />
                      <span className="muted">{t.customer.phone ?? ""}</span>
                      {t.sender_name ? (
                        <>
                          <br />
                          <span className="muted">Sent from: {t.sender_name}</span>
                        </>
                      ) : null}
                    </td>
                    <td>
                      {t.status === "confirmed" ? (
                        <Badge tone="success">Confirmed</Badge>
                      ) : t.status === "rejected" ? (
                        <Badge tone="danger">Rejected</Badge>
                      ) : t.status === "confirming" ? (
                        <Badge tone="warning">Being confirmed</Badge>
                      ) : t.sent_at ? (
                        <Badge tone="primary">Customer says sent</Badge>
                      ) : t.expired ? (
                        <Badge>Not sent in time</Badge>
                      ) : (
                        <Badge>Waiting for customer</Badge>
                      )}
                      {t.paid_elsewhere && t.status !== "confirmed" ? <> <Badge tone="danger">Already paid another way</Badge></> : null}
                      {t.bank_reference ? <><br /><span className="muted">Bank ref {t.bank_reference}</span></> : null}
                      {t.reject_reason ? <><br /><span className="muted">{t.reject_reason}</span></> : null}
                    </td>
                    <td className="muted">
                      {t.decided_at ? `${formatDateTime(t.decided_at)}${t.decided_by ? ` · ${t.decided_by}` : ""}` : (
                        <>
                          {formatDateTime(t.created_at)}
                          {t.sent_at ? <><br />Sent {formatDateTime(t.sent_at)}</> : null}
                        </>
                      )}
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {t.status === "awaiting" || t.status === "confirming" ? (
                        <span className="row" style={{ justifyContent: "flex-end" }}>
                          <Button size="sm" onClick={() => { setDone(null); setConfirming(t); }}>Confirm</Button>
                          {t.status === "awaiting" ? <Button size="sm" variant="secondary" onClick={() => setRejecting(t)}>Reject</Button> : null}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {confirming ? <ConfirmTransfer transfer={confirming} onClose={() => setConfirming(null)} onDone={(outcome) => { setConfirming(null); setDone(outcome); }} /> : null}
      {rejecting ? <RejectTransfer transfer={rejecting} onClose={() => setRejecting(null)} /> : null}
    </div>
  );
}

function ConfirmTransfer({ transfer: t, onClose, onDone }: { transfer: Transfer; onClose: () => void; onDone: (outcome: string) => void }) {
  const qc = useQueryClient();
  const [amount, setAmount] = useState("");
  const [bankRef, setBankRef] = useState("");
  const [seen, setSeen] = useState(false);
  const kobo = toKobo(amount);
  const confirm = useMutation({
    mutationFn: () => request<{ status: "confirmed"; outcome: string }>(`/v1/admin/bank-transfers/${t.id}/confirm`, "POST", { amount_kobo: kobo, bank_reference: bankRef.trim() }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["bank-transfers"] });
      qc.invalidateQueries({ queryKey: ["overview"] });
      onDone(r.outcome);
    },
  });
  const amountError = amount && !Number.isFinite(kobo) ? "Enter an amount, e.g. 12500" : amount && kobo !== t.amount_kobo ? `This doesn’t match the ${formatNaira(t.amount_kobo)} owed. Don’t confirm a different amount.` : null;
  const ready = Number.isFinite(kobo) && bankRef.trim().length >= 4 && seen && !amountError;

  return (
    <Modal
      title={`Confirm transfer ${t.code}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready} loading={confirm.isPending} onClick={() => confirm.mutate()}>Confirm payment</Button>
        </>
      }>
      <div className="stack">
        <p>
          Look in Vendo’s bank app for a transfer of <strong>{formatNaira(t.amount_kobo)}</strong> with <strong>{t.code}</strong> in the narration
          {t.sender_name ? <>, possibly from <strong>{t.sender_name}</strong></> : null}.
        </p>
        {t.paid_elsewhere ? <p className="text-danger">This was already paid another way. Don’t confirm it: send this money back to the customer.</p> : null}
        <Input label="Amount you can see in the account (₦)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={amountError ?? undefined}
          hint="Type what the bank app shows, not what the customer says." />
        <Input label="Bank transaction reference" value={bankRef} onChange={(e) => setBankRef(e.target.value)}
          hint="The transaction or session ID from the bank app. A reference can only be used once, so the same money can’t pay for two things." />
        <label className="row" style={{ alignItems: "flex-start", gap: 8 }}>
          <input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} />
          <span>I can see this money in Vendo’s account. I’m not going by a screenshot or receipt from the customer.</span>
        </label>
        {confirm.isError ? <p className="text-danger">{confirm.error.message}</p> : null}
      </div>
    </Modal>
  );
}

function RejectTransfer({ transfer: t, onClose }: { transfer: Transfer; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const reject = useMutation({
    mutationFn: () => request(`/v1/admin/bank-transfers/${t.id}/reject`, "POST", { reason: reason.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank-transfers"] });
      qc.invalidateQueries({ queryKey: ["overview"] });
      onClose();
    },
  });
  return (
    <Modal
      title={`Reject transfer ${t.code}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={reason.trim().length < 5} loading={reject.isPending} onClick={() => reject.mutate()}>Reject</Button>
        </>
      }>
      <div className="stack">
        <p>Only reject when no matching money has arrived. The customer is told, with your reason, and asked to contact support with their receipt.</p>
        <Textarea label="Reason (the customer sees this)" value={reason} onChange={(e) => setReason(e.target.value)} hint="e.g. “No transfer with this code reached Vendo’s account.”" />
        {reject.isError ? <p className="text-danger">{reject.error.message}</p> : null}
      </div>
    </Modal>
  );
}
