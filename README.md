# Quizora

Quizora is a local-first study app that turns notes into practice questions. The UI is React/Vite; the API is FastAPI with SQLite, scoped document deduplication, asynchronous jobs, local CPU retrieval and a mock/local inference provider.

## Run locally

1. Copy `.env.example` to `.env` and adjust values if needed.
2. In one terminal run:

   ```powershell
   cd backend
   python -m pip install -r requirements.txt
   uvicorn app.main:app --reload --env-file ..\.env
   ```

3. In another terminal run:

   ```powershell
   cd frontend
   npm install
   npm run dev
   ```

Open `http://localhost:5173`. API docs are at `http://localhost:8000/docs`. Alternatively, run `docker compose up --build` from the repository root.

## API at a glance

- `POST /jobs/ingestion` — `{ "text": "...", "document_name": "..." }`
- `POST /jobs/ingestion/upload` — multipart PDF upload (25 MB limit)
- `POST /jobs/generation` — `{ "prompt": "...", "item_count": 5 }`
- `POST /jobs/verification` — `{ "question": "...", "answer": "..." }`
- `POST /jobs/benchmark` — `{ "item_count": 20 }`
- `GET /jobs/{id}` and paginated `GET /jobs?limit=20&offset=0`
- `GET /healthz`, `GET /readyz`, admin-key protected `GET /metrics`

Use the `X-User-ID` header to partition the local demo's jobs and documents. This is not authentication; do not expose this setup to untrusted users.

Generation results contain verified MCQs with four options, answer, explanation, difficulty and page-local evidence spans. Questions that fail validation or source checks after two repair attempts appear under `rejected_by_verifier`. The current local verifier is rule-based, not a pretrained NLI model; see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for this limitation, design boundaries, scaling notes and the measured local microbenchmark.
