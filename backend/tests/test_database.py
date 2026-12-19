import pytest

from app.database import create_database, DatabaseValidationError, PortfolioConflictError
from app.schemas import Asset, AssetType, PortfolioCreate


def test_asset_search_prioritizes_code_prefix(tmp_path):
    database = create_database(tmp_path / "portfolio.db")
    database.upsert_assets([
        Asset(id="ETF:510300", code="510300", name="沪深300ETF", asset_type=AssetType.ETF, exchange="SH"),
        Asset(id="ETF:510500", code="510500", name="中证500ETF", asset_type=AssetType.ETF, exchange="SH"),
        Asset(id="A_STOCK:000001", code="000001", name="510概念股", asset_type=AssetType.A_STOCK, exchange="SZ"),
    ])

    matches = database.search_assets("510")

    assert [item["code"] for item in matches[:2]] == ["510300", "510500"]
    assert matches[2]["name"] == "510概念股"


def test_portfolio_rejects_unknown_asset(tmp_path):
    database = create_database(tmp_path / "portfolio.db")
    with pytest.raises(DatabaseValidationError, match="不存在或已停用"):
        database.save_portfolio(PortfolioCreate(
            name="幽灵组合",
            positions=[{"asset_id": "A_STOCK:999999", "weight": 1}],
        ))


def test_portfolio_save_increments_version(tmp_path):
    database = create_database(tmp_path / "portfolio.db")
    database.upsert_assets([
        Asset(id="ETF:510300", code="510300", name="沪深300ETF", asset_type=AssetType.ETF, exchange="SH"),
    ])
    created = database.save_portfolio(PortfolioCreate(
        name="组合", positions=[{"asset_id": "ETF:510300", "weight": 1}],
    ))
    updated = database.save_portfolio(PortfolioCreate(
        name="组合2", positions=[{"asset_id": "ETF:510300", "weight": 1}],
    ), created.id)
    assert updated.version == created.version + 1
    with pytest.raises(PortfolioConflictError, match="修改"):
        database.save_portfolio(PortfolioCreate(
            name="组合3", positions=[{"asset_id": "ETF:510300", "weight": 1}],
        ), created.id, expected_version=created.version)
