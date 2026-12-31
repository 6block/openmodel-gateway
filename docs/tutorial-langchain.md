# Tutorial: LangChain on OpenModel

LangChain talks to any OpenAI-compatible endpoint by setting `base_url`; OpenModel
is one, so a chain needs no OpenModel-specific code beyond the key. This page
builds a small document question-answering chain and shows what to watch in
production.

## Setup

```bash
pip install langchain-openai langchain-text-splitters numpy
export OPENMODEL_API_KEY=sk-om-YOURKEY
```

## A chain in one file

```python
import os
from langchain_openai import ChatOpenAI
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.output_parsers import StrOutputParser

model = ChatOpenAI(
    model="/models/Qwen--Qwen3-4B-Instruct-2507",
    base_url="https://openmodel.filfox.info/v1",
    api_key=os.environ["OPENMODEL_API_KEY"],
    max_retries=4,     # 503s during mining windows are transient
    timeout=600,
)

prompt = ChatPromptTemplate.from_messages([
    ("system", "Answer only from the context. If the context does not contain the answer, say so."),
    ("user", "Context:\n{context}\n\nQuestion: {question}"),
])
chain = prompt | model | StrOutputParser()

docs = [
    "OpenModel bills each model in its own unit: token, image, audio_second or character.",
    "A worker yields its GPUs to Filecoin proofs (WindowPoSt, WinningPoSt) and resumes afterwards.",
    "Every billed response carries a signed receipt; settlement commits its Merkle root on-chain.",
]
print(chain.invoke({"context": "\n".join(docs), "question": "What units does OpenModel bill in?"}))
```

The chat step returns the answer as text; the `usage` block on every response
carries prompt/completion token counts, which is what the bill is computed from
(see *Cost* below).

## Retrieval: split, embed, retrieve, answer

OpenModel serves chat models; it does not host an embedding model (none is in
the catalog). For retrieval, embed with any embedding provider and keep only the
answer step on OpenModel — or pass the top-k documents as `context`, as above.
A minimal in-memory version:

```python
from langchain_text_splitters import RecursiveCharacterTextSplitter
from langchain_core.vectorstores import InMemoryVectorStore
from langchain_openai import OpenAIEmbeddings   # any embeddings, e.g. an OpenAI key

texts = RecursiveCharacterTextSplitter(chunk_size=500).split_text(open("guide.md").read())
store = InMemoryVectorStore.from_texts(texts, OpenAIEmbeddings())
qa = (lambda q: chain.invoke({"context": "\n".join(d.page_content for d in store.similarity_search(q, k=3)),
                              "question": q}))
```

## What to watch in production

- **Session affinity** — pass a stable `X-Session-Id` per conversation so the
  same provider serves the follow-up turns and reuses its prefix cache. With the
  SDK this is a default header:

  ```python
  from langchain_openai import ChatOpenAI
  model = ChatOpenAI(..., default_headers={"X-Session-Id": "user-42-chat-7"})
  ```

- **Retries** — `max_retries=4` lets LangChain retry the 502/503 a mining window
  produces; it honours `Retry-After`. See [errors-and-retries.md](errors-and-retries.md).
- **Streaming** — `model.stream(...)` works unchanged; each chunk arrives as it
  is produced. A stream interrupted by a yield is resumed by the gateway on
  another provider when it can.
- **Cost** — create the model with `include_response_headers=True` and
  every message from `invoke` carries what you need for per-call accounting:
  `msg.response_metadata["token_usage"]` is the billed token count, and
  `msg.response_metadata["headers"]["x-request-id"]` is the key to its on-chain
  proof (`x-om-receipt` in the same place is the signed receipt).
- **Tool calling** — not supported: a request that carries `tools` returns 400.
  Use plain chains; for function-style behaviour, ask for JSON
  (`response_format`) and parse it yourself, as the examples do.

## Runnable versions

[`examples/python/look_edit_check.py`](../examples/python/look_edit_check.py) uses
the same structured-output pattern this tutorial's context step relies on, with
vision in the loop.
