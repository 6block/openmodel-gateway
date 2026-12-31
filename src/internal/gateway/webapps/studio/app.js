/* Studio: an illustrated, narrated story from one theme.
 *
 *   text  → title + style + pages            (one JSON-schema response)
 *   image → one picture per page
 *   tts   → one narration per page
 */
"use strict";

import * as om from "../apps/shared/app.js";
import { costTable, mountAccount } from "../apps/shared/account.js";

const $ = (id) => document.getElementById(id);
const status = (msg) => { $("status").textContent = msg; };
const costs = costTable($("total"));

const account = mountAccount($("account"), {
  onReady: () => { $("compose").hidden = false; },
  onGone: () => { $("compose").hidden = true; },
  costHint: "A three-page story costs about $0.007.",
});

const storySchema = (n) => ({
  type: "object",
  properties: {
    title: { type: "string", maxLength: 80 },
    style: { type: "string", maxLength: 120 },
    pages: {
      type: "array", minItems: n, maxItems: n,
      items: { type: "object", properties: { text: { type: "string", maxLength: 400 } }, required: ["text"] },
    },
  },
  required: ["title", "style", "pages"],
});

async function story(theme, n) {
  const catalog = await om.loadCatalog(); // fresh: models come and go
  const text = om.pickModel(catalog, "text"), image = om.pickModel(catalog, "image"), tts = om.pickModel(catalog, "tts");
  if (!text || !image || !tts) throw new Error("A text, image or speech model is not being served right now. Try again in a few minutes.");

  $("pages-out").innerHTML = "";
  $("book-title").textContent = $("book-style").textContent = "";
  costs.clear();
  $("book").hidden = false;

  // 1. The story, in one structured response.
  status("Writing the story…");
  const w = await om.call("/chat/completions", {
    model: text,
    max_completion_tokens: 900,
    response_format: { type: "json_schema", json_schema: { name: "book", schema: storySchema(n) } },
    messages: [
      { role: "system", content: `You write gentle picture books for children. Exactly ${n} pages, one or two sentences each, in order. ` +
        "Answer as JSON: title, style (one phrase describing the illustration style), and pages, a list of objects whose text is the story text of that page." },
      { role: "user", content: `Theme: ${theme}` },
    ],
  });
  costs.add("story", catalog, text, w);
  let book;
  try { book = JSON.parse(w.json.choices[0].message.content); } catch { throw new Error("The model did not finish the story. Try again."); }
  $("book-title").textContent = book.title;
  $("book-style").textContent = book.style;

  // 2. Per page: picture, then narration.
  for (const [i, { text: pageText }] of book.pages.entries()) {
    const figure = document.createElement("figure");
    figure.innerHTML = `<div class="pic">drawing…</div><figcaption>${om.esc(pageText)}</figcaption>`;
    $("pages-out").appendChild(figure);
    try {
      status(`Page ${i + 1} of ${n}: drawing…`);
      const g = await om.call("/images/generations", { model: image, prompt: `${book.style}. ${pageText}`, size: "1024x1024", response_format: "b64_json" });
      costs.add(`page ${i + 1} picture`, catalog, image, g, 1);
      const img = new Image();
      img.alt = pageText;
      img.src = `data:image/png;base64,${g.json.data[0].b64_json}`;
      figure.querySelector(".pic").replaceWith(img);

      status(`Page ${i + 1} of ${n}: narrating…`);
      const s = await om.callBinary("/audio/speech", { model: tts, voice: "af_heart", input: pageText, response_format: "mp3" });
      costs.add(`page ${i + 1} narration`, catalog, tts, s, [...pageText].length);
      const player = document.createElement("audio");
      player.controls = true;
      player.src = URL.createObjectURL(s.blob);
      figure.appendChild(player);
    } catch (e) {
      const pic = figure.querySelector(".pic");
      if (pic) pic.textContent = "not drawn";
      throw e;
    }
  }
  status("Done.");
}

$("btn-go").onclick = async () => {
  const theme = $("theme").value.trim();
  if (!theme) return status("Give a theme first.");
  $("btn-go").disabled = true;
  try {
    await story(theme, Number($("pages").value));
    account.refresh();
  } catch (e) {
    status(e.status === 402 ? "Stopped: the balance does not cover the next step." : e.message);
    if (e.status === 402) account.needFunds(); else account.refresh();
  } finally {
    $("btn-go").disabled = false;
  }
};
