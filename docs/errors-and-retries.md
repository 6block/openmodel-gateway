# Errors, retries and timeouts

OpenModel runs on GPUs that periodically go to Filecoin proofs, so a request can
legitimately fail for a few seconds and succeed on the next try. This page is the
client-side playbook: which status codes to retry, how long to wait, and what to
never retry. The full per-endpoint semantics are in
[inference-api.md § Error Handling](inference-api.md#error-handling) and
[settlement-api.md § 2.1](settlement-api.md#21-error-codes--request-limits-inference-endpoint).

## The one rule

**Retry only 429, 502 and 503, and honour `Retry-After`.** Everything else is a
client error that will fail the same way again: the request itself must change.

| Status | Meaning | Retry? | What to do |
|---|---|---|---|
| 400 | The request is malformed or asks for something unsupported (bad model id, tool calling, wrong endpoint for a model, bad image size) | **No** | Read `error.message`; fix the request. SDKs raise `BadRequestError` |
| 401 | Missing, invalid or revoked key | **No** | Re-register or fix the `Authorization` header |
| 402 `insufficient balance` | The prepaid balance cannot cover this request's estimate | **No** | Top up, or lower `max_tokens` (the estimate scales with it) |
| 402 `account suspended` | Debt reached the suspension threshold | **No** | Top up, then wait one settlement cycle (about 20 minutes) |
| 404 | The named model is not served right now | No (immediately) | Pick a model from `GET /v1/models`; models come and go as SPs load and switch them |
| 409 | Wallet already registered, key limit reached, replayed signature | No | Use `/v1/keys`; fetch a fresh message |
| 413 | Body too large | No | Trim the prompt or upload |
| 429 | Per-key rate or concurrency limit | **Yes** | Wait `Retry-After` (1 s) |
| 502 | A worker failed mid-request | **Yes** | Retry; non-streaming requests are already retried by the gateway |
| 503 | All workers mining (queue timed out) | **Yes** | Wait `Retry-After` — the honest resume estimate, 5–120 s |

**429, 502 and 503 are never billed.** A retry does not pay twice.

## 503 during mining: the honest wait estimate

When every provider is proving, the gateway queues the request (60 s by default)
and then answers 503 with `Retry-After` set to the soonest expected resume,
derived from the on-chain proof deadline — not a fixed guess. A client that
honours it recovers on the first retry in nearly every case; a client that
retries every second just builds a backlog.

## Streaming

A stream can start and then be interrupted when its provider yields to mining.
The gateway resumes the stream transparently on another provider when it can —
the client sees one continuous SSE stream. When it cannot, the stream ends with
an in-stream error event:

```
data: {"error":{"message":"…","type":"gateway_error","status":503}}

data: [DONE]
```

Clients that read the stream to the end and then look for `[DONE]` see this
plainly; clients that only render tokens should check the last event before
treating the answer as complete. The interrupted attempt is not billed.

If a stream has produced nothing for 5 seconds, the gateway first sends SSE
comment lines (`: waiting for a worker`); they are not data and can be ignored.
They exist so proxies and browsers do not time out a long model switch.

## Timeouts

- **Model switches** — a request for a model a provider must load first can take
  minutes. Non-streaming clients should allow at least 300 s.
- **Image generation** — 1024×1024 at the default step count takes seconds to
  tens of seconds.
- **Speech synthesis** — tens of seconds for long text.
- Set the HTTP client timeout above these; the gateway answers 503 rather than
  hanging forever, but a too-short client timeout turns an ordinary wait into a
  spurious failure.

## A retry loop that works

```python
import time
from openai import OpenAI, APIStatusError

client = OpenAI(base_url="https://openmodel.filfox.info/v1", api_key=KEY)

def chat(**kw):
    delay = 2
    for attempt in range(6):
        try:
            return client.chat.completions.create(**kw)
        except APIStatusError as e:
            if e.status_code not in (429, 502, 503):
                raise
            wait = int(e.response.headers.get("Retry-After") or delay)
            time.sleep(min(wait, 120))
            delay *= 2
    raise RuntimeError("gateway still unavailable")
```

The same shape works in TypeScript (`error.status`, `error.headers.get('retry-after')`
on the `openai` npm SDK), Go, or plain `fetch`. Retry the same request — the
gateway picks a provider that can serve it, so a retry is not tied to the
provider that failed.

## Request ids and receipts on errors

Errors carry `X-Request-ID` but no receipt — nothing was delivered, nothing was
billed. Keep the id anyway: support can trace a request by it, and a *successful*
request's id is the key to its on-chain proof (`GET /api/v1/receipt-proof/<id>`).

From a browser, both headers are readable on success and on error
(`cors.enabled`).
