from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Iterator

from .schemas import Asset, AssetType, Portfolio, PortfolioCreate


class Database:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.RLock()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self.path, timeout=30, check_same_thread=False)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA foreign_keys=ON")
        try:
            yield connection
            connection.commit()
        finally:
            connection.close()

    def initialize(self) -> None:
        with self.connect() as connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS assets (
                    id TEXT PRIMARY KEY,
                    code TEXT NOT NULL,
                    name TEXT NOT NULL,
                    asset_type TEXT NOT NULL,
                    exchange_code TEXT NOT NULL,
                    market_cap REAL,
                    active INTEGER NOT NULL DEFAULT 1,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_assets_search ON assets(code, name, asset_type, active);

                CREATE TABLE IF NOT EXISTS portfolios (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    positions_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    status TEXT NOT NULL,
                    progress INTEGER NOT NULL DEFAULT 0,
                    message TEXT,
                    result_path TEXT,
                    request_json TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS analysis_runs (
                    id TEXT PRIMARY KEY,
                    job_id TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    title TEXT NOT NULL,
                    summary_json TEXT NOT NULL,
                    result_path TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(job_id) REFERENCES jobs(id)
                );
                """
            )
        self.upsert_assets(
            [
                Asset(id="INDEX:000300", code="000300", name="沪深300", asset_type=AssetType.INDEX, exchange="CSI"),
                Asset(id="INDEX:000001", code="000001", name="上证指数", asset_type=AssetType.INDEX, exchange="SH"),
                Asset(id="INDEX:000905", code="000905", name="中证500", asset_type=AssetType.INDEX, exchange="CSI"),
                Asset(id="INDEX:000852", code="000852", name="中证1000", asset_type=AssetType.INDEX, exchange="CSI"),
                Asset(id="INDEX:399006", code="399006", name="创业板指", asset_type=AssetType.INDEX, exchange="SZ"),
            ]
        )

    def upsert_assets(self, assets: list[Asset]) -> None:
        now = datetime.now(UTC).isoformat()
        rows = [
            (asset.id, asset.code, asset.name, asset.asset_type.value, asset.exchange, asset.market_cap, int(asset.active), now)
            for asset in assets
        ]
        with self._lock, self.connect() as connection:
            connection.executemany(
                """
                INSERT INTO assets(id, code, name, asset_type, exchange_code, market_cap, active, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    code=excluded.code, name=excluded.name, exchange_code=excluded.exchange_code,
                    market_cap=excluded.market_cap, active=excluded.active, updated_at=excluded.updated_at
                """,
                rows,
            )

    def mark_inactive_except(self, asset_type: AssetType, ids: set[str]) -> None:
        if not ids:
            return
        placeholders = ",".join("?" for _ in ids)
        with self._lock, self.connect() as connection:
            connection.execute(
                f"UPDATE assets SET active=0 WHERE asset_type=? AND id NOT IN ({placeholders})",
                (asset_type.value, *ids),
            )

    def search_assets(self, query: str = "", asset_type: AssetType | None = None, limit: int = 30) -> list[dict[str, Any]]:
        clauses = ["active=1"]
        values: list[Any] = []
        order_values: list[Any] = []
        order_by = "asset_type, code"
        if query:
            clauses.append("(code LIKE ? OR name LIKE ?)")
            prefix = f"{query}%"
            values.extend([prefix, f"%{query}%"])
            order_by = "CASE WHEN code=? THEN 0 WHEN code LIKE ? THEN 1 WHEN name LIKE ? THEN 2 ELSE 3 END, asset_type, code"
            order_values.extend([query, prefix, prefix])
        if asset_type:
            clauses.append("asset_type=?")
            values.append(asset_type.value)
        values.extend(order_values)
        values.append(limit)
        with self.connect() as connection:
            rows = connection.execute(
                f"SELECT * FROM assets WHERE {' AND '.join(clauses)} ORDER BY {order_by} LIMIT ?", values
            ).fetchall()
        return [self._asset_row(row) for row in rows]

    def get_asset(self, asset_id: str) -> dict[str, Any] | None:
        with self.connect() as connection:
            row = connection.execute("SELECT * FROM assets WHERE id=?", (asset_id,)).fetchone()
        return self._asset_row(row) if row else None

    def asset_count(self) -> int:
        with self.connect() as connection:
            return int(connection.execute("SELECT COUNT(*) FROM assets WHERE active=1 AND asset_type != 'INDEX'").fetchone()[0])

    @staticmethod
    def _asset_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"], "code": row["code"], "name": row["name"],
            "asset_type": row["asset_type"], "exchange": row["exchange_code"],
            "market_cap": row["market_cap"], "active": bool(row["active"]), "updated_at": row["updated_at"],
        }

    def list_portfolios(self) -> list[Portfolio]:
        with self.connect() as connection:
            rows = connection.execute("SELECT * FROM portfolios ORDER BY updated_at DESC").fetchall()
        return [self._portfolio_row(row) for row in rows]

    def get_portfolio(self, portfolio_id: str) -> Portfolio | None:
        with self.connect() as connection:
            row = connection.execute("SELECT * FROM portfolios WHERE id=?", (portfolio_id,)).fetchone()
        return self._portfolio_row(row) if row else None

    def save_portfolio(self, payload: PortfolioCreate, portfolio_id: str | None = None) -> Portfolio:
        now = datetime.now(UTC).isoformat()
        portfolio_id = portfolio_id or str(uuid.uuid4())
        existing = self.get_portfolio(portfolio_id)
        created_at = existing.created_at.isoformat() if existing else now
        positions_json = json.dumps([item.model_dump(mode="json") for item in payload.positions], ensure_ascii=False)
        with self._lock, self.connect() as connection:
            connection.execute(
                """
                INSERT INTO portfolios(id, name, positions_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET name=excluded.name, positions_json=excluded.positions_json, updated_at=excluded.updated_at
                """,
                (portfolio_id, payload.name, positions_json, created_at, now),
            )
        result = self.get_portfolio(portfolio_id)
        assert result is not None
        return result

    def delete_portfolio(self, portfolio_id: str) -> bool:
        with self._lock, self.connect() as connection:
            cursor = connection.execute("DELETE FROM portfolios WHERE id=?", (portfolio_id,))
        return cursor.rowcount > 0

    @staticmethod
    def _portfolio_row(row: sqlite3.Row) -> Portfolio:
        return Portfolio(
            id=row["id"], name=row["name"], positions=json.loads(row["positions_json"]),
            created_at=row["created_at"], updated_at=row["updated_at"],
        )

    def create_job(self, kind: str, request: dict[str, Any]) -> str:
        job_id = str(uuid.uuid4())
        now = datetime.now(UTC).isoformat()
        with self.connect() as connection:
            connection.execute(
                "INSERT INTO jobs(id, kind, status, progress, request_json, created_at, updated_at) VALUES (?, ?, 'PENDING', 0, ?, ?, ?)",
                (job_id, kind, json.dumps(request, ensure_ascii=False), now, now),
            )
        return job_id

    def update_job(self, job_id: str, **changes: Any) -> None:
        allowed = {"status", "progress", "message", "result_path"}
        updates = {key: value for key, value in changes.items() if key in allowed}
        updates["updated_at"] = datetime.now(UTC).isoformat()
        sql = ", ".join(f"{key}=?" for key in updates)
        with self._lock, self.connect() as connection:
            connection.execute(f"UPDATE jobs SET {sql} WHERE id=?", (*updates.values(), job_id))

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self.connect() as connection:
            row = connection.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        return dict(row) if row else None

    def list_runs(self, limit: int = 30) -> list[dict[str, Any]]:
        with self.connect() as connection:
            rows = connection.execute("SELECT * FROM analysis_runs ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        return [dict(row) | {"summary": json.loads(row["summary_json"])} for row in rows]

    def save_run(self, job_id: str, kind: str, title: str, summary: dict[str, Any], result_path: str) -> str:
        run_id = str(uuid.uuid4())
        with self.connect() as connection:
            connection.execute(
                "INSERT INTO analysis_runs(id, job_id, kind, title, summary_json, result_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (run_id, job_id, kind, title, json.dumps(summary, ensure_ascii=False), result_path, datetime.now(UTC).isoformat()),
            )
        return run_id


def create_database(path: Path) -> Database:
    database = Database(path)
    database.initialize()
    return database
