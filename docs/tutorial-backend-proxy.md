# Tutorial: a backend that pays for its users (integration pattern B)

When your users should not need a wallet, your server holds one OpenModel key
and pays for every request. This tutorial is the smallest such backend: a
streaming chat proxy that keeps the key server-side, caps each visitor, and
relays the receipt so the visitor can still verify what was spent on their
behalf. Node.js, no framework beyond the built-in `http` and `fetch`.

> The other pattern — each visitor connects their own wallet — needs no backend
> at all; see [integration-patterns.md](integration-patterns.md) and the
> Studio/Voice apps at `/studio/` and `/voice/`.

## What the server does

```
browser ──POST /chat──► your server ──POST /v1/chat/completions──► OpenModel
                         │  holds OPENMODEL_API_KEY
                         │  per-visitor cap (in memory)
                         └─ relays SSE, X-Request-ID, X-Om-Receipt back
```

## The server

```js
// server.mjs — node 20+
import http from "node:http";

const UPSTREAM = "https://openmodel.filfox.info/v1";
const KEY = process.env.OPENMODEL_API_KEY;          // never sent to the browser
const MODEL = "/models/Qwen--Qwen3-4B-Instruct-2507";
const PER_VISITOR = { maxTokensPerDay: 20_000 };    // your budget, per visitor

const used = new Map(); // visitor id → tokens used today (a real app: a database)

http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/chat") return res.writeHead(404).end();
  const visitor = req.headers["x-visitor"] || req.socket.remoteAddress;
  const body = JSON.parse(await new Response(req).text());
  const maxTokens = Math.min(Number(body.max_tokens) || 300, 1000);

  const spent = used.get(visitor) ?? 0;
  if (spent + maxTokens > PER_VISITOR.maxTokensPerDay) {
    return res.writeHead(429, { "Content-Type": "application/json" })
      .end(JSON.stringify({ error: "daily limit reached" }));
  }

  const up = await fetch(`${UPSTREAM}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", "X-OM-Receipt-Req": "1" },
    body: JSON.stringify({ model: MODEL, messages: body.messages, max_tokens: maxTokens, stream: true }),
  });
  if (!up.ok) { res.writeHead(up.status, { "Content-Type": "application/json" }); return res.end(await up.text()); }

  // A streaming response has no receipt header: the receipt comes as the last
  // SSE event when X-OM-Receipt-Req: 1 is sent upstream, and is relayed with the stream.
  res.writeHead(200, {
    "Content-Type": "text/event-stream", "Cache-Control": "no-cache",
    "X-Request-ID": up.headers.get("x-request-id") ?? "",
  });
  let out = "";
  for await (const chunk of up.body) {
    out += Buffer.from(chunk).toString();
    res.write(chunk);
  }
  res.end();
  const m = out.match(/"total_tokens":\s*(\d+)/);
  if (m) used.set(visitor, spent + Number(m[1]));
}).listen(8080);
```

Run it with `OPENMODEL_API_KEY=sk-om-… node server.mjs`, then:

```bash
curl -N localhost:8080/chat -H 'X-Visitor: alice' -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"Hello"}],"max_tokens":60}'
```

## The parts that matter

- **The key stays on the server.** Anything the browser receives is public. The
  request id and the receipt event are safe to relay — they prove the charge,
  they do not authorise one.
- **Cap before you forward.** The gateway reserves against your balance using
  `max_tokens`; your per-visitor cap should be at least as strict, and the
  `max_tokens` you forward should be the capped value, not the client's.
- **Streams relay unchanged.** The upstream is SSE; `res.write(chunk)` passes it
  through. If your platform has a response timeout (many serverless runtimes
  cap at 30–60 s), prefer non-streaming or a runtime that allows long responses.
- **Retries.** A 503 during a mining window is transient, and a 429 from
  OpenModel is a per-key rate limit; retry both, and 502, after `Retry-After`
  (see [errors-and-retries.md](errors-and-retries.md)). Do not retry 400 or
  402 — a 402 means *your* deposit is short. The 429 this server sends is your
  own daily cap, so the browser should show it, not retry.
- **Settlement is yours.** Every request bills your wallet; the receipt you
  relay is the evidence of what each visitor cost you.

## When not to do this

If your users already have wallets, pattern A is cheaper for you and fairer to
them: they pay their own usage, and a noisy user cannot exhaust your budget.
Many products offer both — wallet sign-in for power users, the server-held key
for everyone else.
