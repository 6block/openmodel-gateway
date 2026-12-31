# OpenModel developer docs

Start here. Every document below is also on the hosted gateway at
`https://openmodel.filfox.info` — the same API the examples call.

## Who are you?

| I want to… | Read |
|---|---|
| **Build an app on OpenModel** | [getting-started.md](getting-started.md) — register, fund, first call in ten minutes |
| Understand how to fit OpenModel into my product | [integration-patterns.md](integration-patterns.md) — the two ways to pay, and which one your app needs |
| Look up an endpoint, parameter or error | [inference-api.md](inference-api.md) (chat, vision, images, audio) · [settlement-api.md](settlement-api.md) (keys, billing, receipts) |
| See what a request costs | [inference-api.md § Prices and limits](inference-api.md#prices-and-limits-get-v1catalog) and the live `GET /v1/catalog` |
| Prove a charge on-chain | [verification.md](https://github.com/6block/openmodel-contracts/blob/main/docs/verification.md) and the `verify_billing.py` example |
| Make my app's errors and retries sane | [errors-and-retries.md](errors-and-retries.md) |
| Copy-paste parameters for each model kind | [model-parameters.md](model-parameters.md) |
| Run a provider (SP) | [openmodel → GETTING-STARTED-SP.md](https://github.com/6block/openmodel/blob/main/GETTING-STARTED-SP.md) and its [SP-GUIDE.md](https://github.com/6block/openmodel/blob/main/SP-GUIDE.md) |
| Audit the settlement contract | [openmodel-contracts](https://github.com/6block/openmodel-contracts) — README, contract design, verification |

## End to end in five steps

1. **Get a key** — `POST /v1/register` with a wallet signature (or `GET /v1/register/message` first to fetch the exact text to sign). One key per wallet by default; more with `POST /v1/keys`.
2. **Fund it** — send FIL or USDFC to the settlement contract from the same wallet. `GET /v1/me` shows the balance within seconds of confirmation.
3. **Pick a model** — `GET /v1/models` lists what is served right now, each entry with its `modality` and the endpoint it belongs to. `GET /v1/catalog` adds prices and per-request caps.
4. **Call it** — `POST /v1/chat/completions`, `/v1/images/generations`, `/v1/audio/transcriptions` or `/v1/audio/speech`, with the official OpenAI SDK (`base_url` set to `https://openmodel.filfox.info/v1`) or plain `fetch`/`curl`.
5. **Check the bill** — every billed response carries a signed receipt (`X-OM-Receipt`), readable from a browser too. `GET /api/v1/receipt-proof/<request id>` returns the Merkle proof and the on-chain batch once the request has settled.

## Tutorials

Step by step, each with runnable code:

| Tutorial | What you build |
|---|---|
| [tutorial-first-call.md](tutorial-first-call.md) | register, fund, one chat + one image + one spoken line, verify the receipt — Python |
| [tutorial-typescript.md](tutorial-typescript.md) | the API from Node.js and from a web page with the visitor's own wallet |
| [tutorial-in-app-account.md](tutorial-in-app-account.md) | keys, deposits and balance inside your own web app, no redirect |
| [tutorial-verifying-charges.md](tutorial-verifying-charges.md) | from one receipt to its on-chain Merkle proof |
| [tutorial-structured-output.md](tutorial-structured-output.md) | JSON and JSON-schema responses you can parse |
| [tutorial-langchain.md](tutorial-langchain.md) | a LangChain document-QA chain with session affinity |
| [tutorial-backend-proxy.md](tutorial-backend-proxy.md) | a backend that pays for its users (the key stays server-side) |

## Runnable code

[`examples/`](../examples/README.md) — four programs that run as written and print
what each step cost: a voice assistant, a look-edit-check image loop, a narrated
picture book and a billing verifier. Python and TypeScript versions live side by
side; each tutorial in this folder builds on one of them.

## Hosted deployment

| | |
|---|---|
| Gateway (API, web chat, public queries) | `https://openmodel.filfox.info` |
| Settlement contract (Filecoin mainnet) | `0x29b994f63D91e447945a1cDeA2776167B7415c26` |
| Billing units | `token`, `image`, `audio_second`, `character` — one per model, from `GET /v1/catalog` |
| Settlement tokens | FIL, USDFC (18 decimals) |

## Self-hosted gateways

Everything here applies unchanged to a self-hosted gateway; only the host name
differs. Two features are off by default on a fresh deployment and are enabled
in the mainnet template: the web chat UI (`web_ui.enabled`) and cross-origin
browser access (`cors.enabled`).
