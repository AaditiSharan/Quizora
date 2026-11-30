from fastapi.testclient import TestClient

from backend.app.database import Base, SessionLocal, engine
from backend.app.inference import VECTOR_STORE
from backend.app.main import app
from backend.app.models import Document, Job, TokenUsage


def clear_state():
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        db.query(Job).delete()
        db.query(Document).delete()
        db.query(TokenUsage).delete()
        db.commit()
    VECTOR_STORE._records.clear()
    VECTOR_STORE._documents.clear()


def test_job_lifecycle_and_owner_isolation():
    clear_state()
    with TestClient(app) as client:
        response = client.post("/jobs/generation", headers={"X-User-ID": "alice"}, json={"prompt": "Study the water cycle"})
        assert response.status_code == 202
        job_id = response.json()["id"]
        result = client.get(f"/jobs/{job_id}", headers={"X-User-ID": "alice"})
        assert result.status_code == 200
        assert result.json()["status"] == "succeeded"
        assert result.json()["result"]["provider"] == "local"
        assert client.get(f"/jobs/{job_id}", headers={"X-User-ID": "bob"}).status_code == 404
        page = client.get("/jobs?limit=1&offset=0", headers={"X-User-ID": "alice"}).json()
        assert page["total"] == 1
        assert len(page["items"]) == 1
        benchmark_id = client.post("/jobs/benchmark", headers={"X-User-ID": "alice"}, json={"item_count": 2}).json()["id"]
        benchmark = client.get(f"/jobs/{benchmark_id}", headers={"X-User-ID": "alice"}).json()
        assert benchmark["result"]["iterations"] == 2
        assert benchmark["result"]["retrieval_ms_p50"] >= 0


def test_ingestion_deduplicates_per_user():
    clear_state()
    with TestClient(app) as client:
        headers = {"X-User-ID": "alice"}
        first_id = client.post("/jobs/ingestion", headers=headers, json={"text": "Water evaporates. Clouds form."}).json()["id"]
        second_id = client.post("/jobs/ingestion", headers=headers, json={"text": "Water evaporates. Clouds form."}).json()["id"]
        first = client.get(f"/jobs/{first_id}", headers=headers).json()
        second = client.get(f"/jobs/{second_id}", headers=headers).json()
        assert first["result"]["deduplicated"] is False
        assert second["result"]["deduplicated"] is True
        VECTOR_STORE._records.clear()
        VECTOR_STORE._documents.clear()
        quiz_id = client.post("/jobs/generation", headers=headers, json={"prompt": "water cycle"}).json()["id"]
        quiz = client.get(f"/jobs/{quiz_id}", headers=headers).json()
        assert quiz["result"]["questions"] == []
        assert quiz["result"]["rejected_by_verifier"][0]["reason"] == "No complete, source-grounded passages were available."
        other_headers = {"X-User-ID": "bob"}
        other_id = client.post("/jobs/ingestion", headers=other_headers, json={"text": "Water evaporates. Clouds form."}).json()["id"]
        other_user = client.get(f"/jobs/{other_id}", headers=other_headers).json()
        assert other_user["result"]["deduplicated"] is False


def test_health_readiness_and_admin_metrics():
    clear_state()
    with TestClient(app) as client:
        assert client.get("/healthz").json() == {"status": "ok"}
        assert client.get("/readyz").json()["database"] == "ok"
        preflight = client.options("/jobs/generation", headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-user-id",
        })
        assert preflight.status_code == 200
        assert preflight.headers["access-control-allow-origin"] == "http://localhost:5173"
        assert client.get("/metrics").status_code == 403
        metrics = client.get("/metrics", headers={"X-Admin-Key": "local-admin-change-me"})
        assert metrics.status_code == 200
        assert "quizora_jobs_total 0" in metrics.text


def test_pdf_upload_rejects_empty_file():
    clear_state()
    with TestClient(app) as client:
        response = client.post(
            "/jobs/ingestion/upload",
            headers={"X-User-ID": "alice"},
            files={"file": ("empty.pdf", b"", "application/pdf")},
        )
        assert response.status_code == 422


def test_token_budget_rejects_over_budget(monkeypatch):
    clear_state()
    monkeypatch.setattr("backend.app.services.TOKEN_BUDGET_PER_USER", 1)
    with TestClient(app) as client:
        headers = {"X-User-ID": "limited"}
        first = client.post("/jobs/generation", headers=headers, json={"prompt": "a"})
        second = client.post("/jobs/generation", headers=headers, json={"prompt": "b"})
        assert first.status_code == 202
        assert second.status_code == 429


def test_generation_job_publishes_only_source_verified_mcqs():
    clear_state()
    text = (
        "Ethernet uses CSMA/CD to detect collisions on shared Ethernet segments. "
        "Wi-Fi uses CSMA/CA to reduce simultaneous transmissions over radio. "
        "Token Ring uses token passing to decide which station transmits next. "
        "A network controller uses polling to decide which station may transmit next. "
        "ALOHA uses random access to send frames over a shared channel."
    )
    headers = {"X-User-ID": "mcq-review"}
    with TestClient(app) as client:
        ingestion = client.post("/jobs/ingestion", headers=headers, json={"text": text})
        assert ingestion.status_code == 202
        generation = client.post(
            "/jobs/generation",
            headers=headers,
            json={"prompt": "Create medium access questions", "item_count": 5},
        )
        assert generation.status_code == 202
        job = client.get(f"/jobs/{generation.json()['id']}", headers=headers).json()
        questions = job["result"]["questions"]
        assert len(questions) == 5
        assert job["result"]["rejected_by_verifier"] == []
        for question in questions:
            assert len(question["options"]) == 4
            assert sum(option == question["answer"] for option in question["options"]) == 1
            assert question["explanation"]
            assert question["difficulty"] in {"easy", "medium", "hard"}
            assert question["evidence"]["page_number"] == 1
            assert question["evidence"]["end_char"] > question["evidence"]["start_char"]
            assert text[question["evidence"]["start_char"]:question["evidence"]["end_char"]] == question["evidence"]["text"]
        notes = client.get("/documents", headers=headers).json()
        assert len(notes["items"]) == 1
        scoped = client.post(
            "/jobs/generation",
            headers=headers,
            json={"prompt": "Quiz this note", "item_count": 2, "document_id": notes["items"][0]["id"]},
        )
        assert scoped.status_code == 202
        scoped_job = client.get(f"/jobs/{scoped.json()['id']}", headers=headers).json()
        assert len(scoped_job["result"]["questions"]) == 2
