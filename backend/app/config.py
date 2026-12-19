from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PORTFOLIO_", extra="ignore")

    app_name: str = "配置研究室"
    data_dir: Path = Path(__file__).resolve().parents[1] / "data"
    frontend_dist: Path = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    auto_refresh_assets: bool = True
    max_job_workers: int = Field(default=2, ge=1, le=32)
    max_pending_jobs: int = Field(default=20, ge=1, le=1000)
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    api_key: str | None = None

    @property
    def database_path(self) -> Path:
        return self.data_dir / "portfolio.db"

    @property
    def prices_dir(self) -> Path:
        return self.data_dir / "prices"

    @property
    def results_dir(self) -> Path:
        return self.data_dir / "results"

    def ensure_directories(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.prices_dir.mkdir(parents=True, exist_ok=True)
        self.results_dir.mkdir(parents=True, exist_ok=True)

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


settings = Settings()
