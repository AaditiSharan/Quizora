import hashlib
import logging
import re
import threading
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass

import numpy as np

from .contracts import (
    GenerationInput,
    MultipleChoiceQuestion,
    SourceEvidence,
    SourcePassage,
    VerificationInput,
    VerificationOutput,
)
from .settings import LLM_PROVIDER, LLM_TIMEOUT_SECONDS

WORD = re.compile(r"[a-z0-9]+", re.I)
PAGE_NUMBER = re.compile(r"^(?:page\s*)?\d+(?:\s*(?:of|/)\s*\d+)?$", re.I)
HEADING_NUMBER = re.compile(r"^\d+(?:\.\d+)*\.?\s+\S")
SENTENCE_END = re.compile(r"[.!?][\"')\]]?$")
FINITE_VERB = re.compile(
    r"\b(?:am|are|be|been|being|can|could|did|do|does|had|has|have|is|may|might|must|"
    r"shall|should|was|were|will|would|means|mean|refers|refer|uses|use|used|employs|"
    r"implements|relies|operates|determines|determine|consists|governs|involves|includes|"
    r"connects|connected|transmits|transmit|transmitted|carries|carry|sends|send|receives|"
    r"receive|allows|allow|requires|require|provides|provide|supports|support|defines|define|"
    r"involves|involve|consists|consist|governs|govern|measures|measure)\b",
    re.I,
)


def embed(text: str, dimensions: int = 256) -> np.ndarray:
    """Deterministic signed feature hashing keeps the baseline local and dependency-light."""
    vector = np.zeros(dimensions, dtype=np.float32)
    for token in WORD.findall(text.lower()):
        digest = hashlib.blake2b(token.encode(), digest_size=8).digest()
        index = int.from_bytes(digest[:4], "little") % dimensions
        vector[index] += 1 if digest[4] & 1 else -1
    norm = float(np.linalg.norm(vector))
    return vector / norm if norm else vector


def _looks_like_heading(line: str) -> bool:
    stripped = line.strip()
    if not stripped or len(stripped) >= 100 or SENTENCE_END.search(stripped):
        return False
    title_words = re.findall(r"[A-Za-z][A-Za-z'-]*", stripped)
    if not title_words or len(title_words) > 12:
        return False
    stop_words = {"a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"}
    title_case = all(
        word.isupper() or word[:1].isupper() or word.casefold() in stop_words
        for word in title_words
    )
    return bool(HEADING_NUMBER.match(stripped) or stripped.isupper() or title_case)


def _is_noise_line(line: str, repeated_lines: set[str], preserve_headings: bool = False) -> bool:
    stripped = line.strip()
    if not stripped or stripped.casefold() in repeated_lines or PAGE_NUMBER.fullmatch(stripped):
        return True
    if "\ufffd" in stripped and len(WORD.findall(stripped)) < 5:
        return True
    if re.match(r"^(?:chapter|section)\s+\d+\b", stripped, re.I):
        return True
    if _looks_like_heading(stripped):
        return not preserve_headings
    return False


def _clean_page(
    page: str,
    repeated_lines: set[str] | None = None,
    preserve_headings: bool = False,
) -> str:
    repeated = repeated_lines or set()
    page = page.replace("\r\n", "\n").replace("\r", "\n")
    page = re.sub(r"(?<=\w)-\n(?=\w)", "", page)
    cleaned_paragraphs: list[str] = []
    for raw_paragraph in re.split(r"\n\s*\n", page):
        current = ""
        for raw_line in raw_paragraph.splitlines():
            line = raw_line.strip()
            if (
                not line
                or line.casefold() in repeated
                or PAGE_NUMBER.fullmatch(line)
                or line.casefold() == "the end"
            ):
                continue
            if preserve_headings and _looks_like_heading(line) and line.casefold() not in repeated:
                if current:
                    cleaned_paragraphs.append(re.sub(r"\s+", " ", current).strip())
                    current = ""
                cleaned_paragraphs.append(line)
                continue
            is_bullet = bool(re.match(r"^(?:[\ufffd\u2013\u2014•●▪■◦*]|-)\s*", line))
            if is_bullet:
                if current:
                    cleaned_paragraphs.append(re.sub(r"\s+", " ", current).strip())
                line = re.sub(r"^(?:[\ufffd\u2013\u2014•●▪■◦*]|-)\s*", "", line).strip()
                current = ""
            if _is_noise_line(line, repeated, preserve_headings):
                continue
            if current and SENTENCE_END.search(current):
                cleaned_paragraphs.append(re.sub(r"\s+", " ", current).strip())
                current = line
            elif current:
                current = f"{current} {line}"
            else:
                current = line
        if current:
            cleaned_paragraphs.append(re.sub(r"\s+", " ", current).strip())
    return "\n\n".join(cleaned_paragraphs)


