# Tutorial: your first billed multimodal request in ten minutes

By the end of this page you will have registered a key with a wallet
signature, seen your deposit on-chain, made one chat request, one image and one
spoken sentence, and verified each charge against the signed receipt the worker
returned. Python, official OpenAI SDK.

## 0. What you need

- A wallet you control (any EVM wallet; `personal_sign` is enough).
- A little mainnet FIL or USDFC — a fraction of a FIL is plenty; one chat turn
  on the 4B model costs about $0.00001.
- Python 3.10+ with `pip install openai cryptography` for the verification step.

## 1. Register: one signature, one key

Fetch the exact text to sign from the server — never build it yourself, the
format can change:

```python
import json, urllib.request
WALLET = "0xYourAddress"
with urllib.request.urlopen(f"https://openmodel.filfox.info/v1/register/message?wallet={WALLET}") as r:
    reg = json.load(r)            # {"wallet","issued_at","message"}
```

Sign `reg["message"]` with the wallet (`personal_sign`, EIP-191). The signing
step is wallet-specific; in ethers v6 from Node it is
`wallet.signMessage(reg.message)`. In the browser, the hosted web chat at
`https://openmodel.filfox.info` does the same thing with the wallet extension.

Then exchange the signature for a key:

```python
req = urllib.request.Request(
    "https://openmodel.filfox.info/v1/register",
    data=json.dumps({"wallet": WALLET, "issued_at": reg["issued_at"], "signature": signature}).encode(),
    headers={"Content-Type": "application/json"})
with urllib.request.urlopen(req) as r:
    api_key = json.load(r)["api_key"]        # shown ONCE
```

Store the key. One key per wallet by default; `POST /v1/keys` mints more (the
signed shape is in [integration-patterns.md](integration-patterns.md)).

## 2. Fund: send FIL to the contract from the same wallet

The balance is keyed by the wallet that sends the deposit. From the registering
wallet, send FIL to the settlement contract shown by `GET /v1/webconfig` on the
hosted gateway (`0x29b994f63D91e447945a1cDeA2776167B7415c26`). USDFC instead:
`approve()` the contract, then `depositToken()`. A deposit usually
confirms in one to two minutes, and `GET /v1/me` shows it a few seconds later:

```python
import urllib.request
def me(key):
    req = urllib.request.Request("https://openmodel.filfox.info/v1/me",
                                 headers={"Authorization": f"Bearer {key}"})
    return json.load(urllib.request.urlopen(req))
print(me(api_key)["balance"])        # available_usd > 0 means you can spend
```

## 3. Pick models — and look at what they cost

```python
from openai import OpenAI
c = OpenAI(base_url="https://openmodel.filfox.info/v1", api_key=api_key, max_retries=4, timeout=600)
for m in c.models.list().data:
    # Newer SDKs expose the extra fields as attributes; older ones keep them in model_extra.
    extra = getattr(m, "model_extra", None) or {}
    print(m.id, extra.get("modality") or getattr(m, "modality", None),
          extra.get("price_unit") or getattr(m, "price_unit", None))
```

Notice `modality` decides the endpoint: `text` and `vision` go to
`/v1/chat/completions`, `image` to `/v1/images/generations`, `asr` to
`/v1/audio/transcriptions`, `tts` to `/v1/audio/speech`. Prices are on
`GET /v1/catalog` — `examples/python/openmodel_common.py` turns that into a
cost table, which is where the numbers in the example output come from.

## 4. Make three requests, one of each kind

```python
# a. text
r = c.chat.completions.create(model="Qwen/Qwen3-4B-Instruct-2507",
                              messages=[{"role": "user", "content": "Name one thing Filecoin and GPUs have in common."}],
                              max_tokens=60)
print(r.choices[0].message.content, r.usage)

# b. an image (billed per image, not per token)
img = c.images.generate(model="stabilityai/stable-diffusion-xl-base-1.0",
                        prompt="a brass padlock on an oak table, studio light",
                        size="512x512", response_format="b64_json")
open("padlock.png", "wb").write(__import__("base64").b64decode(img.data[0].b64_json))

# c. speech (billed per character)
audio = c.audio.speech.create(model="hexgrad/Kokoro-82M", voice="alloy",
                              input="The network signs every request it serves.", response_format="wav")
open("line.wav", "wb").write(audio.content)
```

Model ids: `/v1/models` lists them in `Org/Name` form; the path form
`/models/Org--Name` and the bare basename also work.

## 5. Prove what you were charged

Every billed response carries `X-Om-Receipt`, a base64 JSON receipt signed by
the worker that served it. With the raw-response form of the SDK you get the
headers:

```python
import base64, json, hashlib
raw = c.audio.speech.with_raw_response.create(model="hexgrad/Kokoro-82M", voice="alloy",
                                              input="The network signs every request it serves.",
                                              response_format="wav")
receipt = json.loads(base64.b64decode(raw.headers["x-om-receipt"]))
audio_bytes = raw.content
print(receipt["quantity"], len("The network signs every request it serves."))   # what you were billed
print(receipt["asset_hash"] == hashlib.sha256(audio_bytes).hexdigest())         # the bytes you got
print(raw.headers["x-request-id"])                                              # the on-chain proof key
```

To check the ed25519 signature and then the on-chain Merkle proof, run
`examples/python/verify_billing.py` — it does all of that, including
`verify-receipt.py` against the contract with `--wait`.

## Where to go next

- [`examples/`](../examples/README.md) — the four runnable programs, Python and TypeScript.
- [integration-patterns.md](integration-patterns.md) — deciding whether your users bring their own wallets.
- [errors-and-retries.md](errors-and-retries.md) — a retry loop that survives mining windows.
- [model-parameters.md](model-parameters.md) — every field and cap, by model kind.
