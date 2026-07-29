from app.database import create_database
from app.schemas import Asset, AssetType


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
