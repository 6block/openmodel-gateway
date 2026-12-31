# Tutorial: structured output — JSON that parses

OpenModel's chat endpoint supports OpenAI's `response_format`: ask for a JSON
object, or for an object matching a JSON schema, and the model's output is
constrained to valid JSON. This is how the examples turn a model into a step
that another program can rely on. Tool calling is not supported (a request that
carries `tools` returns 400); structured output is the way to get
machine-readable results.

## JSON object

```python
import base64, json, os
from openai import OpenAI
c = OpenAI(base_url="https://openmodel.filfox.info/v1", api_key=os.environ["OPENMODEL_API_KEY"])

r = c.chat.completions.create(
    model="Qwen/Qwen3-4B-Instruct-2507",
    messages=[{"role": "user", "content": 'Give one fact about Filecoin as JSON: {"topic": "...", "fact": "..."}'}],
    response_format={"type": "json_object"},
    max_tokens=120,
)
print(r.choices[0].message.content)   # {"topic": "…", "fact": "…"}
```

Show the shape you want in the prompt, as above: when the keys are only described
in words, a small model can misspell them (`/topic`). `json_object` guarantees the
output parses; it does not guarantee which keys.
For keys you can rely on, use a schema.

## JSON schema

```python
schema = {
    "type": "object",
    "properties": {
        "matches": {"type": "boolean"},
        "reason": {"type": "string"},
    },
    "required": ["matches", "reason"],
}
r = c.chat.completions.create(
    model="Qwen/Qwen3-4B-Instruct-2507",
    messages=[{"role": "user", "content": "Does 'a red bicycle' match 'a red bike'? Answer as JSON."}],
    response_format={"type": "json_schema", "json_schema": {"name": "verdict", "schema": schema}},
    max_tokens=120,
)
verdict = json.loads(r.choices[0].message.content)   # {"matches": true, "reason": "…"}
```

The output is JSON that parses and follows the schema's shape (a real response
above: `{"matches": true, "reason": "…"}`). `json.loads` on the message content
is all a client needs. The schema constrains the decoder on the worker; still
validate the object on your side — a field the schema leaves loose can come back
unexpectedly (for example a number where you hoped for a fixed string).

## Sizes and arrays: say what you need

A schema with `minItems: 1, maxItems: 8` lets the model return one item when you
wanted three. When the count matters, make the schema say so — `minItems: n,
maxItems: n` — and repeat the count in the instruction:

```python
n = 2
pages_schema = {
    "type": "object",
    "properties": {
        "title": {"type": "string", "maxLength": 80},
        "pages": {"type": "array", "minItems": n, "maxItems": n,
                  "items": {"type": "object", "properties": {"text": {"type": "string", "maxLength": 400}},
                            "required": ["text"]}},
    },
    "required": ["title", "pages"],
}
```

Two more habits that keep the output clean:

- **Make list items objects with a named field, not bare strings.** Given an
  array of long strings, a small model sometimes writes its own JSON or stray
  punctuation inside them (`"{\"text\": …"`); the result still parses and still
  matches the schema.
- **Bound every string with `maxLength`,** and describe the JSON you expect in
  the instruction. An unbounded string can run until `max_tokens`, which cuts
  the JSON off (`finish_reason: "length"`).

This is what the Studio app does: pick 2 pages and the story has exactly 2.

## With vision

The same `response_format` works on vision models — the picture goes in as an
`image_url` content part and the answer is constrained JSON:

```python
photo = base64.b64encode(open("photo.png", "rb").read()).decode()
r = c.chat.completions.create(
    model="Qwen/Qwen3-VL-8B-Instruct",
    messages=[{"role": "user", "content": [
        {"type": "text", "text": "What colour is the main object? JSON: {\"colour\": \"…\"}"},
        {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{photo}"}},
    ]}],
    response_format={"type": "json_schema", "json_schema": {"name": "colour", "schema": {
        "type": "object", "properties": {"colour": {"type": "string"}}, "required": ["colour"]}}},
    max_tokens=60,
)
```

## What it costs

Structured output is billed like any other output: the JSON tokens count as
completion tokens. Compact JSON is cheaper than pretty-printed JSON — the
gateway returns compact.

## Runnable examples

- [`examples/python/look_edit_check.py`](../examples/python/look_edit_check.py) —
  two schema-constrained steps (write an image prompt; judge the result).
- [`examples/python/picture_book.py`](../examples/python/picture_book.py) — one
  schema for a whole story.
- [`examples/typescript/picture_book.ts`](../examples/typescript/picture_book.ts) —
  the same in TypeScript.
