#!/usr/bin/env -S npx tsx
// Verifiable billing: check what you were charged for, byte for byte.
//
// Makes one image generation, one transcription and one speech synthesis, then for each:
//
//   1. reads the worker-signed receipt from the X-OM-Receipt response header and checks
//      its ed25519 signature;
//   2. checks that the receipt's asset_hash is the sha256 of the bytes you actually
//      received (the PNG, the uploaded audio, the returned audio) and that its quantity
//      is what you were billed;
//   3. with --wait, waits for on-chain settlement and runs the five-step proof with
//      verify-receipt.py from the openmodel-contracts repository (needs Python 3 with
//      `pip install cryptography`; --python picks the interpreter).
//
// Usage:
//   npm install
//   npx tsx verify_billing.ts                    # steps 1-2, immediate
//   npx tsx verify_billing.ts --wait --verifier ../openmodel-contracts/verify-receipt.py \
//       --proof-base https://openmodel.filfox.info --rpc https://rpc.ankr.com/filecoin \
//       --contract 0x29b994f63D91e447945a1cDeA2776167B7415c26

import { spawnSync } from "node:child_process";
import { createHash, verify as edVerify, createPublicKey } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Bill, client, pickModel, receiptOf } from "./openmodel";

// DER prefixes for raw ed25519 keys (RFC 8410): public key and signature.
const ED_PUB_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

// The exact bytes a worker signs (docs/verification.md in openmodel-contracts):
// the JSON object with its keys in this order, no whitespace.
function canonical(r: Record<string, unknown>): string {
  const keys = Number(r["quantity"] ?? 0) > 0
    ? ["asset_hash", "model", "quantity", "request_id", "request_sha256", "response_sha256", "ts", "v"]
    : ["cached_tokens", "completion_tokens", "model", "prompt_tokens", "pubkey", "request_id",
       "request_sha256", "response_sha256", "ts", "v"];
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(r[k])}`).join(",") + "}";
}

function check(name: string, receipt: Record<string, unknown>, delivered: Buffer, quantity: number): boolean {
  let sigOk = true;
  try {
    const key = createPublicKey({ key: Buffer.concat([ED_PUB_PREFIX, Buffer.from(String(receipt["pubkey"]), "hex")]), format: "der", type: "spki" });
    sigOk = edVerify(null, Buffer.from(canonical(receipt)), key, Buffer.from(String(receipt["sig"]), "hex"));
  } catch {
    sigOk = false;
  }
  const digest = createHash("sha256").update(delivered).digest("hex");
  const hashOk = receipt["asset_hash"] === digest;
  const qtyOk = Number(receipt["quantity"] ?? 0) === quantity;
  console.log(`  ${name.padEnd(14)} signature ${(sigOk ? "OK" : "FAILED").padEnd(8)} asset_hash ${(hashOk ? "OK" : "MISMATCH").padEnd(8)}` +
    ` quantity ${receipt["quantity"]} ${qtyOk ? "OK" : "MISMATCH"}  ${receipt["request_id"]}`);
  return sigOk && hashOk && qtyOk;
}

// Seconds of a WAV file: frames / sample rate, from the RIFF header.
function wavSeconds(b: Buffer): number {
  const rate = b.readUInt32LE(24);
  let off = 12;
  while (off + 8 <= b.length && b.toString("ascii", off, off + 4) !== "data") off += 8 + b.readUInt32LE(off + 4);
  const dataLen = b.readUInt32LE(off + 4);
  return dataLen / (rate * 2 * b.readUInt16LE(22)); // 16-bit samples, channel count at 22
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name: string, def: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : def;
  };
  const wait = args.includes("--wait");
  const verifier = opt("verifier", "verify-receipt.py");
  const proofBase = opt("proof-base", "https://openmodel.filfox.info");
  const rpc = opt("rpc", "https://rpc.ankr.com/filecoin");
  const python = opt("python", "python3");
  const contract = opt("contract", "0x29b994f63D91e447945a1cDeA2776167B7415c26");

  const c = client();
  const [image, asr, tts] = await Promise.all([pickModel(c, "image"), pickModel(c, "asr"), pickModel(c, "tts")]);
  const bill = await Bill.load(c);
  const results: [string, Record<string, unknown> | null, Buffer, number][] = [];

  const text = "Every request on this network is signed by the machine that served it.";
  const sp = await c.audio.speech.create({ model: tts, voice: "alloy", input: text, response_format: "wav" }).withResponse();
  const speech = Buffer.from(await sp.response.arrayBuffer());
  results.push(["speech", receiptOf(sp.response.headers), speech, text.length]);
  bill.add("speech", tts, { requestId: sp.request_id ?? "", quantity: text.length });

  const tr = await c.audio.transcriptions
    .create({ model: asr, file: new File([new Uint8Array(speech)], "speech.wav") })
    .withResponse();
  const secs = Math.max(1, Math.ceil(wavSeconds(speech) - 1e-9));
  results.push(["transcription", receiptOf(tr.response.headers), speech, secs]);
  bill.add("transcription", asr, { requestId: tr.request_id ?? "", quantity: secs });

  const im = await c.images
    .generate({ model: image, prompt: "a brass padlock on an oak table, studio light", size: "512x512", response_format: "b64_json" })
    .withResponse();
  const png = Buffer.from(im.data.data?.[0]?.b64_json ?? "", "base64");
  await writeFile("padlock.png", png);
  results.push(["image", receiptOf(im.response.headers), png, 1]);
  bill.add("image", image, { requestId: im.request_id ?? "", quantity: 1 });

  console.log("Receipts (checked locally):");
  let ok = true;
  for (const [n, r, b, q] of results) {
    if (!r) { console.log(`  ${n}: no receipt`); ok = false; continue; }
    ok = check(n, r, b, q) && ok;
  }
  bill.print();
  if (!wait) process.exit(ok ? 0 : 1);

  console.log("\nOn-chain proof (waits for the next settlement pass):");
  const pending = new Set(results.map(([, r]) => String(r?.["request_id"] ?? "")).filter(Boolean));
  const deadline = Date.now() + 3 * 3600_000;
  while (pending.size && Date.now() < deadline) {
    for (const rid of [...pending].sort()) {
      const p = spawnSync(python, [verifier, proofBase, rid, rpc, contract], { encoding: "utf8" });
      if (p.status === 3 && p.stdout.includes("PENDING")) continue;
      console.log(`${p.stdout ?? ""}${p.status === 0 ? "" : p.error?.message ?? p.stderr}`.trimEnd());
      ok = ok && p.status === 0;
      pending.delete(rid);
    }
    if (pending.size) {
      console.log(`  ${pending.size} request(s) not settled yet; checking again in 60 s`);
      await new Promise((r) => setTimeout(r, 60_000));
    }
  }
  process.exit(ok && pending.size === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
