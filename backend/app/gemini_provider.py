import json
import logging
import time
from typing import Iterable

from google import genai
from google.genai import types

from .contracts import GenerationInput, MultipleChoiceQuestion, VerificationInput, VerificationOutput


logger = logging.getLogger("quizora.gemini")


class GeminiProvider:
    """Modular Gemini provider for generation, verification, OCR, summaries, and chat."""

    def __init__(self, api_key: str, model: str, timeout_seconds: float) -> None:
        if not api_key:
            raise ValueError("GEMINI_API_KEY is not configured")
        self.model = model
        self.client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=int(timeout_seconds * 1000)))

    def call_llm(self, prompt: str, schema: type | dict, *, parts: Iterable[types.Part] | None = None):
        """One swappable boundary for every Gemini request."""
        content_parts = list(parts or [])
        content_parts.append(types.Part.from_text(text=prompt))
        last_error: Exception | None = None
        for attempt in range(3):
            try:
                return self.client.models.generate_content(
                    model=self.model,
                    contents=[types.Content(role="user", parts=content_parts)],
                    config=types.GenerateContentConfig(
                        temperature=0.2,
                        response_mime_type="application/json",
                        response_schema=schema,
                    ),
                )
            except Exception as exc:
                last_error = exc
                if self._is_rate_limit(exc) and attempt < 2:
                    time.sleep(2 ** attempt)
                    continue
                raise RuntimeError(self._friendly_error(exc)) from exc
        raise RuntimeError(self._friendly_error(last_error or RuntimeError("Gemini call failed")))

    def _generate_json(self, prompt: str, schema: type | dict, *, parts: Iterable[types.Part] | None = None) -> dict:
        response = self.call_llm(prompt, schema, parts=parts)
        text = (response.text or "").strip()
        if not text:
            raise RuntimeError("Gemini returned an empty response")
        return json.loads(text)

    def generate(self, request: GenerationInput) -> dict:
        passages = [passage.text for passage in request.context]
        prompt = (
            "Create source-grounded multiple-choice study questions. "
            "Return a JSON object with a 'questions' array. Every question must have exactly four "
            "distinct options, one answer matching exactly one option, an explanation, difficulty, "
            "question_type, and evidence with document_id, page_number, start_char, end_char, text. "
            f"Requested count: {request.item_count}. Difficulty: {request.difficulty}. "
            f"User intent: {request.prompt}. "
            f"Source passages: {json.dumps(passages)}. "
            "Use only the supplied passages and do not invent facts."
        )
        schema = {
            "type": "object",
            "properties": {
                "questions": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "question": {"type": "string"},
                            "options": {"type": "array", "items": {"type": "string"}, "minItems": 4, "maxItems": 4},
                            "answer": {"type": "string"},
                            "explanation": {"type": "string"},
                            "difficulty": {"type": "string", "enum": ["easy", "medium", "hard"]},
                            "question_type": {"type": "string", "enum": ["definition", "concept", "comparison", "application", "relationship"]},
                            "evidence": {
                                "type": "object",
                                "properties": {
                                    "document_id": {"type": "string"}, "page_number": {"type": "integer"},
                                    "start_char": {"type": "integer"}, "end_char": {"type": "integer"}, "text": {"type": "string"}
                                },
                                "required": ["document_id", "page_number", "start_char", "end_char", "text"]
                            }
                        },
                        "required": ["question", "options", "answer", "explanation", "difficulty", "evidence"]
                    }
                }
            },
            "required": ["questions"]
        }
        try:
            return self._generate_json(prompt, schema)
        except Exception as exc:
            logger.exception("gemini_generation_failed")
            raise RuntimeError(self._friendly_error(exc)) from exc

    def verify(self, request: VerificationInput) -> VerificationOutput:
        prompt = (
            "Verify whether the proposed answer is supported by the supplied evidence. "
            "Treat unsupported or ambiguous answers as unverified. "
            f"Question: {request.question}\nAnswer: {request.answer}\nOptions: {json.dumps(request.options)}\n"
            f"Evidence: {json.dumps(request.evidence)}"
        )
        schema = {
            "type": "object",
            "properties": {
                "verified": {"type": "boolean"},
                "confidence": {"type": "number"},
                "explanation": {"type": "string"},
            },
            "required": ["verified", "confidence", "explanation"],
        }
        try:
            data = self._generate_json(prompt, schema)
            return VerificationOutput.model_validate(data)
        except Exception as exc:
            logger.exception("gemini_verification_failed")
            raise RuntimeError(self._friendly_error(exc)) from exc

    def extract_media_text(self, data: bytes, mime_type: str) -> str:
        prompt = (
            "Transcribe all readable handwritten or printed text from this study document. "
            "Preserve headings and paragraph order. Return JSON with a 'text' string. "
            "Do not summarize or add facts."
        )
        schema = {
            "type": "object",
            "properties": {"text": {"type": "string"}},
            "required": ["text"],
        }
        try:
            result = self._generate_json(prompt, schema, parts=[types.Part.from_bytes(data=data, mime_type=mime_type)])
            return str(result.get("text", "")).strip()
        except Exception as exc:
            logger.exception("gemini_ocr_failed")
            raise RuntimeError(self._friendly_error(exc)) from exc

    def summarize(self, text: str) -> dict:
        prompt = (
            "Create a structured study summary from the supplied text. Return JSON with: "
            "title, overview, key_concepts (array), definitions (array of objects with term and meaning), "
            "takeaways (array), and study_questions (array). Base every item only on the source.\n\n"
            f"SOURCE:\n{text[:100000]}"
        )
        schema = {
            "type": "object",
            "properties": {
                "title": {"type": "string"}, "overview": {"type": "string"},
                "key_concepts": {"type": "array", "items": {"type": "string"}},
                "definitions": {"type": "array", "items": {"type": "object", "properties": {"term": {"type": "string"}, "meaning": {"type": "string"}}, "required": ["term", "meaning"]}},
                "takeaways": {"type": "array", "items": {"type": "string"}},
                "study_questions": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["title", "overview", "key_concepts", "definitions", "takeaways", "study_questions"],
        }
        try:
            return self._generate_json(prompt, schema)
        except Exception as exc:
            logger.exception("gemini_summary_failed")
            raise RuntimeError(self._friendly_error(exc)) from exc

    def answer_doubt(self, question: str, context: str) -> dict:
        prompt = (
            "Answer the student's doubt using only the supplied study document. "
            "If the answer is not supported, say that clearly and suggest what source detail is needed. "
            f"Return JSON with 'answer' and 'evidence' (array of exact source snippets).\n\n"
            f"QUESTION:\n{question}\n\nSOURCE:\n{context[:100000]}"
        )
        schema = {
            "type": "object",
            "properties": {"answer": {"type": "string"}, "evidence": {"type": "array", "items": {"type": "string"}}},
            "required": ["answer", "evidence"],
        }
        try:
            return self._generate_json(prompt, schema)
        except Exception as exc:
            logger.exception("gemini_chat_failed")
            raise RuntimeError(self._friendly_error(exc)) from exc

    @staticmethod
    def _is_rate_limit(exc: Exception) -> bool:
        message = str(exc).lower()
        return "429" in message or "resource exhausted" in message or "rate limit" in message

    @staticmethod
    def _friendly_error(exc: Exception) -> str:
        message = str(exc).lower()
        if "429" in message or "resource exhausted" in message or "rate limit" in message:
            return "Gemini rate limit reached (429). Please wait briefly and try again."
        if "404" in message or "model not found" in message:
            return "Gemini model not found (404). Check GEMINI_MODEL."
        if "api_key" in message and ("invalid" in message or "expired" in message):
            return "Gemini API key is invalid or expired. Check GEMINI_API_KEY."
        if "401" in message or "403" in message or "unauthenticated" in message or "permission denied" in message:
            return "Gemini authentication failed (401/403). Check GEMINI_API_KEY and API access."
        if "unavailable" in message or "503" in message:
            return "Gemini is temporarily unavailable (503). Please try again."
        return f"Gemini request failed: {exc}"
