# Tutorial: verifying a charge on-chain

Every billed request carries a signed receipt; every settlement batch commits a
Merkle root of its receipts into the settlement contract. This tutorial walks
from one request to its on-chain proof, checking each step yourself.

Five checks, in order:

1. the receipt's **ed25519 signature** — the worker that served the request
   cannot later deny what it billed;
2. the receipt's **asset hash** — the sha256 of the bytes you actually received
   (image, audio) is what the receipt commits, and the **quantity** is what you
   were billed;
3. the receipt is a **Merkle leaf** — recompute `sha256(record)` and compare;
4. the **inclusion proof** — the leaf hashes up to the committed root;
5. the **root on chain** — the batch's `detailsHash` in the contract, plus the
   batch transaction.

Steps 1–2 need only the response you already have. Steps 3–5 need the proof
endpoint and a chain RPC, and work once the request has been settled (settlement
runs periodically).

## What the receipt contains

```json
{"asset_hash":"e974…","model":"/models/segmind--SSD-1B","quantity":1,"request_id":"req-c772…",
 "request_sha256":"…","response_sha256":"…","ts":1795502754,"v":1,
 "pubkey":"ce43…","sig":"7a0c…"}
```

Token-billed models carry `prompt_tokens`, `completion_tokens` and
`cached_tokens` instead of `asset_hash` and `quantity`. The signed bytes are
the JSON object with its keys sorted as listed in
[verification.md](https://github.com/6block/openmodel-contracts/blob/main/docs/verification.md)
— canonical JSON, no whitespace. Verify against exactly those bytes, not
against a re-serialization of the parsed fields in a different order.

## Steps 1–2: the receipt against the bytes

Here `raw` is any response fetched through the SDK's `with_raw_response`, for
example the speech request in
[tutorial-first-call.md](tutorial-first-call.md) step 5: there
`delivered_bytes` is `raw.content` and the billed quantity is the number of
characters sent.

```python
import base64, hashlib, json
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

receipt = json.loads(base64.b64decode(raw.headers["x-om-receipt"]))
def canonical(r):
    keys = (["asset_hash","model","quantity","request_id","request_sha256","response_sha256","ts","v"]
            if int(r.get("quantity") or 0) > 0 else
            ["cached_tokens","completion_tokens","model","prompt_tokens","pubkey","request_id",
             "request_sha256","response_sha256","ts","v"])
    return ("{" + ",".join(f"{json.dumps(k)}:{json.dumps(r[k])}" for k in keys) + "}").encode()

Ed25519PublicKey.from_public_bytes(bytes.fromhex(receipt["pubkey"])).verify(
    bytes.fromhex(receipt["sig"]), canonical(receipt))
# The next two apply to image and audio receipts; text receipts carry token counts instead.
assert receipt["asset_hash"] == hashlib.sha256(delivered_bytes).hexdigest()
assert receipt["quantity"] == what_you_believe_was_billed
```

For a transcription, `delivered_bytes` is the audio you **uploaded** — the
receipt commits the input, because that is what the unit (audio seconds)
measures.

## Steps 3–5: the proof endpoint and the chain

Once settled, `GET /api/v1/receipt-proof/<request_id>` returns:

```json
{"request_id": "req-c772…", "sp": "0x3298…", "price_unit": "image",
 "record": {…the billing row, with the worker receipt inside…},
 "leaf": "7d39…", "leaf_index": 13,
 "proof": ["6dff…", "9dd0…"],
 "merkle_root": "a049…", "details_hash": "0x68fe…", "tx_hash": "0x…", "block_number": 6573289}
```

The field names are the contract's, not a wrapper's: `proof` is the list of
sibling hashes, `leaf_index` is its position in the batch, `merkle_root` is the
root it hashes up to, and `details_hash` is the value the batch committed on
chain. A request not yet settled returns `"settled": false` with an ETA and the
receipt itself (steps 1–2 work immediately).

`verify-receipt.py` from the openmodel-contracts repository does all five checks
and reads the chain itself:

```bash
curl -O https://raw.githubusercontent.com/6block/openmodel-contracts/main/verify-receipt.py
pip install cryptography
python3 verify-receipt.py https://openmodel.filfox.info req-c772cc44bacf2768 \
    https://rpc.ankr.com/filecoin 0x29b994f63D91e447945a1cDeA2776167B7415c26
# RESULT: VERIFIED ✔
```

Exit code 0 means every step passed; 3 means not settled yet (try later);
anything else names the step that failed.

## Doing it for a batch of requests

`examples/python/verify_billing.py` (and `verify_billing.ts`) makes three
requests — speech, transcription, image — verifies each receipt locally, then
with `--wait` retries the on-chain proof until settlement has run. Run it after
your first integration: if all three print `VERIFIED ✔`, your receipt handling
matches what the network signs.

## What verification proves — and what it does not

- **Proves**: the worker billed exactly this quantity for exactly these bytes,
  and the network settled exactly that receipt in a batch anchored on chain.
- **Does not prove** the model did good work: the receipt attests the billing,
  not the quality of the answer. Use the admission probes and your own
  evaluation for that.
- Settlement aggregates per wallet and per provider; a batch can cover hundreds
  of receipts. Any one of them can be proven independently — that is what the
  Merkle tree is for.
