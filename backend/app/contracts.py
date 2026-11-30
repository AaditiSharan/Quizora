from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


JobKind = Literal["ingestion", "generation", "verification", "benchmark"]
JobStatus = Literal["queued", "running", "succeeded", "failed"]


class JobCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str | None = Field(default=None, max_length=200_000)
    document_name: str | None = Field(default=None, max_length=255)
    quiz_id: str | None = None
    question: str | None = Field(default=None, max_length=4_000)
    answer: str | None = Field(default=None, max_length=20_000)
    item_count: int = Field(default=20, ge=1, le=1000)


class IngestionJobCreate(BaseModel):
    text: str = Field(min_length=1, max_length=200_000)
    document_name: str | None = Field(default=None, max_length=255)


class GenerationJobCreate(BaseModel):
    prompt: str = Field(min_length=1, max_length=4_000)
    item_count: int = Field(default=5, ge=1, le=100)
    # Optional (from version 1) but still rejects empty strings (from version 2).
    document_id: str | None = Field(default=None, min_length=1, max_length=36)
    difficulty: Literal["easy", "medium", "hard", "mixed"] = "mixed"


class VerificationJobCreate(BaseModel):
    document_id: str = Field(min_length=1, max_length=36)
    question: str = Field(min_length=1, max_length=4_000)
    answer: str = Field(min_length=1, max_length=20_000)


class BenchmarkJobCreate(BaseModel):
    item_count: int = Field(default=20, ge=1, le=1000)


class DocumentResponse(BaseModel):
    id: str
    name: str
    created_at: datetime
    character_count: int


class IngestionInput(BaseModel):
    owner_id: str
    text: str
    document_name: str | None = None


class VectorRecord(BaseModel):
    owner_id: str
    document_id: str
    span_id: str
    text: str
    vector: list[float]


class RetrievalQuery(BaseModel):
    owner_id: str
    query: str
    top_k: int = Field(default=5, ge=1, le=50)


class StorageDocument(BaseModel):
    id: str
    owner_id: str
    sha256: str
    name: str | None = None
    text: str


class SourceEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    document_id: str = Field(min_length=1, max_length=128)
    page_number: int = Field(ge=1)
    start_char: int = Field(ge=0)
    end_char: int = Field(gt=0)
    text: str = Field(min_length=1)

    @model_validator(mode="after")
    def validate_span(self):
        if self.end_char <= self.start_char:
            raise ValueError("end_char must be greater than start_char")
        if len(self.text) != self.end_char - self.start_char:
            raise ValueError("evidence text length must match its character span")
        return self


class SourcePassage(SourceEvidence):
    section_heading: str | None = None


class MultipleChoiceQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=12, max_length=500)
    options: list[Annotated[str, Field(min_length=1, max_length=300)]] = Field(min_length=4, max_length=4)
    answer: str = Field(min_length=1, max_length=300)
    explanation: str = Field(min_length=12, max_length=1000)
    difficulty: Literal["easy", "medium", "hard"]
    question_type: Literal["definition", "concept", "comparison", "application", "relationship"] = "concept"
    evidence: SourceEvidence

    @field_validator("options")
    @classmethod
    def validate_options(cls, options: list[str]) -> list[str]:
        normalized = [option.strip().casefold() for option in options]
        if any(not option for option in normalized) or len(set(normalized)) != 4:
            raise ValueError("options must contain exactly four distinct non-empty values")
        return [option.strip() for option in options]

    @model_validator(mode="after")
    def validate_answer_and_evidence(self):
        if sum(option.casefold() == self.answer.strip().casefold() for option in self.options) != 1:
            raise ValueError("answer must match exactly one option")
        return self


class VerificationInput(BaseModel):
    question: str
    answer: str
    evidence: list[str] = Field(default_factory=list)
    options: list[str] = Field(default_factory=list)
    source: SourceEvidence | None = None


class VerificationOutput(BaseModel):
    verified: bool
    confidence: float
    explanation: str


MCQ_SYSTEM_PROMPT = (
    "Create concept-based multiple-choice questions from exactly one supplied source passage. "
    "Never copy a paragraph as a question or answer. Ignore headings, page numbers, footers, "
    "fragments and incomplete sentences. Return strict JSON with question, exactly four distinct "
    "plausible options, one answer matching exactly one option, an explanation, difficulty "
    "(easy/medium/hard), and evidence containing page_number, start_char, end_char and exact text. "
    "Keep every question anchored to one coherent passage; do not combine concepts. If the passage "
    "does not support a clear single-answer question, reject it rather than inventing facts. "
    "Check every distractor is false for the question and repair ambiguous questions."
)


class GenerationInput(BaseModel):
    prompt: str
    context: list[SourcePassage] = Field(default_factory=list)
    distractor_context: list[SourcePassage] = Field(default_factory=list)
    item_count: int = Field(default=5, ge=1, le=100)
    difficulty: Literal["easy", "medium", "hard", "mixed"] = "mixed"
    repair_feedback: str | None = Field(default=None, max_length=4_000)
    system_prompt: str = Field(default=MCQ_SYSTEM_PROMPT, min_length=1, max_length=4000)


class JobResponse(BaseModel):
    id: str
    kind: JobKind
    status: JobStatus
    progress: int
    result: dict[str, Any] | None = None
    error: str | None = None
    owner_id: str
    created_at: datetime
    updated_at: datetime


class JobPage(BaseModel):
    items: list[JobResponse]
    total: int
    limit: int
    offset: int


class DocumentSummary(BaseModel):
    id: str
    name: str | None = None
    preview: str
    created_at: datetime


class DocumentPage(BaseModel):
    items: list[DocumentSummary]


class SummaryRequest(BaseModel):
    document_id: str = Field(min_length=1, max_length=36)


class ChatRequest(BaseModel):
    document_id: str = Field(min_length=1, max_length=36)
    question: str = Field(min_length=1, max_length=4000)