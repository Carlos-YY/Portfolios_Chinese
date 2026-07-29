from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

from ..schemas import AssetType, FeeConfig, RebalanceFrequency


TRADING_DAYS = 252


class BacktestError(ValueError):
    pass


@dataclass
class BacktestConfig:
    initial_capital: float
    rebalance: RebalanceFrequency
    risk_free_rate: float
    fees: FeeConfig


def _period_key(index: pd.DatetimeIndex, frequency: RebalanceFrequency) -> list[Any]:
    if frequency == RebalanceFrequency.MONTHLY:
        return list(zip(index.year, index.month, strict=False))
    if frequency == RebalanceFrequency.QUARTERLY:
        return list(zip(index.year, index.quarter, strict=False))
    if frequency == RebalanceFrequency.SEMIANNUAL:
        return list(zip(index.year, ((index.month - 1) // 6 + 1), strict=False))
    if frequency == RebalanceFrequency.YEARLY:
        return list(index.year)
    return [0] * len(index)


def _json_number(value: float | int | np.floating[Any]) -> float:
    number = float(value)
    return number if np.isfinite(number) else 0.0


def calculate_metrics(nav: pd.Series, risk_free_rate: float) -> dict[str, float]:
    returns = nav.pct_change().dropna()
    if nav.empty or len(nav) < 2:
        raise BacktestError("有效行情不足，无法计算回测")
    years = max((nav.index[-1] - nav.index[0]).days / 365.2425, 1 / TRADING_DAYS)
    total_return = nav.iloc[-1] / nav.iloc[0] - 1
    cagr = (nav.iloc[-1] / nav.iloc[0]) ** (1 / years) - 1
    volatility = returns.std(ddof=1) * np.sqrt(TRADING_DAYS) if len(returns) > 1 else 0
    downside = returns[returns < risk_free_rate / TRADING_DAYS]
    downside_dev = downside.std(ddof=1) * np.sqrt(TRADING_DAYS) if len(downside) > 1 else 0
    sharpe = (cagr - risk_free_rate) / volatility if volatility > 0 else 0
    sortino = (cagr - risk_free_rate) / downside_dev if downside_dev > 0 else 0
    drawdown = nav / nav.cummax() - 1
    max_drawdown = drawdown.min()
    calmar = cagr / abs(max_drawdown) if max_drawdown < 0 else 0
    return {
        "total_return": _json_number(total_return), "cagr": _json_number(cagr),
        "volatility": _json_number(volatility), "sharpe": _json_number(sharpe),
        "sortino": _json_number(sortino), "calmar": _json_number(calmar),
        "max_drawdown": _json_number(max_drawdown),
    }


def run_backtest(
    prices: pd.DataFrame,
    benchmark_prices: pd.Series,
    target_weights: dict[str, float],
    asset_types: dict[str, AssetType | str],
    config: BacktestConfig,
    weight_schedule: dict[pd.Timestamp, dict[str, float]] | None = None,
) -> dict[str, Any]:
    if prices.empty:
        raise BacktestError("没有可用于回测的行情")
    columns = list(target_weights)
    prices = prices.reindex(columns=columns).sort_index()
    first_valid = [prices[column].first_valid_index() for column in columns]
    if any(value is None for value in first_valid):
        raise BacktestError("至少一个资产没有有效行情")
    effective_start = max(value for value in first_valid if value is not None)
    prices = prices.loc[effective_start:].ffill().dropna(how="any")
    benchmark_prices = benchmark_prices.reindex(prices.index).ffill().dropna()
    common = prices.index.intersection(benchmark_prices.index)
    prices = prices.loc[common]
    benchmark_prices = benchmark_prices.loc[common]
    if len(prices) < 3:
        raise BacktestError("共同历史区间少于 3 个交易日")

    returns = prices.pct_change(fill_method=None).fillna(0)
    benchmark_nav = benchmark_prices / benchmark_prices.iloc[0]
    weights = pd.Series(target_weights, dtype=float).reindex(columns).fillna(0)
    weights /= weights.sum()
    nav_values = [1.0]
    fee_values = [0.0]
    allocation_rows = [weights.copy()]
    contributions = pd.Series(0.0, index=columns)
    total_fees = 0.0
    total_turnover = 0.0
    keys = _period_key(prices.index, config.rebalance)
    schedule = {pd.Timestamp(key).normalize(): value for key, value in (weight_schedule or {}).items()}

    for position in range(1, len(prices)):
        current_date = prices.index[position].normalize()
        next_target: pd.Series | None = None
        if current_date in schedule:
            next_target = pd.Series(schedule[current_date], dtype=float).reindex(columns).fillna(0)
        elif config.rebalance != RebalanceFrequency.NONE and keys[position] != keys[position - 1]:
            next_target = pd.Series(target_weights, dtype=float).reindex(columns).fillna(0)

        current_nav = nav_values[-1]
        if next_target is not None:
            next_target /= next_target.sum()
            differences = next_target - weights
            buys = differences.clip(lower=0)
            sells = (-differences.clip(upper=0))
            commission = (buys.sum() + sells.sum()) * config.fees.commission_bps / 10_000
            slippage = (buys.sum() + sells.sum()) * config.fees.slippage_bps / 10_000
            stock_sells = sum(
                sells[item] for item in columns if str(asset_types.get(item, "")) in {AssetType.A_STOCK.value, str(AssetType.A_STOCK)}
            )
            stamp = stock_sells * config.fees.stamp_duty_bps / 10_000
            fee_rate = commission + slippage + stamp if config.fees.enabled else 0
            total_fees += current_nav * fee_rate
            current_nav *= 1 - fee_rate
            total_turnover += (buys.sum() + sells.sum()) / 2
            weights = next_target

        day_returns = returns.iloc[position]
        portfolio_return = float(weights.dot(day_returns))
        contributions += current_nav * weights * day_returns
        next_nav = current_nav * (1 + portfolio_return)
        if 1 + portfolio_return > 0:
            weights = weights * (1 + day_returns) / (1 + portfolio_return)
        nav_values.append(next_nav)
        fee_values.append(total_fees)
        allocation_rows.append(weights.copy())

    nav = pd.Series(nav_values, index=prices.index, name="portfolio")
    drawdown = nav / nav.cummax() - 1
    daily_returns = nav.pct_change().fillna(0)
    rolling_vol = daily_returns.rolling(TRADING_DAYS, min_periods=20).std() * np.sqrt(TRADING_DAYS)
    rolling_return = daily_returns.rolling(TRADING_DAYS, min_periods=20).mean() * TRADING_DAYS
    rolling_sharpe = (rolling_return - config.risk_free_rate) / rolling_vol.replace(0, np.nan)
    allocations = pd.DataFrame(allocation_rows, index=prices.index)
    monthly = nav.resample("ME").last().pct_change().dropna()
    yearly = nav.resample("YE").last().pct_change().dropna()
    correlation = returns.corr().fillna(0)
    metrics = calculate_metrics(nav, config.risk_free_rate)
    metrics.update({"turnover": _json_number(total_turnover), "fees": _json_number(total_fees * config.initial_capital)})
    benchmark_metrics = calculate_metrics(benchmark_nav, config.risk_free_rate)

    def date_rows(values: pd.DataFrame | pd.Series, value_name: str | None = None) -> list[dict[str, Any]]:
        if isinstance(values, pd.Series):
            return [{"date": index.strftime("%Y-%m-%d"), value_name or values.name or "value": _json_number(value)} for index, value in values.items()]
        return [
            {"date": index.strftime("%Y-%m-%d"), **{column: _json_number(value) for column, value in row.items()}}
            for index, row in values.iterrows()
        ]

    contribution_total = contributions.sum()
    terminal_return = nav.iloc[-1] - 1
    if contribution_total != 0:
        contributions *= terminal_return / contribution_total
    return {
        "effective_start": prices.index[0].strftime("%Y-%m-%d"), "effective_end": prices.index[-1].strftime("%Y-%m-%d"),
        "metrics": metrics, "benchmark_metrics": benchmark_metrics,
        "performance": [
            {"date": index.strftime("%Y-%m-%d"), "portfolio": _json_number(nav.loc[index]), "benchmark": _json_number(benchmark_nav.loc[index])}
            for index in prices.index
        ],
        "drawdown": date_rows(drawdown, "drawdown"),
        "rolling": [
            {"date": index.strftime("%Y-%m-%d"), "volatility": _json_number(rolling_vol.loc[index]), "sharpe": _json_number(rolling_sharpe.loc[index])}
            for index in prices.index if pd.notna(rolling_vol.loc[index])
        ],
        "allocations": date_rows(allocations),
        "monthly_returns": [{"date": index.strftime("%Y-%m"), "return": _json_number(value)} for index, value in monthly.items()],
        "yearly_returns": [{"year": int(index.year), "return": _json_number(value)} for index, value in yearly.items()],
        "contributions": [{"asset_id": key, "contribution": _json_number(value)} for key, value in contributions.items()],
        "correlation": {row: {column: _json_number(correlation.loc[row, column]) for column in columns} for row in columns},
    }
