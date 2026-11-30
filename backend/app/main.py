import json
import logging
import sys
import threading
import time
import uuid
from contextlib import asynccontextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Literal

from fastapi import BackgroundTasks, Depends, FastAPI, File, Header, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from .contracts import (
    BenchmarkJobCreate, GenerationJobCreate, IngestionJobCreate, JobPage,
    JobResponse, VerificationJobCreate, DocumentPage, DocumentSummary,
    SummaryRequest, ChatRequest,
)
from .database import SessionLocal, initialize_database
from .models import Document, Job
from .services import create_job, run_job
from .settings import ADMIN_API_KEY, CORS_ORIGINS, MAX_CONCURRENT_JOBS
from .inference import clean_pdf_pages, GEMINI_PROVIDER
from pypdf import PdfReader
from io import BytesIO


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize_database()
    yield


request_id_var: ContextVar[str] = ContextVar("request_id", default="-")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": record.getMessage(),
            "request_id": getattr(record, "request_id", request_id_var.get()),
        }
        for key in ("job_id", "owner_id", "method", "path", "status_code", "duration_ms"):
            if hasattr(record, key):
                payload[key] = getattr(record, key)
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload)


handler = logging.StreamHandler(sys.stdout)
handler.setFormatter(JsonFormatter())
logging.basicConfig(level=logging.INFO, handlers=[handler], force=True)
logger = logging.getLogger("quizora")
active_jobs = 0
active_lock = threading.Lock()
job_slots = threading.BoundedSemaphore(max(1, MAX_CONCURRENT_JOBS))
app = FastAPI(title="Quizora API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1):\d+$",
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-User-ID", "X-Admin-Key", "X-Request-ID"],
    expose_headers=["X-Request-ID"],
    allow_credentials=False,
)


@app.middleware("http")
async def request_logging(request: Request, call_next):
    request_id = request.headers.get("X-Request-ID", str(uuid.uuid4()))
    token = request_id_var.set(request_id)
    started = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        logger.exception("request_failed", extra={"request_id": request_id})
        raise
    finally:
        request_id_var.reset(token)
    response.headers["X-Request-ID"] = request_id
    logger.info("request_complete", extra={
        "request_id": request_id, "method": request.method, "path": request.url.path,
        "status_code": response.status_code, "duration_ms": round((time.perf_counter() - started) * 1000, 2),
    })
    return response


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def owner_id(x_user_id: str = Header(default="local-user", alias="X-User-ID")) -> str:
    if not x_user_id.strip() or len(x_user_id) > 128:
        raise HTTPException(400, "X-User-ID must be between 1 and 128 characters")
    return x_user_id.strip()


def to_response(job: Job) -> JobResponse:
    return JobResponse(
        id=job.id, kind=job.kind, status=job.status, progress=job.progress,
        result=json.loads(job.result) if job.result else None,
        error=job.error, owner_id=job.owner_id,
        created_at=job.created_at, updated_at=job.updated_at,
    )


def schedule_job(background_tasks: BackgroundTasks, kind: Literal["ingestion", "generation", "verification", "benchmark"],
                 owner: str, payload: dict):
    job = create_job(kind, owner, payload)
    background_tasks.add_task(run_job_with_limit, job.id)
    return to_response(job)


def run_job_with_limit(job_id: str):
    global active_jobs
    # Jobs remain visible as queued while waiting for available CPU capacity.
    with job_slots:
        with active_lock:
            active_jobs += 1
        try:
            run_job(job_id)
        finally:
            with active_lock:
                active_jobs -= 1


@app.post("/jobs/ingestion", response_model=JobResponse, status_code=202)
def create_ingestion(body: IngestionJobCreate, background_tasks: BackgroundTasks, owner: str = Depends(owner_id)):
    if not body.text.strip():
        raise HTTPException(422, "text must contain non-whitespace characters")
    return schedule_job(background_tasks, "ingestion", owner, {
        "text": body.text, "document_name": body.document_name,
    })


