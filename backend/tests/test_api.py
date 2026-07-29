import time
from datetime import date

import pandas as pd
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

        created = client.post("/api/portfolios", json=_portfolio_payload())
        assert created.status_code == 201
        portfolio_id = created.json()["id"]
        assert client.get("/api/portfolios").json()[0]["name"] == "测试组合"
        assert client.put(f"/api/portfolios/{portfolio_id}", json=_portfolio_payload("更新组合")).json()["name"] == "更新组合"

        invalid = _portfolio_payload()
        invalid["positions"][0]["weight"] = 0.7
        assert client.post("/api/portfolios", json=invalid).status_code == 422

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

        assert client.delete(f"/api/portfolios/{portfolio_id}").status_code == 204
        assert client.get("/api/portfolios").json() == []

        incompatible = client.post("/api/optimizations", json={
            "positions": _portfolio_payload()["positions"],
            "start_date": "2023-01-01", "end_date": "2024-12-31",
            "family": "HRP", "objective": "MAX_SHARPE",
        })
        assert incompatible.status_code == 422

    jobs.executor.shutdown(wait=True)
