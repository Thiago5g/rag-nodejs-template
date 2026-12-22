# RAG in TypeScript, on plain PostgreSQL

[![CI](https://github.com/Thiago5g/rag-nodejs-template/actions/workflows/ci.yml/badge.svg)](https://github.com/Thiago5g/rag-nodejs-template/actions/workflows/ci.yml)
![Node.js 22+](https://img.shields.io/badge/Node.js-22+-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

Ask questions about your own documents and get answers that cite their sources. Search, vectors and
text index live in one PostgreSQL database, with no RAG framework and no separate vector store.

- **Hybrid search**: pgvector (HNSW) and BM25 written in SQL, merged with Reciprocal Rank Fusion.
- **Checked citations**: every `[n]` in an answer is matched against the passages retrieved, and invented ones are removed and reported.
- **Measured quality**: an evaluation suite with a public benchmark, and a quality gate in CI.
- **MCP server**: Claude, VS Code or any MCP client can search the documents as a tool.
- **Tokens, estimated cost and latency** in every answer and in structured logs.
- **Runs with no API key**: local embeddings by default. OpenAI, or any compatible server, by configuration.

## Try it

You need Docker. This starts PostgreSQL and the API:

```bash
git clone https://github.com/Thiago5g/rag-nodejs-template.git
cd rag-nodejs-template
docker compose up -d --build --wait
```

Load the sample documents (the first call downloads a 34 MB embedding model) and ask:

```bash
curl -X POST localhost:3000/ingest -H "content-type: application/json" -d "{}"
curl -X POST localhost:3000/query -H "content-type: application/json" -d "{\"question\": \"What does PAY-4012 mean?\"}"
```

```json
{
  "answer": "`PAY-4012`: The bank declined the charge. [1]",
  "answered": true,
  "citations": [{ "number": 1, "source": "sample-docs/error-codes.md", "content": "## Card Errors ..." }],
  "invalidCitations": [],
  "usage": {
    "model": "extractive", "inputTokens": 0, "outputTokens": 0, "estimatedCostUsd": 0,
    "latencyMs": { "embedding": 108, "search": 23, "generation": 2, "total": 133 }
  }
}
```

(Shortened: the real response also has the title, the full passage and its id.)

By default the answer quotes the best matching sentences, with no language model involved. To have a
model write it, choose one:

| | Set in `.env` (copy it from `.env.example`) |
| --- | --- |
| **OpenAI** | `LLM_PROVIDER=openai` and `OPENAI_API_KEY` |
| **Local and free** | `LLM_PROVIDER=openai`, `LLM_BASE_URL=http://llm:8080/v1`, `LLM_MODEL=qwen2.5-1.5b-instruct`, then `docker compose --profile llm up -d` (downloads 1.1 GB; ready when `docker compose logs llm` says "model loaded") |

## How it works

```mermaid
flowchart LR
  subgraph Ingestion
    F[PDF, Markdown, text] --> C[Split by section]
    C --> E1[Embed with title<br/>and headings]
  end
  E1 --> DB[(PostgreSQL<br/>pgvector + tsvector)]
  subgraph Question
    Q[Question] --> V[Vector search<br/>HNSW]
    Q --> T[Text search<br/>BM25]
    V --> R[Rank fusion]
    T --> R
    R --> L[LLM] --> K[Check citations] --> A[Answer, sources,<br/>tokens, cost, latency]
  end
  DB --- V
  DB --- T
  API[REST API] --> Q
  CLI --> Q
  MCP[MCP server] --> Q
```

The code follows the same path: [`ingestion/`](src/ingestion), [`embeddings/`](src/embeddings),
[`store/`](src/store/document-store.ts) (all the search SQL), [`retrieval/`](src/retrieval),
[`generation/`](src/generation), and [`rag-service.ts`](src/rag-service.ts), which the REST API, the
CLI and the MCP server share.

## Results

### Search

[SciFact](https://github.com/allenai/scifact) is a public benchmark: 300 scientific claims, 5,183
abstracts. All rows use the local
`bge-small-en-v1.5` model, quantized to 8 bits. HNSW indexes are built with some randomness, so expect
differences of about 0.002 between runs.

| | nDCG@10 | Recall@10 | MRR@10 |
| --- | ---: | ---: | ---: |
| Text, PostgreSQL's `ts_rank_cd` | 0.333 | 0.509 | 0.281 |
| Text, BM25 | 0.693 | 0.822 | 0.657 |
| Vector | 0.696 | 0.818 | 0.665 |
| Vector + `ts_rank_cd` | 0.603 | 0.756 | 0.564 |
| **Hybrid: vector + BM25** | **0.713** | **0.855** | **0.674** |

- **The first hybrid version was worse than vectors alone.** PostgreSQL's `ts_rank_cd` does not know that rare words matter more. Replacing it with BM25 doubled the text score and made fusion worth it.
- **Sanity check:** the model's authors [report 0.713](https://huggingface.co/BAAI/bge-small-en-v1.5) for vector search with the full-precision model, so the pipeline loses little.
- **Hybrid is not always better.** On the 20 questions written for `sample-docs/`, it wins on exact terms such as error codes and loses on paraphrases that share no words with the text:

| MRR@10 | Paraphrases (10) | Exact terms (10) |
| --- | ---: | ---: |
| Text, BM25 | 0.054 | 1.000 |
| Vector | 0.551 | 0.933 |
| Hybrid | 0.171 | 1.000 |

If your users never search for codes or names, set `RETRIEVAL_MODE=vector`.

### Answers

The same 20 questions, plus 5 that the documents cannot answer. Facts are checked by string match, not by another model.

| | Extractive (default) | Qwen2.5 1.5B, local |
| --- | ---: | ---: |
| Contains the expected fact | 45% | 50% |
| Cites the passage with the evidence | 50% | 15% |
| Refuses the unanswerable questions | 40% | 80% |
| Citations to passages that do not exist | 0 | 0 |

Neither is good enough for real users: one is not a language model and the other is a very small one. They show that the pipeline and its measurement work without a paid key. **OpenAI models are supported but have not been evaluated here yet.**

These sets are small, and the second one was written for this repository, so read them as regression tests rather than as a general claim. Reproduce with:

```bash
npm run eval                 # sample-docs questions; no Docker, no API key
npm run eval -- --answers    # also grades answers from the LLM configured in .env
npm run eval:scifact         # SciFact; took 22 minutes to embed on a busy 8-thread laptop, then cached
```

Raw results are in [`evals/results/`](evals/results).

## Use it

### REST API

| Endpoint | Body | Returns |
| --- | --- | --- |
| `POST /query` | `question`, and optionally `topK`, `mode`, `filter` | Answer, citations, tokens, cost, latency |
| `POST /search` | `query`, and the same options | Ranked passages, with their position in each search |
| `POST /ingest` | `directory`, inside `DOCS_ROOT` | What was created, updated, unchanged or failed |
| `GET /health` | | Document and chunk counts |

`mode` is `hybrid`, `vector` or `text`. `filter` matches document metadata, for example `{"type": "pdf"}`.

### MCP server

Tools: `search_documents`, `ask_documents` and `list_documents`. With the database running and `.env` in place, add it to Claude Code from this folder:

```bash
claude mcp add rag-docs -- npx tsx src/mcp/stdio.ts
```

Other clients take the same command, with this folder as the working directory.

### Command line

```bash
cp .env.example .env
npm ci
docker compose up -d postgres
npm run ingest -- ./sample-docs
npm run query -- "How do I roll back a deployment?" --sources
npm run dev                  # API with reload
```

Settings are described in [`.env.example`](.env.example).

## Design decisions

- **PostgreSQL for everything.** Documents, vectors and text index change in one transaction, and there is one service to run and back up. The cost: BM25 in SQL counts matches on every question. That suits thousands of chunks. For millions, a BM25 extension would be the next step.
- **No LangChain.** The pipeline is short enough to read, and the interesting part is SQL that a framework would hide.
- **One index per embedding model.** Vectors from different models cannot be compared. Each chunk records its model and each model gets a partial HNSW index, so trying another model does not break the current one.
- **Filters do not lose results.** A filtered HNSW scan can discard its nearest neighbours and return too few rows. Iterative scans keep going until there are enough, and a test covers it.
- **Ingestion is idempotent.** A content hash skips files that did not change, and an edited file replaces its old chunks in one transaction.
- **Retrieved text is untrusted.** Passages are escaped and labelled as data in the prompt, `/ingest` cannot leave `DOCS_ROOT`, and `OPENAI_API_KEY` is never sent to a custom `LLM_BASE_URL`.
- **Tests use a real database.** The suite runs on [PGlite](https://pglite.dev), PostgreSQL compiled to WebAssembly, so `npm test` executes the real SQL with nothing installed. CI repeats it on PostgreSQL 17.

```bash
npm test && npm run lint && npm run typecheck && npm run build
```

## Limitations

- A valid citation proves that the passage exists, not that it supports the sentence.
- Text search is configured for English, and so is the default embedding model.
- No authentication, streaming, conversation memory or reranking. Compose only listens on `127.0.0.1`.
- Files deleted from disk stay in the database.
- Estimated cost uses list prices copied into [`cost.ts`](src/observability/cost.ts). It is `null` for models not listed there.

## Author

Thiago Gomes, backend and AI engineer: [LinkedIn](https://www.linkedin.com/in/thiago-5g) · [GitHub](https://github.com/Thiago5g)

[MIT License](LICENSE)
