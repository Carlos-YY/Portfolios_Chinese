import json
import time
from datetime import date

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app import main
from app.database import create_database
from app.schemas import Asset, AssetType
from app.services.jobs import JobManager


class FakeMarketData:
    def load_price_matrix(self, positions, benchmark_id, start, end, progress=None):
        index = pd.bdate_range(start, end)
        if progress:
            progress(40, "测试行情已载入")
        prices = pd.DataFrame(
            {
                "A_STOCK:000001": [100 * (1.001**offset) for offset in range(len(index))],
                "ETF:510300": [100 * (1.0005**offset) for offset in range(len(index))],
            },
            index=index,
        )
        benchmark = pd.Series([100 * (1.0007**offset) for offset in range(len(index))], index=index)
        assets = [
            {"id": "A_STOCK:000001", "asset_type": "A_STOCK"},
            {"id": "ETF:510300", "asset_type": "ETF"},
        ]
        return prices, benchmark, assets


def _portfolio_payload(name="测试组合"):
    return {
        "name": name,
        "positions": [
            {"asset_id": "A_STOCK:000001", "code": "000001", "name": "平安银行", "asset_type": "A_STOCK", "weight": 0.6},
            {"asset_id": "ETF:510300", "code": "510300", "name": "沪深300ETF", "asset_type": "ETF", "weight": 0.4},
        ],
    }


def test_backtest_openapi_exposes_recurring_investment_schema():
    schema = main.app.openapi()
    backtest = schema["components"]["schemas"]["BacktestRequest"]["properties"]
    assert "recurring_investment" in backtest
    recurring = schema["components"]["schemas"]["RecurringInvestmentConfig"]["properties"]
    assert {"enabled", "amount", "frequency", "interval", "first_date"} <= set(recurring)
    frequency = schema["components"]["schemas"]["RecurringInvestmentFrequency"]["enum"]
    assert "DAILY" in frequency and "MONTHLY" in frequency


