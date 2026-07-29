from __future__ import annotations

import logging
import time
from collections.abc import Callable
from datetime import date, datetime
from pathlib import Path
from typing import Any

import pandas as pd

from ..database import Database
from ..schemas import Asset, AssetType, PortfolioPosition

logger = logging.getLogger(__name__)


class MarketDataError(RuntimeError):
    pass


def _number(value: Any) -> float | None:
    try:
        if pd.isna(value):
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _exchange(code: str) -> str:
    if code.startswith(("4", "8", "9")):
        return "BJ"
    if code.startswith(("5", "6", "7")):
        return "SH"
    return "SZ"


def _bare_code(value: Any) -> str:
    code = str(value or "").strip().lower()
    if code.startswith(("sh", "sz", "bj")):
        code = code[2:]
    return code.zfill(6)


def _market_symbol(asset: dict[str, Any]) -> str:
    code = asset["code"]
    exchange = asset.get("exchange") or _exchange(code)
    if asset["asset_type"] == AssetType.INDEX.value and code.startswith("399"):
        exchange = "SZ"
    elif asset["asset_type"] == AssetType.INDEX.value:
        exchange = "SH"
    prefix = {"SH": "sh", "SZ": "sz", "BJ": "bj"}.get(exchange, "sz")
    return f"{prefix}{code}"


