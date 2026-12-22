from __future__ import annotations

from calendar import monthrange
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import numpy as np
import pandas as pd

from ..schemas import AssetType, FeeConfig, RebalanceFrequency, RecurringInvestmentConfig, RecurringInvestmentFrequency


TRADING_DAYS = 252


class BacktestError(ValueError):
    pass


@dataclass
class BacktestConfig:
    initial_capital: float
    rebalance: RebalanceFrequency
    risk_free_rate: float
    fees: FeeConfig
    recurring_investment: RecurringInvestmentConfig | None = None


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


def _recurring_contribution_dates(
    index: pd.DatetimeIndex, config: RecurringInvestmentConfig | None, market_days: pd.DatetimeIndex,
) -> dict[pd.Timestamp, list[str]]:
    """Group scheduled installments by execution date, anchored to the original day."""
    if not config or not config.enabled or index.empty:
        return {}
    start, end = index[0].date(), index[-1].date()
    first = config.first_date or start
    # Carry a weekend/holiday into the first session, but never backlog plans
    # that would have traded before the portfolio had common price history.
    prior = market_days[market_days < index[0]]
    cutoff = prior.max().date() if len(prior) else None
    frequency = RecurringInvestmentFrequency
    days = {frequency.DAILY: 1, frequency.WEEKLY: 7}.get(config.frequency)
    if days:
        step = config.interval * days
        scheduled = (first + timedelta(days=i) for i in range(0, (end - first).days + 1, step))
    else:
        step = config.interval * {frequency.MONTHLY: 1, frequency.QUARTERLY: 3,
                                  frequency.SEMIANNUAL: 6, frequency.YEARLY: 12}[config.frequency]
        def month_date(offset: int):
            years, month = divmod(first.month - 1 + offset, 12)
            year = first.year + years
            return first.replace(year=year, month=month + 1, day=min(first.day, monthrange(year, month + 1)[1]))

        months = (end.year - first.year) * 12 + end.month - first.month
        scheduled = (month_date(i) for i in range(0, months + 1, step))

    result: dict[pd.Timestamp, list[str]] = {}
    for planned in scheduled:
        if (cutoff and planned <= cutoff) or planned > end:
            continue
        trading_day = index[index.searchsorted(pd.Timestamp(planned))]
        result.setdefault(trading_day, []).append(planned.isoformat())
    return result


def _xirr(cash_flows: list[tuple[pd.Timestamp, float]]) -> float | None:
    """Annualized money-weighted return for dated cash flows."""
    if len(cash_flows) < 2 or cash_flows[0][0] == cash_flows[-1][0]:
        return None
    origin = cash_flows[0][0]
    days = np.array([(date - origin).days / 365 for date, _ in cash_flows], dtype=float)
    amounts = np.array([value for _, value in cash_flows], dtype=float)

    def npv(rate: float) -> float:
        # Scale all discounted amounts equally to avoid overflow on long periods.
        powers = -days * np.log1p(rate)
        return float(amounts @ np.exp(powers - powers.max()))

    if abs(amounts.sum()) < 1e-9:
        return 0.0
    low, high = -1 + 1e-14, 1.0
    low_value = npv(low)
    high_value = npv(high)
    for _ in range(20):
        if low_value * high_value <= 0:
            break
        high *= 2
        high_value = npv(high)
    if low_value * high_value > 0:
        return None
    for _ in range(100):
        middle = (low + high) / 2
        value = npv(middle)
        if abs(value) < 1e-9:
            return _json_number(middle)
        if low_value * value <= 0:
            high, high_value = middle, value
        else:
            low, low_value = middle, value
    return _json_number((low + high) / 2)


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
    daily_excess = returns - risk_free_rate / TRADING_DAYS
    excess_return = float(returns.mean() * TRADING_DAYS) - risk_free_rate
    downside = daily_excess.clip(upper=0)
    downside_dev = float(np.sqrt((downside**2).mean()) * np.sqrt(TRADING_DAYS))
    sharpe = excess_return / volatility if volatility > 0 else 0
    sortino = excess_return / downside_dev if downside_dev > 0 else 0
    drawdown = nav / nav.cummax() - 1
    max_drawdown = drawdown.min()
    calmar = cagr / abs(max_drawdown) if max_drawdown < 0 else 0
    return {
        "total_return": _json_number(total_return), "cagr": _json_number(cagr),
        "volatility": _json_number(volatility), "sharpe": _json_number(sharpe),
        "sortino": _json_number(sortino), "calmar": _json_number(calmar),
        "max_drawdown": _json_number(max_drawdown),
    }