def test_portfolio_and_async_backtest_contract(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    database.upsert_assets([
        Asset(id="A_STOCK:000001", code="000001", name="平安银行", asset_type=AssetType.A_STOCK, exchange="SZ"),
        Asset(id="ETF:510300", code="510300", name="沪深300ETF", asset_type=AssetType.ETF, exchange="SH"),
    ])
    jobs = JobManager(database, tmp_path / "results", max_workers=1)
    (tmp_path / "results").mkdir()
    monkeypatch.setattr(main, "database", database)
    monkeypatch.setattr(main, "jobs", jobs)
    monkeypatch.setattr(main, "market_data", FakeMarketData())
    monkeypatch.setattr(main.settings, "auto_refresh_assets", False)

    with TestClient(main.app) as client:
        assert client.get("/api/health").json() == {"status": "ok", "assets": 2}

        monkeypatch.setattr(main.settings, "api_key", "test-key")
        assert client.get("/api/portfolios").status_code == 401
        assert client.get("/api/portfolios", headers={"X-API-Key": "test-key"}).status_code == 200
        monkeypatch.setattr(main.settings, "api_key", None)

        created = client.post("/api/portfolios", json=_portfolio_payload())
        assert created.status_code == 201
        portfolio_id = created.json()["id"]
        assert client.get("/api/portfolios").json()[0]["name"] == "测试组合"
        update_payload = _portfolio_payload("更新组合")
        update_payload["expected_version"] = created.json()["version"]
        assert client.put(f"/api/portfolios/{portfolio_id}", json=update_payload).json()["name"] == "更新组合"
        assert client.put(f"/api/portfolios/{portfolio_id}", json=_portfolio_payload("缺少版本")).status_code == 422

        invalid = _portfolio_payload()
        invalid["positions"][0]["weight"] = 0.7
        assert client.post("/api/portfolios", json=invalid).status_code == 422

        ghost = _portfolio_payload("幽灵组合")
        ghost["positions"][0]["asset_id"] = "A_STOCK:999999"
        ghost_response = client.post("/api/portfolios", json=ghost)
        assert ghost_response.status_code == 422
        assert ghost_response.json()["code"] == "VALIDATION_ERROR"

        backtest = client.post("/api/backtests", json={
            "positions": _portfolio_payload()["positions"],
            "start_date": date(2024, 1, 2).isoformat(),
            "end_date": date(2024, 6, 28).isoformat(),
            "rebalance": "QUARTERLY",
        })
        assert backtest.status_code == 202
        job_id = backtest.json()["job_id"]
        for _ in range(100):
            job = client.get(f"/api/jobs/{job_id}").json()
            if job["status"] not in {"PENDING", "RUNNING"}:
                break
            time.sleep(0.01)
        assert job["status"] == "COMPLETED"
        assert job["result"]["metrics"]["total_return"] > 0
        assert job["request"]["rebalance"] == "QUARTERLY"
        assert client.get("/api/runs").json()[0]["job_id"] == job_id

        recurring_payload = {
            "positions": _portfolio_payload()["positions"],
            "start_date": date(2024, 1, 2).isoformat(),
            "end_date": date(2024, 6, 28).isoformat(),
            "recurring_investment": {
                "enabled": True, "amount": 1000, "frequency": "MONTHLY", "interval": 2,
                "first_date": "2024-01-06",
            },
        }
        for invalid in [{"interval": 0}, {"interval": 1.5}, {"amount": 0}, {"first_date": "2024-07-01"}]:
            bad = {**recurring_payload, "recurring_investment": {**recurring_payload["recurring_investment"], **invalid}}
            assert client.post("/api/backtests", json=bad).status_code == 422
        recurring = client.post("/api/backtests", json=recurring_payload)
        assert recurring.status_code == 202
        recurring_job_id = recurring.json()["job_id"]
        for _ in range(100):
            recurring_job = client.get(f"/api/jobs/{recurring_job_id}").json()
            if recurring_job["status"] not in {"PENDING", "RUNNING"}:
                break
            time.sleep(0.01)
        assert recurring_job["status"] == "COMPLETED"
        assert recurring_job["request"]["recurring_investment"]["frequency"] == "MONTHLY"
        assert recurring_job["result"]["total_contributed"] == recurring_job["request"]["initial_capital"] + 3000
        assert [e["date"] for e in recurring_job["result"]["contribution_events"]] == ["2024-01-08", "2024-03-06", "2024-05-06"]

        comparison = client.post("/api/comparisons", json={
            "portfolios": [
                {"name": "组合甲", "positions": _portfolio_payload()["positions"]},
                {"name": "组合乙", "positions": [
                    {**_portfolio_payload()["positions"][0], "weight": 0.4},
                    {**_portfolio_payload()["positions"][1], "weight": 0.6},
                ]},
            ],
            "start_date": date(2024, 1, 2).isoformat(),
            "end_date": date(2024, 6, 28).isoformat(),
            "benchmark_id": "INDEX:000300",
        })
        assert comparison.status_code == 202
        comparison_job_id = comparison.json()["job_id"]
        for _ in range(100):
            comparison_job = client.get(f"/api/jobs/{comparison_job_id}").json()
            if comparison_job["status"] not in {"PENDING", "RUNNING"}:
                break
            time.sleep(0.01)
        assert comparison_job["status"] == "COMPLETED"
        assert len(comparison_job["result"]["portfolios"]) == 2
        assert comparison_job["result"]["portfolios"][0]["performance"]

        assert client.delete(f"/api/portfolios/{portfolio_id}").status_code == 204
        assert client.get("/api/portfolios").json() == []

        incompatible = client.post("/api/optimizations", json={
            "positions": _portfolio_payload()["positions"],
            "start_date": "2023-01-01", "end_date": "2024-12-31",
            "family": "HRP", "objective": "MAX_SHARPE",
        })
        assert incompatible.status_code == 422

        hrp = client.post("/api/optimizations", json={
            "positions": _portfolio_payload()["positions"],
            "start_date": "2019-01-02", "end_date": "2022-12-01",
            "family": "HRP", "objective": "HRP", "training_years": 3,
            "global_min_weight": 0.1,
        })
        assert hrp.status_code == 422
        assert hrp.json()["code"] == "UNSUPPORTED_CONSTRAINT"

        normalize_job = database.create_job("OPTIMIZATION", {})
        normalize_path = tmp_path / "results" / f"{normalize_job}.json"
        normalize_path.write_text(json.dumps({"weights": {
            "A_STOCK:000001": 0.6, "ETF:510300": 0.0000001,
        }}), encoding="utf-8")
        database.update_job(normalize_job, status="COMPLETED", result_path=str(normalize_path))
        normalized = client.post(f"/api/optimizations/{normalize_job}/save", json={"name": "归一化组合"})
        assert normalized.status_code == 201
        assert sum(item["weight"] for item in normalized.json()["positions"]) == pytest.approx(1)

        empty_job = database.create_job("OPTIMIZATION", {})
        empty_path = tmp_path / "results" / f"{empty_job}.json"
        empty_path.write_text(json.dumps({"weights": {
            "A_STOCK:000001": 0.0000001, "ETF:510300": 0.00000005,
        }}), encoding="utf-8")
        database.update_job(empty_job, status="COMPLETED", result_path=str(empty_path))
        empty = client.post(f"/api/optimizations/{empty_job}/save", json={"name": "空结果"})
        assert empty.status_code == 422
        assert empty.json()["code"] == "EMPTY_OPTIMIZATION_RESULT"
        assert client.get("/api/jobs/not-found").json()["code"] == "HTTP_404"

    jobs.executor.shutdown(wait=True)