def clean_pdf_pages(pages: list[str]) -> str:
    """Clean extracted PDF pages while retaining form-feed page boundaries."""
    normalized = [page.replace("\r\n", "\n").replace("\r", "\n") for page in pages]
    counts: dict[str, int] = {}
    for page in normalized:
        page_lines = [re.sub(r"\s+", " ", line).strip().casefold() for line in page.splitlines() if line.strip()]
        edge_lines = set(page_lines[:3] + page_lines[-3:])
        for line in edge_lines:
            counts[line] = counts.get(line, 0) + 1
    repeated = {line for line, count in counts.items() if count > 1 and len(line) < 120}
    return "\f".join(_clean_page(page, repeated, preserve_headings=True) for page in normalized)


def source_passages(text: str, max_chars: int = 700) -> list[SourcePassage]:
    passages: list[SourcePassage] = []
    for page_number, raw_page in enumerate(text.split("\f"), start=1):
        page = _clean_page(raw_page, preserve_headings=True)
        section_heading: str | None = None
        for paragraph in re.finditer(r"\S(?:.*?\S)?(?=\n\n|$)", page, re.S):
            body = paragraph.group()
            body_start = paragraph.start()
            if _looks_like_heading(body):
                section_heading = body
                continue
            sentence_matches = list(re.finditer(r".+?(?:[.!?][\"')\]]?(?=\s|$)|$)", body))
            accepted: list[tuple[int, int]] = []
            for sentence in sentence_matches:
                value = sentence.group().strip()
                if (
                    not value
                    or not SENTENCE_END.search(value)
                    or len(WORD.findall(value)) < 4
                    or not FINITE_VERB.search(value)
                ):
                    continue
                relative_start = sentence.start() + len(sentence.group()) - len(sentence.group().lstrip())
                relative_end = relative_start + len(value)
                accepted.append((relative_start, relative_end))
            batch: list[tuple[int, int]] = []
            for start, end in accepted:
                if batch and (len(batch) >= 2 or end - batch[0][0] > max_chars):
                    first, last = batch[0][0], batch[-1][1]
                    passages.append(SourcePassage(
                        document_id="unassigned", page_number=page_number,
                        start_char=body_start + first, end_char=body_start + last,
                        text=body[first:last],
                        section_heading=section_heading,
                    ))
                    batch = []
                batch.append((start, end))
            if batch:
                first, last = batch[0][0], batch[-1][1]
                passages.append(SourcePassage(
                    document_id="unassigned", page_number=page_number,
                    start_char=body_start + first, end_char=body_start + last,
                    text=body[first:last],
                    section_heading=section_heading,
                ))
    return passages


def sentence_spans(text: str, max_chars: int = 700) -> list[str]:
    return [passage.text for passage in source_passages(text, max_chars)]


class VectorStore(ABC):
    @abstractmethod
    def add(self, owner_id: str, document_id: str, spans: list[SourcePassage] | list[str]) -> int: ...

    @abstractmethod
    def search(
        self,
        owner_id: str,
        query: str,
        top_k: int | None = 5,
        document_id: str | None = None,
    ) -> list[dict[str, object]]: ...

    @abstractmethod
    def passages_for(self, owner_id: str, document_id: str) -> list[SourcePassage]: ...


