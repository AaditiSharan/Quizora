import time

from sqlalchemy import select

from .database import SessionLocal, initialize_database
from .models import Job
from .services import run_job


def main() -> None:
    initialize_database()
    while True:
        with SessionLocal() as db:
            ids = db.scalars(
                select(Job.id).where(Job.status == "queued").order_by(Job.created_at).limit(10)
            ).all()
        if not ids:
            time.sleep(1)
            continue
        for job_id in ids:
            run_job(job_id)


if __name__ == "__main__":
    main()
