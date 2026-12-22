import numpy as np
import pandas as pd
import pytest

from app.schemas import AssetType, FeeConfig, RebalanceFrequency, RecurringInvestmentConfig, RecurringInvestmentFrequency
from app.services.backtest import BacktestConfig, BacktestError, run_backtest


def price_fixture(periods: int = 520):
    index = pd.bdate_range("2022-01-03", periods=periods)
    returns = pd.DataFrame({
        "A_STOCK:000001": np.full(periods, 0.0005),
        "ETF:510300": np.full(periods, 0.00025),
    }, index=index)
    returns.iloc[0] = 0
    prices = 100 * (1 + returns).cumprod()
    benchmark = 100 * (1 + pd.Series(np.full(periods, 0.0002), index=index)).cumprod()
    return prices, benchmark


def test_backtest_generates_metrics_and_allocations():
    prices, benchmark = price_fixture()
    result = run_backtest(
        prices,
        benchmark,
        {"A_STOCK:000001": 0.6, "ETF:510300": 0.4},
        {"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF},
        BacktestConfig(100_000, RebalanceFrequency.QUARTERLY, 0.02, FeeConfig(enabled=False)),
    )
    assert result["metrics"]["total_return"] > 0
    assert len(result["performance"]) == len(prices)
    assert len(result["allocations"]) == len(prices)
    assert set(result["correlation"]) == {"A_STOCK:000001", "ETF:510300"}
    assert set(("alpha", "beta", "r2", "tracking_error", "information_ratio", "upside_capture", "downside_capture")) <= set(result["benchmark_attribution"])
    assert isinstance(result["drawdown_events"], list)
    assert {item["asset_id"] for item in result["risk_contributions"]} == {"A_STOCK:000001", "ETF:510300"}


def test_backtest_reports_drawdown_event_and_risk_contributions():
    prices, benchmark = price_fixture(80)
    prices.iloc[20:30, 0] *= 0.8
    result = run_backtest(
        prices, benchmark,
        {"A_STOCK:000001": 0.6, "ETF:510300": 0.4},
        {"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF},
        BacktestConfig(100_000, RebalanceFrequency.NONE, 0.02, FeeConfig(enabled=False)),
    )
    assert result["drawdown_events"]
    assert any(event["depth"] < 0 for event in result["drawdown_events"])
    assert sum(item["contribution_pct"] for item in result["risk_contributions"]) == pytest.approx(1)


def test_fees_reduce_terminal_value():
    prices, benchmark = price_fixture()
    common = dict(
        prices=prices,
        benchmark_prices=benchmark,
        target_weights={"A_STOCK:000001": 0.6, "ETF:510300": 0.4},
        asset_types={"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF},
    )
    without_fees = run_backtest(**common, config=BacktestConfig(100_000, RebalanceFrequency.MONTHLY, 0.02, FeeConfig(enabled=False)))
    with_fees = run_backtest(**common, config=BacktestConfig(100_000, RebalanceFrequency.MONTHLY, 0.02, FeeConfig(enabled=True, commission_bps=10, stamp_duty_bps=10, slippage_bps=5)))
    assert with_fees["metrics"]["total_return"] < without_fees["metrics"]["total_return"]
    assert with_fees["metrics"]["fees"] > 0


def test_backtest_rejects_invalid_target_weights():
    prices, benchmark = price_fixture(100)
    config = BacktestConfig(100_000, RebalanceFrequency.MONTHLY, 0.02, FeeConfig(enabled=False))
    asset_types = {"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF}
    with pytest.raises(BacktestError, match="合计"):
        run_backtest(prices, benchmark, {"A_STOCK:000001": 0, "ETF:510300": 0}, asset_types, config)
    with pytest.raises(BacktestError, match="无效值"):
        run_backtest(
            prices, benchmark, {"A_STOCK:000001": float("nan"), "ETF:510300": 1},
            asset_types, config,
        )


def test_backtest_reports_missing_price_quality():
    prices, benchmark = price_fixture(200)
    prices.iloc[50, 0] = np.nan
    result = run_backtest(
        prices, benchmark, {"A_STOCK:000001": 0.5, "ETF:510300": 0.5},
        {"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF},
        BacktestConfig(100_000, RebalanceFrequency.QUARTERLY, 0.02, FeeConfig(enabled=False)),
    )
    assert result["data_quality"]["assets"]["A_STOCK:000001"]["missing_days"] == 1
    assert any("缺少行情" in warning for warning in result["warnings"])


def test_constant_prices_produce_finite_metrics():
    index = pd.bdate_range("2022-01-03", periods=60)
    prices = pd.DataFrame({"A_STOCK:000001": 100.0, "ETF:510300": 100.0}, index=index)
    benchmark = pd.Series(100.0, index=index)
    result = run_backtest(
        prices, benchmark, {"A_STOCK:000001": 0.5, "ETF:510300": 0.5},
        {"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF},
        BacktestConfig(100_000, RebalanceFrequency.MONTHLY, 0.02, FeeConfig(enabled=False)),
    )
    assert all(np.isfinite(value) for value in result["metrics"].values())
    assert result["metrics"]["total_return"] == pytest.approx(0)
    assert "有效历史不足 252 个交易日" in " ".join(result["warnings"])


def test_backtest_rejects_nonpositive_and_invalid_prices():
    prices, benchmark = price_fixture(100)
    config = BacktestConfig(100_000, RebalanceFrequency.MONTHLY, 0.02, FeeConfig(enabled=False))
    asset_types = {"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF}
    invalid = prices.copy()
    invalid.iloc[10, 0] = 0
    with pytest.raises(BacktestError, match="非正数"):
        run_backtest(invalid, benchmark, {"A_STOCK:000001": 0.5, "ETF:510300": 0.5}, asset_types, config)


def test_backtest_rejects_invalid_schedule_weights():
    prices, benchmark = price_fixture(100)
    config = BacktestConfig(100_000, RebalanceFrequency.NONE, 0.02, FeeConfig(enabled=False))
    asset_types = {"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF}
    schedule = {prices.index[10]: {"A_STOCK:000001": 0.0, "ETF:510300": 0.0}}
    with pytest.raises(BacktestError, match="调仓目标权重"):
        run_backtest(
            prices, benchmark, {"A_STOCK:000001": 0.5, "ETF:510300": 0.5},
            asset_types, config, weight_schedule=schedule,
        )


def test_recurring_investment_lands_on_next_trading_day_and_reports_cash_flows():
    prices, benchmark = price_fixture(80)
    plan = RecurringInvestmentConfig(
        enabled=True, amount=1_000, frequency=RecurringInvestmentFrequency.MONTHLY,
        first_date=prices.index[3].date(),
    )
    result = run_backtest(
        prices, benchmark, {"A_STOCK:000001": 0.6, "ETF:510300": 0.4},
        {"A_STOCK:000001": AssetType.A_STOCK, "ETF:510300": AssetType.ETF},
        BacktestConfig(10_000, RebalanceFrequency.NONE, 0.02, FeeConfig(enabled=False), plan),
    )
    assert result["total_contributed"] > 10_000
    assert result["cash_flows"][0]["amount"] == -10_000
    assert result["contribution_events"][0]["date"] == prices.index[3].strftime("%Y-%m-%d")
    assert result["contribution_events"][-1]["cumulative_contributed"] == result["total_contributed"]
    assert result["cash_flows"][-1]["amount"] == pytest.approx(result["terminal_value"])
    assert "money_weighted_return" in result and "net_profit" in result


def _invest(prices, plan, capital=1000, fees=None):
    return run_backtest(
        prices, pd.Series(100.0, index=prices.index), {c: 1 / len(prices.columns) for c in prices},
        {c: AssetType.A_STOCK for c in prices}, BacktestConfig(capital, RebalanceFrequency.NONE, 0.02, fees or FeeConfig(), plan),
    )


def test_month_end_is_anchored_and_deposits_are_not_profit():
    prices = pd.DataFrame({"A": 100.0}, index=pd.bdate_range("2024-01-01", "2024-04-30"))
    plan = RecurringInvestmentConfig(enabled=True, amount=200, first_date="2024-01-31")
    result = _invest(prices, plan, capital=0)
    assert [e["date"] for e in result["contribution_events"]] == ["2024-01-31", "2024-02-29", "2024-04-01", "2024-04-30"]
    assert result["effective_start"] == "2024-01-31"
    assert result["total_contributed"] == result["terminal_value"] == 800
    assert result["investment_return"] == result["net_profit"] == result["money_weighted_return"] == 0
    assert all(point["portfolio"] == 1 for point in result["performance"])
    assert result["metrics"]["total_return"] == 0


def test_deposit_buys_at_close_without_rebalancing_existing_holdings():
    prices = pd.DataFrame({"A": [100, 200, 200], "B": [100, 100, 200]}, index=pd.bdate_range("2024-01-01", periods=3))
    result = _invest(prices, RecurringInvestmentConfig(enabled=True, amount=500, first_date="2024-01-02"))
    assert result["allocations"][1]["A"] == pytest.approx(1250 / 2000)
    assert result["contribution_events"][0]["nav_after"] == 1.5
    assert result["terminal_value"] == pytest.approx(2750)
    assert result["net_profit"] == pytest.approx(1250)
    assert result["investment_return"] == pytest.approx(1250 / 1500)
    assert result["metrics"]["turnover"] == 0


def test_multiple_installments_share_one_marker_and_pay_buy_fees_only():
    prices = pd.DataFrame({"A": 100.0}, index=pd.bdate_range("2024-01-08", periods=3))
    plan = RecurringInvestmentConfig(enabled=True, amount=100, first_date="2024-01-06", frequency="DAILY", interval=2)
    result = _invest(prices, plan, fees=FeeConfig(enabled=True, commission_bps=10, slippage_bps=5, stamp_duty_bps=50))
    assert result["contribution_count"] == 3
    assert [e["amount"] for e in result["contribution_events"]] == [200, 100]
    assert result["metrics"]["fees"] == pytest.approx(0.45)
    assert result["net_profit"] == pytest.approx(-0.45)
    assert _invest(prices, None) == _invest(prices, RecurringInvestmentConfig(enabled=False))
