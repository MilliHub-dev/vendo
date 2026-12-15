"use client";

import Link from "next/link";
import { Route } from "lucide-react";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { request } from "@/api/client";
import { useCities } from "@/api/queries";
import { formatDate } from "@/lib/format";
import { formatNaira, nairaToKobo } from "@/lib/money";

import { Badge, Button, Empty, Input, Modal, Spinner, Switch } from "./ui";

type City = { id: string; name: string; is_active: boolean };
type Rate = { id: string; from_city: { id: string; name: string }; to_city: { id: string; name: string }; fee_kobo: number; is_active: boolean; updated_at: string };
type Pair = { a: City; b: City; rate?: Rate };

const MIN_KOBO = 10_000; // ₦100, the server's limits
const MAX_KOBO = 10_000_000; // ₦100,000
const pairKey = (x: string, y: string) => [x, y].sort().join("|");

/**
 * Vendo Pay interstate delivery prices: one price per pair of cities, the same in both directions.
 * Within a city, Vendo Pay uses that city's dispatch rates (Cities & pricing), so nothing is set here for that.
 */
export function VendoPayPage() {
  const cities = useCities();
  const rates = useQuery({ queryKey: ["safepay-interstate-rates"], queryFn: () => request<{ items: Rate[] }>("/v1/admin/safepay/interstate-rates") });
  const [editing, setEditing] = useState<Pair | null>(null);

  const pairs = useMemo<Pair[]>(() => {
    const list = ((cities.data ?? []) as unknown as City[]).filter((c) => c.is_active);
    const byPair = new Map((rates.data?.items ?? []).map((r) => [pairKey(r.from_city.id, r.to_city.id), r]));
    const out: Pair[] = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) out.push({ a: list[i]!, b: list[j]!, rate: byPair.get(pairKey(list[i]!.id, list[j]!.id)) });
    // a route whose city has been switched off keeps its price; show it so it isn't forgotten
    const shown = new Set(out.map((p) => pairKey(p.a.id, p.b.id)));
    for (const r of rates.data?.items ?? []) {
      if (shown.has(pairKey(r.from_city.id, r.to_city.id))) continue;
      out.push({ a: { ...r.from_city, is_active: false }, b: { ...r.to_city, is_active: false }, rate: r });
    }
    return out.sort((x, y) => Number(!!x.rate) - Number(!!y.rate) || `${x.a.name}${x.b.name}`.localeCompare(`${y.a.name}${y.b.name}`));
  }, [cities.data, rates.data]);

  const missing = pairs.filter((p) => !p.rate || !p.rate.is_active).length;
  const error = cities.error ?? rates.error;

  return (
    <div className="stack">
      <p className="muted page-intro">
        <Link href="/vendo-pay/">← Disputes and deals</Link>
        <br />
        What Vendo Pay charges to deliver between two cities. One price per route, the same in both directions. Deals within a city are priced by distance with that city’s rates under
        Cities &amp; pricing; an address up to 100 km outside a city’s service area counts as that city. A new price applies to deals started afterwards; deals already agreed keep
        theirs.
      </p>
      {error ? <p className="text-danger">{error.message}</p> : null}
      {cities.isPending || rates.isPending ? (
        <Spinner />
      ) : !pairs.length ? (
        <Empty icon={<Route />} title="No routes yet">
          Interstate prices need at least two active cities. Switch cities on under Cities &amp; pricing.
        </Empty>
      ) : (
        <>
          {missing ? (
            <p className="muted">
              <Badge tone="warning">{missing} {missing === 1 ? "route" : "routes"} without a price</Badge> Customers can’t start an interstate deal on these.
            </p>
          ) : null}
          <section className="card card--flush">
            <div className="table-wrap">
              <table className="table table--data">
                <thead>
                  <tr>
                    <th>Route</th>
                    <th>Delivery price</th>
                    <th>Status</th>
                    <th>Last changed</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {pairs.map((p) => (
                    <tr key={pairKey(p.a.id, p.b.id)}>
                      <td>
                        {p.a.name} ↔ {p.b.name}
                        {!p.a.is_active || !p.b.is_active ? <span className="muted"> (city switched off)</span> : null}
                      </td>
                      <td>{p.rate ? formatNaira(p.rate.fee_kobo) : <span className="muted">Not set</span>}</td>
                      <td>{!p.rate ? <Badge tone="warning">Not offered</Badge> : p.rate.is_active ? <Badge tone="success">Offered</Badge> : <Badge>Switched off</Badge>}</td>
                      <td className="muted">{p.rate ? formatDate(p.rate.updated_at) : "—"}</td>
                      <td style={{ textAlign: "right" }}>
                        <Button size="sm" variant={p.rate ? "secondary" : "primary"} onClick={() => setEditing(p)}>
                          {p.rate ? "Change" : "Set price"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      {editing ? <EditRate pair={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function EditRate({ pair, onClose }: { pair: Pair; onClose: () => void }) {
  const client = useQueryClient();
  const [naira, setNaira] = useState(pair.rate ? String(pair.rate.fee_kobo / 100) : "");
  const [active, setActive] = useState(pair.rate?.is_active ?? true);
  const [touched, setTouched] = useState(false);
  const kobo = nairaToKobo(Number(naira.replace(/[^\d.]/g, "")) || 0);
  const invalid = kobo < MIN_KOBO || kobo > MAX_KOBO ? `Enter a price between ${formatNaira(MIN_KOBO)} and ${formatNaira(MAX_KOBO)}.` : null;
  const save = useMutation({
    mutationFn: () => request("/v1/admin/safepay/interstate-rates", "PUT", { from_city_id: pair.a.id, to_city_id: pair.b.id, fee_kobo: kobo, is_active: active }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["safepay-interstate-rates"] });
      onClose();
    },
  });
  return (
    <Modal
      title={`${pair.a.name} ↔ ${pair.b.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTouched(true);
              if (!invalid) save.mutate();
            }}>
            Save price
          </Button>
        </>
      }>
      <div className="stack">
        <Input label="Delivery price" prefix="₦" inputMode="decimal" value={naira} onChange={(e) => setNaira(e.target.value)} error={touched ? invalid : null} hint="Charged once per deal, in either direction. Who pays it is agreed in each deal." autoFocus />
        <div className="between">
          <span>
            <strong>Offer this route</strong>
            <br />
            <span className="muted">Switched off, customers can’t start a Vendo Pay deal between these cities.</span>
          </span>
          <Switch checked={active} onChange={setActive} label="Offer this route" />
        </div>
        <p className="muted">Applies to deals started after you save. Deals already agreed keep the price both people accepted.</p>
        {save.isError ? <p className="text-danger">{save.error.message}</p> : null}
      </div>
    </Modal>
  );
}
