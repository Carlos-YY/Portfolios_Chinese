import pandas as pd
import pytest

from app.database import create_database
from app.schemas import Asset, AssetType
from app.services.data_service import MarketDataError, MarketDataService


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