@app.post("/jobs/ingestion/upload", response_model=JobResponse, status_code=202)
async def upload_ingestion(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    owner: str = Depends(owner_id),
):
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(422, "only PDF uploads are supported")
    content = await file.read()
    if not content:
        raise HTTPException(422, "PDF file is empty")
    if len(content) > 25 * 1024 * 1024:
        raise HTTPException(413, "PDF exceeds the 25 MB upload limit")
    try:
        reader = PdfReader(BytesIO(content))
        text = clean_pdf_pages([page.extract_text() or "" for page in reader.pages])
    except Exception:
        text = ""
    if not text.strip():
        if GEMINI_PROVIDER is None:
            raise HTTPException(422, "PDF contains no extractable text and Gemini is not configured")
        try:
            text = GEMINI_PROVIDER.extract_media_text(content, "application/pdf")
        except RuntimeError as exc:
            raise HTTPException(502, str(exc)) from exc
    if not text.strip():
        raise HTTPException(422, "PDF contains no extractable text")
    return schedule_job(background_tasks, "ingestion", owner, {
        "text": text,
        "document_name": file.filename.replace("\\", "/").rsplit("/", 1)[-1],
    })


@app.post("/jobs/generation", response_model=JobResponse, status_code=202)
def create_generation(body: GenerationJobCreate, background_tasks: BackgroundTasks, owner: str = Depends(owner_id),
                      db: Session = Depends(get_db)):
    if not body.prompt.strip():
        raise HTTPException(422, "prompt must contain non-whitespace characters")
    document = db.scalar(select(Document).where(
        Document.id == body.document_id,
        Document.owner_id == owner,
    ))
    if not document or not (document.name or "").lower().endswith(".pdf"):
        raise HTTPException(404, "selected PDF not found")
    return schedule_job(background_tasks, "generation", owner, {
        "document_id": document.id,
        "document_name": document.name,
        "prompt": body.prompt, "item_count": body.item_count,
        "token_cost": max(1, len(body.prompt) // 4),
    })


@app.post("/jobs/verification", response_model=JobResponse, status_code=202)
def create_verification(body: VerificationJobCreate, background_tasks: BackgroundTasks, owner: str = Depends(owner_id),
                        db: Session = Depends(get_db)):
    document = db.scalar(select(Document).where(
        Document.id == body.document_id,
        Document.owner_id == owner,
    ))
    if not document or not (document.name or "").lower().endswith(".pdf"):
        raise HTTPException(404, "selected PDF not found")
    return schedule_job(background_tasks, "verification", owner, {
        "document_id": document.id,
        "question": body.question, "answer": body.answer,
    })


@app.post("/jobs/benchmark", response_model=JobResponse, status_code=202)
def create_benchmark(body: BenchmarkJobCreate, background_tasks: BackgroundTasks, owner: str = Depends(owner_id)):
    return schedule_job(background_tasks, "benchmark", owner, {
        "item_count": body.item_count,
    })


@app.get("/jobs/{job_id}", response_model=JobResponse)
def get_job(job_id: str, owner: str = Depends(owner_id), db: Session = Depends(get_db)):
    job = db.scalar(select(Job).where(Job.id == job_id, Job.owner_id == owner))
    if not job:
        raise HTTPException(404, "job not found")
    return to_response(job)


@app.get("/jobs", response_model=JobPage)
def list_jobs(limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0),
              owner: str = Depends(owner_id), db: Session = Depends(get_db)):
    total = db.scalar(select(func.count()).select_from(Job).where(Job.owner_id == owner)) or 0
    jobs = db.scalars(select(Job).where(Job.owner_id == owner).order_by(Job.created_at.desc()).limit(limit).offset(offset)).all()
    return JobPage(items=[to_response(job) for job in jobs], total=total, limit=limit, offset=offset)


