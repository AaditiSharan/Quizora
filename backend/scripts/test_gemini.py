"""Send one real Gemini API request using the backend environment."""

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.gemini_provider import GeminiProvider
from app.settings import GEMINI_API_KEY, GEMINI_MODEL


def main() -> int:
    if not GEMINI_API_KEY or GEMINI_API_KEY.strip().lower() in {"", "replace-with-your-gemini-api-key", "your-gemini-api-key"}:
        print("RESULT: Missing GEMINI_API_KEY in backend/.env or the project root .env")
        print("CLASSIFICATION: missing key")
        return 1

    print(f"RESULT: Testing model {GEMINI_MODEL}")
    try:
        provider = GeminiProvider(GEMINI_API_KEY, GEMINI_MODEL, timeout_seconds=20)
        response = provider.call_llm(
            "Reply with exactly: Quizora Gemini test successful",
            {"type": "string"},
        )
        print(f"Gemini response: {(response.text or '').strip()}")
        print("CLASSIFICATION: success")
        return 0
    except Exception as exc:
        message = str(exc)
        lowered = message.lower()
        if "429" in lowered or "rate limit" in lowered or "resource exhausted" in lowered:
            classification = "rate limit (429)"
        elif "404" in lowered or "model not found" in lowered:
            classification = "wrong model name (404)"
        elif "401" in lowered or "403" in lowered or "unauthenticated" in lowered:
            classification = "invalid key or authentication failure (401/403)"
        else:
            classification = "other API or network error"
        print(f"CLASSIFICATION: {classification}")
        print(f"ERROR: {message}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
