from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo
from pydantic_settings import BaseSettings, SettingsConfigDict


ROOT_DIR = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT_DIR / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE) if ENV_FILE.exists() else None,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # UltraMsg
    ULTRAMSG_INSTANCE_ID: str = ""
    ULTRAMSG_TOKEN: str = ""
    ULTRAMSG_BASE_URL: str = "https://api.ultramsg.com"
    ULTRAMSG_WEBHOOK_SECRET: str = ""

    # OpenAI
    OPENAI_API_KEY: str = ""
    OPENAI_TEXT_MODEL: str = "gpt-4o-mini"
    OPENAI_VISION_MODEL: str = "gpt-4o-mini"
    OPENAI_STT_MODEL: str = "gpt-4o-mini-transcribe"

    # App & DB
    DATABASE_URL: str = f"sqlite:///{(ROOT_DIR / 'backend' / 'aljannat_credit.db').as_posix()}"
    APP_TIMEZONE: str = "Asia/Karachi"
    CORS_ORIGINS: str = "http://localhost:5173,http://127.0.0.1:5173"

    @property
    def tz(self) -> ZoneInfo:
        return ZoneInfo(self.APP_TIMEZONE)

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]

    @property
    def ultramsg_configured(self) -> bool:
        return bool(self.ULTRAMSG_INSTANCE_ID.strip() and self.ULTRAMSG_TOKEN.strip())

    @property
    def openai_configured(self) -> bool:
        return bool(self.OPENAI_API_KEY.strip())


@lru_cache
def get_settings() -> Settings:
    return Settings()
