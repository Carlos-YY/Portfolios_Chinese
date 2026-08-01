from datetime import date

import numpy as np
import pandas as pd
import pytest

from app.schemas import OptimizationRequest
from app.services.optimizer import OptimizationError, solve_once


@pytest.fixture(scope="module")
def market_fixture():
    rng = np.random.default_rng(42)
    index = pd.bdate_range("2020-01-02", periods=760)
    factors = rng.normal(0.00025, 0.007, size=len(index))
    returns = np.column_stack([
        factors + rng.normal(0.0002, 0.004, len(index)),
        factors * 0.5 + rng.normal(0.0001, 0.005, len(index)),
        -factors * 0.2 + rng.normal(0.00015, 0.006, len(index)),
        factors * 0.1 + rng.normal(0.00008, 0.003, len(index)),
    ])
    columns = ["A_STOCK:000001", "A_STOCK:600000", "ETF:510300", "LOF:160706"]
    prices = pd.DataFrame(100 * np.cumprod(1 + returns, axis=0), index=index, columns=columns)
    benchmark = pd.Series(100 * np.cumprod(1 + factors), index=index)
    assets = [{"id": item, "market_cap": 1e10 * (position + 1)} for position, item in enumerate(columns)]
    return prices, benchmark, assets


def request_for(family: str, objective: str) -> OptimizationRequest:
    positions = [
        {"asset_id": "A_STOCK:000001", "weight": 0.25},
        {"asset_id": "A_STOCK:600000", "weight": 0.25},
        {"asset_id": "ETF:510300", "weight": 0.25},
        {"asset_id": "LOF:160706", "weight": 0.25},
    ]
    payload = {
        "positions": positions, "start_date": date(2020, 1, 2), "end_date": date(2022, 12, 1),
        "family": family, "objective": objective, "training_years": 3,
    }
    if family == "BLACK_LITTERMAN":
        payload.update({"bl_prior": "equal", "bl_views": [{"asset_id": item["asset_id"], "expected_return": 0.08, "confidence": 0.6} for item in positions]})
    return OptimizationRequest.model_validate(payload)


@pytest.mark.parametrize(("family", "objective"), [
    ("MEAN_VARIANCE", "MIN_VOLATILITY"),
    ("SEMIVARIANCE", "MIN_SEMIVARIANCE"),
    ("CVAR", "MIN_CVAR"),
    ("CDAR", "MIN_CDAR"),
    ("HRP", "HRP"),
    ("CLA", "MIN_VOLATILITY"),
    ("BLACK_LITTERMAN", "MIN_VOLATILITY"),
    ("TRACKING_ERROR", "MIN_TRACKING_ERROR"),
])
def test_all_optimizer_families_return_valid_weights(market_fixture, family, objective):
    prices, benchmark, assets = market_fixture
    result = solve_once(prices, benchmark, request_for(family, objective), assets)
    assert sum(result.weights.values()) == pytest.approx(1, abs=1e-6)
    assert all(value >= -1e-8 for value in result.weights.values())


def test_incompatible_objective_is_rejected(market_fixture):
    with pytest.raises(ValueError, match="不兼容"):
        request_for("HRP", "MAX_SHARPE")


def test_semivariance_target_return_checks_weight_bound_feasibility(market_fixture):
    prices, benchmark, assets = market_fixture
    positions = [
        {"asset_id": "A_STOCK:000001", "weight": 0.25},
        {"asset_id": "A_STOCK:600000", "weight": 0.25},
        {"asset_id": "ETF:510300", "weight": 0.25},
        {"asset_id": "LOF:160706", "weight": 0.25},
    ]
    request = OptimizationRequest.model_validate({
        "positions": positions, "start_date": date(2020, 1, 2), "end_date": date(2022, 12, 1),
        "family": "SEMIVARIANCE", "objective": "TARGET_RETURN", "training_years": 3,
        "target_return": 0.08, "global_max_weight": 0.25,
    })
    with pytest.raises(OptimizationError, match="最高可达预期收益"):
        solve_once(prices, benchmark, request, assets)


