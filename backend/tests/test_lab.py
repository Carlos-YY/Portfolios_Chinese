import time

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app import main
from app.database import create_database
from app.schemas import LabRequest
from app.services.data_service import MarketDataError, MarketDataService
from app.services.jobs import JobManager
from app.services.lab import prepare_lab


@pytest.fixture
def panel(tmp_path, monkeypatch):
    db = create_database(tmp_path / 'lab.db')
    service = MarketDataService(db, tmp_path / 'prices')
    dates = pd.bdate_range('2021-01-01', periods=180)
    frames = {
        'INDEX:000300': pd.DataFrame({'date': dates, 'close': range(100, 280)}),
        'INDEX:000905': pd.DataFrame({'date': dates, 'close': range(200, 380)}).drop(15),
    }
    monkeypatch.setattr(service, 'get_history', lambda asset, start, end: frames[asset])
    request = LabRequest(name='样本', start_date='2021-01-01', end_date='2021-12-31',
                         positions=[{'asset_id': code, 'weight': 0.5} for code in frames])
    return service, request, frames


def test_panel_uses_only_observed_prices_and_preserves_order(panel):
    service, request, frames = panel
    frames['INDEX:000300'].loc[16, 'close'] = 0
    result = prepare_lab(service, request, lambda *_: None)
    assert len(result['dates']) == 178
    assert result['prices'][15] == [117, 217]
    assert [p['name'] for p in result['positions']] == ['沪深300', '中证500']
    assert len(result['warnings']) == 2


def test_panel_insufficient_or_missing_month(panel):
    service, request, frames = panel
    frame = frames['INDEX:000300']
    frames['INDEX:000300'] = frame[frame.date.dt.month != 4]
    with pytest.raises(MarketDataError, match='整月'):
        prepare_lab(service, request, lambda *_: None)
    frames['INDEX:000300'] = frame.iloc[:60]
    with pytest.raises(MarketDataError, match='65'):
        prepare_lab(service, request, lambda *_: None)


def test_lab_api_shares_one_panel_without_polluting_analysis_history(panel, tmp_path, monkeypatch):
    service, request, _ = panel
    monkeypatch.setattr(main.settings, 'auto_refresh_assets', False)
    monkeypatch.setattr(main, 'database', service.database)
    monkeypatch.setattr(main, 'market_data', service)
    monkeypatch.setattr(main, 'jobs', JobManager(service.database, tmp_path))
    with TestClient(main.app) as client:
        payload = request.model_dump(mode='json')
        assert client.post('/api/lab', json={**payload, 'end_date': '2020-01-01'}).status_code == 422
        response = client.post('/api/lab', json=payload)
        assert response.status_code == 202
        url = '/api/jobs/' + response.json()['job_id']
        for _ in range(100):
            job = client.get(url).json()
            if job['status'] not in ('PENDING', 'RUNNING'):
                break
            time.sleep(0.01)
        assert job['status'] == 'COMPLETED'
        assert not job['result']['demo']
        assert len(job['result']['prices']) == 179
        assert client.get('/api/runs').json() == []
