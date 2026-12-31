# Integration patterns: who holds the key, who pays

Every OpenModel request is billed to the wallet behind its API key. That one
fact decides your architecture: either each of your users brings a wallet and
pays for their own usage, or your application holds a key and pays for everyone.
Both work with the same API. Pick one before writing code — moving from one to
the other later means changing where the key lives, and often the UI.

## Pattern A — each visitor uses their own wallet (recommended for public apps)

```
visitor's browser                                OpenModel gateway
┌────────────────────────┐   GET  /v1/register/message   ┌──────────────────┐
│ connect wallet          │ ───────────────────────────► │                  │
│ sign the message        │   POST /v1/register          │ mints a key      │
│ store the key           │ ───────────────────────────► │ for that wallet  │
│ call /v1/… with it      │ ───────────────────────────► │ bills the wallet │
└────────────────────────┘                              └──────────────────┘
```

- **Cost** — each visitor funds their own deposit; you pay nothing for usage.
- **Trust** — the key never leaves the visitor's browser. A page can hold it
  because the signature that created it was made by the visitor's own wallet.
- **Fair use** — limits apply per key (the hosted gateway: 20 requests/second
  and 16 concurrent per key; registration 6/minute per IP). One noisy visitor
  cannot exhaust another's quota.
- **What you build** — a wallet connection, one signature, and key storage in
  the page (or nothing at all for a one-off call). The hosted web chat at
  `https://openmodel.filfox.info` is a complete example of this pattern.
- **Browser access needs `cors.enabled`** on the gateway. The hosted gateway
  has it on; a self-hosted one turns it on in its config.

Best for: consumer-facing apps, demos, anything where the user is an
individual who can be asked to connect a wallet.

## Pattern B — your server holds one key and pays for everyone

```
visitor ──► your backend (holds OPENMODEL_API_KEY) ──► OpenModel gateway
                                                            bills your wallet
```

- **Cost** — every request bills your deposit. Budget accordingly: put a
  per-visitor or per-session cap in front, and a global cap at the provider.
  Requests are refused with 402 before being served once a wallet's available
  balance cannot cover the estimate, so a runaway loop costs at most what you
  funded.
- **Trust** — the key exists only on your server. Never ship it to a browser,
  a mobile binary, or a public repository: anything a client contains is
  readable by every user of that client.
- **Fair use** — the gateway sees one key, so its per-key rate and concurrency
  limits are your whole app's budget. Add your own per-user limits in your
  backend and choose `max_tokens` per request deliberately, since that is what
  the gateway reserves against your balance.
- **Interactive streaming** — proxy the stream through your backend; it arrives
  as SSE and relays unchanged. If your backend uses serverless functions,
  prefer non-streaming or a runtime that supports long responses.

Best for: products where the end user should not need a crypto wallet,
internal tools, batch jobs, and demos where you control the audience.

## Choosing

| | Pattern A (visitor pays) | Pattern B (you pay) |
|---|---|---|
| Visitor needs a wallet | yes | no |
| You fund usage | no | yes |
| Key exposure risk | none (visitor's own key) | must stay server-side |
| Rate limits | per visitor | shared by the whole app |
| Works from a browser directly | yes (`cors.enabled`) | no — needs a backend |

Both patterns can coexist in one product: offer wallet sign-in for power users
and your own key for everyone else, with separate limits.

## Registration, once per wallet (pattern A)

The client fetches the exact text to sign from the server, so the format has
one source of truth:

```bash
GET /v1/register/message?wallet=0x<address>
# → {"wallet":"0x…","issued_at":…,"message":"OpenModel API key registration\nwallet: 0x…\nissued_at: …"}
```

Sign `message` with the wallet (`personal_sign`, EIP-191), then:

```bash
POST /v1/register
{"wallet":"0x…","issued_at":…,"signature":"0x…","name":"optional label"}
```

Further keys for the same wallet go through `POST /v1/keys`, signed the same way:
`GET /v1/keys/message?wallet=0x…&action=list|create|delete[&key_id=…]` returns the
text to sign, and the signed request comes back to `POST /v1/keys` with that
`action`. `GET /v1/me` shows the balance and recent usage.

## What to keep server-side in either pattern

- **The settlement contract address and chain id** come from `GET /v1/webconfig`
  — never hard-code them, so a redeployment does not break your app.
- **Request ids** — store the `X-Request-ID` of every billed request. It is the
  key to `GET /api/v1/receipt-proof/<id>`, which proves the charge on-chain.
- **The receipt header (`X-OM-Receipt`)** — store it alongside the request id if
  you want to verify offline; the verifier reads it from the proof endpoint too.