class NumpyVectorStore(VectorStore):
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._records: list[tuple[str, str, SourcePassage, np.ndarray]] = []
        self._documents: set[tuple[str, str]] = set()

    def add(self, owner_id: str, document_id: str, spans: list[SourcePassage] | list[str]) -> int:
        with self._lock:
            key = (owner_id, document_id)
            if key in self._documents:
                return 0
            passages: list[SourcePassage] = []
            cursor = 0
            for span in spans:
                if isinstance(span, SourcePassage):
                    passage = span.model_copy(update={"document_id": document_id})
                else:
                    passage = SourcePassage(
                        document_id=document_id, page_number=1, start_char=cursor,
                        end_char=cursor + len(span), text=span,
                    )
                    cursor += len(span) + 1
                passages.append(passage)
            rows = [(owner_id, document_id, passage, embed(passage.text)) for passage in passages]
            self._records.extend(rows)
            self._documents.add(key)
        return len(rows)

    def has_document(self, owner_id: str, document_id: str) -> bool:
        with self._lock:
            return (owner_id, document_id) in self._documents

    def search(
        self,
        owner_id: str,
        query: str,
        top_k: int | None = 5,
        document_id: str | None = None,
    ) -> list[dict[str, object]]:
        q = embed(query)
        with self._lock:
            rows = [
                (passage, float(vector @ q))
                for user, indexed_document_id, passage, vector in self._records
                if user == owner_id and (document_id is None or indexed_document_id == document_id)
            ]
        rows.sort(key=lambda row: row[1], reverse=True)
        if top_k is not None:
            rows = rows[:top_k]
        return [
            {**passage.model_dump(), "score": score}
            for passage, score in rows
        ]

    def passages_for(self, owner_id: str, document_id: str) -> list[SourcePassage]:
        with self._lock:
            return [
                passage
                for user, doc_id, passage, _vector in self._records
                if user == owner_id and doc_id == document_id
            ]


@dataclass(frozen=True)
class ExtractedFact:
    subject: str
    relation: str
    answer: str


RELATION_PATTERNS = (
    ("uses", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+(?:uses|employs|implements|relies on)\s+(?P<answer>[^.;!?]+)",
        re.I,
    )),
    ("operates_at", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+operates at\s+(?P<answer>[^.;!?]+)", re.I,
    )),
    ("means", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+means\s+(?P<answer>[^.;!?]+)", re.I,
    )),
    ("refers_to", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+refers to\s+(?P<answer>[^.;!?]+)", re.I,
    )),
    ("synonymous_with", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+is synonymous with\s+(?P<answer>[^.;!?]+)", re.I,
    )),
    ("determines", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+determines\s+(?P<answer>[^.;!?]+)", re.I,
    )),
    ("involves", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+(?:involves|includes|includes the following)\s+(?P<answer>[^.;!?]+)", re.I,
    )),
    ("consists_of", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+consists of\s+(?P<answer>[^.;!?]+)", re.I,
    )),
    ("measured_by", re.compile(
        r"^(?P<subject>[^,;.!?]{2,70}?)\s+is measured in terms of\s+(?P<answer>[^.;!?]+)", re.I,
    )),
    ("depends_on", re.compile(
        r"^Depends on\s+(?P<subject>[^-]{2,70}?)-\s*(?P<answer>[^.;!?]+)", re.I,
    )),
)
TRAILING_CLAUSE = re.compile(r"\s+(?:to|for|because|which|that|when|while|via|such as)\s+.+$", re.I)
DEFINITION_DISTRACTORS = (
    "communication at a distance",
    "the exchange of data between two devices",
    "a set of devices connected by communication links",
    "a set of rules that govern data communications",
    "a transmission medium carrying information",
    "the flow of data in one direction only",
)


def extract_facts(passage: str) -> list[ExtractedFact]:
    facts: list[ExtractedFact] = []
    previous_subject: str | None = None
    for sentence in re.split(r"(?<=[.!?])\s+", passage):
        sentence = sentence.strip()
        if not SENTENCE_END.search(sentence):
            continue
        for relation, pattern in RELATION_PATTERNS:
            match = pattern.match(sentence)
            if not match:
                continue
            subject = re.sub(r"\s+", " ", match.group("subject")).strip(" ,")
            subject = re.sub(r"^(?:the term|the word)\s+", "", subject, flags=re.I)
            if subject.casefold() in {"it", "this", "they", "these", "those"}:
                if previous_subject is None:
                    continue
                subject = previous_subject
            else:
                previous_subject = subject
            answer = re.sub(r"\s+", " ", match.group("answer")).strip(" ,.")
            answer = re.sub(r"\([^)]*\)", "", answer)
            answer = re.sub(
                r"\bin whatever form is agreed upon by the parties creating and using the data\b",
                "in an agreed form",
                answer,
                flags=re.I,
            )
            if relation in {
                "uses", "operates_at", "means", "refers_to", "is_defined_as",
                "are_defined_as", "involves", "consists_of",
            }:
                answer = TRAILING_CLAUSE.sub("", answer).strip(" ,.")
            answer = re.sub(r"\s+", " ", answer).strip(" ,.")
            if len(WORD.findall(subject)) > 8 or not (1 <= len(WORD.findall(answer)) <= 16):
                continue
            facts.append(ExtractedFact(subject=subject, relation=relation, answer=answer))
            break
    return facts


