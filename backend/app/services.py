import json
import logging
import statistics
import time
import uuid

from pydantic import ValidationError
from sqlalchemy import select, update

from .contracts import GenerationInput, MultipleChoiceQuestion, SourcePassage, VerificationInput
from .database import SessionLocal
from .inference import NumpyVectorStore, PROVIDER, VECTOR_STORE, embed, extract_facts, source_passages
from .models import Document, Job, utcnow
from .storage import DOCUMENT_STORE

logger = logging.getLogger("quizora.jobs")


def ensure_indexed(owner_id: str, document_id: str) -> None:
    # Rehydrate the process-local index after API/worker process boundaries or restarts.
    with SessionLocal() as db:
        document = db.scalar(select(Document).where(
            Document.owner_id == owner_id,
            Document.id == document_id,
        ))
        if document is None:
            raise ValueError("selected document is no longer available")
        pending = (document.id, document.text) if not VECTOR_STORE.has_document(owner_id, document.id) else None
    if pending:
        VECTOR_STORE.add(owner_id, pending[0], source_passages(pending[1]))


def _generate_verified(
    prompt: str,
    passages: list[SourcePassage],
    item_count: int,
    difficulty: str = "mixed",
) -> dict[str, object]:
    accepted: list[dict[str, object]] = []
    rejections: dict[str, dict[str, object]] = {}
    seen_concepts: set[tuple[str, str]] = set()
    candidates_by_type: dict[str, list[tuple[object, SourcePassage]]] = {}
    for passage in passages:
        request = GenerationInput(
            prompt=prompt,
            context=[passage],
            distractor_context=passages,
            item_count=100,
            difficulty=difficulty,
        )
        generated = PROVIDER.generate(request)
        candidates = generated.get("questions", [])
        if not isinstance(candidates, list):
            _record_rejection(rejections, "Generator returned an invalid question list.")
            continue
        for candidate in candidates:
            question_type = candidate.get("question_type", "concept") if isinstance(candidate, dict) else "concept"
            candidates_by_type.setdefault(question_type, []).append((candidate, passage))

    ordered_candidates = _interleave_candidates(candidates_by_type)
    for candidate, passage in ordered_candidates:
        if len(accepted) >= item_count:
            break
        current = candidate
        last_error = "Question did not pass validation."
        published = False
        for attempt in range(3):
            try:
                question = MultipleChoiceQuestion.model_validate(current)
                if difficulty != "mixed" and question.difficulty != difficulty:
                    raise ValueError(f"Question difficulty must be {difficulty}.")
                if (
                    question.evidence.document_id != passage.document_id
                    or question.evidence.page_number != passage.page_number
                    or question.evidence.start_char != passage.start_char
                    or question.evidence.end_char != passage.end_char
                    or question.evidence.text != passage.text
                ):
                    raise ValueError("Evidence must match one passage in the selected PDF.")
                if question.evidence.document_id != passages[0].document_id:
                    raise ValueError("Question evidence belongs to a different PDF.")
                verification = PROVIDER.verify(VerificationInput(
                    question=question.question,
                    answer=question.answer,
                    options=question.options,
                    evidence=[item.text for item in passages],
                    source=question.evidence,
                ))
                if not verification.verified:
                    raise ValueError(verification.explanation)
                target = next(
                    fact for fact in extract_facts(passage.text)
                    if fact.answer.casefold() == question.answer.casefold()
                    and fact.subject.casefold() in question.question.casefold()
                )
                concept = (target.subject.casefold(), target.relation)
                if concept in seen_concepts:
                    raise ValueError("Duplicate concept.")
                seen_concepts.add(concept)
                accepted.append(question.model_dump())
                published = True
                break
            except (ValidationError, ValueError, StopIteration) as exc:
                last_error = str(exc) if not isinstance(exc, StopIteration) else "Question is not tied to a source concept."
                if attempt < 2:
                    repair = GenerationInput(
                        prompt=prompt,
                        context=[passage],
                        distractor_context=passages,
                        item_count=100,
                        difficulty=difficulty,
                        repair_feedback=(
                            f"Repair attempt {attempt + 1}; do not repeat this question or test this same concept. "
                            f"Rejected question: {current.get('question', '') if isinstance(current, dict) else ''}. "
                            f"Reason: {last_error}"
                        ),
                    )
                    repaired = PROVIDER.generate(repair).get("questions", [])
                    current = next(
                        (
                            item for item in repaired
                            if isinstance(item, dict)
                            and item.get("question") != (
                                candidate.get("question") if isinstance(candidate, dict) else None
                            )
                        ),
                        None,
                    ) if isinstance(repaired, list) else None
                    if current is None:
                        break
                else:
                    break
        else:
            last_error = "Question did not pass validation after two repairs."
        if not published:
            _record_rejection(
                rejections,
                last_error,
                candidate.get("question") if isinstance(candidate, dict) else None,
            )

    if not passages:
        _record_rejection(rejections, "The selected PDF has no complete, usable passages.")
    elif not ordered_candidates and not rejections:
        _record_rejection(rejections, "No supported concepts with suitable distractors were found.")
    return {
        "questions": accepted,
        "rejected_by_verifier": list(rejections.values()),
        "provider": "local",
        "verification": "local_rule_based_entailment_not_NLI",
    }


def _record_rejection(
    rejections: dict[str, dict[str, object]],
    reason: str,
    question: str | None = None,
) -> None:
    record = rejections.setdefault(reason, {"reason": reason, "count": 0, "examples": []})
    record["count"] = int(record["count"]) + 1
    examples = record["examples"]
    if question and isinstance(examples, list) and len(examples) < 3 and question not in examples:
        examples.append(question)


def _interleave_candidates(
    candidates_by_type: dict[str, list[tuple[object, SourcePassage]]],
) -> list[tuple[object, SourcePassage]]:
    order = ("definition", "concept", "comparison", "application", "relationship")
    ordered: list[tuple[object, SourcePassage]] = []
    for offset in range(max((len(items) for items in candidates_by_type.values()), default=0)):
        for question_type in order:
            items = candidates_by_type.get(question_type, [])
            if offset < len(items):
                ordered.append(items[offset])
    return ordered


def create_job(kind: str, owner_id: str, payload: dict) -> Job:
    with SessionLocal() as db:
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
            document_id = payload["document_id"]
            ensure_indexed(owner_id, document_id)
            retrieved = VECTOR_STORE.search(
                owner_id,
                payload.get("prompt", ""),
                top_k=None,
                document_id=document_id,
            )
            passages = [SourcePassage.model_validate({key: value for key, value in item.items() if key != "score"}) for item in retrieved]
            result = _generate_verified(
                payload.get("prompt", ""),
                passages,
                payload.get("item_count", 5),
                payload.get("difficulty", "mixed"),
            )
            result["document_id"] = document_id
            result["document_name"] = payload["document_name"]
            result["requested_count"] = payload.get("item_count", 5)
            result["published_count"] = len(result["questions"])
        elif kind == "verification":
            document_id = payload["document_id"]
            ensure_indexed(owner_id, document_id)
            evidence = VECTOR_STORE.search(
                owner_id,
                payload.get("question", ""),
                top_k=5,
                document_id=document_id,
            )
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
