/* Core of the demo apps (/studio, /voice): wallet, API key, deposit, API calls.
 *
 * Rule this module exists to enforce: the key in a page is ALWAYS the visitor's
 * own, created by their own wallet's signature and billed to their own deposit.
 * No server-held key ever reaches here. The UI on top of it is account.js.
 *
 * Zero dependencies. To reuse it on your own site, copy this folder and set GATEWAY.
 */
"use strict";

/* "" = the gateway serving this page. On your own site, name the gateway, e.g.
 * "https://openmodel.filfox.info" (it must allow browser access: gateway.cors). */
export const GATEWAY = "";

const BASE = GATEWAY + "/v1";

const LS = {
  wallet: "om_wallet",
  walletRdns: "om_wallet_rdns",
  key: "om_api_key", // + "::" + address, lowercased
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* fetch → JSON; a failure throws the gateway's own message, with .status. */
async function getJSON(url, init) {
  const r = await fetch(url, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j?.error?.message ?? `HTTP ${r.status}`), { status: r.status });
  return j;
}

/* ---------------- config ---------------- */

let cfgPromise;
export function config() {
  cfgPromise ??= getJSON(`${BASE}/webconfig`);
  return cfgPromise;
}

/* ---------------- wallet (EIP-1193, EIP-6963) ---------------- */

export const wallet = { address: null, provider: null, name: null };

const announced = new Map();

let discovery;
/* Wallet extensions in this browser: [{rdns, name, icon, provider}]. */
export function discoverWallets() {
  discovery ??= new Promise((resolve) => {
    window.addEventListener("eip6963:announceProvider", (e) => {
      const d = e.detail;
      if (d?.info && d.provider) announced.set(d.info.rdns, { rdns: d.info.rdns, name: d.info.name, icon: d.info.icon, provider: d.provider });
    });
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    setTimeout(resolve, 300);
  });
  return discovery.then(() => announced.size ? [...announced.values()]
    : window.ethereum ? [{ rdns: "", name: "Browser wallet", provider: window.ethereum }] : []);
}

function use(w, addr) {
  Object.assign(wallet, { address: addr, provider: w.provider, name: w.name });
  localStorage.setItem(LS.wallet, addr);
  localStorage.setItem(LS.walletRdns, w.rdns);
}

export async function connect(w) {
  const [addr] = await w.provider.request({ method: "eth_requestAccounts" });
  if (!addr) throw new Error("The wallet returned no account.");
  use(w, addr);
  return addr;
}

export function disconnect() {
  Object.assign(wallet, { address: null, provider: null, name: null });
  localStorage.removeItem(LS.wallet);
}

export function savedAddress() {
  return localStorage.getItem(LS.wallet);
}

/* Reconnects without a prompt when the wallet still authorises this origin. */
export async function reconnect() {
  const saved = savedAddress();
  if (!saved) return null;
  const all = await discoverWallets();
  const w = all.find((x) => x.rdns === localStorage.getItem(LS.walletRdns)) ?? (all.length === 1 ? all[0] : null);
  if (!w) return null;
  try {
    const accounts = await w.provider.request({ method: "eth_accounts" });
    if (!accounts.some((a) => a.toLowerCase() === saved.toLowerCase())) return null;
    use(w, saved);
    return saved;
  } catch {
    return null;
  }
}

/* ---------------- API key (the visitor's own) ---------------- */

/* One slot per wallet, shared with the web chat; the bare slot holds a key pasted
 * without a wallet. */
const keySlot = () => {
  const addr = wallet.address ?? savedAddress();
  return addr ? `${LS.key}::${addr.toLowerCase()}` : LS.key;
};

export const savedKey = () => localStorage.getItem(keySlot()) || "";
export const storeKey = (k) => localStorage.setItem(keySlot(), k);
export const forgetKey = () => localStorage.removeItem(keySlot());