def _network_distractors(relation: str, passage: str) -> list[str]:
    lower = passage.casefold()
    if relation == "uses" and any(term in lower for term in (
        "network", "ethernet", "wi-fi", "wifi", "wireless", "protocol", "data communication",
        "aloha", "shared channel",
    )):
        return ["CSMA/CD", "CSMA/CA", "token passing", "polling", "ALOHA"]
    if relation == "operates_at" and any(term in lower for term in ("network", "layer", "protocol")):
        return ["the physical layer", "the data link layer", "the network layer", "the transport layer"]
    return []


def _display_subject(subject: str) -> str:
    if subject.casefold() == "data communications":
        return "data communications"
    if re.match(r"^(?:a|an|the)\s", subject, re.I):
        return subject[0].lower() + subject[1:]
    return subject


def _question_for_fact(fact: ExtractedFact) -> str:
    subject = _display_subject(fact.subject)
    if fact.relation == "uses":
        return f"Which access or operating method does {subject} use?"
    if fact.relation == "operates_at":
        return f"At which layer does {subject} operate?"
    if fact.relation == "means":
        return f"What does {subject} mean?"
    if fact.relation == "refers_to":
        return f"What does {subject} refer to?"
    if fact.relation == "synonymous_with":
        return f"What is {subject} synonymous with?"
    if fact.relation == "determines":
        return f"What does {subject} determine?"
    if fact.relation == "involves":
        return f"What does {subject} involve?"
    if fact.relation == "consists_of":
        return f"What does {subject} consist of?"
    if fact.relation == "can_be":
        return f"What can {subject} be?"
    if fact.relation == "depends_on":
        if len(_comma_separated_items(fact.answer)) > 1:
            return f"Which complete set of factors is listed by the passage as dependencies of {subject}?"
        return f"What does {subject} depend on?"
    return f"Which description does the passage give for {subject}?"


def _question_type(relation: str) -> str:
    if relation in {"means", "refers_to", "synonymous_with", "is_defined_as", "are_defined_as"}:
        return "definition"
    if relation in {"uses", "operates_at"}:
        return "application"
    if relation in {"determines", "involves", "consists_of", "measured_by", "depends_on"}:
        return "relationship"
    return "concept"


def _question_difficulty(relation: str) -> str:
    if relation in {"means", "refers_to", "synonymous_with", "is_defined_as", "are_defined_as"}:
        return "easy"
    if relation in {"determines", "consists_of", "measured_by", "depends_on"}:
        return "hard"
    return "medium"


def _comma_separated_items(value: str) -> list[str]:
    items = [item.strip() for item in value.split(",")]
    return items if len(items) > 1 and all(items) else []


def _depends_on_distractors(fact: ExtractedFact, facts: list[ExtractedFact]) -> list[str]:
    answer_items = _comma_separated_items(fact.answer)
    if not answer_items:
        distractors: list[str] = []
        seen: set[str] = set()
        for item in facts:
            candidate = item.answer.strip(" ,.")
            candidate_key = candidate.casefold()
            if (
                item.relation == fact.relation
                and candidate
                and candidate_key != fact.answer.casefold()
                and candidate_key not in seen
            ):
                distractors.append(candidate)
                seen.add(candidate_key)
        return distractors

    answer_item_keys = {item.casefold() for item in answer_items}
    list_distractors: list[str] = []
    replacement_terms: list[str] = []
    seen_lists: set[str] = set()
    seen_terms: set[str] = set()
    for item in facts:
        if item.answer.casefold() == fact.answer.casefold():
            continue
        alternative_items = _comma_separated_items(item.answer)
        if alternative_items:
            candidate = item.answer.strip(" ,.")
            candidate_key = candidate.casefold()
            if (
                answer_item_keys.isdisjoint(value.casefold() for value in alternative_items)
                and candidate_key not in seen_lists
            ):
                list_distractors.append(candidate)
                seen_lists.add(candidate_key)
            continue
        candidate = item.answer.strip(" ,.")
        candidate_key = candidate.casefold()
        if (
            candidate
            and candidate_key not in answer_item_keys
            and candidate_key not in seen_terms
            and not any(
                candidate_key in answer_item.casefold()
                or answer_item.casefold() in candidate_key
                for answer_item in answer_items
            )
        ):
            replacement_terms.append(candidate)
            seen_terms.add(candidate_key)

    distractors = list_distractors[:3]
    if len(distractors) == 3:
        return distractors
    for index, alternative in enumerate(replacement_terms):
        wrong_items = answer_items.copy()
        wrong_items[-1 - index % len(wrong_items)] = alternative
        candidate = ", ".join(wrong_items)
        if candidate.casefold() != fact.answer.casefold() and candidate.casefold() not in {
            value.casefold() for value in distractors
        }:
            distractors.append(candidate)
        if len(distractors) == 3:
            break
    return distractors


