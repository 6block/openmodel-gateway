/* Account panel and cost table shared by the demo apps.
 *
 * mountAccount() renders everything a visitor needs before and while using an app:
 * connect a wallet, create or paste a key, see the balance, add funds, manage keys.
 * Nothing in it leads to another page.
 */
"use strict";

import * as om from "./app.js";

const { esc } = om;

function errText(e) {
  if (e?.code === 4001) return "Cancelled in the wallet.";
  return e?.message || String(e);
}

/* el: the container. onReady(): called once a working key is in place (again after a
 * switch of wallet or key). onGone(): the key went away. costHint: what a run costs. */
export function mountAccount(el, { onReady, onGone, costHint }) {
  let wallets = [], account = null, funding = false, keyList = null, note = "", busy = false, activeKey = "";

  /* Progress of the running action; `note` is what stays once it is over. */
  const say = (t) => { el.querySelector(".status").textContent = t; };

  /* Runs one user action: buttons off while it runs, its error shown in the panel. */
  const act = (fn) => async () => {
    if (busy) return;
    busy = true; lock();
    try { note = ""; await fn(); } catch (e) { note = errText(e); }
    busy = false; render();
  };
  const lock = () => el.querySelectorAll("button, input, select").forEach((b) => { b.disabled = busy; });

  /* Loads the account behind the stored key and tells the app about changes. */
  async function sync() {
    const key = om.savedKey();
    account = null;
    if (key) {
      try {
        account = await om.me(key);
      } catch (e) {
        if (e.status !== 401) throw e;
        om.forgetKey();
        note = "The key stored in this browser no longer works. Create a new one.";
      }
    }
    if (!account) { funding = false; if (activeKey) { activeKey = ""; onGone(); } return; }
    if (Number(account.balance.available_usd) <= 0) funding = true;
    if (key !== activeKey) { activeKey = key; await onReady(); }
  }

  const ownsKey = () => om.wallet.address && account?.wallet?.toLowerCase() === om.wallet.address.toLowerCase();

  async function createKey() {
    say("Sign the key request in your wallet…");
    try {
      om.storeKey((await om.keys("create")).api_key);
      keyList = null;
    } catch (e) {
      if (e.status === 409 && /limit/.test(e.message)) {
        note = "This wallet already has the maximum number of keys. Remove one you no longer use, then create a new one.";
        say("This wallet has the maximum number of keys. Sign once more to list them…");
        keyList = (await om.keys("list")).keys;
        return;
      }
      throw e;
    }
    await sync();
  }

  async function pasteKey() {
    const k = el.querySelector("#acc-paste").value.trim();
    if (!k) throw new Error("Paste a key first.");
    try { await om.me(k); } catch (e) { throw e.status === 401 ? new Error("The gateway does not accept this key.") : e; }
    om.storeKey(k);
    await sync();
  }

  async function addFunds(cfg) {
    const token = cfg.tokens[Number(el.querySelector("#acc-token").value)];
    await om.deposit(token, el.querySelector("#acc-amount").value, say);
    funding = false;
    await sync();
    note = "Funds added.";
  }

  function body(cfg) {
    const paste = `<details><summary>Use an existing key instead</summary>
      <div class="row"><input id="acc-paste" type="password" placeholder="sk-om-…" autocomplete="off" aria-label="API key"><button id="acc-use">Use this key</button></div></details>`;
    const who = om.wallet.address
      ? `<span class="muted">Wallet <code>${esc(om.short(om.wallet.address))}</code></span> <button id="acc-leave" class="link">Disconnect</button>` : "";

    if (keyList) {
      return `<div class="row">${who}</div><ul class="keys">${keyList.map((k, i) =>
        `<li><span>${esc(k.name)} <code>${esc(k.display)}</code></span>${k.static ? "" : `<button data-del="${i}">Remove</button>`}</li>`).join("")}</ul>
        <div class="row"><button id="acc-create" class="primary">Create API key</button><button id="acc-closekeys" class="link">Close</button></div>`;
    }
    if (!account && !om.wallet.address) {
      return `<div class="row">${wallets.length
        ? wallets.map((w, i) => `<button class="primary" data-wallet="${i}">Connect ${esc(wallets.length > 1 ? w.name : "wallet")}</button>`).join("")
        : `<span class="muted">No wallet extension found in this browser. Install one and reload, or use an API key.</span>`}</div>${paste}`;
    }
    if (!account) {
      return `<div class="row">${who}</div>
        <div class="row"><button id="acc-create" class="primary">Create API key</button><span class="muted">One signature, no transaction, no fee.</span></div>${paste}`;
    }
    const usd = Number(account.balance.available_usd);
    const rate = Number(account.balance.fil_price_usd);
    const fund = !funding ? "" : ownsKey()
      ? `<div class="fund"><div class="row">
          <label>Amount <input id="acc-amount" inputmode="decimal" value="0.5" size="7"></label>
          <select id="acc-token" aria-label="Token">${cfg.tokens.map((t, i) => `<option value="${i}">${esc(t.symbol)}</option>`).join("")}</select>
          <button id="acc-deposit" class="primary">Add funds</button>
          ${usd > 0 ? `<button id="acc-nofund" class="link">Close</button>` : ""}</div>
          <p class="hint">${rate ? `1 FIL is about $${rate.toFixed(2)}. ` : ""}${esc(costHint)} The deposit stays yours in the settlement contract.</p></div>`
      : `<p class="hint">This key bills wallet <code>${esc(om.short(account.wallet))}</code>. Connect that wallet to add funds here.</p>`;
    return `<div class="row"><span>Balance <b>$${usd.toFixed(4)}</b></span>
        <button id="acc-refresh" class="link">Refresh</button>
        ${funding ? "" : `<button id="acc-fund" class="link">Add funds</button>`}
        <span class="grow"></span>${who}
        <button id="acc-forget" class="link">${ownsKey() ? "Change key" : "Forget key"}</button></div>${fund}
        ${om.wallet.address ? "" : `<div class="row">${wallets.map((w, i) => `<button data-wallet="${i}">Connect ${esc(wallets.length > 1 ? w.name : "wallet")}</button>`).join("")}</div>`}`;
  }

  async function render() {
    const cfg = await om.config();
    el.innerHTML = body(cfg) + `<p class="status" role="status">${esc(note)}</p>`;
    const on = (id, fn) => { const b = el.querySelector(id); if (b) b.onclick = act(fn); };
    el.querySelectorAll("[data-wallet]").forEach((b) => {
      b.onclick = act(async () => { say("Approve the connection in your wallet…"); await om.connect(wallets[Number(b.dataset.wallet)]); watch(); await sync(); });
    });
    el.querySelectorAll("[data-del]").forEach((b) => {
      b.onclick = act(async () => {
        const k = keyList[Number(b.dataset.del)];
        if (!confirm(`Remove "${k.name}" (${k.display})? Anything still using it stops working.`)) return;
        say("Sign the removal in your wallet…");
        await om.keys("delete", { key_id: k.id });
        keyList = keyList.filter((x) => x !== k);
      });
    });
    on("#acc-create", createKey);
    on("#acc-closekeys", async () => { keyList = null; });
    on("#acc-use", pasteKey);
    on("#acc-leave", async () => { om.disconnect(); keyList = null; await sync(); });
    on("#acc-forget", async () => { om.forgetKey(); await sync(); });
    on("#acc-refresh", sync);
    on("#acc-fund", async () => { funding = true; });
    on("#acc-nofund", async () => { funding = false; });
    on("#acc-deposit", () => addFunds(cfg));
    if (busy) lock();
  }

  /* Follow account switches made inside the wallet extension. */
  let watched = null;
  function watch() {
    const p = om.wallet.provider;
    if (!p?.on || watched === p) return;
    watched = p;
    p.on("accountsChanged", async (accs) => {
      if (om.wallet.provider !== p) return;
      if (!accs.length) om.disconnect();
      else if (accs[0].toLowerCase() !== om.wallet.address?.toLowerCase()) {
        const w = wallets.find((x) => x.provider === p);
        if (w) await om.connect(w);
      } else return;
      keyList = null; note = "";
      try { await sync(); } catch (e) { note = errText(e); }
      render();
    });
  }

  (async () => {
    try {
      wallets = await om.discoverWallets();
      if (await om.reconnect()) watch();
      await sync();
    } catch (e) { note = errText(e); }
    render();
  })();

  return {
    /* After a run: show the new balance. */
    refresh: async () => { try { await sync(); } catch { /* keep the old figure */ } if (!busy) render(); },
    /* A request was refused for lack of funds: open the deposit form. */
    needFunds: async () => { funding = true; note = "Your balance does not cover the next step. Add funds here, then try again."; await render(); el.scrollIntoView({ behavior: "smooth" }); },
  };
}

