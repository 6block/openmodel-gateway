/* Voice: a spoken conversation.
 *
 *   microphone → asr → text (with the conversation so far) → tts → speaker
 *
 * Audio stays in the page until the visitor stops talking; only then is it converted
 * to 16 kHz WAV and sent.
 */
"use strict";

import * as om from "../apps/shared/app.js";
import { costTable, mountAccount } from "../apps/shared/account.js";

const $ = (id) => document.getElementById(id);
const status = (msg) => { $("status").textContent = msg; };
const costs = costTable($("total"));

const SYSTEM = "You are a friendly voice assistant. Your answers are read aloud: reply in English, in one to three " +
  "short sentences, in plain words, without lists, markdown, emoji or code.";
// Vocabulary hint for the recognizer: without it "Filecoin" is heard as "five coin".
const HINT = "A question for a voice assistant, for example about Filecoin, storage providers, crypto or AI.";
const MAX_RECORDING_SEC = 60;

let history = [];                    // {role, content} of the turns so far
let session = crypto.randomUUID();   // keeps a conversation on one provider (prefix cache)
let turn = 0, recorder = null, busy = false, playing = null;

const account = mountAccount($("account"), {
  onReady: () => { $("talk").hidden = false; },
  onGone: () => { $("talk").hidden = true; recorder?.stop(); },
  costHint: "A question with its spoken answer costs about $0.001.",
});

/* What the recognizer returns for noise without speech: the hint, more or less verbatim,
 * or a stock phrase from its training data. */
const isNoise = (text) => /voice assistant,? for example|^thanks for watching\W*$/i.test(text);

function bubble(role, text) {
  const d = document.createElement("div");
  d.className = "msg " + role;
  d.textContent = text;
  $("log").appendChild(d);
  d.scrollIntoView({ block: "nearest" });
  return d;
}

function setBusy(on) {
  busy = on;
  $("btn-mic").disabled = on;
  $("type").querySelector("button").disabled = on;
}

/* One turn. `input` is a WAV recording or typed text. */
async function ask(input) {
  setBusy(true);
  playing?.pause();
  const n = ++turn;
  try {
    const catalog = await om.loadCatalog();
    const asr = om.pickModel(catalog, "asr", "medium"), text = om.pickModel(catalog, "text"), tts = om.pickModel(catalog, "tts");
    if (!text || !tts || (input instanceof Blob && !asr)) throw new Error("A speech or text model is not being served right now. Try again in a few minutes.");

    let question = input;
    if (input instanceof Blob) {
      status("Listening to your question…");
      const form = new FormData();
      form.append("model", asr);
      form.append("prompt", HINT);
      form.append("file", input, "question.wav");
      const t = await om.call("/audio/transcriptions", form);
      costs.add(`${n}. your question`, catalog, asr, t);
      question = (t.json.text ?? "").trim();
      if (!question || isNoise(question)) {
        status("No speech was heard. Try again, closer to the microphone.");
        return;
      }
    }
    bubble("user", question);

    status("Thinking…");
    const messages = [{ role: "system", content: SYSTEM }, ...history.slice(-12), { role: "user", content: question }];
    const a = await om.call("/chat/completions", { model: text, max_tokens: 200, messages }, { "X-Session-Id": session });
    costs.add(`${n}. answer`, catalog, text, a);
    const answer = a.json.choices[0].message.content.trim();
    history.push({ role: "user", content: question }, { role: "assistant", content: answer });
    $("btn-new").hidden = false;
    const b = bubble("assistant", answer);

    status("Preparing the voice…");
    const s = await om.callBinary("/audio/speech", { model: tts, voice: $("voice").value, input: answer, response_format: "mp3" });
    costs.add(`${n}. spoken answer`, catalog, tts, s, [...answer].length);
    const player = document.createElement("audio");
    player.controls = true;
    player.src = URL.createObjectURL(s.blob);
    b.appendChild(player);
    playing = player;
    status("");
    player.play().catch(() => status("Press play to hear the answer."));
    account.refresh();
  } catch (e) {
    status(e.status === 402 ? "Stopped: the balance does not cover the next step." : e.message);
    if (e.status === 402) account.needFunds(); else account.refresh();
  } finally {
    setBusy(false);
  }
}

/* ---------------- microphone ---------------- */

async function startRecording() {
  playing?.pause();
  let stream;
  setBusy(true); // no second click while the browser asks for permission
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    status("The microphone is not available. Allow it for this site in the browser, or type your question.");
    return;
  } finally {
    setBusy(false);
  }
  const chunks = [];
  recorder = new MediaRecorder(stream);
  const limit = setTimeout(() => recorder?.stop(), MAX_RECORDING_SEC * 1000);
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = async () => {
    clearTimeout(limit);
    stream.getTracks().forEach((t) => t.stop());
    recorder = null;
    $("btn-mic").textContent = "Start talking";
    $("btn-mic").setAttribute("aria-pressed", "false");
    if ($("talk").hidden) return; // the key went away meanwhile: send nothing
    let wav;
    try { wav = await toWav16k(new Blob(chunks, { type: chunks[0]?.type })); } catch (e) { status(e instanceof DOMException ? "The recording was too short. Try again." : e.message); return; }
    ask(wav);
  };
  recorder.start();
  $("btn-mic").textContent = "Stop and send";
  $("btn-mic").setAttribute("aria-pressed", "true");
  status("Listening… speak now.");
}

/* Any recording the browser made → 16 kHz mono 16-bit WAV. Live recordings carry no
 * reliable length; a WAV does, and the length is what transcription is billed by. */
async function toWav16k(blob) {
  const ctx = new AudioContext();
  const src = await ctx.decodeAudioData(await blob.arrayBuffer()).finally(() => ctx.close());
  const rate = 16000, off = new OfflineAudioContext(1, Math.ceil(src.duration * rate), rate);
  const node = off.createBufferSource();
  node.buffer = src; node.connect(off.destination); node.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  if (!pcm.some((x) => Math.abs(x) > 0.01)) throw new Error("No sound was recorded. Check that the right microphone is selected.");
  const v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, pcm.length * 2, true);
  pcm.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
  return new Blob([v.buffer], { type: "audio/wav" });
}

$("btn-mic").onclick = () => { if (recorder) recorder.stop(); else startRecording(); };
$("type").onsubmit = (e) => {
  e.preventDefault();
  const q = $("text").value.trim();
  if (!q || busy || recorder) return;
  $("text").value = "";
  ask(q);
};
$("btn-new").onclick = () => {
  if (busy) return;
  playing?.pause();
  history = []; session = crypto.randomUUID(); turn = 0;
  $("log").innerHTML = ""; costs.clear(); status(""); $("btn-new").hidden = true;
};
