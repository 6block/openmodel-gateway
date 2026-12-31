#!/usr/bin/env -S npx tsx
// Look, edit, check: understand a picture, render a new version of it, and check the result.
//
//   photo ──vision──▶ description ──text (JSON)──▶ image prompt ──image generation──▶ new.png
//                                                          new.png ──vision (JSON)──▶ verdict
//
// Usage:
//   npx tsx look_edit_check.ts photo.jpg "as a watercolor painting at sunset"
//   npx tsx look_edit_check.ts --generate "a red bicycle leaning on a brick wall" "in winter, covered in snow"
//
// --generate renders the starting picture too, so the example runs without a photo.
// Writes original.png, new.png and report.html.

import { readFile, writeFile } from "node:fs/promises";
import OpenAI from "openai";
import { Bill, client, pickModel, receiptOf } from "./openmodel";

const dataUrl = (img: Buffer, mime = "image/png") => `data:${mime};base64,${img.toString("base64")}`;

type VisionResult = { text: string; requestId: string; usage: { prompt_tokens: number; completion_tokens: number } };

async function askVision(
  c: OpenAI, model: string, img: Buffer, mime: string, question: string, schema?: Record<string, unknown>,
): Promise<VisionResult> {
  const body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
    model,
    max_completion_tokens: 300,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: question },
        { type: "image_url", image_url: { url: dataUrl(img, mime) } },
      ],
    }],
  };
  if (schema) body.response_format = { type: "json_schema", json_schema: { name: "answer", schema } };
  const r = await c.chat.completions.create(body).withResponse();
  return {
    text: r.data.choices[0]!.message.content ?? "",
    requestId: r.request_id ?? "",
    usage: r.data.usage!,
  };
}

async function generate(c: OpenAI, model: string, prompt: string): Promise<{ img: Buffer; quantity: number; requestId: string }> {
  const r = await c.images
    .generate({ model, prompt, size: "1024x1024", response_format: "b64_json" })
    .withResponse();
  return {
    img: Buffer.from(r.data.data?.[0]?.b64_json ?? "", "base64"),
    quantity: Number(receiptOf(r.response.headers)?.["quantity"] ?? 1),
    requestId: r.request_id ?? "",
  };
}

async function main() {
  const args = process.argv.slice(2);
  const genAt = args.indexOf("--generate");
  const generateFrom = genAt >= 0 ? args[genAt + 1] : undefined;
  const positional = args.filter((a, i) => !a.startsWith("--") && i !== genAt + 1);
  const [imagePath, change] = generateFrom ? [undefined, positional[0]] : positional;
  if (!change || (!imagePath && !generateFrom)) {
    console.error('Usage: npx tsx look_edit_check.ts photo.jpg "the change"  |  --generate "starting prompt" "the change"');
    process.exit(1);
  }

  const c = client();
  const [vision, text, image] = await Promise.all([pickModel(c, "vision"), pickModel(c, "text"), pickModel(c, "image")]);
  const bill = await Bill.load(c);

  let original: Buffer;
  let mime = "image/png";
  if (generateFrom) {
    const g = await generate(c, image, generateFrom);
    original = g.img;
    bill.add("render original", image, { quantity: g.quantity, requestId: g.requestId });
  } else {
    original = await readFile(imagePath!);
    if (/\.(jpe?g)$/i.test(imagePath!)) mime = "image/jpeg";
    else if (/\.webp$/i.test(imagePath!)) mime = "image/webp";
  }
  await writeFile(mime === "image/png" ? "original.png" : `original.${mime.split("/")[1]}`, original);

  // 1. Look: what is in the picture?
  const d = await askVision(c, vision, original, mime,
    "Describe this picture in two sentences: subject, setting, colours, style.");
  bill.add("describe original", vision, { tokens: [d.usage.prompt_tokens, d.usage.completion_tokens], requestId: d.requestId });
  console.log(`Original:   ${d.text}\n`);

  // 2. Edit: turn description + requested change into one image prompt (structured output).
  const pw = await c.chat.completions
    .create({
      model: text,
      max_completion_tokens: 200,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "prompt",
          schema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] },
        },
      },
      messages: [
        { role: "developer", content: "You write prompts for an image generator: one sentence, concrete visual details, under 60 words." },
        { role: "user", content: `Picture: ${d.text}\nChange: ${change}\nWrite the prompt for the changed picture.` },
      ],
    })
    .withResponse();
  const prompt: string = JSON.parse(pw.data.choices[0]!.message.content ?? "{}").prompt;
  bill.add("write prompt", text, {
    tokens: [pw.data.usage!.prompt_tokens, pw.data.usage!.completion_tokens], requestId: pw.request_id ?? "",
  });
  console.log(`Prompt:     ${prompt}\n`);

  const n = await generate(c, image, prompt);
  await writeFile("new.png", n.img);
  bill.add("render new version", image, { quantity: n.quantity, requestId: n.requestId });

  // 3. Check: does the new picture show what was asked?
  const v = await askVision(c, vision, n.img, "image/png",
    `The picture was meant to show: ${prompt}\nDoes it? Judge subject, setting and style.`,
    { type: "object", properties: { matches: { type: "boolean" }, reason: { type: "string" } }, required: ["matches", "reason"] });
  bill.add("check new version", vision, { tokens: [v.usage.prompt_tokens, v.usage.completion_tokens], requestId: v.requestId });
  const verdict = JSON.parse(v.text) as { matches: boolean; reason: string };
  console.log(`Check:      ${verdict.matches ? "matches" : "does NOT match"} — ${verdict.reason}`);

  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]!));
  const rows = bill.rows
    .map((r) => `<tr><td>${esc(r.step)}</td><td>${esc(r.quantity)}</td><td>$${r.usd.toFixed(6)}</td><td><code>${esc(r.requestId)}</code></td></tr>`)
    .join("");
  await writeFile("report.html", `<!doctype html><meta charset="utf-8"><title>Look, edit, check</title>
<style>body{font:15px system-ui;max-width:980px;margin:2em auto}img{width:100%}td{padding:2px 10px}</style>
<h1>Look, edit, check</h1><table><tr><td width="50%"><img src="${dataUrl(original, mime)}">
<p>${esc(d.text)}</p></td><td><img src="${dataUrl(n.img)}">
<p><b>Prompt:</b> ${esc(prompt)}</p></td></tr></table>
<p><b>Check:</b> ${verdict.matches ? "✓ matches" : "✗ does not match"} — ${esc(verdict.reason)}</p>
<h2>Requests</h2><table>${rows}</table>`);

  console.log("\nWrote original + new.png + report.html");
  bill.print();
}

main().catch((e) => { console.error(e); process.exit(1); });
