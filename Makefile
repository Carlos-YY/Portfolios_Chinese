PYTHON := .venv/bin/python
PIP := .venv/bin/pip
PYTHON_BOOTSTRAP ?= python3.12
NPM ?= npm

.PHONY: install dev backend frontend test coverage build serve smoke verify

install:
	$(PYTHON_BOOTSTRAP) -c "import sys; assert (3, 12) <= sys.version_info[:2] < (3, 14), '需要 Python 3.12 或 3.13'"
	$(PYTHON_BOOTSTRAP) -m venv .venv
	$(PIP) install -e "backend[dev]"
	cd frontend && $(NPM) ci

dev:
	@trap 'kill 0' EXIT; $(PYTHON) -m uvicorn app.main:app --app-dir backend --reload --port 8000 & cd frontend && npm run dev

backend:
	$(PYTHON) -m uvicorn app.main:app --app-dir backend --reload --port 8000

frontend:
	cd frontend && npm run dev

test:
	PYTHONPATH=backend $(PYTHON) -m pytest backend/tests
	cd frontend && npm run test -- --run

coverage:
	PYTHONPATH=backend $(PYTHON) -m pytest backend/tests --cov=backend/app --cov-report=term-missing --cov-fail-under=80
	cd frontend && $(NPM) run test -- --run --coverage

build:
	cd frontend && npm run build

serve:
	$(PYTHON) -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000

smoke:
	PYTHONPATH=backend $(PYTHON) scripts/smoke_production.py

verify: coverage build smoke
	cd frontend && $(NPM) run test:e2e
	PYTHONPATH=backend $(PYTHON) -m compileall -q backend/app
	git diff --check
