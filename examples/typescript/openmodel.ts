// Shared helpers for the OpenModel TypeScript examples.
//
// Talks to OpenModel with the official `openai` npm package; the only
// OpenModel-specific parts are here:
//
//   client()        an OpenAI client pointed at OPENMODEL_BASE_URL with OPENMODEL_API_KEY
//   pickModel()     the first model of a kind (text / vision / image / asr / tts) that
//                   GET /v1/models lists, or the one named in OPENMODEL_<KIND>_MODEL
//   receiptOf()     the worker-signed receipt carried in the X-OM-Receipt response header
//   Bill            a running cost table priced from GET /v1/catalog

import OpenAI from "openai";

export const BASE_URL = (process.env.OPENMODEL_BASE_URL ?? "https://openmodel.filfox.info/v1")
  .replace(/\/$/, "");

export function client(): OpenAI {
  const key = process.env.OPENMODEL_API_KEY;
  if (!key) {
    console.error('Set OPENMODEL_API_KEY to your API key (see docs/getting-started.md).');
    process.exit(1);
  }
  // Retries cover the short 503s a worker returns while its GPU is busy with a
  // Filecoin proof; the SDK honours the Retry-After header the gateway sends.
  return new OpenAI({ baseURL: BASE_URL, apiKey: key, maxRetries: 4, timeout: 600_000 });
}

export async function pickModel(c: OpenAI, kind: string): Promise<string> {
  const override = process.env[`OPENMODEL_${kind.toUpperCase()}_MODEL`];
  if (override) return override;
  const models = await c.models.list();
  for (const m of models.data) {
    if ((m as unknown as { modality?: string }).modality === kind) return m.id;
  }
  console.error(`No ${kind} model is being served right now (GET /v1/models lists none).`);
  process.exit(1);
}

export function receiptOf(headers: Headers): Record<string, unknown> | null {
  const raw = headers.get("x-om-receipt");
  if (!raw) return null;
  return JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as Record<string, unknown>;
}

// /v1/models lists "Org/Name"; /v1/catalog keys the same model as "/models/Org--Name".
function catalogKey(id: string): string {
  const s = id.startsWith("/models/") ? id.slice("/models/".length) : id;
  return s.replace("--", "/").toLowerCase();
}

interface CatalogEntry {
  id: string;
  price_unit?: string;
  input_price_usd_per_1m?: string;
  output_price_usd_per_1m?: string;
  unit_price_usd?: string;
}

export interface BillRow {
  step: string;
  quantity: string;
  usd: number;
  requestId: string;
}

export class Bill {
  private prices = new Map<string, CatalogEntry>();
  rows: BillRow[] = [];

  static async load(c: OpenAI): Promise<Bill> {
    const r = await fetch(`${BASE_URL}/catalog`, { headers: { Authorization: `Bearer ${c.apiKey}` } });
    const cat = (await r.json()) as { data?: CatalogEntry[] };
    const b = new Bill();
    for (const m of cat.data ?? []) b.prices.set(catalogKey(m.id), m);
    return b;
  }

  add(step: string, model: string, o: { requestId?: string; tokens?: [number, number]; quantity?: number }): BillRow {
    const p = this.prices.get(catalogKey(model)) ?? ({} as CatalogEntry);
    const unit = p.price_unit ?? "token";
    let usd: number;
    let qty: string;
    if (o.tokens) {
      const pin = Number(p.input_price_usd_per_1m ?? 0);
      const pout = Number(p.output_price_usd_per_1m ?? 0);
      usd = (o.tokens[0] * pin + o.tokens[1] * pout) / 1e6;
      qty = `${o.tokens[0]}+${o.tokens[1]} tok`;
    } else {
      usd = (o.quantity ?? 0) * Number(p.unit_price_usd ?? 0);
      qty = `${o.quantity ?? 0} ${unit}`;
    }
    const row = { step, quantity: qty, usd, requestId: o.requestId ?? "" };
    this.rows.push(row);
    return row;
  }

  print(): void {
    const w = Math.max(...this.rows.map((r) => r.step.length));
    console.log();
    for (const r of this.rows) {
      console.log(`  ${r.step.padEnd(w)}  ${r.quantity.padStart(18)}  $${r.usd.toFixed(6)}  ${r.requestId}`);
    }
    const total = this.rows.reduce((a, r) => a + r.usd, 0);
    console.log(`  ${"total".padEnd(w)}  ${"".padStart(18)}  $${total.toFixed(6)}`);
    console.log("  (prices from GET /v1/catalog; the settled amount is what the receipts commit)");
}

  ceilSeconds(seconds: number): number {
    return Math.max(1, Math.ceil(seconds - 1e-9));
  }
}
