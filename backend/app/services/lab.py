"""A common, unfilled panel for entry studies, blind replays and holding diagnostics."""
from collections.abc import Callable
from typing import Any

import numpy as np
import pandas as pd

from ..schemas import LabRequest
from .data_service import MarketDataError, MarketDataService


def prepare_lab(market: MarketDataService, request: LabRequest, progress: Callable[[int, str], None]) -> dict[str, Any]:
    columns = []
    positions = []
    warnings = []
    entries = []
    count = len(request.positions)
    total = sum(p.weight for p in request.positions)
    for i, p in enumerate(request.positions):
        asset = market.database.get_asset(p.asset_id)
        if not asset:
            raise MarketDataError("组合含未知标的，请重新同步资产库")
        progress(5 + 80 * i // count, f"正在读取 {asset['name']} · {i + 1}/{count}")
        history = market.load_history(asset, request.start_date, request.end_date)
        series = history.set_index('date')['close'].rename(p.asset_id).sort_index()
        valid = series.where(np.isfinite(series) & (series > 0))
        if valid.isna().any():
            warnings.append(f"{asset['name']} 排除 {valid.isna().sum()} 条无效价格")
        columns.append(valid)
        entries.append((asset, history))
        positions.append({"asset_id": p.asset_id, "code": asset['code'], "name": asset['name'],
                          "asset_type": asset['asset_type'], "weight": p.weight / total})

    market.check_start_coverage(entries, request.start_date)
    progress(90, "对齐所有资产的真实报价日期")
    panel = pd.concat(columns, axis=1, sort=True)
    common = panel.dropna()
    if len(common) < 65:
        raise MarketDataError(f"仅有 {len(common)} 个共同报价日，至少需要 65 天。请扩大区间或移除上市较晚的标的。")
    if len(common) < len(panel):
        warnings.append(f"剔除 {len(panel) - len(common)} 个报价不齐的日期，未用前值填充。")
    months = common.index.to_period('M').unique()
    if len(months) != months[-1].ordinal - months[0].ordinal + 1:
        raise MarketDataError("共同报价缺少整月数据，请缩短区间或调整组合后再试。")
    return {"demo": False, "name": request.name, "positions": positions, "warnings": warnings,
            "dates": common.index.strftime('%Y-%m-%d').tolist(), "prices": common.to_numpy(dtype=float).tolist()}