const hex = (s) => "0x" + [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("");

/* A wallet-signed key action: "create" (works for new and known wallets alike),
 * "list" or "delete" ({key_id}). One signature each. */
export async function keys(action, extra = {}) {
  const m = await getJSON(`${BASE}/keys/message?` + new URLSearchParams({ wallet: wallet.address, action, ...extra }));
  const signature = await wallet.provider.request({ method: "personal_sign", params: [hex(m.message), wallet.address] });
  return getJSON(`${BASE}/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet: m.wallet, action, issued_at: m.issued_at, signature, ...extra }),
  });
}

/* The account behind a key: {wallet, balance: {available_usd, …}}. */
export function me(key = savedKey()) {
  return getJSON(`${BASE}/me`, { headers: { Authorization: `Bearer ${key}` } });
}

/* ---------------- deposit ---------------- */

const SEL = {
  depositFIL: "0x090d9362",   // depositFIL()
  approve: "0x095ea7b3",      // approve(address,uint256)
  depositToken: "0x338b5dea", // depositToken(address,uint256)
  balanceOf: "0x70a08231",    // balanceOf(address)
};
const pad32 = (h) => h.replace(/^0x/, "").toLowerCase().padStart(64, "0");

/* "0.25" → base units, exactly (no floating point). */
export function toUnits(text, decimals) {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (!m || !(m[1] || m[2]) || (m[2] ?? "").length > decimals) throw new Error("Enter an amount such as 0.5.");
  const units = BigInt((m[1] || "0") + (m[2] ?? "").padEnd(decimals, "0"));
  if (units === 0n) throw new Error("Enter an amount above zero.");
  return units;
}

async function ensureChain(cfg) {
  const chainId = "0x" + Number(cfg.chain_id).toString(16);
  if ((await wallet.provider.request({ method: "eth_chainId" })) === chainId) return;
  try {
    await wallet.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (e) {
    if (e.code !== 4902 || !cfg.chain) throw e;
    await wallet.provider.request({ method: "wallet_addEthereumChain", params: [{ chainId, ...cfg.chain }] });
  }
}

async function send(to, data, value) {
  return wallet.provider.request({
    method: "eth_sendTransaction",
    params: [{ from: wallet.address, to, data, ...(value ? { value: "0x" + value.toString(16) } : {}) }],
  });
}

async function mined(tx) {
  for (let i = 0; i < 90; i++) {
    const r = await wallet.provider.request({ method: "eth_getTransactionReceipt", params: [tx] }).catch(() => null);
    if (r) {
      if (r.status !== "0x1") throw new Error("The transaction was reverted on chain; nothing was deposited.");
      return;
    }
    await sleep(4000);
  }
  throw new Error("The transaction is still unconfirmed. The balance updates by itself once it lands.");
}

/* Deposits `amount` (text) of a /v1/webconfig token from the connected wallet and
 * resolves when the gateway can spend it. progress(text) reports each step. */
export async function deposit(token, amount, progress) {
  const cfg = await config();
  const units = toUnits(amount, token.decimals);
  const before = Number((await me()).balance.available_usd);
  await ensureChain(cfg);
  const native = /^0x0+$/.test(token.address);
  // Checked before any wallet prompt, so a short balance never costs an approval fee.
  const held = BigInt(await wallet.provider.request(native
    ? { method: "eth_getBalance", params: [wallet.address, "latest"] }
    : { method: "eth_call", params: [{ to: token.address, data: SEL.balanceOf + pad32(wallet.address) }, "latest"] }));
  if (held < units) throw new Error(`This wallet does not hold that much ${token.symbol}.`);
  let tx;
  if (native) {
    progress("Confirm the deposit in your wallet…");
    tx = await send(cfg.contract_address, SEL.depositFIL, units);
  } else {
    progress(`Step 1 of 2: approve ${token.symbol} in your wallet…`);
    const approval = await send(token.address, SEL.approve + pad32(cfg.contract_address) + pad32(units.toString(16)));
    progress("Waiting for the approval to confirm…");
    await mined(approval);
    progress(`Step 2 of 2: confirm the ${token.symbol} deposit in your wallet…`);
    tx = await send(cfg.contract_address, SEL.depositToken + pad32(token.address) + pad32(units.toString(16)));
  }
  progress("Deposit sent. Waiting for the chain to confirm it, usually one to two minutes…");
  await mined(tx);
  progress("Confirmed. Waiting for the gateway to see it…");
  for (let i = 0; i < 40; i++) {
    if (Number((await me()).balance.available_usd) > before) return;
    await sleep(3000);
  }
  throw new Error("The deposit is confirmed on chain but not in the balance yet. Refresh the balance in a minute.");
}

/* ---------------- receipts ---------------- */

/* The public settlement proof of a request; {settled: false, …} until its batch is on chain. */
export const proof = (requestId) => getJSON(`${GATEWAY}/api/v1/receipt-proof/${encodeURIComponent(requestId)}`);

/* ---------------- a measured API call ---------------- */

/* Cost of one catalog entry, in USD, for the quantity a request used. */
export function priceOf(catalog, modelId, { tokens, quantity } = {}) {
  const m = catalog.get(modelId) ?? {};
  if (tokens) {
    const pin = Number(m.input_price_usd_per_1m || 0);
    const pout = Number(m.output_price_usd_per_1m || 0);
    return (tokens[0] * pin + tokens[1] * pout) / 1e6;
  }
  return Number(quantity || 0) * Number(m.unit_price_usd || 0);
}

export async function loadCatalog() {
  const j = await getJSON(`${BASE}/catalog`, { headers: { Authorization: `Bearer ${savedKey()}` } });
  return new Map((j.data ?? []).map((m) => [m.id, m]));
}

function b64json(s) {
  try {
    return JSON.parse(atob(s));
  } catch {
    return null;
  }
}

async function request(path, body, headers = {}) {
  const form = body instanceof FormData;
  const init = {
    method: "POST",
    headers: { Authorization: `Bearer ${savedKey()}`, ...(form ? {} : { "Content-Type": "application/json" }), ...headers },
    body: form ? body : JSON.stringify(body),
  };
  let r = await fetch(BASE + path, init);
  // Providers pause for Filecoin proofs; these answers are unbilled and safe to retry.
  for (let i = 0; i < 4 && (r.status === 502 || r.status === 503); i++) {
    await sleep(1000 * Math.min(Number(r.headers.get("Retry-After")) || 5, 60));
    r = await fetch(BASE + path, init);
  }
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw Object.assign(new Error(j?.error?.message ?? `HTTP ${r.status}`), { status: r.status });
  }
  return { r, requestId: r.headers.get("X-Request-ID") ?? "", receipt: b64json(r.headers.get("X-Om-Receipt") ?? "") };
}

/* One API call: {json, requestId, receipt}. `body` is an object or a FormData. */
export async function call(path, body, headers) {
  const { r, ...meta } = await request(path, body, headers);
  return { json: await r.json(), ...meta };
}

/* The same for endpoints that return bytes (speech synthesis): {blob, requestId, receipt}. */
export async function callBinary(path, body) {
  const { r, ...meta } = await request(path, body);
  return { blob: await r.blob(), ...meta };
}

/* The served model of a kind an app should use: the cheapest, then by name, so the
 * same model is picked every time (the catalog comes in no particular order). */
export function pickModel(catalog, kind, prefer = "") {
  const price = (m) => Number(m.unit_price_usd || m.output_price_usd_per_1m || 0);
  const all = [...catalog.values()].filter((m) => m.modality === kind && m.available)
    .sort((a, b) => price(a) - price(b) || a.id.localeCompare(b.id));
  return (all.find((m) => prefer && m.id.includes(prefer)) ?? all[0])?.id ?? null;
}

export function short(addr) {
  return addr ? addr.slice(0, 6) + "…" + addr.slice(-4) : "";
}

export function fmtUSD(x) {
  return "$" + (x >= 0.01 ? x.toFixed(4) : x.toFixed(6));
}
