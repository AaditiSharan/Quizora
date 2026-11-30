import uuid
from io import BytesIO

from fastapi.testclient import TestClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from backend.app.inference import VECTOR_STORE
from backend.app.main import app


def _new_owner():
    return f"test-{uuid.uuid4()}"


def clear_index(owner_id):
    with VECTOR_STORE._lock:
        VECTOR_STORE._records = [row for row in VECTOR_STORE._records if row[0] != owner_id]
        VECTOR_STORE._documents = {row for row in VECTOR_STORE._documents if row[0] != owner_id}


def completed_job(client, response, headers):
    return client.get(f"/jobs/{response.json()['id']}", headers=headers).json()


def _text_pdf(text):
    writer = PdfWriter()
    page = writer.add_blank_page(width=612, height=792)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    font_ref = writer._add_object(font)
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_ref}),
    })
    stream = DecodedStreamObject()
    stream.set_data(f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode())
    page[NameObject("/Contents")] = writer._add_object(stream)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def test_job_lifecycle_and_owner_isolation():
    alice = _new_owner()
    bob = _new_owner()
    with TestClient(app) as client:
        headers = {"X-User-ID": alice}
        ingestion = completed_job(client, client.post("/jobs/ingestion", headers=headers, json={
            "text": "Ethernet uses CSMA/CD to detect collisions on shared Ethernet segments.",
            "document_name": "networks.pdf",
        }), headers)
        document_id = ingestion["result"]["document_id"]
        response = client.post("/jobs/generation", headers=headers, json={
            "document_id": document_id, "prompt": "Study the access method",
        })
        assert response.status_code == 202
        job_id = response.json()["id"]
        result = client.get(f"/jobs/{job_id}", headers=headers)
        assert result.status_code == 200
        assert result.json()["status"] == "succeeded"
        assert result.json()["result"]["provider"] == "local"
        assert client.get(f"/jobs/{job_id}", headers={"X-User-ID": bob}).status_code == 404
        page = client.get("/jobs?limit=1&offset=0", headers=headers).json()
        assert page["total"] == 2
        assert len(page["items"]) == 1
        benchmark_id = client.post("/jobs/benchmark", headers=headers, json={"item_count": 2}).json()["id"]
        benchmark = client.get(f"/jobs/{benchmark_id}", headers=headers).json()
        assert benchmark["result"]["iterations"] == 2
        assert benchmark["result"]["retrieval_ms_p50"] >= 0


def test_ingestion_deduplicates_per_user():
    alice = _new_owner()
    bob = _new_owner()
    with TestClient(app) as client:
        headers = {"X-User-ID": alice}
        body = {"text": "Water evaporates. Clouds form.", "document_name": "water.pdf"}
        first_id = client.post("/jobs/ingestion", headers=headers, json=body).json()["id"]
        second_id = client.post("/jobs/ingestion", headers=headers, json=body).json()["id"]
        first = client.get(f"/jobs/{first_id}", headers=headers).json()
        second = client.get(f"/jobs/{second_id}", headers=headers).json()
        assert first["result"]["deduplicated"] is False
        assert second["result"]["deduplicated"] is True
        clear_index(alice)
        document_id = first["result"]["document_id"]
        quiz_id = client.post("/jobs/generation", headers=headers, json={
            "document_id": document_id, "prompt": "water cycle",
        }).json()["id"]
        quiz = client.get(f"/jobs/{quiz_id}", headers=headers).json()
        assert quiz["result"]["document_id"] == document_id
        other_headers = {"X-User-ID": bob}
        other_id = client.post("/jobs/ingestion", headers=other_headers, json=body).json()["id"]
        other_user = client.get(f"/jobs/{other_id}", headers=other_headers).json()
        assert other_user["result"]["deduplicated"] is False


def test_health_readiness_and_admin_metrics():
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
        assert "quizora_jobs_total " in metrics.text


def test_pdf_upload_rejects_empty_file():
    with TestClient(app) as client:
        response = client.post(
            "/jobs/ingestion/upload",
            headers={"X-User-ID": "alice"},
            files={"file": ("empty.pdf", b"", "application/pdf")},
        )
        assert response.status_code == 422


