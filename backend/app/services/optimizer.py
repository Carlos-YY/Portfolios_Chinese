from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from ..schemas import (
    AssetType,
    OptimizationMode,
    OptimizationObjective,
    OptimizationRequest,
    OPTIMIZER_OBJECTIVES,
    OptimizerFamily,
    RebalanceFrequency,
    ReturnEstimator,
    RiskEstimator,
)
from .backtest import BacktestConfig, run_backtest
from .data_service import MarketDataService


class OptimizationError(ValueError):
    pass


class UnsupportedConstraintError(OptimizationError):
    pass


def validate_supported_constraints(request: OptimizationRequest) -> None:
    if request.family != OptimizerFamily.HRP:
        return
    if (
        abs(request.global_min_weight) > 1e-12
        or abs(request.global_max_weight - 1) > 1e-12
        or request.constraints
    ):
        raise UnsupportedConstraintError(
            "HRP 当前不支持权重上下限或冻结约束，请清除约束或切换其他策略。"
        )


FAMILY_OBJECTIVES = OPTIMIZER_OBJECTIVES


@dataclass
class SolveResult:
    weights: dict[str, float]
    expected_return: float | None = None
    expected_risk: float | None = None
    ratio: float | None = None
    excluded: list[dict[str, Any]] | None = None
    frontier: list[dict[str, float]] | None = None
    clusters: list[list[float]] | None = None
    model_detail: dict[str, Any] | None = None


def _expected_returns(prices: pd.DataFrame, request: OptimizationRequest, benchmark_prices: pd.Series) -> pd.Series:
    from pypfopt import expected_returns

    if request.return_estimator == ReturnEstimator.EMA:
        return expected_returns.ema_historical_return(prices, span=request.ema_span, frequency=252)
    if request.return_estimator == ReturnEstimator.CAPM:
        market = benchmark_prices.reindex(prices.index).ffill().dropna()
        common = prices.index.intersection(market.index)
        return expected_returns.capm_return(
            prices.loc[common], market_prices=market.loc[common], risk_free_rate=request.risk_free_rate, frequency=252
        )
    return expected_returns.mean_historical_return(prices, frequency=252, compounding=True)


def _risk_matrix(prices: pd.DataFrame, request: OptimizationRequest) -> pd.DataFrame:
    from pypfopt import risk_models

    methods = {
        RiskEstimator.SAMPLE: "sample_cov",
        RiskEstimator.SEMICOVARIANCE: "semicovariance",
        RiskEstimator.EXPONENTIAL: "exp_cov",
        RiskEstimator.LW_VARIANCE: "ledoit_wolf_constant_variance",
        RiskEstimator.LW_FACTOR: "ledoit_wolf_single_factor",
        RiskEstimator.LW_CORRELATION: "ledoit_wolf_constant_correlation",
        RiskEstimator.ORACLE: "oracle_approximating",
    }
    kwargs: dict[str, Any] = {"frequency": 252}
    if request.risk_estimator == RiskEstimator.EXPONENTIAL:
        kwargs["span"] = request.exp_cov_span
    return risk_models.risk_matrix(prices, method=methods[request.risk_estimator], **kwargs)


def _filter_correlated(prices: pd.DataFrame, enabled: bool) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    if not enabled or prices.shape[1] < 3:
        return prices, []
    correlation = prices.pct_change(fill_method=None).corr().abs()
    active = list(prices.columns)
    excluded: list[dict[str, Any]] = []
    while True:
        candidate: tuple[str, str, float] | None = None
        for left_index, left in enumerate(active):
            for right in active[left_index + 1 :]:
                value = float(correlation.loc[left, right])
                if value > 0.95 and (candidate is None or value > candidate[2]):
                    candidate = (left, right, value)
        if candidate is None:
            break
        left, right, value = candidate
        left_mean = correlation.loc[left, [item for item in active if item != left]].mean()
        right_mean = correlation.loc[right, [item for item in active if item != right]].mean()
        dropped, kept = (left, right) if left_mean >= right_mean else (right, left)
        active.remove(dropped)
        excluded.append({"asset_id": dropped, "kept_asset_id": kept, "correlation": value})
    return prices[active], excluded


