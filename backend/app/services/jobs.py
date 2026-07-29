from __future__ import annotations

import json
import logging
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

from ..database import Database

logger = logging.getLogger(__name__)


class JobManager:
    def __init__(self, database: Database, results_dir: Path, max_workers: int = 2):
        self.database = database
        self.results_dir = results_dir
        self.executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="portfolio-job")

    def submit(
        self,
        kind: str,
        request: dict[str, Any],
        operation: Callable[[Callable[[int, str], None]], dict[str, Any]],
        title: str | None = None,
    ) -> str:
        job_id = self.database.create_job(kind, request)

        def run() -> None:
            self.database.update_job(job_id, status="RUNNING", progress=1, message="任务已开始")

            def progress(value: int, message: str) -> None:
                self.database.update_job(job_id, progress=max(1, min(99, value)), message=message)

            try:
                result = operation(progress)
                path = self.results_dir / f"{job_id}.json"
                path.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
                self.database.update_job(
                    job_id, status="COMPLETED", progress=100, message="计算完成", result_path=str(path)
                )
                if kind in {"BACKTEST", "OPTIMIZATION"}:
                    metric_source = result.get("metrics") or result.get("optimized", {}).get("metrics", {})
                    self.database.save_run(job_id, kind, title or kind, metric_source, str(path))
            except Exception as exc:
                logger.exception("Job %s failed", job_id)
                self.database.update_job(job_id, status="FAILED", progress=100, message=str(exc))

        self.executor.submit(run)
        return job_id

    def get(self, job_id: str, include_result: bool = True) -> dict[str, Any] | None:
        row = self.database.get_job(job_id)
        if not row:
            return None
        result = None
        if include_result and row.get("result_path"):
            path = Path(row["result_path"])
            if path.exists():
                result = json.loads(path.read_text(encoding="utf-8"))
        return {
            "id": row["id"], "kind": row["kind"], "status": row["status"],
            "progress": row["progress"], "message": row["message"], "result": result,
            "request": json.loads(row["request_json"]) if row.get("request_json") else None,
            "created_at": row["created_at"], "updated_at": row["updated_at"],
        }
