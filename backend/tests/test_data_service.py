import json
from datetime import date

import pandas as pd
import pytest

from app.database import create_database
from app.schemas import Asset, AssetType, LabRequest, PortfolioPosition
from app.services.data_service import MarketDataError, MarketDataService
from app.services.lab import prepare_lab


def test_normalize_chinese_history_columns():
    raw = pd.DataFrame({
        "日期": ["2024-01-03", "2024-01-02", "2024-01-03"],
        "开盘": [10.1, 10.0, 10.2], "收盘": [10.2, 10.1, 10.3],
        "最高": [10.4, 10.2, 10.5], "最低": [10.0, 9.9, 10.1],
        "成交量": [100, 90, 110], "成交额": [1000, 900, 1100],
    })
    result = MarketDataService.normalize_history(raw)
    assert list(result.columns) == ["date", "open", "close", "high", "low", "volume", "amount"]
    assert len(result) == 2
    assert result.iloc[-1]["close"] == 10.3


class FakeAkshare:
    def __init__(self, fail_tencent_master=False, fail_tencent_history=False):
        self.fail_tencent_master = fail_tencent_master
        self.fail_tencent_history = fail_tencent_history
        self.history_symbols = []

    def stock_zh_a_spot_tx(self):
        if self.fail_tencent_master:
            raise ConnectionError("腾讯不可用")
        return pd.DataFrame([{"code": "sh600000", "name": "浦发银行", "zsz": "3200.5"}])

    def stock_zh_a_spot(self):
        return pd.DataFrame([{"代码": "sz000001", "名称": "平安银行"}])

    def fund_etf_category_sina(self, symbol):
        if symbol == "ETF基金":
            return pd.DataFrame([{"代码": "sh510300", "名称": "沪深300ETF"}])
        return pd.DataFrame([{"代码": "sz160706", "名称": "嘉实300LOF"}])

    def stock_zh_a_hist_tx(self, **kwargs):
        self.history_symbols.append(kwargs["symbol"])
        if self.fail_tencent_history:
            raise ConnectionError("腾讯行情不可用")
        return pd.DataFrame({
            "date": ["2024-01-02", "2024-01-03"], "open": [1.0, 1.1], "close": [1.1, 1.2],
            "high": [1.2, 1.3], "low": [0.9, 1.0], "volume": [100, 120], "amount": [1000, 1200],
        })

    def fund_etf_hist_sina(self, symbol):
        return pd.DataFrame({
            "date": ["2024-01-02"], "open": [1.0], "close": [1.1],
            "high": [1.2], "low": [0.9], "volume": [100],
        })