class MarketDataService:
    def __init__(self, database: Database, prices_dir: Path):
        self.database = database
        self.prices_dir = prices_dir

    @staticmethod
    def _akshare():
        import akshare as ak

        return ak

    @staticmethod
    def _load_master_source(loaders: list[tuple[str, Callable[[], pd.DataFrame]]]) -> tuple[pd.DataFrame, str]:
        errors: list[str] = []
        for provider, loader in loaders:
            last_error: Exception | None = None
            for attempt in range(3):
                try:
                    frame = loader()
                    if frame is None or frame.empty:
                        raise MarketDataError("数据源返回空列表")
                    return frame, provider
                except Exception as exc:  # AKShare wraps several network clients.
                    last_error = exc
                    if attempt < 2:
                        time.sleep(0.6 * (2**attempt))
            errors.append(f"{provider}: {last_error}")
        raise MarketDataError("；".join(errors))

    def refresh_assets(self, progress: Callable[[int, str], None] | None = None) -> dict[str, Any]:
        ak = self._akshare()
        sources = [
            (
                AssetType.A_STOCK,
                [("腾讯", ak.stock_zh_a_spot_tx), ("新浪", ak.stock_zh_a_spot)],
            ),
            (
                AssetType.ETF,
                [("新浪", lambda: ak.fund_etf_category_sina(symbol="ETF基金"))],
            ),
            (
                AssetType.LOF,
                [("新浪", lambda: ak.fund_etf_category_sina(symbol="LOF基金"))],
            ),
        ]
        counts: dict[str, int] = {}
        providers: dict[str, str] = {}
        for index, (asset_type, loaders) in enumerate(sources):
            if progress:
                progress(10 + index * 25, f"正在同步{asset_type.value}")
            try:
                frame, provider = self._load_master_source(loaders)
            except MarketDataError as exc:
                logger.exception("Unable to refresh %s", asset_type)
                raise MarketDataError(f"{asset_type.value} 资产列表同步失败：{exc}") from exc

            assets: list[Asset] = []
            for row in frame.to_dict("records"):
                code = _bare_code(row.get("code") if provider == "腾讯" else row.get("代码"))
                name = str(row.get("name") if provider == "腾讯" else row.get("名称", "")).strip()
                if not code.isdigit() or not name:
                    continue
                market_cap = _number(row.get("zsz"))
                if provider == "腾讯" and market_cap is not None:
                    market_cap *= 100_000_000
                assets.append(
                    Asset(
                        id=f"{asset_type.value}:{code}", code=code, name=name,
                        asset_type=asset_type, exchange=_exchange(code), market_cap=market_cap,
                    )
                )
            self.database.upsert_assets(assets)
            self.database.mark_inactive_except(asset_type, {asset.id for asset in assets})
            counts[asset_type.value] = len(assets)
            providers[asset_type.value] = provider
            if progress:
                progress(25 + index * 25, f"{asset_type.value} 已通过{provider}同步 {len(assets)} 项")
        if progress:
            progress(95, "资产列表同步完成")
        return {"counts": counts, "providers": providers}

    def _cache_path(self, asset: dict[str, Any]) -> Path:
        directory = self.prices_dir / "tencent_sina" / asset["asset_type"]
        directory.mkdir(parents=True, exist_ok=True)
        return directory / f"{asset['code']}.parquet"

    def get_history(self, asset_id: str, start: date, end: date, force: bool = False) -> pd.DataFrame:
        asset = self.database.get_asset(asset_id)
        if not asset:
            raise MarketDataError(f"找不到资产 {asset_id}")
        path = self._cache_path(asset)
        cached = pd.read_parquet(path) if path.exists() else pd.DataFrame()
        if not cached.empty:
            cached["date"] = pd.to_datetime(cached["date"])
            covers = cached["date"].min().date() <= start and cached["date"].max().date() >= end
            if covers and not force:
                return self._slice(cached, start, end)

        frame = self._fetch_history(asset, start, end)
        if frame.empty:
            if not cached.empty:
                fallback = self._slice(cached, start, end)
                if not fallback.empty:
                    return fallback
            raise MarketDataError(f"{asset['name']} 在所选日期内没有行情")

        combined = pd.concat([cached, frame], ignore_index=True) if not cached.empty else frame
        combined["date"] = pd.to_datetime(combined["date"])
        combined = combined.sort_values("date").drop_duplicates("date", keep="last")
        combined.to_parquet(path, index=False)
        return self._slice(combined, start, end)

    @staticmethod
    def _slice(frame: pd.DataFrame, start: date, end: date) -> pd.DataFrame:
        dates = pd.to_datetime(frame["date"])
        mask = (dates.dt.date >= start) & (dates.dt.date <= end)
        return frame.loc[mask].sort_values("date").reset_index(drop=True)

    def _fetch_history(self, asset: dict[str, Any], start: date, end: date) -> pd.DataFrame:
        ak = self._akshare()
        symbol = _market_symbol(asset)
        start_date = start.strftime("%Y%m%d")
        end_date = end.strftime("%Y%m%d")
        errors: list[str] = []
        try:
            raw = ak.stock_zh_a_hist_tx(
                symbol=symbol, start_date=start_date, end_date=end_date, adjust="hfq", timeout=20
            )
            normalized = self.normalize_history(raw)
            if normalized.empty:
                raise MarketDataError("腾讯返回空行情")
            return normalized
        except Exception as exc:
            errors.append(f"腾讯: {exc}")

        try:
            if asset["asset_type"] == AssetType.A_STOCK.value:
                raw = ak.stock_zh_a_daily(
                    symbol=symbol, start_date=start_date, end_date=end_date, adjust="hfq"
                )
            elif asset["asset_type"] in {AssetType.ETF.value, AssetType.LOF.value}:
                raw = ak.fund_etf_hist_sina(symbol=symbol)
            elif asset["asset_type"] == AssetType.INDEX.value:
                raw = ak.stock_zh_index_daily(symbol=symbol)
            else:
                raise MarketDataError(f"不支持的资产类型 {asset['asset_type']}")
            normalized = self.normalize_history(raw)
            if normalized.empty:
                raise MarketDataError("新浪返回空行情")
            return normalized
        except Exception as exc:
            errors.append(f"新浪: {exc}")
            raise MarketDataError(f"{asset['name']} 行情下载失败；{'；'.join(errors)}") from exc

    @staticmethod
    def normalize_history(raw: pd.DataFrame) -> pd.DataFrame:
        if raw is None or raw.empty:
            return pd.DataFrame(columns=["date", "open", "close", "high", "low", "volume", "amount"])
        aliases = {
            "日期": "date", "date": "date", "开盘": "open", "open": "open", "收盘": "close", "close": "close",
            "最高": "high", "high": "high", "最低": "low", "low": "low", "成交量": "volume", "volume": "volume",
            "成交额": "amount", "amount": "amount",
        }
        frame = raw.rename(columns={column: aliases.get(column, column) for column in raw.columns}).copy()
        required = ["date", "open", "close", "high", "low"]
        missing = [column for column in required if column not in frame]
        if missing:
            raise MarketDataError(f"行情字段缺失：{', '.join(missing)}")
        for optional in ("volume", "amount"):
            if optional not in frame:
                frame[optional] = 0
        frame = frame[["date", "open", "close", "high", "low", "volume", "amount"]]
        frame["date"] = pd.to_datetime(frame["date"], errors="coerce")
        for column in frame.columns[1:]:
            frame[column] = pd.to_numeric(frame[column], errors="coerce")
        return frame.dropna(subset=["date", "close"]).sort_values("date").drop_duplicates("date", keep="last")

    def load_price_matrix(
        self,
        positions: list[PortfolioPosition],
        benchmark_id: str,
        start: date,
        end: date,
        progress: Callable[[int, str], None] | None = None,
    ) -> tuple[pd.DataFrame, pd.Series, list[dict[str, Any]]]:
        series: list[pd.Series] = []
        assets: list[dict[str, Any]] = []
        total = len(positions) + 1
        for index, position in enumerate(positions):
            asset = self.database.get_asset(position.asset_id)
            if not asset:
                raise MarketDataError(f"找不到资产 {position.asset_id}")
            history = self.get_history(position.asset_id, start, end)
            prices = history.set_index("date")["close"].rename(position.asset_id)
            series.append(prices)
            assets.append(asset)
            if progress:
                progress(5 + int(35 * (index + 1) / total), f"已载入 {asset['name']}")
        benchmark_asset = self.database.get_asset(benchmark_id)
        if not benchmark_asset:
            raise MarketDataError("找不到所选基准")
        benchmark_history = self.get_history(benchmark_id, start, end)
        benchmark = benchmark_history.set_index("date")["close"].rename(benchmark_id)
        matrix = pd.concat(series, axis=1).sort_index()
        return matrix, benchmark.sort_index(), assets