def _bounds(columns: list[str], request: OptimizationRequest) -> list[tuple[float, float]]:
    overrides = {item.asset_id: item for item in request.constraints}
    bounds: list[tuple[float, float]] = []
    for asset_id in columns:
        constraint = overrides.get(asset_id)
        if constraint and constraint.frozen_weight is not None:
            lower = upper = constraint.frozen_weight
        else:
            lower = constraint.min_weight if constraint and constraint.min_weight is not None else request.global_min_weight
            upper = constraint.max_weight if constraint and constraint.max_weight is not None else request.global_max_weight
        if lower > upper:
            raise OptimizationError(f"{asset_id} 的最小权重大于最大权重")
        # CLA keeps the dtype of per-asset bounds. Integer bounds would truncate
        # continuous turning-point weights and corrupt the efficient frontier.
        bounds.append((float(lower), float(upper)))
    if sum(item[0] for item in bounds) > 1 + 1e-8 or sum(item[1] for item in bounds) < 1 - 1e-8:
        raise OptimizationError("权重上下限不可行：需要满足最小权重之和不超过100%，最大权重之和不低于100%")
    return bounds


def _format_rate(value: float) -> str:
    return f"{value * 100:.2f}%"


def _max_feasible_return(mu: pd.Series, bounds: list[tuple[float, float]]) -> float:
    expected = mu.astype(float).to_numpy()
    if not np.all(np.isfinite(expected)):
        raise OptimizationError("预期收益包含无效值，无法进行目标收益优化")
    lower = np.array([item[0] for item in bounds], dtype=float)
    upper = np.array([item[1] for item in bounds], dtype=float)
    weights = lower.copy()
    remaining = 1 - float(lower.sum())
    for index in np.argsort(-expected):
        if remaining <= 1e-12:
            break
        allocation = min(float(upper[index] - lower[index]), remaining)
        if allocation > 0:
            weights[index] += allocation
            remaining -= allocation
    return float(weights @ expected)


def _ensure_target_return_feasible(mu: pd.Series, bounds: list[tuple[float, float]], request: OptimizationRequest) -> None:
    if request.objective != OptimizationObjective.TARGET_RETURN or request.target_return is None:
        return
    max_return = _max_feasible_return(mu, bounds)
    if request.target_return > max_return + 1e-8:
        raise OptimizationError(
            f"目标年化收益 {_format_rate(request.target_return)} 超过当前权重约束下最高可达预期收益 "
            f"{_format_rate(max_return)}。请降低目标收益，或放宽单项最大权重/冻结权重约束。"
        )


def _translated_optimizer_error(exc: Exception, request: OptimizationRequest) -> OptimizationError | None:
    message = str(exc)
    if "target_return must be lower than the largest expected return" in message:
        return OptimizationError(
            f"目标年化收益 {_format_rate(request.target_return or 0)} 高于训练窗口内资产可支持的最高预期收益。"
            "请降低目标收益，或调整预期收益模型和训练窗口。"
        )
    if "target_return should be a positive float" in message:
        return OptimizationError("目标年化收益必须大于或等于 0%。")
    if "infeasible" in message.lower() or "Please check your objectives/constraints" in message:
        if request.objective == OptimizationObjective.TARGET_RETURN:
            return OptimizationError(
                "目标收益优化不可行：求解器无法在当前目标收益、权重上下限、冻结权重和二级目标约束下找到组合。"
                "请降低目标年化收益，或放宽单项最大权重/冻结权重约束。"
            )
        return OptimizationError(
            "优化约束不可行：求解器无法在当前目标和权重约束下找到组合。请放宽权重上下限、冻结权重或切换优化目标。"
        )
    return None


def _add_secondary(optimizer: Any, request: OptimizationRequest, columns: list[str], previous: dict[str, float] | None) -> None:
    from pypfopt import objective_functions

    if request.objective == OptimizationObjective.MAX_SHARPE or request.family in {OptimizerFamily.CLA, OptimizerFamily.HRP}:
        return
    if request.secondary.l2_gamma > 0:
        optimizer.add_objective(objective_functions.L2_reg, gamma=request.secondary.l2_gamma)
    if request.secondary.turnover_penalty > 0 and previous:
        previous_weights = np.array([previous.get(column, 0) for column in columns])
        optimizer.add_objective(
            objective_functions.transaction_cost, w_prev=previous_weights, k=request.secondary.turnover_penalty
        )


