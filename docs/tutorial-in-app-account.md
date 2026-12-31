# Tutorial: keys, deposits and balance inside your own web app

Your visitors never have to leave your site. A page on any origin can create an
API key for the visitor's wallet, take a deposit, show the balance and make
billed calls. You need no account with the gateway, no backend and no
permission, and the visitor's money never passes through you.

| Step | What the page does | Where it goes |
|---|---|---|
| Key | `GET /v1/keys/message`, wallet signature, `POST /v1/keys` | gateway API |
| Balance | `GET /v1/me` with the key | gateway API |
| Deposit | read `GET /v1/webconfig`, then a contract call from the visitor's wallet | the chain, directly |
| Proof of a charge | `GET /api/v1/receipt-proof/<request id>` | gateway API |

The gateway must allow browser access (`gateway.cors.enabled`). The hosted one,
`https://openmodel.filfox.info`, does.

## The whole flow in one file

Save this as `index.html`, serve it (`python3 -m http.server`), and open it in
a browser with a wallet extension:

```html
<!doctype html>
<meta charset="utf-8">
<title>My app on OpenModel</title>
<button id="connect">Connect wallet</button>
<button id="deposit">Add 0.1 FIL</button>
<button id="ask">Ask</button>
<pre id="out"></pre>
<script type="module">
const GATEWAY = "https://openmodel.filfox.info";
const out = (x) => { document.getElementById("out").textContent += x + "\n"; };
const api = async (path, init) => {
  const r = await fetch(GATEWAY + path, init);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message ?? r.status);
  return j;
};
const post = (path, body, key) => api(path, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) },
  body: JSON.stringify(body),
});
const eth = (method, params = []) => window.ethereum.request({ method, params });
let wallet, key;

// 1. A key: the wallet signs a text composed by the gateway. No transaction, no fee.
async function connect() {
  [wallet] = await eth("eth_requestAccounts");
  key = localStorage.getItem("my-app-key:" + wallet);
  if (!key) {
    const m = await api(`/v1/keys/message?wallet=${wallet}&action=create&name=my-app`);
    const hex = "0x" + [...new TextEncoder().encode(m.message)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const signature = await eth("personal_sign", [hex, wallet]);
    key = (await post("/v1/keys", { wallet, action: "create", name: "my-app", issued_at: m.issued_at, signature })).api_key;
    localStorage.setItem("my-app-key:" + wallet, key);   // shown once: keep it
  }
  out("balance $" + await balance());
}

// 2. The balance the visitor can spend, in USD.
const balance = async () => (await api("/v1/me", { headers: { Authorization: `Bearer ${key}` } })).balance.available_usd;

// 3. A deposit: a plain contract call from the visitor's wallet. It never passes through you.
async function deposit() {
  const cfg = await api("/v1/webconfig");
  const chainId = "0x" + cfg.chain_id.toString(16);
  try {
    await eth("wallet_switchEthereumChain", [{ chainId }]);
  } catch (e) {
    if (e.code !== 4902) throw e;                         // 4902: the wallet does not know this chain yet
    await eth("wallet_addEthereumChain", [{ chainId, ...cfg.chain }]);
  }
  const before = await balance();
  const value = "0x" + (10n ** 17n).toString(16);         // 0.1 FIL, 18 decimals
  const tx = await eth("eth_sendTransaction", [{ from: wallet, to: cfg.contract_address, value, data: "0x090d9362" }]); // depositFIL()
  out("sent " + tx + ", waiting for the balance…");
  while (Number(await balance()) <= Number(before)) await new Promise((r) => setTimeout(r, 5000));
  out("balance $" + await balance());
}

// 4. Any API call, billed to the visitor's deposit.
async function ask() {
  const r = await post("/v1/chat/completions", {
    model: "/models/Qwen--Qwen3-4B-Instruct-2507", max_tokens: 60,
    messages: [{ role: "user", content: "One sentence about Filecoin." }],
  }, key);
  out(r.choices[0].message.content);
}

for (const [id, fn] of Object.entries({ connect, deposit, ask })) {
  document.getElementById(id).onclick = () => fn().catch((e) => out("error: " + e.message));
}
</script>
```

## Details that matter

- **`action=create` works for every wallet**, new or known. `POST /v1/register`
  is only for a wallet's first key and answers 409 afterwards.
- **A key is shown once.** Store it when it arrives. If it is lost, create
  another; a wallet can hold 10. At the limit the gateway answers 409: list the
  keys with `action=list`, remove one with `action=delete&key_id=…`, one
  signature each.
- **Take the contract, chain and tokens from `/v1/webconfig`,** never from a
  constant, so your app keeps working if they change.
- **ERC-20 deposits (USDFC) take two transactions:** `approve(contract, amount)`
  on the token (selector `0x095ea7b3`), then `depositToken(token, amount)` on
  the contract (`0x338b5dea`). Wait for the first to confirm.
- **Timing.** A deposit usually confirms in one to two minutes, and the gateway
  sees it a few seconds later. Poll `/v1/me`, not the chain: calls are accepted
  once `available_usd` moves.
- **402 on a call** means the balance does not cover the estimate. Open your
  deposit form there.
- **Only ever put the visitor's own key in a page.** If your app pays for its
  users, keep your key on a server: [tutorial-backend-proxy.md](tutorial-backend-proxy.md).

## A finished version to copy

The demo apps ([apps.md](apps.md)) use this flow with the edge cases handled:
several wallets, account switches, the key limit, both tokens, and an on-chain
proof dialog. To put them on your own site:

1. Copy `src/internal/gateway/webapps/` to any static host.
2. In `apps/shared/app.js` set `GATEWAY = "https://openmodel.filfox.info"`.

For your own app you only need `apps/shared/`:

```js
import { mountAccount } from "./apps/shared/account.js";
import * as om from "./apps/shared/app.js";

mountAccount(document.getElementById("account"), {
  onReady: () => { /* a working key is in place: enable your app */ },
  onGone: () => { /* the key was removed: disable it */ },
  costHint: "One run costs about $0.001.",
});

const r = await om.call("/chat/completions", { model, messages });  // r.json, r.requestId, r.receipt
```
