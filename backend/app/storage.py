import hashlib
import uuid
from abc import ABC, abstractmethod

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .database import SessionLocal
from .models import Document


class DocumentStore(ABC):
    @abstractmethod
    def persist(self, owner_id: str, content: str, name: str | None = None) -> tuple[str, bool]:
        """Return (document_id, deduplicated)."""
        ...


class SQLAlchemyDocumentStore(DocumentStore):
    def persist(self, owner_id: str, content: str, name: str | None = None) -> tuple[str, bool]:
        digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
        with SessionLocal() as db:
            existing = db.scalar(select(Document).where(Document.owner_id == owner_id, Document.sha256 == digest))
            if existing:
                return existing.id, True
            document_id = str(uuid.uuid4())
            db.add(Document(id=document_id, owner_id=owner_id, sha256=digest, name=name, text=content))
            try:
                db.commit()
                return document_id, False
            except IntegrityError:
                # Another request may have won the unique (owner, digest) insert race.
                db.rollback()
                existing = db.scalar(select(Document).where(Document.owner_id == owner_id, Document.sha256 == digest))
                if existing:
                    return existing.id, True
                raise


DOCUMENT_STORE: DocumentStore = SQLAlchemyDocumentStore()