def test_semivariance_target_return_solves_when_feasible(market_fixture):
    prices, benchmark, assets = market_fixture
    positions = [
        {"asset_id": "A_STOCK:000001", "weight": 0.25},
        {"asset_id": "A_STOCK:600000", "weight": 0.25},
        {"asset_id": "ETF:510300", "weight": 0.25},
        {"asset_id": "LOF:160706", "weight": 0.25},
    ]
    request = OptimizationRequest.model_validate({
        "positions": positions, "start_date": date(2020, 1, 2), "end_date": date(2022, 12, 1),
        "family": "SEMIVARIANCE", "objective": "TARGET_RETURN", "training_years": 3,
        "target_return": 0.08,
    })
    result = solve_once(prices, benchmark, request, assets)
    assert sum(result.weights.values()) == pytest.approx(1, abs=1e-6)
    assert result.expected_return >= 0.08


def test_semivariance_target_return_translates_solver_infeasible(monkeypatch, market_fixture):
    from pypfopt import EfficientSemivariance
    from pypfopt.exceptions import OptimizationError as PyPortfolioOptError

    prices, benchmark, assets = market_fixture
    positions = [
        {"asset_id": "A_STOCK:000001", "weight": 0.25},
        {"asset_id": "A_STOCK:600000", "weight": 0.25},
        {"asset_id": "ETF:510300", "weight": 0.25},
        {"asset_id": "LOF:160706", "weight": 0.25},
    ]
    request = OptimizationRequest.model_validate({
        "positions": positions, "start_date": date(2020, 1, 2), "end_date": date(2022, 12, 1),
        "family": "SEMIVARIANCE", "objective": "TARGET_RETURN", "training_years": 3,
        "target_return": 0.08,
    })

    def raise_infeasible(*_, **__):
        raise PyPortfolioOptError("Please check your objectives/constraints or use a different solver.", "Solver status: infeasible")

    monkeypatch.setattr(EfficientSemivariance, "efficient_return", raise_infeasible)
    with pytest.raises(OptimizationError) as error:
        solve_once(prices, benchmark, request, assets)
    message = str(error.value)
    assert "目标收益优化不可行" in message
    assert "Please check" not in message
    assert "Solver status" not in message


def test_black_litterman_rejects_duplicate_views():
    payload = {
        "positions": [{"asset_id": "A_STOCK:000001", "weight": 0.5}, {"asset_id": "ETF:510300", "weight": 0.5}],
        "start_date": date(2020, 1, 2), "end_date": date(2022, 12, 1),
        "family": "BLACK_LITTERMAN", "objective": "MIN_VOLATILITY", "training_years": 3,
        "bl_prior": "equal",
        "bl_views": [
            {"asset_id": "A_STOCK:000001", "expected_return": 0.08, "confidence": 0.6},
            {"asset_id": "A_STOCK:000001", "expected_return": 0.1, "confidence": 0.7},
        ],
    }
    with pytest.raises(ValueError, match="不能重复"):
        OptimizationRequest.model_validate(payload)


def test_black_litterman_rejects_views_outside_positions():
    payload = {
        "positions": [{"asset_id": "A_STOCK:000001", "weight": 0.5}, {"asset_id": "ETF:510300", "weight": 0.5}],
        "start_date": date(2020, 1, 2), "end_date": date(2022, 12, 1),
        "family": "BLACK_LITTERMAN", "objective": "MIN_VOLATILITY", "training_years": 3,
        "bl_prior": "equal",
        "bl_views": [{"asset_id": "LOF:160706", "expected_return": 0.08, "confidence": 0.6}],
    }
    with pytest.raises(ValueError, match="必须来自当前组合"):
        OptimizationRequest.model_validate(payload)


def test_cla_max_sharpe_and_frontier(market_fixture):
    prices, benchmark, assets = market_fixture
    result = solve_once(prices, benchmark, request_for("CLA", "MAX_SHARPE"), assets)
    assert sum(result.weights.values()) == pytest.approx(1, abs=1e-6)
    assert result.frontier is not None
    assert len(result.frontier) >= 20
    assert all(point["risk"] >= 0 for point in result.frontier)
