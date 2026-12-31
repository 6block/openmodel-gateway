# Model parameters by kind

One page per model kind: the endpoint, the fields that matter, the caps, and the
billing unit. Everything here comes from the live catalog — `GET /v1/catalog`
returns each model's `modality`, `price_unit`, prices, context window and
per-request caps — so treat the numbers below as the current hosted deployment
and the catalog as the authority.

## Which endpoint does a model belong to

| `modality` | Endpoint | Billing unit |
|---|---|---|
| `text` | `POST /v1/chat/completions` (or legacy `POST /v1/completions`) | `token` |
| `vision` | `POST /v1/chat/completions` with `image_url` content parts | `token` (the image becomes prompt tokens) |
| `image` | `POST /v1/images/generations` | `image` |
| `asr` | `POST /v1/audio/transcriptions`, `POST /v1/audio/translations` | `audio_second` (input duration, rounded up) |
| `tts` | `POST /v1/audio/speech` | `character` (Unicode code points of the input) |

`GET /v1/models` gives every served model with its `modality`, `price_unit` and
`endpoint`. Sending a model to the wrong endpoint is a 400 with a message saying
which endpoint it belongs to.

## Text and vision — `/v1/chat/completions`

| Field | Notes |
|---|---|
| `model` | Required, a specific id from `/v1/models` (the `"default"` alias is retired) |
| `messages` | Required. `system`, `developer` (treated as system), `user`, `assistant` |
| `max_tokens` / `max_completion_tokens` | Output cap. The balance reservation is estimated from this — lowering it lowers the reservation |
| `temperature`, `top_p`, `stop`, `seed` | Supported |
| `presence_penalty`, `frequency_penalty` | Supported, -2.0 to 2.0 |
| `n` | Only `n=1` (anything else is a 400) |
| `stream` | SSE; `stream_options: {"include_usage": true}` adds a final usage chunk |
| `response_format` | `{"type":"json_object"}` or `{"type":"json_schema","json_schema":{…}}` — output is compact JSON |
| `enable_thinking` | Opt-in reasoning (Qwen3 and gpt-oss models); the reasoning comes back as `reasoning_content` and is billed as output |
| `tools` / `functions` / `tool_choice` | **Not supported** — a non-empty value returns 400; empty lists and `"none"` pass |
| Headers | `X-Session-Id` keeps a conversation on one provider so its prefix cache is reused |

**Vision**: send an image as a content part —
`{"type":"image_url","image_url":{"url":"data:image/png;base64,…"}}` (or a public
URL). The image is tokenized (roughly one token per thousand pixels) and billed
with the prompt. The hosted catalog caps one image per request on
`Qwen3-VL-8B` and downscales beyond the provider's pixel cap.

## Image generation — `/v1/images/generations`

| Field | Notes |
|---|---|
| `model` | A model with `modality: image` |
| `prompt` | Required |
| `size` | `"WxH"`; each side a multiple of 8 between 256 and 1024. `"auto"` or no size is 1024×1024. Larger sizes (the 1792×1024 family) are scaled down to fit, keeping the aspect ratio |
| `n` | Up to the model's `max_images_per_generation` (2 on the hosted catalog) |
| `steps` | Denoising steps; a request that names none uses the model default. Capped by the provider's `max_steps` |
| `response_format` | `url` (default) or `b64_json` |
| `seed` | Same seed, prompt and parameters give the same image on the same model |

Billed per image delivered: `n` × `unit_price_usd`.

## Speech recognition — `/v1/audio/transcriptions`, `/v1/audio/translations`

| Field | Notes |
|---|---|
| `model` | A model with `modality: asr` |
| `file` | Required, `multipart/form-data`. WAV, FLAC, MP3, OGG, WebM, M4A |
| `language` | ISO-639-1 code; omit to auto-detect |
| `prompt` | Context to bias spelling — a short sentence in the expected vocabulary makes names come out right |
| `response_format` | `json` (default), `text`, `srt`, `vtt`, `verbose_json` |
| `temperature` | Sampling temperature for decoding |

Billed per second of input audio, rounded up, minimum one second, capped by
`max_audio_sec` (300 s on the hosted catalog). Translations use the same shape.

## Speech synthesis — `/v1/audio/speech`

| Field | Notes |
|---|---|
| `model` | A model with `modality: tts` |
| `input` | Required text, capped by `max_chars` (4000 on the hosted catalog) |
| `voice` | Voice name; the provider's `tts_voice` is used when omitted. English voices are always available |
| `response_format` | `mp3` (default), `wav`, `opus`, `aac`, `flac`, `pcm` — the container the bytes come in |
| `speed` | Playback rate multiplier |

Billed per input character (Unicode code points), `unit_price_usd` each.

## What the response tells you

Every billed response carries:

| Header | Meaning |
|---|---|
| `X-Request-ID` | The id for `GET /api/v1/receipt-proof/<id>` |
| `X-OM-Receipt` | The base64 worker-signed receipt for this request |
| `X-Session-Key` | Opaque hash of the session key (text/vision only) |
| `Retry-After` | On 503 and 429 only — how long to wait |

Image and speech responses also expose the delivered bytes identically; the
receipt attests their `quantity` and the sha256 of those bytes, so a client can
check what it was billed for without trusting the gateway — see
`examples/verify_billing.py`.
