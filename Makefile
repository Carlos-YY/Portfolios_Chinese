PYTHON := .venv/bin/python
PIP := .venv/bin/pip

.PHONY: install dev backend frontend test build serve

install:
	/opt/homebrew/bin/python3.12 -m venv .venv
	$(PIP) install -e "backend[dev]"
	cd frontend && npm install

dev:
	@trap 'kill 0' EXIT; $(PYTHON) -m uvicorn app.main:app --app-dir backend --reload --port 8000 & cd frontend && npm run dev

backend:
	$(PYTHON) -m uvicorn app.main:app --app-dir backend --reload --port 8000

frontend:
	cd frontend && npm run dev

test:
	$(PYTHON) -m pytest backend/tests
	cd frontend && npm run test -- --run

build:
	cd frontend && npm run build

serve:
	$(PYTHON) -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000

