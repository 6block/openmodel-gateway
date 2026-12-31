#!/usr/bin/env -S npx tsx
// Voice assistant: a spoken question in, a spoken answer out.
//
//   speech ──transcription──▶ text ──chat──▶ answer ──speech synthesis──▶ answer.mp3
//
// Usage:
//   npx tsx voice_assistant.ts question.mp3      # any of WAV, FLAC, MP3, OGG, WebM, M4A
//   npx tsx voice_assistant.ts --say "How do Filecoin storage providers earn rewards?"
//
// --say synthesizes the question first, so the example runs without a microphone.
// One request of each kind is billed in its own unit: audio seconds, tokens, characters.

import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { Bill, client, pickModel, receiptOf } from "./openmodel";

const bytes = async (r: Response) => Buffer.from(await r.arrayBuffer());

async function main() {
  const args = process.argv.slice(2);
  const sayAt = args.indexOf("--say");
  const say = sayAt >= 0 ? args[sayAt + 1] : undefined;
  const audioPath = args.find((a, i) => !a.startsWith("--") && i !== sayAt + 1);
  if (!say && !audioPath) {
    console.error('Usage: npx tsx voice_assistant.ts question.mp3  |  --say "your question"');
    process.exit(1);
  }

  const c = client();
  const [asr, text, tts] = await Promise.all([pickModel(c, "asr"), pickModel(c, "text"), pickModel(c, "tts")]);
  const bill = await Bill.load(c);

  // 1. The question as audio: provided, or synthesized so no microphone is needed.
  //    `withResponse()` returns the delivery plus the HTTP response, headers included
  //    (the request id and the worker receipt live there).
  let question: Buffer;
  if (say) {
    const { data: audio, response, request_id } = await c.audio.speech
      .create({ model: tts, voice: "alloy", input: say, response_format: "mp3" })
      .withResponse();
    question = Buffer.from(await audio.arrayBuffer());
    void response;
    bill.add("synthesize question", tts, { quantity: say.length, requestId: request_id ?? "" });
  } else {
    question = await readFile(audioPath!);
  }

  // 2. Transcribe. `prompt` is a sentence in the expected vocabulary; it is what
  //    makes names like "Filecoin" come out spelled correctly.
  const tr = await c.audio.transcriptions
    .create({
      model: asr,
      file: new File([new Uint8Array(question)], say ? "question.mp3" : basename(audioPath!)),
      prompt: "A question about Filecoin storage providers.",
    })
    .withResponse();
  // Billing: the worker measured the audio seconds; its receipt carries the quantity.
  bill.add("transcribe", asr, {
    quantity: Number(receiptOf(tr.response.headers)?.["quantity"] ?? 0), requestId: tr.request_id ?? "",
  });

  // 3. Answer.
  const chat = await c.chat.completions
    .create({
      model: text,
      messages: [
        { role: "system", content: "Answer in two or three sentences, plainly." },
        { role: "user", content: tr.data.text },
      ],
      max_tokens: 200,
    })
    .withResponse();
  const answer = chat.data.choices[0]!.message.content ?? "";
  const u = chat.data.usage!;
  bill.add("answer", text, {
    tokens: [u.prompt_tokens, u.completion_tokens], requestId: chat.request_id ?? "",
  });

  // 4. Speak the answer.
  const sp = await c.audio.speech
    .create({ model: tts, voice: "alloy", input: answer, response_format: "mp3" })
    .withResponse();
  await writeFile("answer.mp3", await bytes(sp.response));
  bill.add("speak answer", tts, { quantity: answer.length, requestId: sp.request_id ?? "" });

  console.log(`You asked:  ${tr.data.text}`);
  console.log(`Answer:     ${answer}`);
  console.log(`Spoken answer: ${process.cwd()}/answer.mp3`);
  bill.print();
  void question;
}

main().catch((e) => { console.error(e); process.exit(1); });
