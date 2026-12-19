from __future__ import annotations

import os
import re
import tempfile
from pathlib import Path


def main() -> None:
    project_root = Path(__file__).resolve().parents[1]
    dist = project_root / "frontend" / "dist"
    if not (dist / "index.html").exists():
        raise SystemExit("frontend/dist 不存在，请先运行 make build")

    with tempfile.TemporaryDirectory(prefix="portfolio-smoke-") as temporary:
        os.environ["PORTFOLIO_DATA_DIR"] = temporary
        os.environ["PORTFOLIO_AUTO_REFRESH_ASSETS"] = "false"
        os.environ["PORTFOLIO_FRONTEND_DIST"] = str(dist)

        from fastapi.testclient import TestClient

        from app import main as app_main

        with TestClient(app_main.app) as client:
            health = client.get("/api/health")
            assert health.status_code == 200, health.text
            root = client.get("/")
            assert root.status_code == 200, root.text
            assert "text/html" in root.headers.get("content-type", "")
            assert "<div id=\"root\">" in root.text

            asset_paths = re.findall(r'(/assets/[^"\']+)', root.text)
            assert asset_paths, "index.html 未包含前端静态资源"
            asset = client.get(asset_paths[0])
            assert asset.status_code == 200, asset.text
            assert "text/html" not in asset.headers.get("content-type", "")

            deep_link = client.get("/portfolios/example")
            assert deep_link.status_code == 200, deep_link.text
            assert "text/html" in deep_link.headers.get("content-type", "")

            traversal = client.get("/%2e%2e/backend/app/main.py")
            assert traversal.status_code == 200
            assert "text/html" in traversal.headers.get("content-type", "")
            assert "FastAPI" not in traversal.text

    print("production smoke ok")


if __name__ == "__main__":
    main()
