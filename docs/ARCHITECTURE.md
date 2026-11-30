# Quizora architecture

Quizora is a local-first study assistant: paste or ingest notes, build a quiz, and verify answers against retrieved passages. The default inference path is deterministic and runs locally on CPU; no external model key or cloud account is required.

```mermaid
flowchart LR
  Browser[React + Vite web] -->|HTTP + X-User-ID| API[FastAPI API]
  API --> DB[(SQLite jobs, documents, budgets)]
  API -->|BackgroundTasks| Worker[In-process job executor]
  Worker -. optional polling .-> JobWorker[Worker container]
  Worker --> Index[In-process NumPy vector store]
  Worker --> Provider[LLMProvider facade]
  Provider --> Local[Mock/local CPU provider]
  DB -. optional deployment profile .-> PG[(PostgreSQL)]
  Provider -. future .-> External[Configured provider]
```

## What exists now vs. planned

| Area | Now | Planned / production consideration |
|---|---|---|
| Jobs | SQLAlchemy `jobs` table, owner-scoped reads, queued/running/succeeded/failed state, progress/result/error; FastAPI background execution plus optional polling worker | Durable queue with leases, retries, cancellation and transactional outbox |
| Storage | SQLite by default; SQLAlchemy URL supports PostgreSQL; document SHA-256 dedupe is scoped to owner | Managed Postgres, migrations, retention policy, encrypted object storage |
| Retrieval | In-process NumPy signed feature hashing, cleaned sentence passages with page-local character spans, owner-filtered top-k cosine retrieval | Persistent vector index, embedding model evaluation, tenant-aware index lifecycle |
| Inference | Local fact-pattern MCQ generation with strict Pydantic validation, source spans, ambiguity checks, and up to two repair attempts; local rule-based verification | A pretrained NLI model is not installed. Add an approved model-backed verifier/provider before claiming NLI validation; provider-ready system prompt and contracts are in place |
| Fairness | Per-user token budget and bounded job semaphore; queued tasks wait for an execution slot | Distributed quotas/semaphores, queue admission controls and tenant metering |
| Operations | Request-ID JSON logs, `/healthz`, `/readyz`, admin-key protected `/metrics` | OpenTelemetry, dashboards, alerting and authenticated identity provider |

## Local development

Copy `.env.example` to `.env`, install `backend/requirements.txt`, and run:

```powershell
cd backend
python -m pip install -r requirements.txt
uvicorn app.main:app --reload --env-file ..\\.env
```

In another terminal:

```powershell
cd frontend
npm install
npm run dev
```

Or run the stack with `docker compose up --build`; the default database is a shared SQLite volume. PostgreSQL and Redis are optional compose profiles, not required baseline services. For Postgres, set `DATABASE_URL=postgresql+psycopg://quizora:<password>@db:5432/quizora` and enable the `postgres` profile.

The demo `X-User-ID` header is an ownership partition, not authentication. Never expose the local default admin key or this identity scheme on an untrusted network. `/metrics` requires `X-Admin-Key`.

## MCQ generation and verification

PDF ingestion strips repeated headers/footers, page labels, common title lines, replacement-character bullets, short fragments and incomplete sentences. Page boundaries are kept as form-feed delimiters; passage offsets refer to the cleaned text of the indicated page. Retrieval supplies one passage at a time to the generation provider, so questions do not join facts from separate retrieval hits. Generated items must validate as four distinct options, exactly one matching answer, explanation, difficulty, and source evidence with a positive page-local character span. Failed items are regenerated at most twice and then returned in `rejected_by_verifier`; they are not published as quiz questions.

The current CPU-only build has no LLM or pretrained NLI model. It uses deterministic subject/relation extraction and a rule-based source entailment approximation. This catches missing support and multiple explicitly supported answers, but it is not semantic NLI and cannot detect every subtle ambiguity. The prompt is carried in the generation contract for a future configured provider. A legacy `Lecture1CN (1).pdf` record in the local developer database was flattened before this pipeline existed, so its original PDF page boundaries cannot be recovered; those regression checks only validate cleaned text and character spans. Newly uploaded PDFs preserve page numbers.

## Benchmark and measured values

No capacity or throughput target is claimed. Run the included local microbenchmark from the backend folder:

```powershell
python scripts/benchmark.py 1000 1000
```

It reports per-call p50/p95 times for feature-hash embedding and top-5 retrieval over the requested number of passages, plus runtime/platform metadata; the script warms each operation 50 times before measuring. These are local microbenchmark measurements only, not service capacity, end-to-end job latency, concurrent throughput, or production SLOs. One run in this workspace used `python scripts/benchmark.py 1000 1000` on Windows 11 (`10.0.26300-SP0`), Python 3.13.7, NumPy 2.4.1: embedding p50 **0.0214 ms**, p95 **0.0477 ms**; top-5 retrieval across 1,000 passages p50 **7.3547 ms**, p95 **14.2464 ms**. These measurements describe this run and machine only; do not generalize them into a capacity estimate.

## Scaling notes

SQLite and the NumPy index are intended for a single-machine demonstration. The index is process-local and is lost at restart; with multiple API/worker replicas, each process would otherwise hold an incomplete index. Move jobs/documents to shared Postgres, replace the local index with a persistent tenant-aware backend, and dispatch idempotent jobs through a durable queue before horizontal scaling. Configure `TOKEN_BUDGET_PER_USER`, `MAX_CONCURRENT_JOBS`, provider timeout, and admin credentials through environment variables. Provider retries are bounded, but a synchronous provider call cannot be forcibly interrupted by the current local timeout wrapper; adapters should enforce transport-level deadlines.
