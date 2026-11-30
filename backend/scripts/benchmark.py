"""Reproducible local microbenchmark; reports measurements from this machine only."""
import json
import platform
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.inference import NumpyVectorStore, embed


def main(iterations: int = 1000, records: int = 1000) -> None:
    sample = "Quizora turns study notes into concise questions and evidence-based answers."
    for _ in range(50):
        embed(sample)
    embedding_ms = []
    for _ in range(iterations):
        started = time.perf_counter()
        embed(sample)
        embedding_ms.append((time.perf_counter() - started) * 1000)
    store = NumpyVectorStore()
    store.add("benchmark", "doc", [f"{sample} concept {i}" for i in range(records)])
    for _ in range(50):
        store.search("benchmark", "study notes questions", top_k=5)
    retrieval_ms = []
    for _ in range(iterations):
        started = time.perf_counter()
        store.search("benchmark", "study notes questions", top_k=5)
        retrieval_ms.append((time.perf_counter() - started) * 1000)
    print(json.dumps({
        "machine": platform.platform(),
        "python": platform.python_version(),
        "numpy": __import__("numpy").__version__,
        "iterations": iterations,
        "records": records,
        "embedding_ms_p50": round(statistics.median(embedding_ms), 4),
        "embedding_ms_p95": round(sorted(embedding_ms)[int(0.95 * (iterations - 1))], 4),
        "retrieval_ms_p50": round(statistics.median(retrieval_ms), 4),
        "retrieval_ms_p95": round(sorted(retrieval_ms)[int(0.95 * (iterations - 1))], 4),
    }, indent=2))


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 1000,
         int(sys.argv[2]) if len(sys.argv) > 2 else 1000)
