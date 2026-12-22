from __future__ import annotations

import json
import logging
import os
import random
import threading
import time
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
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
        self._cache_locks: dict[str, threading.Lock] = {}
        self._cache_locks_guard = threading.Lock()

    def _cache_lock(self, path: Path) -> threading.Lock:
        key = str(path.resolve())
        with self._cache_locks_guard:
            return self._cache_locks.setdefault(key, threading.Lock())

    @staticmethod
    def _merge_ranges(ranges: list[tuple[date, date]]) -> list[tuple[date, date]]:
        merged: list[tuple[date, date]] = []
        for start, end in sorted(ranges):
            if start > end:
                continue
            if merged and start <= merged[-1][1] + timedelta(days=1):
                merged[-1] = (merged[-1][0], max(merged[-1][1], end))
            else:
                merged.append((start, end))
        return merged

    @classmethod
    def _missing_ranges(
        cls,
        start: date,
        end: date,
        covered: list[tuple[date, date]],
    ) -> list[tuple[date, date]]:
        missing: list[tuple[date, date]] = []
        cursor = start
        for covered_start, covered_end in cls._merge_ranges(covered):
            if covered_end < cursor:
                continue
            if covered_start > end:
                break
            if covered_start > cursor:
                gap_end = min(end, covered_start - timedelta(days=1))
                if cursor <= gap_end:
                    missing.append((cursor, gap_end))
            cursor = max(cursor, covered_end + timedelta(days=1))
            if cursor > end:
                break
        if cursor <= end:
            missing.append((cursor, end))
        return missing

    @staticmethod
    def _atomic_write_parquet(frame: pd.DataFrame, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        try:
            frame.to_parquet(temporary, index=False)
            os.replace(temporary, path)
        finally:
            if temporary.exists():
                temporary.unlink(missing_ok=True)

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
                        time.sleep(0.6 * (2**attempt) + random.uniform(0, 0.2))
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
        with self._cache_lock(path):
            cached = pd.DataFrame()
            if path.exists():
                try:
                    cached = pd.read_parquet(path)
                except Exception as exc:  # A partially written or externally corrupted cache.
                    logger.warning("Cache for %s is unreadable: %s", asset_id, exc)
                    corrupted = path.with_suffix(f".corrupt-{int(time.time())}.parquet")
                    try:
                        path.replace(corrupted)
                    except OSError:
                        path.unlink(missing_ok=True)
            if not cached.empty:
                cached["date"] = pd.to_datetime(cached["date"])

            metadata_path = path.with_suffix(".meta.json")
            metadata: dict[str, Any] = {}
            if metadata_path.exists():
                try:
                    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    metadata = {}

            # Coverage is persisted as exact date ranges (including provider
            # holidays that legitimately returned no rows). Older cache files
            # fall back to their observed date span.
            if cached.empty:
                coverage: list[tuple[date, date]] = []
            else:
                recorded = metadata.get("coverage_ranges")
                if isinstance(recorded, list) and recorded:
                    try:
                        coverage = [
                            (date.fromisoformat(item[0]), date.fromisoformat(item[1]))
                            for item in recorded
                        ]
                    except (TypeError, ValueError, IndexError):
                        coverage = [
                            (cached["date"].min().date(), cached["date"].max().date())
                        ]
                else:
                    coverage = [(cached["date"].min().date(), cached["date"].max().date())]

            # Every feature (backtest, optimization, laboratory, ...) goes
            # through this method. Reuse all covered ranges and request only
            # the gaps between them, not the full requested history again.
            missing_ranges = [(start, end)] if force else self._missing_ranges(start, end, coverage)
            if not missing_ranges and not cached.empty:
                return self._slice(cached, start, end)

            fetched: list[pd.DataFrame] = []
            providers: list[str] = []
            for range_start, range_end in missing_ranges:
                frame, provider = self._fetch_history(asset, range_start, range_end)
                if frame.empty:
                    continue
                # Sina's fund endpoint does not accept a date range. Clip it to
                # the missing edge before merging into the saved panel.
                frame = frame.copy()
                frame["date"] = pd.to_datetime(frame["date"])
                frame = frame.loc[
                    (frame["date"].dt.date >= range_start) & (frame["date"].dt.date <= range_end)
                ]
                if not frame.empty:
                    fetched.append(frame)
                    providers.append(provider)

            if not fetched:
                if not cached.empty:
                    fallback = self._slice(cached, start, end)
                    if not fallback.empty:
                        return fallback
                raise MarketDataError(f"{asset['name']} 在所选日期内没有行情")

            frame = pd.concat(fetched, ignore_index=True)
            combined = pd.concat([cached, frame], ignore_index=True) if not cached.empty else frame
            combined["date"] = pd.to_datetime(combined["date"])
            combined = combined.sort_values("date").drop_duplicates("date", keep="last")
            self._atomic_write_parquet(combined, path)
            coverage = self._merge_ranges([*coverage, *missing_ranges])
            metadata = json.dumps({
                "asset_id": asset_id,
                "provider": providers[-1],
                "adjust": "hfq",
                "fetched_at": datetime.now(UTC).isoformat(),
                "rows": int(len(combined)),
                "start": combined["date"].min().strftime("%Y-%m-%d"),
                "end": combined["date"].max().strftime("%Y-%m-%d"),
                "fetched_ranges": [
                    [range_start.isoformat(), range_end.isoformat()]
                    for range_start, range_end in missing_ranges
                ],
                "coverage_ranges": [
                    [range_start.isoformat(), range_end.isoformat()]
                    for range_start, range_end in coverage
                ],
            }, ensure_ascii=False)
            temporary_metadata = metadata_path.with_name(
                f".{metadata_path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
            )
            try:
                temporary_metadata.write_text(metadata, encoding="utf-8")
                os.replace(temporary_metadata, metadata_path)
            finally:
                if temporary_metadata.exists():
                    temporary_metadata.unlink(missing_ok=True)
            return self._slice(combined, start, end)

    @staticmethod
    def _slice(frame: pd.DataFrame, start: date, end: date) -> pd.DataFrame:
        dates = pd.to_datetime(frame["date"])
        mask = (dates.dt.date >= start) & (dates.dt.date <= end)
        return frame.loc[mask].sort_values("date").reset_index(drop=True)

    @staticmethod
    def _history_first_date(history: pd.DataFrame | None) -> date | None:
        if history is None or history.empty or "date" not in history:
            return None
        dates = pd.to_datetime(history["date"], errors="coerce").dropna()
        return dates.min().date() if not dates.empty else None

    def _cached_first_date(self, asset: dict[str, Any]) -> date | None:
        path = self._cache_path(asset)
        if not path.exists():
            return None
        try:
            cached = pd.read_parquet(path, columns=["date"])
        except Exception:
            return None
        return self._history_first_date(cached)

    def listing_date(
        self, asset: dict[str, Any], fallback: date | None = None, start: date | None = None,
    ) -> date | None:
        """Find the earliest quote date for an asset, including before a requested window."""
        earliest = fallback
        cached = self._cached_first_date(asset)
        if cached is not None and (earliest is None or cached < earliest):
            earliest = cached
        if start is not None and earliest is not None and earliest <= start:
            return earliest
        if start is not None:
            try:
                probe = self.get_history(asset["id"], date(1990, 1, 1), start)
                first = self._history_first_date(probe)
            except MarketDataError:
                first = None
            if first is not None and (earliest is None or first < earliest):
                earliest = first
            if earliest is not None and earliest <= start:
                return earliest
        if earliest is None:
            try:
                history = self.get_history(asset["id"], date(1990, 1, 1), date.today())
                first = self._history_first_date(history)
            except MarketDataError:
                first = None
            if first is not None:
                earliest = first
        return earliest

    def load_history(self, asset: dict[str, Any], start: date, end: date) -> pd.DataFrame:
        """Load a history and identify the asset when its data cannot be read."""
        try:
            return self.get_history(asset["id"], start, end)
        except MarketDataError as exc:
            listing = self.listing_date(asset, start=start)
            if listing is not None and listing > start:
                raise MarketDataError(f"{asset['code']} 上市时间为：{listing.isoformat()}") from exc
            label = listing.isoformat() if listing else "未知"
            raise MarketDataError(f"{asset['code']} 上市时间为：{label}；{exc}") from exc

    def check_start_coverage(
        self, entries: list[tuple[dict[str, Any], pd.DataFrame]], start: date,
    ) -> None:
        dated: list[tuple[dict[str, Any], date]] = []
        for asset, history in entries:
            first = self._history_first_date(history)
            if first is None:
                listing = self.listing_date(asset, start=start)
                label = listing.isoformat() if listing else "未知"
                raise MarketDataError(f"{asset['code']} 上市时间为：{label}")
            dated.append((asset, first))
        if not dated:
            return
        market_first = min(first for _, first in dated)
        # A start on a weekend or holiday moves the first quote forward. Only
        # treat the earliest series as a listing candidate when the gap is too
        # large to be a normal market closure.
        check_earliest = market_first > start and (market_first - start).days > 14
        checked_earliest = False
        offenders: list[tuple[str, date]] = []
        for asset, first in dated:
            should_check = first > market_first
            if check_earliest and first == market_first and not checked_earliest:
                should_check = True
                checked_earliest = True
            if not should_check:
                continue
            listing = self.listing_date(asset, fallback=first, start=start)
            if listing is not None and listing > start:
                offenders.append((asset["code"], listing))
        if offenders:
            raise MarketDataError(
                "；".join(f"{code} 上市时间为：{listing.isoformat()}" for code, listing in offenders)
            )

    def _fetch_history(self, asset: dict[str, Any], start: date, end: date) -> tuple[pd.DataFrame, str]:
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
            return normalized, "tencent"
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
            return normalized, "sina"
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
        normalized = frame.dropna(subset=["date", "close"]).sort_values("date").drop_duplicates("date", keep="last")
        if not normalized.empty and (
            not np.isfinite(normalized["close"].to_numpy()).all()
            or (normalized["close"] <= 0).any()
        ):
            raise MarketDataError("行情包含非正或无效收盘价")
        return normalized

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
        entries: list[tuple[dict[str, Any], pd.DataFrame]] = []
        total = len(positions) + 1
        for index, position in enumerate(positions):
            asset = self.database.get_asset(position.asset_id)
            if not asset:
                raise MarketDataError(f"找不到资产 {position.asset_id}")
            history = self.load_history(asset, start, end)
            prices = history.set_index("date")["close"].rename(position.asset_id)
            series.append(prices)
            assets.append(asset)
            entries.append((asset, history))
            if progress:
                progress(5 + int(35 * (index + 1) / total), f"已载入 {asset['name']}")
        benchmark_asset = self.database.get_asset(benchmark_id)
        if not benchmark_asset:
            raise MarketDataError("找不到所选基准")
        benchmark_history = self.load_history(benchmark_asset, start, end)
        benchmark = benchmark_history.set_index("date")["close"].rename(benchmark_id)
        entries.append((benchmark_asset, benchmark_history))
        self.check_start_coverage(entries, start)
        matrix = pd.concat(series, axis=1).sort_index()
        return matrix, benchmark.sort_index(), assets
