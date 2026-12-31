#!/usr/bin/env -S npx tsx
// Narrated picture book: a short story, one illustration and one narration per page.
//
//   theme ──text (JSON)──▶ title + style + pages ──image generation──▶ page pictures
//                                              └──speech synthesis──▶ page narration
//
// Usage:
//   npx tsx picture_book.ts "a lighthouse keeper who befriends a seal" --pages 3
//
// Writes book/index.html. Every page lists the request ids of its picture and narration.

import { mkdir, writeFile } from "node:fs/promises";
import { Bill, client, pickModel, receiptOf } from "./openmodel";

interface Page { text: string; picture?: string }

async function main() {
  const args = process.argv.slice(2);
  const pagesAt = args.indexOf("--pages");
  const pages = pagesAt >= 0 ? Number(args[pagesAt + 1]) : 3;
  const theme = args.filter((a, i) => !a.startsWith("--") && i !== pagesAt + 1).join(" ");
  if (!theme) {
    console.error('Usage: npx tsx picture_book.ts "the theme" [--pages N]');
    process.exit(1);
  }

  const c = client();
  const [text, image, tts] = await Promise.all([pickModel(c, "text"), pickModel(c, "image"), pickModel(c, "tts")]);
  const bill = await Bill.load(c);

  // 1. The story in one structured response: a title, a shared visual style, one paragraph per page.
  const story = await c.chat.completions
    .create({
      model: text,
      max_completion_tokens: 900,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "book",
          schema: {
            type: "object",
            properties: {
              title: { type: "string", maxLength: 80 },
              style: { type: "string", maxLength: 120 },
              pages: {
                type: "array", minItems: pages, maxItems: pages,
                items: { type: "object", properties: { text: { type: "string", maxLength: 400 } }, required: ["text"] },
              },
            },
            required: ["title", "style", "pages"],
          },
        },
      },
      messages: [
        { role: "system", content: `You write gentle picture books for children. Exactly ${pages} pages, one or two sentences each, in order. ` +
          "Answer as JSON: title, style (one phrase describing the illustration style), and pages, a list of objects whose text is the story text of that page." },
        { role: "user", content: `Theme: ${theme}` },
      ],
    })
    .withResponse();
  const book = JSON.parse(story.data.choices[0]!.message.content ?? "{}") as { title: string; style: string; pages: { text: string }[] };
  bill.add("write story", text, {
    tokens: [story.data.usage!.prompt_tokens, story.data.usage!.completion_tokens], requestId: story.request_id ?? "",
  });
  console.log(`${book.title}  (${book.pages.length} pages, style: ${book.style})`);

  // 2. Per page: one illustration, one narration.
  await mkdir("book", { recursive: true });
  const out: Page[] = [];
  for (const [i, { text: pageText }] of book.pages.entries()) {
    console.log(`  page ${i + 1}: ${pageText}`);
    const g = await c.images
      .generate({ model: image, prompt: `${book.style}. ${pageText}`, size: "1024x1024", response_format: "b64_json" })
      .withResponse();
    await writeFile(`book/page-${i + 1}.png`, Buffer.from(g.data.data?.[0]?.b64_json ?? "", "base64"));
    bill.add(`page ${i + 1} picture`, image, {
      quantity: Number(receiptOf(g.response.headers)?.["quantity"] ?? 1), requestId: g.request_id ?? "",
    });

    const s = await c.audio.speech
      .create({ model: tts, voice: "af_heart", input: pageText, response_format: "mp3" })
      .withResponse();
    await writeFile(`book/page-${i + 1}.mp3`, Buffer.from(await s.response.arrayBuffer()));
    bill.add(`page ${i + 1} narration`, tts, { quantity: pageText.length, requestId: s.request_id ?? "" });

    out.push({ text: pageText });
  }

  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]!));
  const sections = out
    .map((p, i) => `<figure><img src="page-${i + 1}.png"><figcaption>${esc(p.text)}<audio controls src="page-${i + 1}.mp3"></audio></figcaption></figure>`)
    .join("\n");
  await writeFile("book/index.html", `<!doctype html><meta charset="utf-8"><title>${esc(book.title)}</title>
<style>body{font:17px/1.5 system-ui;max-width:760px;margin:2em auto}figure{margin:2em 0}img{width:100%;border-radius:8px}audio{width:100%;margin-top:.5em}</style>
<h1>${esc(book.title)}</h1>${sections}`);

  console.log(`\nOpen ${process.cwd()}/book/index.html`);
  bill.print();
}

main().catch((e) => { console.error(e); process.exit(1); });
