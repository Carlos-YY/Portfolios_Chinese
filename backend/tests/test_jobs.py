import time
import threading

import pytest

from app.database import create_database
from app.services.jobs import JobManager, JobQueueFull
from app.services.optimizer import OptimizationError


def test_failed_job_does_not_expose_local_path(tmp_path):
    database = create_database(tmp_path / "portfolio.db")
    results = tmp_path / "results"
    results.mkdir()
    manager = JobManager(database, results, max_workers=1)
    job_id = manager.submit("BACKTEST", {}, lambda progress: (_ for _ in ()).throw(
        RuntimeError("读取失败 /Users/carlos/private/data.parquet")
    ), "失败任务")
    for _ in range(200):
        job = manager.get(job_id)
        if job and job["status"] == "FAILED":
            break
        time.sleep(0.01)
    assert job["status"] == "FAILED"
    assert "/Users/" not in job["message"]
    assert job["message"] == "任务执行失败，请查看服务日志"
    manager.shutdown()


def test_interrupted_jobs_are_recovered_as_abandoned(tmp_path):
    database = create_database(tmp_path / "portfolio.db")
    job_id = database.create_job("BACKTEST", {})
    database.update_job(job_id, status="RUNNING", progress=40, message="计算中")
    assert database.recover_interrupted_jobs() == 1
    recovered = database.get_job(job_id)
    assert recovered["status"] == "ABANDONED"
    assert "重新提交" in recovered["message"]


def test_job_status_transitions_require_expected_status(tmp_path):
    database = create_database(tmp_path / "portfolio.db")
    job_id = database.create_job("BACKTEST", {})
    assert database.update_job(job_id, status="RUNNING", expected_statuses=("PENDING",)) is True
    assert database.update_job(job_id, status="CANCELLED", expected_statuses=("PENDING",)) is False
    assert database.get_job(job_id)["status"] == "RUNNING"
    assert database.update_job(job_id, status="COMPLETED", expected_statuses=("RUNNING",)) is True


def test_business_error_redacts_local_paths(tmp_path):
    database = create_database(tmp_path / "portfolio.db")
    results = tmp_path / "results"
    results.mkdir()
    manager = JobManager(database, results, max_workers=1)
    job_id = manager.submit(
        "OPTIMIZATION", {},
        lambda progress: (_ for _ in ()).throw(OptimizationError("训练失败 /home/carlos/secret.csv")),
        "脱敏任务",
    )
    for _ in range(200):
        job = manager.get(job_id)
        if job and job["status"] == "FAILED":
            break
        time.sleep(0.01)
    assert job["status"] == "FAILED"
    assert "<local-path>" in job["message"]
    assert "/home/" not in job["message"]
    manager.shutdown()


def test_queue_limit_rejects_extra_jobs(tmp_path):
    database = create_database(tmp_path / "portfolio.db")
    results = tmp_path / "results"
    results.mkdir()
    manager = JobManager(database, results, max_workers=1, max_pending_jobs=1)
    started = threading.Event()
    release = threading.Event()

    def operation(progress):
        started.set()
        release.wait(2)
        return {"ok": True}

    first = manager.submit("BACKTEST", {}, operation, "占位任务")
    assert started.wait(2)
    with pytest.raises(JobQueueFull):
        manager.submit("BACKTEST", {}, lambda progress: {"ok": True}, "超限任务")
    release.set()
    for _ in range(200):
        if manager.get(first)["status"] == "COMPLETED":
            break
        time.sleep(0.01)
    manager.shutdown()
