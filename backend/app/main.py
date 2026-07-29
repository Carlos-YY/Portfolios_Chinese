from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import settings
from .database import create_database
from .schemas import (
    AssetType,
    BacktestRequest,
    OptimizationRequest,
    Portfolio,
    PortfolioCreate,
    SaveOptimizationRequest,
)
from .services.backtest import BacktestConfig, run_backtest
from .services.data_service import MarketDataService
from .services.jobs import JobManager
from .services.optimizer import FAMILY_OBJECTIVES, OptimizationService

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
settings.ensure_directories()
database = create_database(settings.database_path)
market_data = MarketDataService(database, settings.prices_dir)
optimizer = OptimizationService(market_data)
jobs = JobManager(database, settings.results_dir, settings.max_job_workers)


@asynccontextmanager
async def lifespan(_: FastAPI):
    if settings.auto_refresh_assets and database.asset_count() == 0:
        jobs.submit("ASSET_REFRESH", {}, lambda progress: market_data.refresh_assets(progress), "同步资产")
    yield


app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, object]:
    return {"status": "ok", "assets": database.asset_count()}


@app.get("/api/status")
def status() -> dict[str, object]:
    recent_refresh = None
    with database.connect() as connection:
        row = connection.execute(
            "SELECT id FROM jobs WHERE kind='ASSET_REFRESH' ORDER BY created_at DESC LIMIT 1"
        ).fetchone()
    if row:
        recent_refresh = jobs.get(row["id"], include_result=False)
    return {"assets": database.asset_count(), "refresh_job": recent_refresh}


@app.get("/api/assets")
def search_assets(
    query: str = "",
    asset_type: AssetType | None = None,
    limit: int = Query(default=30, ge=1, le=100),
) -> list[dict[str, object]]:
    return database.search_assets(query.strip(), asset_type, limit)


@app.post("/api/assets/refresh", status_code=202)
def refresh_assets() -> dict[str, str]:
    job_id = jobs.submit("ASSET_REFRESH", {}, lambda progress: market_data.refresh_assets(progress), "同步资产")
    return {"job_id": job_id}


@app.get("/api/portfolios", response_model=list[Portfolio])
def list_portfolios() -> list[Portfolio]:
    return database.list_portfolios()


@app.post("/api/portfolios", response_model=Portfolio, status_code=201)
def create_portfolio(payload: PortfolioCreate) -> Portfolio:
    return database.save_portfolio(payload)


@app.put("/api/portfolios/{portfolio_id}", response_model=Portfolio)
def update_portfolio(portfolio_id: str, payload: PortfolioCreate) -> Portfolio:
    if not database.get_portfolio(portfolio_id):
        raise HTTPException(404, "组合不存在")
    return database.save_portfolio(payload, portfolio_id)


@app.delete("/api/portfolios/{portfolio_id}", status_code=204)
def delete_portfolio(portfolio_id: str) -> None:
    if not database.delete_portfolio(portfolio_id):
        raise HTTPException(404, "组合不存在")


@app.post("/api/backtests", status_code=202)
def create_backtest(request: BacktestRequest) -> dict[str, str]:
    def operation(progress):
        prices, benchmark, assets = market_data.load_price_matrix(
            request.positions, request.benchmark_id, request.start_date, request.end_date, progress
        )
        progress(55, "正在计算调仓和费用")
        result = run_backtest(
            prices, benchmark, {item.asset_id: item.weight for item in request.positions},
            {asset["id"]: AssetType(asset["asset_type"]) for asset in assets},
            BacktestConfig(request.initial_capital, request.rebalance, request.risk_free_rate, request.fees),
        )
        progress(90, "正在整理分析结果")
        return result

    title = "组合回测"
    job_id = jobs.submit("BACKTEST", request.model_dump(mode="json"), operation, title)
    return {"job_id": job_id}


@app.get("/api/optimizer/options")
def optimizer_options() -> dict[str, list[str]]:
    return {family.value: [objective.value for objective in objectives] for family, objectives in FAMILY_OBJECTIVES.items()}


@app.post("/api/optimizations", status_code=202)
def create_optimization(request: OptimizationRequest) -> dict[str, str]:
    title = f"{request.family.value} · {request.objective.value}"
    job_id = jobs.submit(
        "OPTIMIZATION", request.model_dump(mode="json"), lambda progress: optimizer.run(request, progress), title
    )
    return {"job_id": job_id}


@app.post("/api/optimizations/{job_id}/save", response_model=Portfolio, status_code=201)
def save_optimization(job_id: str, payload: SaveOptimizationRequest) -> Portfolio:
    job = jobs.get(job_id)
    if not job or job["status"] != "COMPLETED" or not job["result"]:
        raise HTTPException(404, "优化结果不存在")
    weights = job["result"].get("weights", {})
    positions = []
    for asset_id, weight in weights.items():
        if weight <= 1e-6:
            continue
        asset = database.get_asset(asset_id)
        if asset:
            positions.append({
                "asset_id": asset_id, "code": asset["code"], "name": asset["name"],
                "asset_type": asset["asset_type"], "weight": weight,
            })
    return database.save_portfolio(PortfolioCreate(name=payload.name, positions=positions))


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, object]:
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(404, "任务不存在")
    return job


@app.get("/api/runs")
def list_runs(limit: int = Query(default=20, ge=1, le=100)) -> list[dict[str, object]]:
    rows = database.list_runs(limit)
    return [
        {
            "id": row["id"], "job_id": row["job_id"], "kind": row["kind"], "title": row["title"],
            "summary": row["summary"], "created_at": row["created_at"],
        }
        for row in rows
    ]


if settings.frontend_dist.exists():
    assets_path = settings.frontend_dist / "assets"
    if assets_path.exists():
        app.mount("/assets", StaticFiles(directory=assets_path), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        candidate = settings.frontend_dist / full_path
        if full_path and candidate.is_file() and settings.frontend_dist in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(settings.frontend_dist / "index.html")