def _drawdown_events(nav: pd.Series) -> list[dict[str, Any]]:
    """Return peak-to-recovery episodes for a NAV series.

    Events are deliberately represented as JSON-friendly dictionaries so they can be
    persisted by the job manager without requiring a separate response model.
    """
    drawdown = nav / nav.cummax() - 1
    events: list[dict[str, Any]] = []
    start: int | None = None
    for position, value in enumerate(drawdown):
        underwater = bool(value < -1e-12)
        if underwater and start is None:
            start = position
        if start is not None and (not underwater or position == len(drawdown) - 1):
            end = position if not underwater else position + 1
            segment = drawdown.iloc[start:end]
            trough_position = int(segment.argmin()) + start
            peak_position = int(np.argmax(nav.iloc[: trough_position + 1].to_numpy()))
            recovery_position = position if not underwater else None
            peak_date = nav.index[peak_position]
            trough_date = nav.index[trough_position]
            recovery_date = nav.index[recovery_position] if recovery_position is not None else None
            events.append({
                "peak_date": peak_date.strftime("%Y-%m-%d"),
                "trough_date": trough_date.strftime("%Y-%m-%d"),
                "recovery_date": recovery_date.strftime("%Y-%m-%d") if recovery_date is not None else None,
                "depth": _json_number(segment.min()),
                "days_to_trough": max((trough_date - peak_date).days, 0),
                "days_to_recovery": max((recovery_date - peak_date).days, 0) if recovery_date is not None else None,
                "duration_days": max(((recovery_date or nav.index[-1]) - peak_date).days, 0),
                "recovered": recovery_date is not None,
            })
            start = None
    return events


def _benchmark_attribution(
    nav: pd.Series, benchmark_nav: pd.Series, risk_free_rate: float,
) -> dict[str, float]:
    """Calculate CAPM and active-return attribution against the benchmark."""
    portfolio_returns = nav.pct_change().dropna()
    benchmark_returns = benchmark_nav.pct_change().dropna()
    common = portfolio_returns.index.intersection(benchmark_returns.index)
    portfolio_returns = portfolio_returns.loc[common]
    benchmark_returns = benchmark_returns.loc[common]
    if len(common) == 0:
        return {key: 0.0 for key in (
            "alpha", "beta", "r2", "tracking_error", "information_ratio",
            "upside_capture", "downside_capture",
        )}
    covariance = float(np.cov(portfolio_returns.to_numpy(), benchmark_returns.to_numpy(), ddof=1)[0, 1]) if len(common) > 1 else 0.0
    benchmark_variance = float(benchmark_returns.var(ddof=1)) if len(common) > 1 else 0.0
    beta = covariance / benchmark_variance if benchmark_variance > 0 else 0.0
    r2 = float(portfolio_returns.corr(benchmark_returns) ** 2) if benchmark_returns.std(ddof=1) > 0 and portfolio_returns.std(ddof=1) > 0 else 0.0
    active = portfolio_returns - benchmark_returns
    tracking_error = float(active.std(ddof=1) * np.sqrt(TRADING_DAYS)) if len(common) > 1 else 0.0
    information_ratio = float(active.mean() * TRADING_DAYS / tracking_error) if tracking_error > 0 else 0.0
    portfolio_annual = float((1 + portfolio_returns).prod() ** (TRADING_DAYS / max(len(common), 1)) - 1)
    benchmark_annual = float((1 + benchmark_returns).prod() ** (TRADING_DAYS / max(len(common), 1)) - 1)
    alpha = portfolio_annual - risk_free_rate - beta * (benchmark_annual - risk_free_rate)

    def capture(mask: pd.Series) -> float:
        if not bool(mask.any()):
            return 0.0
        p = float((1 + portfolio_returns.loc[mask]).prod() - 1)
        b = float((1 + benchmark_returns.loc[mask]).prod() - 1)
        return p / b if abs(b) > 1e-12 else 0.0

    return {
        "alpha": _json_number(alpha), "beta": _json_number(beta), "r2": _json_number(r2),
        "tracking_error": _json_number(tracking_error), "information_ratio": _json_number(information_ratio),
        "upside_capture": _json_number(capture(benchmark_returns > 0)),
        "downside_capture": _json_number(capture(benchmark_returns < 0)),
    }


