import json
import logging
import statistics
import time
import uuid

from pydantic import ValidationError
from sqlalchemy import select, update

from .contracts import GenerationInput, MultipleChoiceQuestion, SourcePassage, VerificationInput
from .database import SessionLocal
from .inference import NumpyVectorStore, PROVIDER, VECTOR_STORE, embed, source_passages
from .models import Document, Job, TokenUsage, utcnow
from .settings import TOKEN_BUDGET_PER_USER
from .storage import DOCUMENT_STORE

logger = logging.getLogger("quizora.jobs")


def ensure_indexed(owner_id: str) -> None:
    # Rehydrate the process-local index after API/worker process boundaries or restarts.
    with SessionLocal() as db:
        documents = db.scalars(select(Document).where(Document.owner_id == owner_id)).all()
        pending = [(doc.id, doc.text) for doc in documents if not VECTOR_STORE.has_document(owner_id, doc.id)]
    for document_id, content in pending:
        VECTOR_STORE.add(owner_id, document_id, source_passages(content))


def _generate_verified(prompt: str, passages: list[SourcePassage], item_count: int) -> dict[str, object]:
    accepted: list[dict[str, object]] = []
    rejected: list[dict[str, object]] = []
    seen_questions: set[str] = set()
    for passage in passages:
        if len(accepted) >= item_count:
            break
        request = GenerationInput(prompt=prompt, context=[passage], item_count=item_count - len(accepted))
        generated = PROVIDER.generate(request)
        candidates = generated.get("questions", [])
        generation_attempts = 1
        failure = "The passage did not yield a source-grounded question."
        while (not isinstance(candidates, list) or not candidates) and generation_attempts < 3:
            repair = GenerationInput(
                prompt=prompt,
                context=[passage],
                item_count=item_count - len(accepted),
                repair_feedback=f"Repair attempt {generation_attempts}: {failure} Return valid questions or explicitly reject this passage.",
            )
            generated = PROVIDER.generate(repair)
            candidates = generated.get("questions", [])
            generation_attempts += 1
        if not isinstance(candidates, list) or not candidates:
            rejected.append({
                "reason": failure if isinstance(candidates, list) else "Provider output did not contain a question list.",
                "attempts": generation_attempts,
            })
            continue
        for candidate in candidates:
            if len(accepted) >= item_count:
                break
            current = candidate
            failure = "Question did not pass validation."
            for attempt in range(3):
                try:
                    question = MultipleChoiceQuestion.model_validate(current)
                    if (
                        question.evidence.document_id != passage.document_id
                        or question.evidence.page_number != passage.page_number
                        or question.evidence.start_char != passage.start_char
                        or question.evidence.end_char != passage.end_char
                        or question.evidence.text != passage.text
                    ):
                        raise ValueError("Evidence must match the selected source passage and character span.")
                    verification = PROVIDER.verify(VerificationInput(
                        question=question.question,
                        answer=question.answer,
                        options=question.options,
                        evidence=[passage.text],
                        source=question.evidence,
                    ))
                    if not verification.verified:
                        raise ValueError(verification.explanation)
                    fingerprint = question.question.casefold().strip()
                    if fingerprint not in seen_questions:
                        accepted.append(question.model_dump())
                        seen_questions.add(fingerprint)
                    break
                except (ValidationError, ValueError) as exc:
                    failure = str(exc)
                    if attempt < 2:
                        repair = GenerationInput(
                            prompt=prompt,
                            context=[passage],
                            item_count=1,
                            repair_feedback=(
                                f"Repair attempt {attempt + 1}: {failure}\n"
                                f"Rejected question: {current.get('question', '') if isinstance(current, dict) else ''}\n"
                                "Return one strict MCQ grounded in this passage."
                            ),
                        )
                        retry_questions = PROVIDER.generate(repair).get("questions", [])
                        current = retry_questions[0] if isinstance(retry_questions, list) and retry_questions else None
                    else:
                        rejected.append({
                            "question": current.get("question", "") if isinstance(current, dict) else "",
                            "reason": failure,
                            "attempts": 3,
                        })
    if not passages:
        rejected.append({"reason": "No complete, source-grounded passages were available.", "attempts": 0})
    return {
        "questions": accepted,
        "rejected_by_verifier": rejected,
        "provider": "local",
        "verification": "local_rule_based_entailment",
    }


