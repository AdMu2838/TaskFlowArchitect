import socket
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    analytics_port: int = Field(default=8000, alias="ANALYTICS_PORT")
    redis_url: str = Field(..., alias="REDIS_URL")
    redis_stream_key: str = Field(default="taskflow:events", alias="REDIS_STREAM_KEY")
    redis_consumer_group: str = Field(default="analytics_workers", alias="REDIS_CONSUMER_GROUP")
    claim_idle_ms: int = Field(default=60_000, ge=1000, alias="REDIS_CLAIM_IDLE_MS")
    redis_consumer_name: str = Field(
        default_factory=lambda: f"worker-{socket.gethostname()}",
        alias="REDIS_CONSUMER_NAME",
    )
    analytics_db_path: str = Field(default="./analytics.sqlite3", alias="ANALYTICS_DB_PATH")
    jwt_secret: str = Field(..., min_length=32, alias="JWT_SECRET")
    reports_s3_bucket: str | None = Field(default=None, alias="REPORTS_S3_BUCKET")
    cors_origin: str = Field(default="*", alias="CORS_ORIGIN")
