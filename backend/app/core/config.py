"""Application settings, read from the environment (never hardcoded secrets)."""

from functools import lru_cache
from typing import Annotated, Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    brand_name: str = "Afterglow"
    environment: Literal["development", "test", "staging", "production"] = "development"
    log_level: str = "INFO"

    database_url: str = "postgresql+asyncpg://afterglow:afterglow@localhost:5432/afterglow"
    database_pool_size: int = 10
    database_max_overflow: int = 10
    redis_url: str = "redis://localhost:6379/0"
    celery_broker_url: str | None = None

    # Comma-separated in the environment: CORS_ORIGINS=https://a.example,https://b.example
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:3000"]
    )
    sentry_dsn: str | None = None

    # Seconds a dependency check may take before readiness reports it as down.
    health_check_timeout: float = 2.0
    # A worker heartbeat older than this is reported as stale.
    worker_heartbeat_max_age: int = 90

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @property
    def broker_url(self) -> str:
        return self.celery_broker_url or self.redis_url

    @property
    def is_production(self) -> bool:
        return self.environment == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()
