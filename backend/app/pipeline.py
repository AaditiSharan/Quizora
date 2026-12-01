import io
import re
import threading
import uuid
from datetime import datetime, timezone

import pdfplumber
from rapidfuzz import fuzz


CHAT_LOCK = threading.Lock()
CHAT_HISTORY: dict[str, list[dict]] = {}
QUESTION_REGISTRY: dict[str, dict] = {}


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def chunk_notes(text: str, max_chars: int = 3500) -> list[str]:
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if not text:
        return []
    chunks: list[str] = []
    start = 0
    while start < len(text):
        end = min(start + max_chars, len(text))
        if end < len(text):
            boundary = text.rfind("\n\n", start, end)
            if boundary <= start:
                boundary = text.rfind(". ", start, end)
            if boundary > start:
                end = boundary + (2 if text.startswith("\n\n", boundary) else 1)
        chunks.append(text[start:end].strip())
        start = end
    return chunks


def extract_pdf_text(data: bytes) -> str:
    pages: list[str] = []
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        for page in pdf.pages:
            pages.append(page.extract_text(x_tolerance=2, y_tolerance=3) or "")
    return "\n\n".join(page.strip() for page in pages if page.strip())


def extract_notes_upload(data: bytes, mime_type: str, filename: str, gemini_provider) -> tuple[str, str]:
    if mime_type == "text/plain":
        return data.decode("utf-8", errors="replace").strip(), "text"
    if mime_type in {"application/pdf", "application/x-pdf"}:
        text = extract_pdf_text(data)
        if text.strip():
            return text, "pdf"
        if gemini_provider is None:
            raise RuntimeError("The scanned PDF could not be read and Gemini is not configured")
        return gemini_provider.extract_media_text(data, mime_type), "scanned_pdf"
    if mime_type.startswith("image/"):
        if gemini_provider is None:
            raise RuntimeError("Image transcription requires Gemini")
        return gemini_provider.extract_media_text(data, mime_type), "image"
    raise ValueError("unsupported upload type")


def summarize_notes(provider, text: str) -> dict:
    data = provider.summarize(text)
    summary = str(data.get("overview", "")).strip()
    key_points = [str(item).strip() for item in data.get("key_concepts", []) if str(item).strip()]
    takeaways = [str(item).strip() for item in data.get("takeaways", []) if str(item).strip()]
    combined = key_points + takeaways
    return {"summary": summary, "key_points": list(dict.fromkeys(combined))}


def grounding_check(source_quote: str, notes: str, threshold: int = 82) -> tuple[bool, int]:
    if not source_quote or not notes:
        return False, 0
    score = int(fuzz.partial_ratio(source_quote.casefold(), notes.casefold()))
    return score >= threshold, score


def generate_grounded_mcqs(provider, text: str, requested_count: int = 5) -> dict:
    chunks = chunk_notes(text)
    per_chunk = max(1, (requested_count + len(chunks) - 1) // max(1, len(chunks)))
    candidates: list[dict] = []
    for chunk in chunks:
        remaining = requested_count - len(candidates)
        if remaining <= 0:
            break
        data = provider.generate_grounded_mcqs(chunk, min(per_chunk, remaining))
        candidates.extend(item for item in data.get("questions", []) if isinstance(item, dict))

    accepted: list[dict] = []
    dropped = 0
    for candidate in candidates:
        if len(accepted) >= requested_count:
            break
        options = candidate.get("options")
        correct_index = candidate.get("correct_index")
        quote = str(candidate.get("source_quote", "")).strip()
        grounded, _ = grounding_check(quote, text)
        if (
            not grounded
            or not isinstance(options, list)
            or len(options) != 4
            or len(set(str(option).strip().casefold() for option in options)) != 4
            or not isinstance(correct_index, int)
            or not 0 <= correct_index <= 3
        ):
            dropped += 1
            continue
        answer_index = int(provider.answer_question_from_notes(candidate, text))
        if answer_index != correct_index:
            dropped += 1
            continue
        accepted.append({
            "id": str(uuid.uuid4()),
            "question": str(candidate["question"]).strip(),
            "options": [str(option) for option in options],
            "correct_index": correct_index,
            "explanation": str(candidate["explanation"]).strip(),
            "source_quote": quote,
        })
    return {"questions": accepted, "dropped_count": dropped}


def add_chat_message(question_id: str, role: str, content: str) -> list[dict]:
    with CHAT_LOCK:
        history = CHAT_HISTORY.setdefault(question_id, [])
        history.append({"role": role, "content": content, "created_at": utcnow()})
        return [dict(item) for item in history[-50:]]


def get_chat_history(question_id: str) -> list[dict]:
    with CHAT_LOCK:
        return [dict(item) for item in CHAT_HISTORY.get(question_id, [])[-50:]]


def answer_doubt(provider, question: dict, excerpt: str, question_id: str, message: str) -> dict:
    history = get_chat_history(question_id)
    add_chat_message(question_id, "user", message)
    data = provider.answer_doubt_grounded(question, excerpt, history, message)
    answer = str(data.get("answer", "")).strip()
    evidence = [str(item).strip() for item in data.get("evidence", []) if str(item).strip()]
    history = add_chat_message(question_id, "assistant", answer)
    return {"answer": answer, "evidence": evidence, "history": history}


def register_question(question: dict, owner_id: str, notes_excerpt: str) -> str:
    question_id = str(question["id"])
    QUESTION_REGISTRY[question_id] = {
        "owner_id": owner_id,
        "question": question,
        "excerpt": notes_excerpt,
    }
    return question_id


def get_registered_question(question_id: str, owner_id: str) -> dict | None:
    record = QUESTION_REGISTRY.get(question_id)
    if not record or record["owner_id"] != owner_id:
        return None
    return record
