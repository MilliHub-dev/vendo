"use client";

import { Pencil, Plus, Ticket } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, request } from "@/api/client";
import { useCities } from "@/api/queries";
import type { Row } from "@/api/types";
import { formatDateTime } from "@/lib/dates";
import { formatNaira } from "@/lib/money";

import { Badge, Button, Empty, Input, Modal, Spinner, Switch } from "./ui";

type Promo = {
  id: string; code: string; active: boolean; starts_at: string; ends_at: string;
  scope: "all" | "food" | "dispatch"; city_id: string | null; vendor_id: string | null;
  basis: "delivery" | "food_subtotal"; kind: "fixed" | "percent"; value: number;
  max_discount_kobo: number; minimum_total_kobo: number; max_uses: number; per_customer_limit: number; used_count: number;
};
type Input = Omit<Promo, "id" | "used_count">;

/** What the code takes money off. Each choice is one scope + basis pair the server accepts. */
const TARGETS = {
  food_items: { label: "Food orders: the food items", scope: "food", basis: "food_subtotal" },
  food_delivery: { label: "Food orders: the delivery fee", scope: "food", basis: "delivery" },
  send_delivery: { label: "Send (parcel) orders: the delivery fee", scope: "dispatch", basis: "delivery" },
  any_delivery: { label: "Any order: the delivery fee", scope: "all", basis: "delivery" },
} as const;
type Target = keyof typeof TARGETS;
const targetOf = (p: Pick<Promo, "scope" | "basis">): Target =>
  p.basis === "food_subtotal" ? "food_items" : p.scope === "food" ? "food_delivery" : p.scope === "dispatch" ? "send_delivery" : "any_delivery";

type Form = {
  code: string; active: boolean; target: Target; kind: "fixed" | "percent"; amount: string; cap: string; minimum: string;
  city: string; vendor: string; starts: string; ends: string; maxUses: string; perCustomer: string;
};

const pad = (n: number) => String(n).padStart(2, "0");
/** ISO time → the value a datetime-local input shows, in the admin's own time zone. */
const toLocal = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const naira = (kobo: number) => String(kobo / 100);
const toKobo = (v: string) => Math.round(Number(v.replace(/,/g, "")) * 100);

function blank(): Form {
  const now = new Date(), month = new Date(now.getTime() + 30 * 86_400_000);
  return { code: "", active: true, target: "food_delivery", kind: "fixed", amount: "", cap: "", minimum: "0", city: "", vendor: "", starts: toLocal(now.toISOString()), ends: toLocal(month.toISOString()), maxUses: "1000", perCustomer: "1" };
}
const fromPromo = (p: Promo): Form => ({
  code: p.code, active: p.active, target: targetOf(p), kind: p.kind,
  amount: p.kind === "percent" ? String(p.value / 100) : naira(p.value), cap: p.kind === "percent" ? naira(p.max_discount_kobo) : "",
  minimum: naira(p.minimum_total_kobo), city: p.city_id ?? "", vendor: p.vendor_id ?? "", starts: toLocal(p.starts_at), ends: toLocal(p.ends_at),
  maxUses: String(p.max_uses), perCustomer: String(p.per_customer_limit),
});

/** "10% off the food items, up to ₦1,000" */
function describe(p: Pick<Promo, "kind" | "value" | "max_discount_kobo" | "scope" | "basis">) {
  const what = p.basis === "food_subtotal" ? "the food items" : "delivery";
  return p.kind === "percent" ? `${p.value / 100}% off ${what}, up to ${formatNaira(p.max_discount_kobo)}` : `${formatNaira(p.value)} off ${what}`;
}
function status(p: Promo, now: number) {
  if (!p.active) return <Badge>Paused</Badge>;
  if (Date.parse(p.ends_at) <= now) return <Badge>Ended</Badge>;
  if (p.used_count >= p.max_uses) return <Badge tone="warning">Used up</Badge>;
  if (Date.parse(p.starts_at) > now) return <Badge tone="primary">Scheduled</Badge>;
  return <Badge tone="success">Live</Badge>;
}

