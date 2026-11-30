import os


DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./quizora.db")
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "mock").lower()
LLM_TIMEOUT_SECONDS = float(os.getenv("LLM_TIMEOUT_SECONDS", "8"))
TOKEN_BUDGET_PER_USER = int(os.getenv("TOKEN_BUDGET_PER_USER", "10000"))
MAX_CONCURRENT_JOBS = int(os.getenv("MAX_CONCURRENT_JOBS", "2"))
ADMIN_API_KEY = os.getenv("ADMIN_API_KEY", "local-admin-change-me")
CORS_ORIGINS = [origin.strip() for origin in os.getenv(
    "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173,http://localhost:80"
).split(",") if origin.strip()]
