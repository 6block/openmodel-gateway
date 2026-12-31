# Tutorial: OpenModel from a browser, in TypeScript

Two ways to call the API from TypeScript: from a **Node.js backend** (the
default, and the one to use when your server pays) and from a **web page**
(each visitor signs with their own wallet and pays their own deposit). This
tutorial builds both, with the official `openai` npm package. The page half is
what `cors.enabled` on the gateway exists for.

## Server-side, in five lines

```bash
npm install openai
export OPENMODEL_API_KEY=sk-om-YOURKEY      # from POST /v1/register
```

```ts
import OpenAI from "openai";

const c = new OpenAI({
  baseURL: "https://openmodel.filfox.info/v1",
  apiKey: process.env.OPENMODEL_API_KEY,
  maxRetries: 4,        // 503s during a mining window are transient
  timeout: 600_000,     // a model switch can take minutes
});

const r = await c.chat.completions.create({
  model: "/models/Qwen--Qwen3-4B-Instruct-2507",
  messages: [{ role: "user", content: "One sentence about Filecoin." }],
  max_tokens: 60,
});
console.log(r.choices[0].message.content);
```

Everything the OpenAI SDK does works here: streaming (`await c.chat.completions.create({stream: true, …})`
returns an async iterable), images (`c.images.generate`), audio
(`c.audio.speech.create`, `c.audio.transcriptions.create`). Model ids come from
`GET /v1/models`; each carries its `modality`, which tells you which endpoint
takes it.

### Keeping the request id and receipt

The id and the worker receipt live in the HTTP response. In SDK v6 use
`.withResponse()`:

```ts
const { data, response, request_id } = await c.chat.completions
  .create({ model: "/models/Qwen--Qwen3-4B-Instruct-2507", messages: [{ role: "user", content: "hi" }], max_tokens: 20 })
  .withResponse();

const receipt = response.headers.get("x-om-receipt");   // base64 JSON, worker-signed
console.log(request_id, data.usage);                     // store both for every billed request
```

`request_id` is the key to the on-chain proof: `GET /api/v1/receipt-proof/<request_id>`
returns the Merkle proof and the batch transaction once the request has settled.

## From a web page, with the visitor's own wallet

This is [integration pattern A](integration-patterns.md): the page connects a
wallet, signs the registration message, and spends the visitor's own deposit.
The key never leaves the visitor's browser, and nothing of yours is exposed.

```ts
// 1. Ask the server for the exact text to sign.
const msg = await (await fetch("https://openmodel.filfox.info/v1/register/message?wallet=" + addr)).json();

// 2. Sign it with the wallet (viem example, `npm install viem`; the browser wallet's provider works the same).
import { createWalletClient, custom } from "viem";
const wallet = createWalletClient({ transport: custom(window.ethereum) });
const signature = await wallet.signMessage({ account: addr, message: msg.message });

// 3. Exchange the signature for a key. Shown once — keep it for this visitor.
const reg = await (await fetch("https://openmodel.filfox.info/v1/register", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ wallet: addr, issued_at: msg.issued_at, signature }),
})).json();
localStorage.setItem("om-key", reg.api_key);

// 4. Call the API straight from the page.
const r = await fetch("https://openmodel.filfox.info/v1/chat/completions", {
  method: "POST",
  headers: { Authorization: "Bearer " + reg.api_key, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "/models/Qwen--Qwen3-4B-Instruct-2507",
                         messages: [{ role: "user", content: "Hello" }], max_tokens: 40 }),
});
const j = await r.json();
console.log(j.choices[0].message.content, r.headers.get("X-Request-ID"), r.headers.get("X-OM-Receipt"));
```

`/v1/register` issues a wallet's first key only and answers 409 after that.
[tutorial-in-app-account.md](tutorial-in-app-account.md) covers every wallet, plus
deposits and the balance, all inside your page.

Notes that matter for a page:

- **Cross-origin needs `cors.enabled`** on the gateway. The hosted gateway has
  it on; a self-hosted one sets `gateway.cors.enabled: true`.
- **Only the visitor's own key** may live in a page. If your app pays for its
  users, keep the key on your server and forward requests — see
  [integration-patterns.md](integration-patterns.md) pattern B.
- `X-OM-Receipt`, `X-Request-ID` and `Retry-After` are readable by the page, so
  it can verify each charge and honour retry hints.

## Streaming in a page

```ts
async function* readSSE(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (!event.startsWith("data:")) continue;          // ": waiting for a worker" comments
      const data = event.slice(5).trim();
      if (data === "[DONE]") return;
      yield JSON.parse(data);
    }
  }
}

const resp = await fetch("https://openmodel.filfox.info/v1/chat/completions", {
  method: "POST",
  headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
  body: JSON.stringify({ model: id, messages, stream: true }),
});
for await (const chunk of readSSE(resp.body!)) { /* render chunk */ }
```

`key`, `id` and `messages` are the visitor's key, a model id and the
conversation. The gateway may emit `: waiting for a worker` comment lines while
a model loads; `readSSE` skips them and stops at `data: [DONE]`.

## Runnable versions

`examples/typescript/` contains the four example programs, each printing a cost
table — [`voice_assistant.ts`](../examples/typescript/voice_assistant.ts) is the
shortest way to see audio + text + audio chained, and
[`verify_billing.ts`](../examples/typescript/verify_billing.ts) shows receipt
verification with only Node's built-in `crypto`.