@app.get("/documents", response_model=list[DocumentSummary])
def list_documents(owner: str = Depends(owner_id), db: Session = Depends(get_db)):
    documents = db.scalars(
        select(Document).where(Document.owner_id == owner).order_by(Document.created_at.desc())
    ).all()
    items = []
    for document in documents:
        preview = " ".join(document.text.replace("\f", " ").split())
        items.append(DocumentSummary(
            id=document.id,
            name=document.name,
            preview=preview[:180],
            created_at=document.created_at,
        ))
    return items


@app.get("/healthz")
def health():
    return {"status": "ok"}


@app.get("/readyz")
def ready(db: Session = Depends(get_db)):
    try:
        db.execute(text("SELECT 1"))
        return {"status": "ready", "database": "ok"}
    except Exception as exc:
        raise HTTPException(503, "database unavailable") from exc


@app.get("/metrics", response_class=PlainTextResponse)
def metrics(x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"), db: Session = Depends(get_db)):
    if x_admin_key != ADMIN_API_KEY:
        raise HTTPException(403, "admin access required")
    total = db.scalar(select(func.count()).select_from(Job)) or 0
    queued = db.scalar(select(func.count()).select_from(Job).where(Job.status == "queued")) or 0
    failed = db.scalar(select(func.count()).select_from(Job).where(Job.status == "failed")) or 0
    with active_lock:
        active = active_jobs
    return PlainTextResponse(
        "# HELP quizora_jobs_total Total jobs recorded\n"
        "# TYPE quizora_jobs_total counter\n"
        f"quizora_jobs_total {total}\n"
        "# HELP quizora_jobs_queued Jobs waiting or queued\n"
        "# TYPE quizora_jobs_queued gauge\n"
        f"quizora_jobs_queued {queued}\n"
        "# HELP quizora_jobs_failed Failed jobs\n"
        "# TYPE quizora_jobs_failed counter\n"
        f"quizora_jobs_failed {failed}\n"
        "# HELP quizora_jobs_active Currently executing jobs\n"
        "# TYPE quizora_jobs_active gauge\n"
        f"quizora_jobs_active {active}\n"
    )


@app.post("/documents/{document_id}/summarize")
def summarize_document(document_id: str, owner: str = Depends(owner_id), db: Session = Depends(get_db)):
    document = db.scalar(select(Document).where(Document.id == document_id, Document.owner_id == owner))
    if not document:
        raise HTTPException(404, "document not found")
    if GEMINI_PROVIDER is None:
        raise HTTPException(503, "Gemini is not configured")
    try:
        return GEMINI_PROVIDER.summarize(document.text)
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/documents/{document_id}/chat")
def chat_with_document(document_id: str, body: ChatRequest, owner: str = Depends(owner_id), db: Session = Depends(get_db)):
    if body.document_id != document_id:
        raise HTTPException(422, "document_id in the path and body must match")
    document = db.scalar(select(Document).where(Document.id == document_id, Document.owner_id == owner))
    if not document:
        raise HTTPException(404, "document not found")
    if GEMINI_PROVIDER is None:
        raise HTTPException(503, "Gemini is not configured")
    try:
        return GEMINI_PROVIDER.answer_doubt(body.question, document.text)
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/documents/image", status_code=202)
async def upload_handwritten_image(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    owner: str = Depends(owner_id),
):
    if not file.filename:
        raise HTTPException(422, "image filename is required")
    content = await file.read()
    if not content:
        raise HTTPException(422, "image file is empty")
    if len(content) > 25 * 1024 * 1024:
        raise HTTPException(413, "image exceeds the 25 MB upload limit")
    mime_type = file.content_type or "application/octet-stream"
    if mime_type not in {"image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"}:
        raise HTTPException(422, "only PNG, JPEG, WEBP, HEIC, or HEIF images are supported")
    if GEMINI_PROVIDER is None:
        raise HTTPException(503, "Gemini is not configured")
    try:
        text = GEMINI_PROVIDER.extract_media_text(content, mime_type)
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc
    if not text.strip():
        raise HTTPException(422, "no readable text was found in the image")
    return schedule_job(background_tasks, "ingestion", owner, {
        "text": text,
        "document_name": file.filename.replace("\\", "/").rsplit("/", 1)[-1],
    })