/* ---------------- cost table + on-chain proof ---------------- */

/* A running table of what was billed. A click on a request id opens its settlement
 * proof in a dialog on the same page. */
export function costTable(el) {
  const rows = [];
  const draw = () => {
    if (!rows.length) { el.innerHTML = ""; return; }
    const total = rows.reduce((a, r) => a + r.usd, 0);
    el.innerHTML = `<h3>What this cost</h3><div class="scroll"><table class="cost">${rows.map((r) =>
      `<tr><td>${esc(r.step)}</td><td>${esc(r.model.split("--").pop())}</td><td>${esc(r.quantity)}</td>` +
      `<td>${om.fmtUSD(r.usd)}</td><td><button class="link" data-proof="${esc(r.requestId)}"><code>${esc(r.requestId)}</code></button></td></tr>`).join("")}
      <tr class="sum"><td>total</td><td></td><td></td><td>${om.fmtUSD(total)}</td><td></td></tr></table></div>
      <p class="hint">Each request has a receipt signed by the machine that served it. Select a request id for its on-chain proof.</p>`;
    el.querySelectorAll("[data-proof]").forEach((b) => { b.onclick = () => showProof(b.dataset.proof); });
  };
  return {
    clear() { rows.length = 0; draw(); },
    add(step, catalog, model, res, fallbackQty) {
      const u = res.json?.usage, unit = catalog.get(model)?.price_unit ?? "";
      const tokens = unit === "token" && u ? [u.prompt_tokens, u.completion_tokens] : null;
      const quantity = Number(res.receipt?.quantity ?? fallbackQty ?? 0);
      const label = { image: "image", audio_second: "s of audio", character: "characters" }[unit] ?? unit;
      rows.push({ step, model, requestId: res.requestId, usd: om.priceOf(catalog, model, { tokens, quantity }),
        quantity: tokens ? `${tokens[0]} + ${tokens[1]} tokens` : `${quantity} ${label}` });
      draw();
    },
  };
}