def _risk_contributions(
    returns: pd.DataFrame, target_weights: pd.Series, final_weights: pd.Series | None = None,
) -> list[dict[str, float | str]]:
    """Variance risk contribution for a given set of weights."""
    covariance = returns.cov().fillna(0.0)
    weights = (final_weights if final_weights is not None else target_weights).reindex(returns.columns).fillna(0.0)
    portfolio_variance = float(weights.to_numpy() @ covariance.to_numpy() @ weights.to_numpy())
    marginal = covariance.dot(weights)
    contributions = weights * marginal
    denominator = portfolio_variance if portfolio_variance > 1e-16 else 0.0
    return [
        {
            "asset_id": column,
            "weight": _json_number(weights[column]),
            "target_weight": _json_number(target_weights.reindex(returns.columns).fillna(0.0)[column]),
            "marginal_contribution": _json_number(marginal[column]),
            "contribution": _json_number(contributions[column]),
            "contribution_pct": _json_number(contributions[column] / denominator) if denominator else 0.0,
        }
        for column in returns.columns
    ]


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
    if not target_weights:
        raise BacktestError("组合至少需要一项资产")
    columns = list(target_weights)
    if len(columns) != len(set(columns)):
        raise BacktestError("组合中存在重复资产")
    prices = prices.reindex(columns=columns).sort_index()
    first_valid = [prices[column].first_valid_index() for column in columns]
    if any(value is None for value in first_valid):
        raise BacktestError("至少一个资产没有有效行情")
    effective_start = max(value for value in first_valid if value is not None)
    raw_prices = prices.loc[effective_start:].copy()
    market_days = benchmark_prices.dropna().index
    filled_prices = raw_prices.ffill().dropna(how="any")
    missing_by_asset = {column: int(raw_prices[column].isna().sum()) for column in columns}
    prices = filled_prices
    benchmark_prices = benchmark_prices.reindex(prices.index).ffill().dropna()
    common = prices.index.intersection(benchmark_prices.index)
    prices = prices.loc[common]
    benchmark_prices = benchmark_prices.loc[common]
    plan = config.recurring_investment
    has_plan = bool(plan and plan.enabled)
    recurring = _recurring_contribution_dates(raw_prices.dropna().index.intersection(common), plan, market_days) if has_plan else {}
    initial_capital = float(config.initial_capital)
    if not initial_capital:
        if not recurring:
            raise BacktestError("没有可执行的定投，请调整首次定投日期或延长回测区间")
        first_purchase = next(iter(recurring))
        prices = prices.loc[first_purchase:]
        benchmark_prices = benchmark_prices.loc[first_purchase:]
        raw_prices = raw_prices.loc[first_purchase:]
        missing_by_asset = raw_prices.isna().sum().astype(int).to_dict()
    if len(prices) < 3:
        raise BacktestError("共同历史区间少于 3 个交易日")
    if not np.isfinite(prices.to_numpy()).all() or (prices <= 0).any().any():
        raise BacktestError("行情价格包含非正数或无效值")
    if not np.isfinite(benchmark_prices.to_numpy()).all() or (benchmark_prices <= 0).any():
        raise BacktestError("基准价格包含非正数或无效值")

    raw_weights = pd.Series(target_weights, dtype=float)
    if not np.all(np.isfinite(raw_weights.to_numpy())) or (raw_weights < -1e-9).any():
        raise BacktestError("目标权重包含无效值或负数")
    weights = raw_weights.reindex(columns).fillna(0)
    if weights.sum() <= 0:
        raise BacktestError("目标权重合计必须大于 0")
    weights = weights.clip(lower=0)
    weights /= weights.sum()

    data_warnings: list[str] = []
    if has_plan and not recurring:
        data_warnings.append("有效行情区间内没有可执行的定投，本次仅计算初始资金。")
    for column, missing_days in missing_by_asset.items():
        if missing_days:
            data_warnings.append(f"{column} 有 {missing_days} 个交易日缺少行情，已按前值填充")
    if len(prices) < 252:
        data_warnings.append("有效历史不足 252 个交易日，年化指标参考意义有限")
    data_quality = {
        "rows": len(prices),
        "assets": {
            column: {
                "missing_days": missing_by_asset[column],
                "coverage": float(1 - missing_by_asset[column] / max(len(raw_prices), 1)),
            }
            for column in columns
        },
        "warnings": data_warnings,
    }

    returns = prices.pct_change(fill_method=None).fillna(0)
    benchmark_nav = benchmark_prices / benchmark_prices.iloc[0]
    nav_values = [1.0]
    allocation_rows = [weights.copy()]
    contributions = pd.Series(0.0, index=columns)
    total_fees = 0.0
    total_turnover = 0.0
    keys = _period_key(prices.index, config.rebalance)
    schedule = {pd.Timestamp(key).normalize(): value for key, value in (weight_schedule or {}).items()}
    cumulative_contributed = initial_capital
    account_value = initial_capital
    contribution_events: list[dict[str, Any]] = []
    cash_flows = [(prices.index[0], -initial_capital)] if initial_capital else []
    target_allocation = weights.copy()

    def buy_at_close(day: pd.Timestamp) -> None:
        # New cash buys at the execution day's close and earns only subsequent returns.
        # Unit NAV tracks portfolio performance, not the number of units owned.
        nonlocal account_value, weights, total_fees, cumulative_contributed
        if not plan or day not in recurring:
            return
        installments = recurring[day]
        amount = plan.amount * len(installments)
        fee = amount * (config.fees.commission_bps + config.fees.slippage_bps) / 10_000 if config.fees.enabled else 0.0
        invested = amount - fee
        weights = (account_value * weights + invested * target_allocation) / (account_value + invested)
        account_value += invested
        total_fees += fee
        cumulative_contributed += amount
        cash_flows.append((day, -amount))
        contribution_events.append({
            "date": day.date().isoformat(), "scheduled_dates": installments, "amount": amount,
            "cumulative_contributed": cumulative_contributed, "account_value": account_value,
            "nav_after": nav_values[-1], "fee": fee,
        })

    buy_at_close(prices.index[0])

    for position in range(1, len(prices)):
        current_date = prices.index[position].normalize()
        next_target: pd.Series | None = None
        if current_date in schedule:
            raw_target = pd.Series(schedule[current_date], dtype=float)
            if not np.isfinite(raw_target.to_numpy()).all() or (raw_target < -1e-9).any():
                raise BacktestError("调仓目标权重包含无效值、负数或合计不大于 0")
            next_target = raw_target.reindex(columns).fillna(0)
        elif config.rebalance != RebalanceFrequency.NONE and keys[position] != keys[position - 1]:
            next_target = pd.Series(target_weights, dtype=float).reindex(columns).fillna(0)

        current_nav = nav_values[-1]
        if next_target is not None:
            if (
                not np.isfinite(next_target.to_numpy()).all()
                or (next_target < -1e-9).any()
                or next_target.sum() <= 0
            ):
                raise BacktestError("调仓目标权重包含无效值、负数或合计不大于 0")
            next_target = next_target.clip(lower=0)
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
            total_fees += account_value * fee_rate
            account_value *= 1 - fee_rate
            current_nav *= 1 - fee_rate
            total_turnover += (buys.sum() + sells.sum()) / 2
            weights = next_target
            target_allocation = next_target.copy()

        day_returns = returns.iloc[position]
        portfolio_return = float(weights.dot(day_returns))
        contributions += current_nav * weights * day_returns
        next_nav = current_nav * (1 + portfolio_return)
        if 1 + portfolio_return > 0:
            weights = weights * (1 + day_returns) / (1 + portfolio_return)
        nav_values.append(next_nav)
        account_value *= 1 + portfolio_return
        buy_at_close(prices.index[position])
        allocation_rows.append(weights.copy())

    nav = pd.Series(nav_values, index=prices.index, name="portfolio")
    drawdown = nav / nav.cummax() - 1
    daily_returns = nav.pct_change().fillna(0)
    rolling_vol = daily_returns.rolling(TRADING_DAYS, min_periods=20).std() * np.sqrt(TRADING_DAYS)
    rolling_return = np.expm1(np.log1p(daily_returns).rolling(TRADING_DAYS, min_periods=20).sum())
    rolling_sharpe = (rolling_return - config.risk_free_rate) / rolling_vol.replace(0, np.nan)
    allocations = pd.DataFrame(allocation_rows, index=prices.index)
    monthly = nav.resample("ME").last().pct_change().dropna()
    yearly = nav.resample("YE").last().pct_change().dropna()
    correlation = returns.corr().fillna(0)
    metrics = calculate_metrics(nav, config.risk_free_rate)
    metrics.update({"turnover": _json_number(total_turnover), "fees": _json_number(total_fees)})
    benchmark_metrics = calculate_metrics(benchmark_nav, config.risk_free_rate)
    benchmark_attribution = _benchmark_attribution(nav, benchmark_nav, config.risk_free_rate)
    drawdown_events = _drawdown_events(nav)
    risk_contributions = _risk_contributions(
        returns.iloc[1:], raw_weights / raw_weights.sum(), allocations.iloc[-1],
    )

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
    investment_result = {}
    if has_plan:
        cash_flows.append((prices.index[-1], account_value))
        profit = account_value - cumulative_contributed
        investment_result = {
            "cash_flows": [{"date": day.date().isoformat(), "amount": amount} for day, amount in cash_flows],
            "total_contributed": cumulative_contributed, "terminal_value": account_value,
            "net_profit": profit, "investment_return": profit / cumulative_contributed,
            "money_weighted_return": _xirr(cash_flows),
            "contribution_count": sum(map(len, recurring.values())), "contribution_events": contribution_events,
        }
    return {
        "effective_start": prices.index[0].strftime("%Y-%m-%d"), "effective_end": prices.index[-1].strftime("%Y-%m-%d"),
        "risk_free_rate": config.risk_free_rate,
        "metrics": metrics, "benchmark_metrics": benchmark_metrics,
        **investment_result,
        "benchmark_attribution": benchmark_attribution,
        "data_quality": data_quality, "warnings": data_warnings,
        "performance": [
            {"date": index.strftime("%Y-%m-%d"), "portfolio": _json_number(nav.loc[index]), "benchmark": _json_number(benchmark_nav.loc[index])}
            for index in prices.index
        ],
        "drawdown": date_rows(drawdown, "drawdown"),
        "drawdown_events": drawdown_events,
        "rolling": [
            {"date": index.strftime("%Y-%m-%d"), "volatility": _json_number(rolling_vol.loc[index]), "sharpe": _json_number(rolling_sharpe.loc[index])}
            for index in prices.index if pd.notna(rolling_vol.loc[index])
        ],
        "allocations": date_rows(allocations),
        "monthly_returns": [{"date": index.strftime("%Y-%m"), "return": _json_number(value)} for index, value in monthly.items()],
        "yearly_returns": [{"year": int(index.year), "return": _json_number(value)} for index, value in yearly.items()],
        "contributions": [{"asset_id": key, "contribution": _json_number(value)} for key, value in contributions.items()],
        "risk_contributions": risk_contributions,
        "correlation": {row: {column: _json_number(correlation.loc[row, column]) for column in columns} for row in columns},
    }