def _distractors_for_fact(fact: ExtractedFact, facts: list[ExtractedFact], passage: str) -> list[str]:
    if fact.relation == "depends_on":
        return _depends_on_distractors(fact, facts)

    candidates = [
        item.answer for item in facts
        if item.relation == fact.relation and item.answer.casefold() != fact.answer.casefold()
    ]
    candidates.extend(_network_distractors(fact.relation, passage))
    if fact.relation in {"means", "refers_to", "synonymous_with", "is_defined_as", "are_defined_as"} and any(
        term in passage.casefold() for term in ("network", "protocol", "data", "communication")
    ):
        candidates.extend(DEFINITION_DISTRACTORS)
    if fact.relation in {"determines", "involves", "consists_of", "measured_by"} and any(
        term in passage.casefold() for term in ("protocol", "data communication", "network")
    ):
        candidates.extend((
            "delay and throughput",
            "availability and recovery time",
            "syntax, semantics, and timing",
            "requests and replies",
        ))
    unique: list[str] = []
    for candidate in candidates:
        candidate = candidate.strip(" ,.")
        if candidate and candidate.casefold() != fact.answer.casefold() and candidate.casefold() not in {value.casefold() for value in unique}:
            unique.append(candidate)
    return unique


class LLMProvider(ABC):
    @abstractmethod
    def generate(self, request: GenerationInput) -> dict[str, object]: ...

    @abstractmethod
    def verify(self, request: VerificationInput) -> VerificationOutput: ...


