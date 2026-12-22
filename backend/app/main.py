from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .config import settings
from .database import DatabaseValidationError, PortfolioConflictError, create_database
from .schemas import (
    AssetType,
    BacktestRequest,
    ComparisonRequest,
    LabRequest,
    OptimizationRequest,
    Portfolio,
    PortfolioCreate,
    PortfolioUpdate,
    SaveOptimizationRequest,
)
from .services.backtest import BacktestConfig, run_backtest
from .services.data_service import MarketDataService
from .services.jobs import JobManager, JobQueueFull
from .services.lab import prepare_lab
from .services.optimizer import (
    FAMILY_OBJECTIVES,
    OptimizationService,
    UnsupportedConstraintError,
    validate_supported_constraints,
)


class EmptyOptimizationResultError(ValueError):
    pass

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
settings.ensure_directories()
database = create_database(settings.database_path)
market_data = MarketDataService(database, settings.prices_dir)
optimizer = OptimizationService(market_data)
jobs = JobManager(
    database,
    settings.results_dir,
    settings.max_job_workers,
    max_pending_jobs=settings.max_pending_jobs,
)


@asynccontextmanager
async def lifespan(_: FastAPI):
    database.recover_interrupted_jobs()
    if settings.auto_refresh_assets and database.asset_count() == 0:
        jobs.submit("ASSET_REFRESH", {}, lambda progress: market_data.refresh_assets(progress), "同步资产")
    try:
        yield
    finally:
        jobs.shutdown()


app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-API-Key"],
)


@app.middleware("http")
async def optional_api_key(request: Request, call_next):
    if (
        settings.api_key
        and request.url.path.startswith("/api")
        and request.url.path != "/api/health"
        and request.headers.get("X-API-Key") != settings.api_key
    ):
        return JSONResponse(status_code=401, content={"detail": "需要有效的 API Key", "code": "UNAUTHORIZED"})
    return await call_next(request)


@app.exception_handler(DatabaseValidationError)
async def database_validation_error(_: Request, exc: DatabaseValidationError):
    return JSONResponse(status_code=422, content={"detail": str(exc), "code": "VALIDATION_ERROR"})


@app.exception_handler(RequestValidationError)
async def request_validation_error(_: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content=jsonable_encoder({"detail": exc.errors(), "code": "VALIDATION_ERROR"}),
    )


@app.exception_handler(UnsupportedConstraintError)
async def unsupported_constraint(_: Request, exc: UnsupportedConstraintError):
    return JSONResponse(status_code=422, content={"detail": str(exc), "code": "UNSUPPORTED_CONSTRAINT"})


@app.exception_handler(EmptyOptimizationResultError)
async def empty_optimization_result(_: Request, exc: EmptyOptimizationResultError):
    return JSONResponse(status_code=422, content={"detail": str(exc), "code": "EMPTY_OPTIMIZATION_RESULT"})


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "code": f"HTTP_{exc.status_code}"},
        headers=exc.headers,
    )


@app.exception_handler(PortfolioConflictError)
async def portfolio_conflict(_: Request, exc: PortfolioConflictError):
    return JSONResponse(status_code=409, content={"detail": str(exc), "code": "CONFLICT"})


@app.exception_handler(JobQueueFull)
async def job_queue_full(_: Request, exc: JobQueueFull):
    return JSONResponse(status_code=429, content={"detail": str(exc), "code": "QUEUE_FULL"})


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
def update_portfolio(portfolio_id: str, payload: PortfolioUpdate) -> Portfolio:
    if not database.get_portfolio(portfolio_id):
        raise HTTPException(404, "组合不存在")
    return database.save_portfolio(payload, portfolio_id, expected_version=payload.expected_version)


@app.delete("/api/portfolios/{portfolio_id}", status_code=204)
def delete_portfolio(portfolio_id: str) -> None:
    if not database.delete_portfolio(portfolio_id):
        raise HTTPException(404, "组合不存在")


