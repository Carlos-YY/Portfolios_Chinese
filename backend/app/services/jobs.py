from __future__ import annotations

import json
import logging
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

from ..database import Database

logger = logging.getLogger(__name__)


class JobQueueFull(RuntimeError):
    pass


class JobCancelled(RuntimeError):
    pass


class JobManager:
    def __init__(
        self,
        database: Database,
        results_dir: Path,
        max_workers: int = 2,
        max_pending_jobs: int = 20,
    ):
        self.database = database
        self.results_dir = results_dir
        self.max_pending_jobs = max_pending_jobs
        self.executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="portfolio-job")
        self._submit_lock = threading.Lock()
        self._cancellations: dict[str, threading.Event] = {}
        self._cancellations_guard = threading.Lock()

    @staticmethod
    def _safe_error_message(exc: Exception) -> str:
        from ..database import DatabaseValidationError
        from .backtest import BacktestError
        from .data_service import MarketDataError
        from .optimizer import OptimizationError

        safe_types = (BacktestError, OptimizationError, MarketDataError, DatabaseValidationError)
        if isinstance(exc, safe_types):
            message = str(exc)
        else:
            message = "任务执行失败，请查看服务日志"
        message = " ".join(message.splitlines()).strip()
        message = re.sub(
            r"(?:(?:/Users|/home|/tmp|/var|/opt|/private)/[^\s:')]+|[A-Za-z]:\\[^\s]+)",
            "<local-path>",
            message,
        )
        message = re.sub(r"https?://[^\s]+", "<url>", message)
        message = re.sub(r"(?i)(api[_-]?key|token|secret)\s*[:=]\s*[^\s,;]+", r"\1=<redacted>", message)
        return message[:500] or "任务执行失败"

    def _cancellation(self, job_id: str) -> threading.Event:
        with self._cancellations_guard:
            return self._cancellations.setdefault(job_id, threading.Event())

    def _clear_cancellation(self, job_id: str) -> None:
        with self._cancellations_guard:
            self._cancellations.pop(job_id, None)

    def submit(
        self,
        kind: str,
        request: dict[str, Any],
        operation: Callable[[Callable[[int, str], None]], dict[str, Any]],
        title: str | None = None,
    ) -> str:
        with self._submit_lock:
            if self.database.active_job_count() >= self.max_pending_jobs:
                raise JobQueueFull("当前排队任务过多，请稍后再试")
            job_id = self.database.create_job(kind, request)
        cancellation = self._cancellation(job_id)

        def run() -> None:
            if cancellation.is_set():
                self.database.update_job(
                    job_id, status="CANCELLED", progress=100, message="任务已取消",
                    expected_statuses=("PENDING", "RUNNING"),
                )
                self._clear_cancellation(job_id)
                return
            if not self.database.update_job(
                job_id, status="RUNNING", progress=1, message="任务已开始",
                expected_statuses=("PENDING",),
            ):
                self._clear_cancellation(job_id)
                return

            def progress(value: int, message: str) -> None:
                if cancellation.is_set():
                    raise JobCancelled("任务已取消")
                if not self.database.update_job(
                    job_id, progress=max(1, min(99, value)), message=message,
                    expected_statuses=("RUNNING",),
                ):
                    raise JobCancelled("任务状态已变化，停止更新进度")

            try:
                result = operation(progress)
                if cancellation.is_set():
                    raise JobCancelled("任务已取消")
                path = self.results_dir / f"{job_id}.json"
                temporary = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
                try:
                    temporary.write_text(
                        json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
                    )
                    os.replace(temporary, path)
                finally:
                    if temporary.exists():
                        temporary.unlink(missing_ok=True)
                completed = self.database.update_job(
                    job_id, status="COMPLETED", progress=100, message="计算完成", result_path=str(path),
                    expected_statuses=("RUNNING",),
                )
                if not completed:
                    path.unlink(missing_ok=True)
                    return
                if kind in {"BACKTEST", "OPTIMIZATION"}:
                    metric_source = result.get("metrics") or result.get("optimized", {}).get("metrics", {})
                    self.database.save_run(job_id, kind, title or kind, metric_source, str(path))
            except JobCancelled:
                self.database.update_job(
                    job_id, status="CANCELLED", progress=100, message="任务已取消",
                    expected_statuses=("PENDING", "RUNNING"),
                )
            except Exception as exc:
                if cancellation.is_set():
                    self.database.update_job(
                        job_id, status="CANCELLED", progress=100, message="任务已取消",
                        expected_statuses=("PENDING", "RUNNING"),
                    )
                else:
                    logger.exception("Job %s failed", job_id)
                    self.database.update_job(
                        job_id, status="FAILED", progress=100, message=self._safe_error_message(exc),
                        expected_statuses=("PENDING", "RUNNING"),
                    )
            finally:
                self._clear_cancellation(job_id)

        self.executor.submit(run)
        return job_id

    def cancel(self, job_id: str) -> bool:
        row = self.database.get_job(job_id)
        if not row or row["status"] not in {"PENDING", "RUNNING"}:
            return False
        self._cancellation(job_id).set()
        updated = self.database.update_job(
            job_id, status="CANCELLED", progress=100, message="已请求取消",
            expected_statuses=("PENDING", "RUNNING"),
        )
        if not updated:
            self._clear_cancellation(job_id)
        return updated

    def shutdown(self) -> None:
        self.executor.shutdown(wait=False, cancel_futures=True)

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