def test_pdf_upload_lists_and_generates_from_uploaded_document():
    owner = _new_owner()
    headers = {"X-User-ID": owner}
    text = (
        "Ethernet uses CSMA/CD to detect collisions on shared Ethernet segments. "
        "Wi-Fi uses CSMA/CA to reduce simultaneous transmissions over radio. "
        "Token Ring uses token passing to decide which station transmits next. "
        "A network controller uses polling to decide which station may transmit next."
    )
    with TestClient(app) as client:
        upload = client.post(
            "/jobs/ingestion/upload",
            headers=headers,
            files={"file": ("media-access.pdf", _text_pdf(text), "application/pdf")},
        )
        assert upload.status_code == 202
        ingestion = completed_job(client, upload, headers)["result"]
        documents = client.get("/documents", headers=headers).json()
        selected = next(document for document in documents if document["id"] == ingestion["document_id"])
        assert selected["name"] == "media-access.pdf"
        quiz_response = client.post("/jobs/generation", headers=headers, json={
            "document_id": selected["id"],
            "prompt": "Generate questions about access methods",
            "item_count": 4,
        })
        quiz = completed_job(client, quiz_response, headers)["result"]
        assert quiz["document_id"] == selected["id"]
        assert quiz["document_name"] == selected["name"]
        assert quiz["questions"]
        assert all(question["evidence"]["document_id"] == selected["id"] for question in quiz["questions"])


def test_large_jobs_are_accepted_without_usage_quotas():
    owner = _new_owner()
    with TestClient(app) as client:
        headers = {"X-User-ID": owner}
        response = client.post("/jobs/ingestion", headers=headers, json={
            "text": "A data network uses packet switching to share communication links. " * 1000,
            "document_name": "large.pdf",
        })
        assert response.status_code == 202


def test_generation_job_publishes_only_source_verified_mcqs():
    owner = _new_owner()
    text = (
        "Ethernet uses CSMA/CD to detect collisions on shared Ethernet segments. "
        "Wi-Fi uses CSMA/CA to reduce simultaneous transmissions over radio. "
        "Token Ring uses token passing to decide which station transmits next. "
        "A network controller uses polling to decide which station may transmit next. "
        "ALOHA uses random access to send frames over a shared channel."
    )
    headers = {"X-User-ID": owner}
    with TestClient(app) as client:
        ingestion = client.post("/jobs/ingestion", headers=headers, json={
            "text": text, "document_name": "data-communications.pdf",
        })
        assert ingestion.status_code == 202
        ingestion_job = completed_job(client, ingestion, headers)
        generation = client.post(
            "/jobs/generation",
            headers=headers,
            json={
                "document_id": ingestion_job["result"]["document_id"],
                "prompt": "Create medium access questions",
                "item_count": 5,
            },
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


def test_generation_is_scoped_to_one_selected_pdf_and_allows_switching():
    owner = _new_owner()
    first_text = (
        "Ethernet uses CSMA/CD to detect collisions on shared Ethernet segments. "
        "Wi-Fi uses CSMA/CA to reduce simultaneous transmissions over radio. "
        "Token Ring uses token passing to decide which station transmits next. "
        "A network controller uses polling to decide which station may transmit next."
    )
    second_text = (
        "Satellite links use frequency division to carry multiple signals. "
        "Fiber links use wavelength division to carry separate optical channels. "
        "Cable systems use time division to share one transmission medium."
    )
    headers = {"X-User-ID": owner}
    with TestClient(app) as client:
        first_response = client.post("/jobs/ingestion", headers=headers, json={
            "text": first_text, "document_name": "access-methods.pdf",
        })
        first = completed_job(client, first_response, headers)["result"]["document_id"]
        second_response = client.post("/jobs/ingestion", headers=headers, json={
            "text": second_text, "document_name": "transmission.pdf",
        })
        second = completed_job(client, second_response, headers)["result"]["document_id"]
        listed = client.get("/documents", headers=headers).json()
        assert {document["id"] for document in listed} == {first, second}

        generated = []
        for document_id in (first, second):
            job_id = client.post("/jobs/generation", headers=headers, json={
                "document_id": document_id,
                "prompt": "Create questions about the concepts",
                "item_count": 5,
            }).json()["id"]
            result = client.get(f"/jobs/{job_id}", headers=headers).json()["result"]
            assert result["document_id"] == document_id
            assert all(question["evidence"]["document_id"] == document_id for question in result["questions"])
            generated.append(result)
        assert all("Satellite" not in question["evidence"]["text"] for question in generated[0]["questions"])
        assert all("Ethernet" not in question["evidence"]["text"] for question in generated[1]["questions"])

        foreign = client.post("/jobs/generation", headers={"X-User-ID": _new_owner()}, json={
            "document_id": first, "prompt": "Should not access this source",
        })
        assert foreign.status_code == 404
