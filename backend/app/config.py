from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PORTFOLIO_", extra="ignore")

    app_name: str = "配置研究室"
    data_dir: Path = Path(__file__).resolve().parents[1] / "data"
    frontend_dist: Path = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    auto_refresh_assets: bool = True
    max_job_workers: int = 2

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


settings = Settings()