def _solve_efficient_frontier(optimizer: Any, request: OptimizationRequest) -> dict[str, float]:
    from pypfopt import objective_functions

    objective = request.objective
    if objective == OptimizationObjective.MAX_SHARPE:
        return optimizer.max_sharpe(risk_free_rate=request.risk_free_rate)
    if objective == OptimizationObjective.MIN_VOLATILITY:
        return optimizer.min_volatility()
    if objective == OptimizationObjective.MAX_RETURN:
        return optimizer.convex_objective(objective_functions.portfolio_return, expected_returns=optimizer.expected_returns)
    if objective == OptimizationObjective.TARGET_RETURN:
        return optimizer.efficient_return(request.target_return)
    if objective == OptimizationObjective.TARGET_RISK:
        return optimizer.efficient_risk(request.target_risk)
    if objective == OptimizationObjective.MAX_QUADRATIC_UTILITY:
        return optimizer.max_quadratic_utility(risk_aversion=request.risk_aversion)
    raise OptimizationError("所选目标不适用于均值优化")


def _solve_once_impl(
    prices: pd.DataFrame,
    benchmark_prices: pd.Series,
    request: OptimizationRequest,
    assets: list[dict[str, Any]],
    previous_weights: dict[str, float] | None = None,
    historical: bool = False,
) -> SolveResult:
    from pypfopt import CLA, EfficientCDaR, EfficientCVaR, EfficientFrontier, EfficientSemivariance, HRPOpt
    from pypfopt import black_litterman, expected_returns, objective_functions
    from pypfopt.base_optimizer import BaseConvexOptimizer
    from pypfopt.black_litterman import BlackLittermanModel

    validate_supported_constraints(request)
    if request.objective not in FAMILY_OBJECTIVES[request.family]:
        raise OptimizationError("所选优化目标与策略族不兼容")
    prices = prices.ffill().dropna(how="any")
    if len(prices) < 40:
        raise OptimizationError("训练数据少于40个交易日")
    if request.family != OptimizerFamily.HRP:
        prices, excluded = _filter_correlated(prices, request.drop_correlated)
    else:
        excluded = []
    columns = list(prices.columns)
    if excluded:
        excluded_ids = {item["asset_id"] for item in excluded}
        for constraint in request.constraints:
            if constraint.asset_id not in excluded_ids:
                continue
            if constraint.frozen_weight is not None or (constraint.min_weight is not None and constraint.min_weight > 0):
                raise OptimizationError(
                    f"{constraint.asset_id} 因高度相关被剔除，但设置了冻结或最小权重约束。"
                    "请关闭相关性剔除或放宽该资产约束。"
                )
    returns = expected_returns.returns_from_prices(prices).dropna(how="any")
    bounds = _bounds(columns, request) if request.family != OptimizerFamily.HRP else [(0, 1)] * len(columns)
    mu = _expected_returns(prices, request, benchmark_prices)
    result_weights: dict[str, float]
    performance: tuple[float, ...] | None = None
    frontier: list[dict[str, float]] | None = None
    clusters: list[list[float]] | None = None
    detail: dict[str, Any] = {}

    if request.family == OptimizerFamily.MEAN_VARIANCE:
        covariance = _risk_matrix(prices, request)
        _ensure_target_return_feasible(mu, bounds, request)
        optimizer = EfficientFrontier(mu, covariance, weight_bounds=bounds)
        _add_secondary(optimizer, request, columns, previous_weights)
        result_weights = _solve_efficient_frontier(optimizer, request)
        performance = optimizer.portfolio_performance(risk_free_rate=request.risk_free_rate)
    elif request.family == OptimizerFamily.SEMIVARIANCE:
        _ensure_target_return_feasible(mu, bounds, request)
        optimizer = EfficientSemivariance(
            mu, returns, frequency=252, benchmark=request.risk_free_rate / 252, weight_bounds=bounds
        )
        _add_secondary(optimizer, request, columns, previous_weights)
        if request.objective == OptimizationObjective.MIN_SEMIVARIANCE:
            result_weights = optimizer.min_semivariance()
        elif request.objective == OptimizationObjective.TARGET_RETURN:
            result_weights = optimizer.efficient_return(request.target_return)
        elif request.objective == OptimizationObjective.TARGET_SEMIDEVIATION:
            result_weights = optimizer.efficient_risk(request.target_risk)
        else:
            result_weights = optimizer.max_quadratic_utility(risk_aversion=request.risk_aversion)
        performance = optimizer.portfolio_performance(risk_free_rate=request.risk_free_rate)
    elif request.family == OptimizerFamily.CVAR:
        _ensure_target_return_feasible(mu, bounds, request)
        optimizer = EfficientCVaR(mu, returns, beta=request.tail_confidence, weight_bounds=bounds)
        _add_secondary(optimizer, request, columns, previous_weights)
        if request.objective == OptimizationObjective.MIN_CVAR:
            result_weights = optimizer.min_cvar()
        elif request.objective == OptimizationObjective.TARGET_RETURN:
            result_weights = optimizer.efficient_return(request.target_return)
        else:
            result_weights = optimizer.efficient_risk(request.target_risk)
        performance = optimizer.portfolio_performance()
    elif request.family == OptimizerFamily.CDAR:
        _ensure_target_return_feasible(mu, bounds, request)
        optimizer = EfficientCDaR(mu, returns, beta=request.tail_confidence, weight_bounds=bounds)
        _add_secondary(optimizer, request, columns, previous_weights)
        if request.objective == OptimizationObjective.MIN_CDAR:
            result_weights = optimizer.min_cdar()
        elif request.objective == OptimizationObjective.TARGET_RETURN:
            result_weights = optimizer.efficient_return(request.target_return)
        else:
            result_weights = optimizer.efficient_risk(request.target_risk)
        performance = optimizer.portfolio_performance()
    elif request.family == OptimizerFamily.HRP:
        optimizer = HRPOpt(returns=returns)
        result_weights = optimizer.optimize(linkage_method=request.hrp_linkage)
        performance = optimizer.portfolio_performance(risk_free_rate=request.risk_free_rate, frequency=252)
        clusters = optimizer.clusters.tolist() if optimizer.clusters is not None else None
    elif request.family == OptimizerFamily.CLA:
        covariance = _risk_matrix(prices, request)
        optimizer = CLA(mu, covariance, weight_bounds=bounds)
        if request.objective == OptimizationObjective.MAX_SHARPE:
            result_weights = optimizer.max_sharpe()
        else:
            result_weights = optimizer.min_volatility()
        performance = optimizer.portfolio_performance(risk_free_rate=request.risk_free_rate)
        frontier_returns, frontier_risks, _ = optimizer.efficient_frontier(points=40)
        frontier = [
            {"return": float(return_value), "risk": float(risk_value)}
            for return_value, risk_value in zip(frontier_returns, frontier_risks, strict=False)
        ]
    elif request.family == OptimizerFamily.BLACK_LITTERMAN:
        covariance = _risk_matrix(prices, request)
        benchmark = benchmark_prices.reindex(prices.index).ffill().dropna()
        asset_map = {asset["id"]: asset for asset in assets}
        caps = {column: asset_map.get(column, {}).get("market_cap") for column in columns}
        selected_views = [view for view in request.bl_views if view.asset_id in columns]
        views = {view.asset_id: view.expected_return for view in selected_views}
        confidences = [view.confidence for view in selected_views]
        if not views:
            raise OptimizationError("相关性过滤后没有可用的Black-Litterman观点")
        prior_mode = request.bl_prior
        if historical and prior_mode == "market":
            prior_mode = "equal"
        if prior_mode == "market" and len(benchmark) > 1 and all(caps.get(column) and caps[column] > 0 for column in columns):
            risk_aversion = float(black_litterman.market_implied_risk_aversion(benchmark, request.risk_free_rate))
            if np.isfinite(risk_aversion):
                prior: str | pd.Series = "market"
                kwargs = {"market_caps": caps, "risk_aversion": risk_aversion}
            else:
                prior_mode = "equal"
                prior = "equal"
                kwargs = {}
        elif prior_mode == "estimator":
            prior = mu
            kwargs = {}
        else:
            prior_mode = "equal"
            prior = "equal"
            kwargs = {}
        model = BlackLittermanModel(
            covariance, pi=prior, absolute_views=views, omega="idzorek", view_confidences=confidences,
            risk_free_rate=request.risk_free_rate, **kwargs,
        )
        posterior_returns = model.bl_returns()
        posterior_covariance = model.bl_cov()
        _ensure_target_return_feasible(posterior_returns, bounds, request)
        optimizer = EfficientFrontier(posterior_returns, posterior_covariance, weight_bounds=bounds)
        _add_secondary(optimizer, request, columns, previous_weights)
        result_weights = _solve_efficient_frontier(optimizer, request)
        performance = optimizer.portfolio_performance(risk_free_rate=request.risk_free_rate)
        detail = {
            "prior_mode": prior_mode,
            "prior_returns": {
                key: float(value) for key, value in zip(columns, model.pi.reshape(-1), strict=True)
            },
            "posterior_returns": {key: float(value) for key, value in posterior_returns.items()},
            "views": {view.asset_id: float(view.expected_return) for view in selected_views},
            "view_confidences": {view.asset_id: float(view.confidence) for view in selected_views},
        }
    else:
        benchmark = benchmark_prices.reindex(returns.index).ffill().pct_change(fill_method=None).dropna()
        common = returns.index.intersection(benchmark.index)
        optimizer = BaseConvexOptimizer(len(columns), tickers=columns, weight_bounds=bounds)
        result_weights = optimizer.convex_objective(
            objective_functions.ex_post_tracking_error,
            historic_returns=returns.loc[common].values,
            benchmark_returns=benchmark.loc[common].values,
        )
        portfolio_returns = returns.loc[common].dot(pd.Series(result_weights))
        tracking_error = float((portfolio_returns - benchmark.loc[common]).std() * np.sqrt(252))
        detail = {"tracking_error": tracking_error}

    cleaned = {column: max(0.0, float(result_weights.get(column, 0))) for column in columns}
    total = sum(cleaned.values())
    if total <= 0:
        raise OptimizationError("优化器没有返回有效权重")
    cleaned = {column: value / total for column, value in cleaned.items()}
    all_weights = {column: cleaned.get(column, 0.0) for column in prices.columns}
    for item in excluded:
        all_weights[item["asset_id"]] = 0.0
    return SolveResult(
        weights=all_weights,
        expected_return=float(performance[0]) if performance else None,
        expected_risk=float(performance[1]) if performance and len(performance) > 1 else None,
        ratio=float(performance[2]) if performance and len(performance) > 2 else None,
        excluded=excluded, frontier=frontier, clusters=clusters, model_detail=detail,
    )