@app.post("/api/lab", status_code=202)
def load_lab(request: LabRequest) -> dict[str, str]:
    return {"job_id": jobs.submit(
        "LAB", request.model_dump(mode="json"), lambda progress: prepare_lab(market_data, request, progress),
    )}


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
            BacktestConfig(
                request.initial_capital, request.rebalance, request.risk_free_rate, request.fees,
                request.recurring_investment,
            ),
        )
        progress(90, "正在整理分析结果")
        return result

    title = "定投回测" if request.recurring_investment and request.recurring_investment.enabled else "组合回测"
    job_id = jobs.submit("BACKTEST", request.model_dump(mode="json"), operation, title)
    return {"job_id": job_id}


@app.post("/api/comparisons", status_code=202)
def create_comparison(request: ComparisonRequest) -> dict[str, str]:
    """Run several portfolio snapshots over the same market window."""
    def operation(progress):
        all_positions = []
        seen = set()
        for portfolio in request.portfolios:
            for position in portfolio.positions:
                if position.asset_id not in seen:
                    all_positions.append(position)
                    seen.add(position.asset_id)
        prices, benchmark, assets = market_data.load_price_matrix(
            all_positions, request.benchmark_id, request.start_date, request.end_date, progress,
        )
        asset_types = {asset["id"]: AssetType(asset["asset_type"]) for asset in assets}
        config = BacktestConfig(request.initial_capital, request.rebalance, request.risk_free_rate, request.fees)
        results = []
        for index, portfolio in enumerate(request.portfolios, start=1):
            progress(45 + int(index / len(request.portfolios) * 45), f"正在计算组合 {portfolio.name}")
            result = run_backtest(
                prices, benchmark,
                {item.asset_id: item.weight for item in portfolio.positions},
                asset_types, config,
            )
            results.append({"name": portfolio.name, "metrics": result["metrics"], "performance": result["performance"]})
            if index == 1:
                effective_start = result["effective_start"]
                effective_end = result["effective_end"]
        return {"effective_start": effective_start, "effective_end": effective_end, "benchmark_id": request.benchmark_id, "portfolios": results}

    return {"job_id": jobs.submit("COMPARISON", request.model_dump(mode="json"), operation, "多组合比较")}


@app.get("/api/optimizer/options")
def optimizer_options() -> dict[str, list[str]]:
    return {family.value: [objective.value for objective in objectives] for family, objectives in FAMILY_OBJECTIVES.items()}


@app.post("/api/optimizations", status_code=202)
def create_optimization(request: OptimizationRequest) -> dict[str, str]:
    validate_supported_constraints(request)
    title = f"{request.family.value} · {request.objective.value}"
    job_id = jobs.submit(
        "OPTIMIZATION", request.model_dump(mode="json"), lambda progress: optimizer.run(request, progress), title
    )
    return {"job_id": job_id}


@app.post("/api/optimizations/{job_id}/save", response_model=Portfolio, status_code=201)
def save_optimization(job_id: str, payload: SaveOptimizationRequest) -> Portfolio:
    job = jobs.get(job_id)
    if not job or job["kind"] != "OPTIMIZATION" or job["status"] != "COMPLETED" or not job["result"]:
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
    total_weight = sum(item["weight"] for item in positions)
    if total_weight <= 1e-12:
        raise EmptyOptimizationResultError("优化结果没有可保存的有效权重")
    for item in positions:
        item["weight"] /= total_weight
    return database.save_portfolio(PortfolioCreate(name=payload.name, positions=positions))


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str, include_result: bool = True) -> dict[str, object]:
    job = jobs.get(job_id, include_result=include_result)
    if not job:
        raise HTTPException(404, "任务不存在")
    return job


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> dict[str, object]:
    job = jobs.get(job_id, include_result=False)
    if not job:
        raise HTTPException(404, "任务不存在")
    cancelled = jobs.cancel(job_id)
    if not cancelled:
        raise HTTPException(409, "任务已结束，无法取消")
    return {"cancelled": True, "job_id": job_id}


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
        dist = settings.frontend_dist.resolve()
        candidate = (dist / full_path).resolve()
        if full_path and candidate.is_file() and candidate.is_relative_to(dist):
            return FileResponse(candidate)
        return FileResponse(dist / "index.html")