async function showProof(id) {
  const d = document.createElement("dialog");
  d.innerHTML = `<h2>On-chain proof</h2><p><code>${esc(id)}</code></p><div class="body muted">Loading…</div><form method="dialog"><button>Close</button></form>`;
  document.body.appendChild(d);
  d.onclose = () => d.remove();
  d.showModal();
  const box = d.querySelector(".body");
  try {
    const p = await om.proof(id), cfg = await om.config();
    if (!p.tx_hash) {
      const min = Math.ceil(Number(p.next_settlement_eta_sec || 0) / 60);
      box.textContent = `Billed and signed, not settled yet. Requests are settled on chain in batches${min > 0 ? `; the next one is due in about ${min} min` : ""}.`;
      return;
    }
    const ex = cfg.chain?.blockExplorerUrls?.[0];
    const tx = ex ? `<a href="${esc(ex)}/message/${esc(p.tx_hash)}" target="_blank" rel="noopener"><code>${esc(p.tx_hash)}</code></a>` : `<code>${esc(p.tx_hash)}</code>`;
    box.className = "body";
    box.innerHTML = `<p>Settled on ${esc(cfg.chain?.chainName ?? "chain")} in block ${esc(p.block_number)}.</p>
      <dl><dt>Transaction</dt><dd>${tx}</dd><dt>Merkle root</dt><dd><code>${esc(p.merkle_root)}</code></dd>
      <dt>This request's leaf</dt><dd><code>${esc(p.leaf)}</code></dd></dl>`;
  } catch (e) {
    box.textContent = errText(e);
  }
}