def solve_once(
    prices: pd.DataFrame,
    benchmark_prices: pd.Series,
    request: OptimizationRequest,
    assets: list[dict[str, Any]],
    previous_weights: dict[str, float] | None = None,
    historical: bool = False,
) -> SolveResult:
    try:
        return _solve_once_impl(prices, benchmark_prices, request, assets, previous_weights, historical)
    except OptimizationError:
        raise
    except Exception as exc:
        translated = _translated_optimizer_error(exc, request)
        if translated is not None:
            raise translated from exc
        raise


class OptimizationService:
    def __init__(self, market_data: MarketDataService):
        self.market_data = market_data

    def run(self, request: OptimizationRequest, progress=None) -> dict[str, Any]:
        if len(request.positions) > 100:
            raise OptimizationError("单次优化最多支持100项资产")
        validate_supported_constraints(request)
        prices, benchmark, assets = self.market_data.load_price_matrix(
            request.positions, request.benchmark_id, request.start_date, request.end_date, progress
        )
        prices = prices.ffill()
        asset_types = {asset["id"]: AssetType(asset["asset_type"]) for asset in assets}
        original_weights = {item.asset_id: item.weight for item in request.positions}
        is_out_of_sample = request.analysis_mode == OptimizationMode.OUT_OF_SAMPLE
        if is_out_of_sample:
            if request.optimization_date is not None:
                training_end = pd.Timestamp(request.optimization_date)
                date_source = "explicit"
            else:
                training_end = pd.Timestamp(request.start_date) + pd.DateOffset(years=request.training_years)
                date_source = "derived"
        else:
            training_end = pd.Timestamp(request.end_date)
            date_source = "in_sample"
        available_end = prices.index[prices.index <= training_end]
        if available_end.empty:
            raise OptimizationError("优化日期之前没有行情")
        first_cutoff = available_end[-1]
        cutoffs = [first_cutoff]
        if is_out_of_sample and request.reoptimize != "ONCE":
            future = prices.index[prices.index > first_cutoff]
            periods = future.to_period("Q" if request.reoptimize == "QUARTERLY" else "Y")
            for period in periods.unique():
                period_dates = future[periods == period]
                cutoff = period_dates[-1]
                if cutoff < prices.index[-1]:
                    cutoffs.append(cutoff)

        solutions: list[tuple[pd.Timestamp, SolveResult]] = []
        previous = original_weights
        for index, cutoff in enumerate(cutoffs):
            window_start = cutoff - pd.DateOffset(years=request.training_years)
            training_prices = prices.loc[(prices.index > window_start) & (prices.index <= cutoff)]
            training_benchmark = benchmark.loc[(benchmark.index > window_start) & (benchmark.index <= cutoff)]
            if progress:
                progress(45 + int(35 * (index + 1) / len(cutoffs)), f"正在求解第 {index + 1}/{len(cutoffs)} 个训练窗口")
            solution = solve_once(
                training_prices, training_benchmark, request, assets, previous_weights=previous,
                historical=is_out_of_sample,
            )
            solutions.append((cutoff, solution))
            previous = solution.weights

        latest = solutions[-1][1]
        if is_out_of_sample:
            out_of_sample_dates = prices.index[prices.index > first_cutoff]
            if len(out_of_sample_dates) < 3:
                raise OptimizationError("优化日期之后的样本外数据不足")
            analysis_prices = prices.loc[out_of_sample_dates]
            analysis_benchmark = benchmark.reindex(out_of_sample_dates).ffill().dropna()
            schedule: dict[pd.Timestamp, dict[str, float]] = {}
            for cutoff, solution in solutions[1:]:
                future_dates = analysis_prices.index[analysis_prices.index > cutoff]
                if len(future_dates):
                    schedule[future_dates[0]] = solution.weights
            initial_weights = solutions[0][1].weights
            optimized_rebalance = RebalanceFrequency.NONE
            mode = "OUT_OF_SAMPLE"
        else:
            analysis_prices = prices
            analysis_benchmark = benchmark
            schedule = {}
            initial_weights = latest.weights
            optimized_rebalance = RebalanceFrequency.NONE
            mode = "IN_SAMPLE"

        original_result = run_backtest(
            analysis_prices, analysis_benchmark, original_weights, asset_types,
            BacktestConfig(request.initial_capital, request.rebalance, request.risk_free_rate, request.fees),
        )
        optimized_result = run_backtest(
            analysis_prices, analysis_benchmark, initial_weights, asset_types,
            BacktestConfig(request.initial_capital, optimized_rebalance, request.risk_free_rate, request.fees),
            weight_schedule=schedule,
        )
        improvements = {
            key: optimized_result["metrics"].get(key, 0) - original_result["metrics"].get(key, 0)
            for key in ("cagr", "volatility", "sharpe", "sortino", "max_drawdown")
        }
        first_window_start = first_cutoff - pd.DateOffset(years=request.training_years)
        initial_training_dates = prices.index[prices.index > first_window_start]
        training_start = initial_training_dates[0] if len(initial_training_dates) else first_cutoff
        data_use = {
            "mode": mode,
            "date_source": date_source,
            "training_start": training_start.strftime("%Y-%m-%d"),
            "training_end": first_cutoff.strftime("%Y-%m-%d"),
            "evaluation_start": analysis_prices.index[0].strftime("%Y-%m-%d"),
            "evaluation_end": analysis_prices.index[-1].strftime("%Y-%m-%d"),
        }
        warnings: list[str] = []
        if not is_out_of_sample:
            warnings.append("当前为样本内分析：训练与评估使用重叠数据，结果可能高估策略表现")
        else:
            if date_source == "derived":
                warnings.append("未指定首次优化日期，已按分析开始日期加训练窗口自动推导样本外起点")
            if len(analysis_prices) < 252:
                warnings.append("样本外区间不足 252 个交易日，结果稳定性有限")
        if len(solutions) > 1:
            warnings.append(f"本次共执行 {len(solutions)} 个训练窗口的滚动再优化")
        return {
            "mode": mode, "family": request.family.value, "objective": request.objective.value,
            "weights": latest.weights, "expected": {
                "return": latest.expected_return, "risk": latest.expected_risk, "ratio": latest.ratio,
            },
            "excluded": latest.excluded or [], "frontier": latest.frontier or [],
            "clusters": latest.clusters or [], "model_detail": latest.model_detail or {},
            "weight_history": [
                {"date": cutoff.strftime("%Y-%m-%d"), "weights": solution.weights} for cutoff, solution in solutions
            ],
            "original": original_result, "optimized": optimized_result, "improvements": improvements,
            "data_use": data_use, "warnings": warnings,
        }
