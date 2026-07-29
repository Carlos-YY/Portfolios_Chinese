import numpy as np
import pandas as pd

from app.schemas import AssetType, FeeConfig, RebalanceFrequency
from app.services.backtest import BacktestConfig, run_backtest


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

