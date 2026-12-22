"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { request } from "@/api/client";
import { formatNaira } from "@/lib/money";

import { Button, Input, Spinner } from "./ui";

type Settings = { fee_bps: number; fee_min_kobo: number; fee_max_kobo: number; min_price_kobo: number; max_price_kobo: number | null; inspection_hours: number[] };
type Form = { feePercent: string; feeMin: string; feeMax: string; minPrice: string; maxPrice: string; hours: string };

const naira = (kobo: number) => String(kobo / 100);
const toKobo = (v: string) => Math.round(Number(v.replace(/,/g, "")) * 100);
const fromSettings = (s: Settings): Form => ({
  feePercent: String(s.fee_bps / 100),
  feeMin: naira(s.fee_min_kobo),
  feeMax: naira(s.fee_max_kobo),
  minPrice: naira(s.min_price_kobo),
  maxPrice: s.max_price_kobo === null ? "" : naira(s.max_price_kobo),
  hours: s.inspection_hours.join(", "),
});

/** The Vendo Pay fee and deal limits. The app shows these and the server charges them; agreed deals keep their fee. */
export function VendoPaySettings() {
  const qc = useQueryClient();
  const current = useQuery({ queryKey: ["safepay-settings"], queryFn: () => request<Settings>("/v1/admin/safepay/settings") });
  const [form, setForm] = useState<Form | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (current.data && !form) setForm(fromSettings(current.data));
  }, [current.data, form]);

  const save = useMutation({
    mutationFn: (s: Settings) => request<Settings>("/v1/admin/safepay/settings", "PUT", s),
    onSuccess: (s) => {
      qc.setQueryData(["safepay-settings"], s);
      setForm(fromSettings(s));
      setSaved(true);
    },
  });

  if (current.isPending || !form) return current.isError ? <p className="text-danger">{current.error.message}</p> : <Spinner />;

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setSaved(false);
    setForm({ ...form, [k]: e.target.value });
  };
  const pct = Number(form.feePercent);
  const hours = form.hours.split(/[,\s]+/).filter(Boolean).map(Number);
  const next: Settings = {
    fee_bps: Math.round(pct * 100),
    fee_min_kobo: toKobo(form.feeMin),
    fee_max_kobo: toKobo(form.feeMax),
    min_price_kobo: toKobo(form.minPrice),
    // blank: no largest deal
    max_price_kobo: form.maxPrice.trim() ? toKobo(form.maxPrice) : null,
    inspection_hours: [...new Set(hours)].sort((a, b) => a - b),
  };
  const bad = (v: number) => !Number.isFinite(v) || v < 0;
  const errors = {
    feePercent: bad(pct) || pct > 20 ? "Between 0 and 20%" : null,
    feeMin: bad(next.fee_min_kobo) ? "Enter an amount" : null,
    feeMax: bad(next.fee_max_kobo) ? "Enter an amount" : next.fee_max_kobo < next.fee_min_kobo ? "Can’t be less than the minimum fee" : null,
    minPrice: bad(next.min_price_kobo) || next.min_price_kobo < 10_000 ? "At least ₦100" : null,
    maxPrice:
      next.max_price_kobo === null ? null
        : bad(next.max_price_kobo) || next.max_price_kobo > 100_000_000_000 ? "At most ₦1,000,000,000, or leave it blank for no limit"
        : next.max_price_kobo < next.min_price_kobo ? "Can’t be less than the smallest deal" : null,
    hours: !hours.length || hours.length > 5 || hours.some((h) => !Number.isInteger(h) || h < 1 || h > 336) ? "1 to 5 whole numbers of hours, each 1 to 336, separated by commas" : null,
  };
  const valid = !Object.values(errors).some(Boolean);
  const example = 5_000_000; // ₦50,000
  const exampleFee = Math.min(next.fee_max_kobo, Math.max(next.fee_min_kobo, Math.round((example * next.fee_bps) / 10_000)));

  return (
    <div className="stack">
      <p className="muted page-intro">
        <Link href="/vendo-pay/">← Disputes and deals</Link>
        <br />
        The Vendo Pay fee and the limits for new deals. The app shows these numbers and the server charges exactly them. A change applies to deals started afterwards; deals already
        agreed keep their fee. Every change is recorded in the audit log.
      </p>
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save.mutate(next);
        }}>
        <h3>Fee</h3>
        <div className="grid-2">
          <Input label="Fee (% of the price)" inputMode="decimal" value={form.feePercent} onChange={set("feePercent")} error={errors.feePercent} />
          <Input label="Minimum fee" prefix="₦" inputMode="numeric" value={form.feeMin} onChange={set("feeMin")} error={errors.feeMin} />
          <Input label="Maximum fee" prefix="₦" inputMode="numeric" value={form.feeMax} onChange={set("feeMax")} error={errors.feeMax} />
        </div>
        {valid ? <p className="muted">On a {formatNaira(example)} item the fee would be {formatNaira(exampleFee)}.</p> : null}
        <h3>Deals</h3>
        <div className="grid-2">
          <Input label="Smallest deal" prefix="₦" inputMode="numeric" value={form.minPrice} onChange={set("minPrice")} error={errors.minPrice} />
          <Input label="Largest deal" prefix="₦" inputMode="numeric" placeholder="No limit" hint="Leave blank for no limit" value={form.maxPrice} onChange={set("maxPrice")} error={errors.maxPrice} />
          <Input label="Checking times (hours)" hint="The buyer’s choices, e.g. 24, 48, 72" value={form.hours} onChange={set("hours")} error={errors.hours} />
        </div>
        {save.isError ? <p className="text-danger">{save.error.message}</p> : null}
        <div className="row">
          <Button type="submit" loading={save.isPending} disabled={!valid}>
            Save
          </Button>
          {saved ? <span className="muted">Saved. New deals use these numbers.</span> : null}
        </div>
      </form>
    </div>
  );
}