export function PromoCodes() {
  const promos = useQuery({ queryKey: ["promos"], queryFn: () => request<Promo[]>("/v1/admin/promos") });
  const cities = useCities();
  const vendors = useQuery({ queryKey: ["promo-vendors"], queryFn: async () => (await api.data("vendors", 0)).items as Row[] });
  const [editing, setEditing] = useState<Promo | "new" | null>(null);
  const cityName = (id: string | null) => (id ? String(cities.data?.find((c) => c.id === id)?.name ?? "One city") : "All cities");
  const vendorName = (id: string | null) => (id ? String(vendors.data?.find((v) => v.id === id)?.name ?? "One store") : null);
  const now = Date.now();
  const list = [...(promos.data ?? [])].sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at));

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <p className="muted page-intro" style={{ margin: 0 }}>
          Customers type these codes in their cart. The server works out the discount and checks the dates, limits and minimum order, so a code can never take off more than you set here.
          Every change is recorded in the audit log.
        </p>
        <Button onClick={() => setEditing("new")}><Plus size={16} /> New promo code</Button>
      </div>
      {promos.isError ? <p className="text-danger">{promos.error.message}</p> : promos.isPending ? <Spinner /> : !list.length ? (
        <Empty icon={<Ticket />} title="No promo codes yet" action={<Button onClick={() => setEditing("new")}>Create the first one</Button>}>
          Create a code such as FREEDELIVERY or WELCOME10 and share it with customers.
        </Empty>
      ) : (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>Code</th><th>Status</th><th>Discount</th><th>Where</th><th className="num">Minimum order</th><th className="num">Used</th><th>Runs</th><th /></tr></thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td><strong>{p.code}</strong></td>
                  <td>{status(p, now)}</td>
                  <td>{describe(p)}<div className="muted">{TARGETS[targetOf(p)].label.split(":")[0]}</div></td>
                  <td>{cityName(p.city_id)}{vendorName(p.vendor_id) ? <div className="muted">{vendorName(p.vendor_id)} only</div> : null}</td>
                  <td className="num">{p.minimum_total_kobo ? formatNaira(p.minimum_total_kobo) : "None"}</td>
                  <td className="num">{p.used_count} / {p.max_uses}<div className="muted">{p.per_customer_limit} per customer</div></td>
                  <td className="muted">{formatDateTime(p.starts_at)}<br />to {formatDateTime(p.ends_at)}</td>
                  <td><Button size="sm" variant="secondary" onClick={() => setEditing(p)}><Pencil size={14} /> Edit</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing ? <PromoForm promo={editing === "new" ? null : editing} cities={cities.data ?? []} vendors={vendors.data ?? []} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function PromoForm({ promo, cities, vendors, onClose }: { promo: Promo | null; cities: Row[]; vendors: Row[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>(() => (promo ? fromPromo(promo) : blank()));
  const [tried, setTried] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const t = TARGETS[form.target];
  const forFood = t.scope === "food";

  const amount = Number(form.amount.replace(/,/g, ""));
  const value = form.kind === "percent" ? Math.round(amount * 100) : toKobo(form.amount);
  const input: Input = {
    code: form.code.trim().toUpperCase(), active: form.active, scope: t.scope, basis: t.basis, kind: form.kind, value,
    // a fixed amount is its own cap
    max_discount_kobo: form.kind === "percent" ? toKobo(form.cap) : value,
    minimum_total_kobo: toKobo(form.minimum || "0"),
    city_id: form.city || null, vendor_id: forFood && form.vendor ? form.vendor : null,
    starts_at: new Date(form.starts).toISOString(), ends_at: new Date(form.ends).toISOString(),
    max_uses: Number(form.maxUses), per_customer_limit: Number(form.perCustomer),
  };
  const whole = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  const errors = {
    code: /^[A-Z0-9_-]{3,32}$/.test(input.code) ? null : "3 to 32 letters, numbers, - or _",
    amount: !Number.isFinite(amount) || amount <= 0 ? "Enter an amount" : form.kind === "percent" && amount > 100 ? "At most 100%" : form.kind === "percent" && !Number.isInteger(amount * 100) ? "Up to 2 decimal places" : null,
    cap: form.kind === "percent" && (!Number.isFinite(input.max_discount_kobo) || input.max_discount_kobo <= 0) ? "Enter the most it can take off" : null,
    minimum: !Number.isFinite(input.minimum_total_kobo) || input.minimum_total_kobo < 0 ? "Enter an amount, or 0" : null,
    dates: Number.isNaN(Date.parse(input.starts_at)) || Number.isNaN(Date.parse(input.ends_at)) ? "Choose both dates" : Date.parse(input.ends_at) <= Date.parse(input.starts_at) ? "The end must be after the start" : null,
    maxUses: whole(input.max_uses, 1, 1_000_000) ? null : "1 to 1,000,000",
    perCustomer: whole(input.per_customer_limit, 1, 1000) ? null : "1 to 1,000",
  };
  const valid = !Object.values(errors).some(Boolean);
  const show = (e: string | null) => (tried ? e : null);

  const save = useMutation({
    mutationFn: () => request<Promo>(promo ? `/v1/admin/promos/${promo.id}` : "/v1/admin/promos", promo ? "PUT" : "POST", input),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["promos"] }); onClose(); },
  });
  const cityVendors = vendors.filter((v) => !form.city || v.city_id === form.city);

  return (
    <Modal title={promo ? `Edit ${promo.code}` : "New promo code"} onClose={onClose} wide
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={save.isPending} onClick={() => { setTried(true); if (valid) save.mutate(); }}>{promo ? "Save changes" : "Create promo code"}</Button>
      </>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setTried(true); if (valid) save.mutate(); }}>
        <div className="grid-2">
          <Input label="Code" placeholder="e.g. FREEDELIVERY" value={form.code} onChange={(e) => set("code", e.target.value.toUpperCase())} error={show(errors.code)} hint="Customers type this. Letters and numbers, no spaces." />
          <div className="stack" style={{ justifyContent: "flex-end" }}>
            <Switch label={form.active ? "Switched on" : "Paused"} checked={form.active} onChange={(v) => set("active", v)} />
          </div>
        </div>

        <h3>Discount</h3>
        <label className="field">
          <span className="label">What it takes money off</span>
          <select className="select" value={form.target} onChange={(e) => set("target", e.target.value as Target)}>
            {Object.entries(TARGETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
        </label>
        <div className="grid-2">
          <label className="field">
            <span className="label">Type</span>
            <select className="select" value={form.kind} onChange={(e) => set("kind", e.target.value as Form["kind"])}>
              <option value="fixed">A fixed amount off (₦)</option>
              <option value="percent">A percentage off (%)</option>
            </select>
          </label>
          <Input label={form.kind === "percent" ? "Percentage off" : "Amount off"} prefix={form.kind === "percent" ? "%" : "₦"} inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} error={show(errors.amount)}
            hint={form.kind === "fixed" ? "Never more than the delivery fee or items it applies to." : undefined} />
          {form.kind === "percent" ? <Input label="Most it can take off" prefix="₦" inputMode="numeric" value={form.cap} onChange={(e) => set("cap", e.target.value)} error={show(errors.cap)} /> : null}
          <Input label="Minimum order total" prefix="₦" inputMode="numeric" value={form.minimum} onChange={(e) => set("minimum", e.target.value)} error={show(errors.minimum)} hint="0 for no minimum. Compared with the order total before the discount." />
        </div>

        <h3>Where</h3>
        <div className="grid-2">
          <label className="field">
            <span className="label">City</span>
            <select className="select" value={form.city} onChange={(e) => { set("city", e.target.value); set("vendor", ""); }}>
              <option value="">All cities</option>
              {cities.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.name)}</option>)}
            </select>
          </label>
          {forFood ? (
            <label className="field">
              <span className="label">Store</span>
              <select className="select" value={form.vendor} onChange={(e) => set("vendor", e.target.value)}>
                <option value="">All stores</option>
                {cityVendors.map((v) => <option key={String(v.id)} value={String(v.id)}>{String(v.name)}</option>)}
              </select>
            </label>
          ) : null}
        </div>

        <h3>When and how often</h3>
        <div className="grid-2">
          <Input label="Starts" type="datetime-local" value={form.starts} onChange={(e) => set("starts", e.target.value)} error={show(errors.dates)} />
          <Input label="Ends" type="datetime-local" value={form.ends} onChange={(e) => set("ends", e.target.value)} />
          <Input label="Total uses allowed" inputMode="numeric" value={form.maxUses} onChange={(e) => set("maxUses", e.target.value)} error={show(errors.maxUses)} hint={promo ? `Used ${promo.used_count} times so far.` : undefined} />
          <Input label="Uses per customer" inputMode="numeric" value={form.perCustomer} onChange={(e) => set("perCustomer", e.target.value)} error={show(errors.perCustomer)} />
        </div>

        {valid ? <p className="muted">Customers see: {describe(input)}{input.minimum_total_kobo ? ` on orders of ${formatNaira(input.minimum_total_kobo)} or more` : ""}.</p> : null}
        {save.isError ? <p className="text-danger">{save.error.message}</p> : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