def test_refresh_assets_uses_tencent_then_sina_funds(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    fake = FakeAkshare()
    monkeypatch.setattr(service, "_akshare", lambda: fake)

    result = service.refresh_assets()

    assert result["providers"] == {"A_STOCK": "腾讯", "ETF": "新浪", "LOF": "新浪"}
    assert database.get_asset("A_STOCK:600000")["market_cap"] == 3200.5 * 100_000_000
    assert database.get_asset("ETF:510300")["exchange"] == "SH"
    assert database.get_asset("LOF:160706")["exchange"] == "SZ"


def test_refresh_assets_falls_back_to_sina_for_stocks(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    monkeypatch.setattr(service, "_akshare", lambda: FakeAkshare(fail_tencent_master=True))
    monkeypatch.setattr("app.services.data_service.time.sleep", lambda _: None)

    result = service.refresh_assets()

    assert result["providers"]["A_STOCK"] == "新浪"
    assert database.get_asset("A_STOCK:000001")["name"] == "平安银行"


def test_history_uses_tencent_for_listed_funds(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    fake = FakeAkshare()
    monkeypatch.setattr(service, "_akshare", lambda: fake)
    asset = Asset(id="ETF:510300", code="510300", name="沪深300ETF", asset_type=AssetType.ETF, exchange="SH")
    database.upsert_assets([asset])

    result = service.get_history("ETF:510300", pd.Timestamp("2024-01-02").date(), pd.Timestamp("2024-01-03").date())

    assert fake.history_symbols == ["sh510300"]
    assert result["close"].tolist() == [1.1, 1.2]
    assert "tencent_sina" in str(service._cache_path(database.get_asset("ETF:510300")))


def test_history_falls_back_to_sina_for_funds(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    fake = FakeAkshare(fail_tencent_history=True)
    monkeypatch.setattr(service, "_akshare", lambda: fake)
    database.upsert_assets([
        Asset(id="LOF:160706", code="160706", name="嘉实300LOF", asset_type=AssetType.LOF, exchange="SZ")
    ])

    result = service.get_history("LOF:160706", pd.Timestamp("2024-01-02").date(), pd.Timestamp("2024-01-03").date())

    assert fake.history_symbols == ["sz160706"]
    assert result.iloc[0]["close"] == 1.1


def test_corrupt_cache_is_recovered_and_reports_metadata(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    fake = FakeAkshare()
    monkeypatch.setattr(service, "_akshare", lambda: fake)
    asset = Asset(id="ETF:510300", code="510300", name="沪深300ETF", asset_type=AssetType.ETF, exchange="SH")
    database.upsert_assets([asset])
    path = service._cache_path(database.get_asset("ETF:510300"))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"not a parquet file")

    result = service.get_history("ETF:510300", pd.Timestamp("2024-01-02").date(), pd.Timestamp("2024-01-03").date())

    assert result["close"].tolist() == [1.1, 1.2]
    assert path.exists()
    assert path.with_suffix(".meta.json").exists()
    assert not list(path.parent.glob("*.tmp"))


def test_normalize_history_rejects_nonpositive_close():
    raw = pd.DataFrame({
        "日期": ["2024-01-02"], "开盘": [1.0], "收盘": [0.0],
        "最高": [1.0], "最低": [0.0],
    })
    with pytest.raises(MarketDataError, match="非正"):
        MarketDataService.normalize_history(raw)


def test_history_reuses_saved_prices_and_only_fetches_missing_tail(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    asset = Asset(id="ETF:510300", code="510300", name="沪深300ETF", asset_type=AssetType.ETF, exchange="SH")
    database.upsert_assets([asset])
    path = service._cache_path(database.get_asset("ETF:510300"))
    path.parent.mkdir(parents=True, exist_ok=True)
    cached_dates = pd.bdate_range("2024-01-02", periods=3)
    pd.DataFrame({
        "date": cached_dates, "open": 1.0, "close": 1.1, "high": 1.2, "low": 0.9,
        "volume": 100, "amount": 1000,
    }).to_parquet(path, index=False)
    calls = []

    def fetch(_asset, start, end):
        calls.append((start, end))
        dates = pd.bdate_range(start, end)
        return pd.DataFrame({
            "date": dates, "open": 1.0, "close": [2.0] * len(dates), "high": 2.2, "low": 1.9,
            "volume": 100, "amount": 1000,
        }), "tencent"

    monkeypatch.setattr(service, "_fetch_history", fetch)
    result = service.get_history("ETF:510300", pd.Timestamp("2024-01-02").date(), pd.Timestamp("2024-01-09").date())

    assert calls == [(pd.Timestamp("2024-01-05").date(), pd.Timestamp("2024-01-09").date())]
    assert result["date"].min() == pd.Timestamp("2024-01-02")
    assert result["date"].max() == pd.Timestamp("2024-01-09")
    assert len(result) == 6
    assert service.get_history(
        "ETF:510300", pd.Timestamp("2024-01-02").date(), pd.Timestamp("2024-01-04").date()
    )["close"].tolist() == [1.1, 1.1, 1.1]
    assert len(calls) == 1


def test_history_fetches_only_the_middle_gap_from_coverage(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    asset = Asset(id="ETF:510300", code="510300", name="沪深300ETF", asset_type=AssetType.ETF, exchange="SH")
    database.upsert_assets([asset])
    path = service._cache_path(database.get_asset("ETF:510300"))
    path.parent.mkdir(parents=True, exist_ok=True)
    dates = pd.bdate_range("2024-01-02", periods=3).append(pd.bdate_range("2024-01-15", periods=3))
    pd.DataFrame({
        "date": dates, "open": 1.0, "close": 1.1, "high": 1.2, "low": 0.9,
        "volume": 100, "amount": 1000,
    }).to_parquet(path, index=False)
    path.with_suffix(".meta.json").write_text(json.dumps({
        "coverage_ranges": [["2024-01-02", "2024-01-04"], ["2024-01-15", "2024-01-17"]],
    }), encoding="utf-8")
    calls = []

    def fetch(_asset, start, end):
        calls.append((start, end))
        dates = pd.bdate_range(start, end)
        return pd.DataFrame({
            "date": dates, "open": 1.0, "close": 2.0, "high": 2.2, "low": 1.9,
            "volume": 100, "amount": 1000,
        }), "tencent"

    monkeypatch.setattr(service, "_fetch_history", fetch)
    result = service.get_history(
        "ETF:510300", date(2024, 1, 2), date(2024, 1, 17)
    )

    assert calls == [(date(2024, 1, 5), date(2024, 1, 14))]
    assert result["date"].min() == pd.Timestamp("2024-01-02")
    assert result["date"].max() == pd.Timestamp("2024-01-17")


def test_backtest_matrix_and_laboratory_both_use_shared_cached_history(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    database.upsert_assets([
        Asset(id="A_STOCK:000001", code="000001", name="平安银行", asset_type=AssetType.A_STOCK, exchange="SZ"),
        Asset(id="INDEX:000300", code="000300", name="沪深300", asset_type=AssetType.INDEX, exchange="CSI"),
    ])
    calls = []

    def get_history(asset_id, start, end, force=False):
        calls.append(asset_id)
        dates = pd.bdate_range("2024-01-02", periods=70)
        return pd.DataFrame({
            "date": dates, "open": 1.0, "close": 1.1, "high": 1.2, "low": 0.9,
            "volume": 100, "amount": 1000,
        })

    monkeypatch.setattr(service, "get_history", get_history)
    service.load_price_matrix(
        [PortfolioPosition(asset_id="A_STOCK:000001", weight=1)],
        "INDEX:000300", date(2024, 1, 2), date(2024, 4, 1),
    )
    assert calls == ["A_STOCK:000001", "INDEX:000300"]
    calls.clear()
    lab = LabRequest.model_validate({
        "name": "共享缓存",
        "positions": [{"asset_id": "A_STOCK:000001", "weight": 1}],
        "start_date": "2024-01-02", "end_date": "2024-04-01",
    })
    result = prepare_lab(service, lab, lambda *_: None)
    assert calls == ["A_STOCK:000001"]
    assert len(result["prices"]) == 70


def test_late_listed_asset_error_reports_code_and_listing_date(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    database.upsert_assets([
        Asset(id="A_STOCK:000001", code="000001", name="平安银行", asset_type=AssetType.A_STOCK, exchange="SZ"),
        Asset(id="INDEX:000300", code="000300", name="沪深300", asset_type=AssetType.INDEX, exchange="CSI"),
    ])
    frames = {
        "INDEX:000300": pd.DataFrame({
            "date": pd.bdate_range("2024-01-02", periods=120), "close": 100.0,
        }),
        "A_STOCK:000001": pd.DataFrame({
            "date": pd.bdate_range("2024-02-01", periods=100), "close": 10.0,
        }),
    }

    def get_history(asset_id, start, end, force=False):
        frame = frames[asset_id]
        dates = pd.to_datetime(frame["date"])
        return frame[(dates.dt.date >= start) & (dates.dt.date <= end)].reset_index(drop=True)

    monkeypatch.setattr(service, "get_history", get_history)
    with pytest.raises(MarketDataError, match="000001 上市时间为：2024-02-01"):
        service.load_price_matrix(
            [PortfolioPosition(asset_id="A_STOCK:000001", weight=1)],
            "INDEX:000300", date(2024, 1, 1), date(2024, 6, 30),
        )


def test_unreadable_history_error_identifies_asset(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    database.upsert_assets([
        Asset(id="A_STOCK:000001", code="000001", name="平安银行", asset_type=AssetType.A_STOCK, exchange="SZ"),
        Asset(id="INDEX:000300", code="000300", name="沪深300", asset_type=AssetType.INDEX, exchange="CSI"),
    ])

    def get_history(*_args, **_kwargs):
        raise MarketDataError("平安银行 在所选日期内没有行情")

    monkeypatch.setattr(service, "get_history", get_history)
    with pytest.raises(MarketDataError) as error:
        service.load_price_matrix(
            [PortfolioPosition(asset_id="A_STOCK:000001", weight=1)],
            "INDEX:000300", date(2024, 1, 1), date(2024, 6, 30),
        )
    assert "000001 上市时间为：" in str(error.value)


def test_history_before_listing_reports_listing_date(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    database.upsert_assets([
        Asset(id="A_STOCK:000001", code="000001", name="平安银行", asset_type=AssetType.A_STOCK, exchange="SZ"),
        Asset(id="INDEX:000300", code="000300", name="沪深300", asset_type=AssetType.INDEX, exchange="CSI"),
    ])
    frame = pd.DataFrame({"date": pd.bdate_range("2024-02-01", periods=100), "close": 10.0})

    def get_history(asset_id, start, end, force=False):
        dates = pd.to_datetime(frame["date"])
        result = frame[(dates.dt.date >= start) & (dates.dt.date <= end)].reset_index(drop=True)
        if result.empty:
            raise MarketDataError("平安银行 在所选日期内没有行情")
        return result

    monkeypatch.setattr(service, "get_history", get_history)
    with pytest.raises(MarketDataError) as error:
        service.load_price_matrix(
            [PortfolioPosition(asset_id="A_STOCK:000001", weight=1)],
            "INDEX:000300", date(2024, 1, 1), date(2024, 1, 15),
        )
    assert str(error.value) == "000001 上市时间为：2024-02-01"


def test_non_trading_start_does_not_report_a_listing_error(tmp_path, monkeypatch):
    database = create_database(tmp_path / "portfolio.db")
    service = MarketDataService(database, tmp_path / "prices")
    database.upsert_assets([
        Asset(id="A_STOCK:000001", code="000001", name="平安银行", asset_type=AssetType.A_STOCK, exchange="SZ"),
        Asset(id="INDEX:000300", code="000300", name="沪深300", asset_type=AssetType.INDEX, exchange="CSI"),
    ])
    frame = pd.DataFrame({"date": pd.bdate_range("2024-01-02", periods=120), "close": 10.0})

    def get_history(asset_id, start, end, force=False):
        dates = pd.to_datetime(frame["date"])
        return frame[(dates.dt.date >= start) & (dates.dt.date <= end)].reset_index(drop=True)

    monkeypatch.setattr(service, "get_history", get_history)
    prices, _, _ = service.load_price_matrix(
        [PortfolioPosition(asset_id="A_STOCK:000001", weight=1)],
        "INDEX:000300", date(2024, 1, 1), date(2024, 6, 30),
    )
    assert len(prices) == 120