def create_job(kind: str, owner_id: str, payload: dict) -> Job:
    with SessionLocal() as db:
        usage = db.get(TokenUsage, owner_id)
        cost = int(payload.get("token_cost", 0))
        used = usage.used if usage else 0
        if used + cost > TOKEN_BUDGET_PER_USER:
            raise ValueError("per-user token budget exceeded")
        # Reserve budget at submission, including jobs awaiting execution.
        if usage:
            usage.used += cost
        else:
            db.add(TokenUsage(owner_id=owner_id, used=cost))
        job = Job(id=str(uuid.uuid4()), kind=kind, status="queued", progress=0,
                  owner_id=owner_id, payload=json.dumps(payload))
        db.add(job)
        db.commit()
        db.refresh(job)
        return job


def run_job(job_id: str) -> None:
    with SessionLocal() as db:
        claimed = db.execute(
            update(Job).where(Job.id == job_id, Job.status == "queued")
            .values(status="running", progress=5, updated_at=utcnow())
        )
        db.commit()
        if not claimed.rowcount:
            return
        job = db.get(Job, job_id)
        if job is None:
            return
        kind, owner_id, payload = job.kind, job.owner_id, json.loads(job.payload)
    try:
        if kind == "ingestion":
            content = payload["text"]
            document_id, deduplicated = DOCUMENT_STORE.persist(owner_id, content, payload.get("document_name"))
            count = 0 if deduplicated else VECTOR_STORE.add(owner_id, document_id, source_passages(content))
            result = {"document_id": document_id, "deduplicated": deduplicated, "spans": count}
        elif kind == "generation":
            ensure_indexed(owner_id)
            document_id = payload.get("document_id")
            if document_id:
                passages = VECTOR_STORE.passages_for(owner_id, document_id)[:20]
            else:
                retrieved = VECTOR_STORE.search(owner_id, payload.get("prompt", ""), top_k=20)
                passages = [SourcePassage.model_validate({key: value for key, value in item.items() if key != "score"}) for item in retrieved]
            result = _generate_verified(
                payload.get("prompt", ""),
                passages,
                payload.get("item_count", 5),
            )
        elif kind == "verification":
            ensure_indexed(owner_id)
            evidence = VECTOR_STORE.search(owner_id, payload.get("question", ""), top_k=5)
            response = PROVIDER.verify(VerificationInput(question=payload.get("question", ""), answer=payload.get("answer", ""), evidence=[r["text"] for r in evidence]))
            result = response.model_dump()
        else:
            iterations = payload.get("item_count", 20)
            sample = "Quizora converts study material into practice questions."
            store = NumpyVectorStore()
            store.add(owner_id, "benchmark", [f"{sample} concept {i}" for i in range(iterations)])
            embedding_times, retrieval_times = [], []
            for _ in range(iterations):
                started = time.perf_counter()
                embed(sample)
                embedding_times.append((time.perf_counter() - started) * 1000)
                started = time.perf_counter()
                store.search(owner_id, "study material questions", top_k=5)
                retrieval_times.append((time.perf_counter() - started) * 1000)
            result = {
                "iterations": iterations,
                "records": iterations,
                "embedding_ms_p50": round(statistics.median(embedding_times), 4),
                "retrieval_ms_p50": round(statistics.median(retrieval_times), 4),
            }
        with SessionLocal() as db:
            job = db.get(Job, job_id)
            if job:
                job.status, job.progress = "succeeded", 100
                job.result, job.updated_at = json.dumps(result), utcnow()
                db.commit()
    except Exception as exc:
        logger.exception("job_failed", extra={"job_id": job_id, "owner_id": owner_id})
        with SessionLocal() as db:
            job = db.get(Job, job_id)
            if job:
                job.status, job.error, job.progress = "failed", str(exc)[:1000], 100
                job.updated_at = utcnow()
                db.commit()
