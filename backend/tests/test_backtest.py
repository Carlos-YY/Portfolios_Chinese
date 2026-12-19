import numpy as np
import pandas as pd
import pytest

from app.schemas import AssetType, FeeConfig, RebalanceFrequency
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