class LocalProvider(LLMProvider):
    def generate(self, request: GenerationInput) -> dict[str, object]:
        generated: list[dict[str, object]] = []
        distractor_passages = request.distractor_context or request.context
        distractor_facts = [
            fact for source_passage in distractor_passages for fact in extract_facts(source_passage.text)
        ]
        for passage in request.context:
            facts = extract_facts(passage.text)
            rejected_question = re.search(
                r"Rejected question:\s*(.*?)(?:\.\s*Reason:|$)",
                request.repair_feedback or "",
                re.I | re.S,
            )
            rejected_text = rejected_question.group(1).strip().casefold() if rejected_question else ""
            for fact in facts:
                question_difficulty = _question_difficulty(fact.relation)
                if request.difficulty not in {"mixed", question_difficulty}:
                    continue
                distractors = _distractors_for_fact(fact, distractor_facts, passage.text)
                if len(distractors) < 3:
                    continue
                seed = hashlib.sha256(f"{passage.text}:{fact.subject}".encode()).digest()
                distractors.sort(key=lambda option: hashlib.sha256(seed + option.casefold().encode()).digest())
                options = [fact.answer, *distractors[:3]]
                options.sort(key=lambda option: hashlib.sha256(seed + option.casefold().encode()).digest())
                question_text = _question_for_fact(fact)
                if question_text.casefold() == rejected_text:
                    continue
                source = SourceEvidence(
                    document_id=passage.document_id,
                    page_number=passage.page_number,
                    start_char=passage.start_char,
                    end_char=passage.end_char,
                    text=passage.text,
                )
                relation_phrase = {
                    "uses": "uses",
                    "operates_at": "operates at",
                    "means": "means",
                    "refers_to": "refers to",
                    "synonymous_with": "is synonymous with",
                    "determines": "determines",
                    "involves": "involves",
                    "consists_of": "consists of",
                    "measured_by": "is measured in terms of",
                    "can_be": "can be",
                    "depends_on": "depends on",
                }[fact.relation]
                generated.append(MultipleChoiceQuestion(
                    question=question_text,
                    options=options,
                    answer=fact.answer,
                    explanation=(
                        f"The passage states that {_display_subject(fact.subject)} {relation_phrase} {fact.answer}."
                    ),
                    difficulty=question_difficulty,
                    question_type=_question_type(fact.relation),
                    evidence=source,
                ).model_dump())
                if len(generated) >= request.item_count:
                    break
            if len(generated) >= request.item_count:
                break
        return {
            "questions": generated,
            "provider": "local",
        }

    def verify(self, request: VerificationInput) -> VerificationOutput:
        source = request.source
        if source is None and not request.options:
            answer_terms = set(WORD.findall(request.answer.lower()))
            evidence_terms = set(WORD.findall(" ".join(request.evidence).lower()))
            overlap = len(answer_terms & evidence_terms) / max(1, len(answer_terms))
            confidence = round(min(0.99, overlap), 3)
            return VerificationOutput(
                verified=confidence >= 0.35,
                confidence=confidence,
                explanation="Legacy answer check compared terms with retrieved passages; this is not NLI verification.",
            )
        if source is None or len(request.options) != 4:
            return VerificationOutput(verified=False, confidence=0.0, explanation="MCQ verification requires a source passage and exactly four options.")
        if source.text not in request.evidence:
            return VerificationOutput(verified=False, confidence=0.0, explanation="The cited source passage is missing from verification input.")
        document_facts = [
            fact for passage_text in request.evidence for fact in extract_facts(passage_text)
        ]
        facts = extract_facts(source.text)
        target = next(
            (fact for fact in facts
             if fact.answer.casefold() == request.answer.casefold()
             and fact.subject.casefold() in request.question.casefold()),
            None,
        )
        if target is None:
            return VerificationOutput(verified=False, confidence=0.0, explanation="The proposed answer is not entailed by an extracted fact in the cited passage.")
        supported_options = {
            fact.answer.casefold() for fact in document_facts
            if fact.subject.casefold() == target.subject.casefold()
            and fact.relation == target.relation
            and any(fact.answer.casefold() == option.casefold() for option in request.options)
        }
        if len(supported_options) != 1 or request.answer.casefold() not in supported_options:
            return VerificationOutput(verified=False, confidence=0.0, explanation="The cited passage supports multiple options or not exactly one answer.")
        return VerificationOutput(
            verified=True,
            confidence=0.9,
            explanation="Local rule-based entailment check matched one extracted subject-relation-answer fact; this is not a pretrained NLI model.",
        )


class ProviderWithCache(LLMProvider):
    """Provider facade with bounded timeout, retry/backoff/jitter and an in-memory response cache."""
    def __init__(self, provider: LLMProvider) -> None:
        self.provider = provider
        self.cache: dict[str, object] = {}
        self.lock = threading.Lock()

    def _call(self, key: str, callback):
        with self.lock:
            if key in self.cache:
                return self.cache[key]
        last_error = None
        for attempt in range(3):
            started = time.monotonic()
            try:
                value = callback()
                if time.monotonic() - started > LLM_TIMEOUT_SECONDS:
                    raise TimeoutError("LLM provider exceeded configured timeout")
                with self.lock:
                    self.cache[key] = value
                return value
            except Exception as exc:
                last_error = exc
                if attempt < 2:
                    time.sleep(min(0.5 * (2**attempt) + (hash(key + str(attempt)) % 100) / 1000, 2))
        raise RuntimeError(f"LLM provider failed after retries: {last_error}") from last_error

    def generate(self, request: GenerationInput) -> dict[str, object]:
        key = hashlib.sha256(request.model_dump_json().encode()).hexdigest()
        return self._call(key, lambda: self.provider.generate(request))

    def verify(self, request: VerificationInput) -> VerificationOutput:
        key = hashlib.sha256(request.model_dump_json().encode()).hexdigest()
        return self._call(key, lambda: self.provider.verify(request))


VECTOR_STORE = NumpyVectorStore()
if LLM_PROVIDER not in {"mock", "local"}:
    logging.getLogger("quizora").warning("unsupported_llm_provider_falling_back_to_local", extra={"configured_provider": LLM_PROVIDER})
_selected_provider: LLMProvider = LocalProvider()
PROVIDER = ProviderWithCache(_selected_provider)
