"""부품수량 예측 점검(2026-12-20, psd/forecast_check.py). 개발 DB를 쓴다 — 저장한 시험 줄은 끝에 지운다."""
from datetime import date

import pytest
from sqlalchemy import select

from psd import forecast_check
from psd.db import get_session
from psd.demand import forecast
from psd.models import ForecastCheck


@pytest.fixture(scope="module", autouse=True)
def table():
    from psd.api import _ensure_weather_table

    _ensure_weather_table()


def test_as_of_forecast_sees_only_records_until_that_day():
    with get_session() as s:
        acts, first, last = forecast_check.actuals(s)
        if first is None or last.year - first.year < 2:
            pytest.skip("기록이 2년 넘게 있어야 함")
        y = first.year + 2
        fc = forecast(s, y, as_of=date(y - 1, 12, 31), n_sims=50)
        assert fc["year"] == y and fc["data_end"] <= date(y - 1, 12, 31)
        assert fc["totals"]["전체"]["next"]["uses"]["mean"] > 0


def test_check_compares_with_actual_only_for_finished_years():
    with get_session() as s:
        r = forecast_check.check(s)
        if not r["rows"]:
            pytest.skip("기록 없음")
        last = date.fromisoformat(str(r["data_end"]))
        for row in r["rows"]:
            assert row["complete"] == (row["year"] < last.year or last >= date(row["year"], 12, 31))
            if row["complete"]:
                n = row["actual"]["전체"]
                assert row["error"]["전체"] == pytest.approx((row["predicted"]["전체"]["mean"] - n) / n * 100, abs=0.1)
            else:
                assert row["error"] == {}


def test_live_forecast_is_kept_until_the_year_starts():
    fc = {"year": 2031, "data_end": date(2030, 5, 1), "totals": {"전체": {"next": {"uses": {"mean": 10.0, "lo": 8, "hi": 12}}}}}
    with get_session() as s:
        try:
            forecast_check.save_live(s, fc, today=date(2030, 6, 1))
            forecast_check.save_live(s, {**fc, "totals": {"전체": {"next": {"uses": {"mean": 11.0, "lo": 9, "hi": 13}}}}}, today=date(2030, 12, 1))
            forecast_check.save_live(s, {**fc, "totals": {"전체": {"next": {"uses": {"mean": 99.0, "lo": 1, "hi": 200}}}}}, today=date(2031, 1, 2))
            rows = s.execute(select(ForecastCheck).where(ForecastCheck.target_year == 2031)).scalars().all()
            assert len(rows) == 1 and rows[0].predicted["전체"]["mean"] == 11.0  # 그해가 시작된 뒤엔 안 고침
        finally:
            for r in s.execute(select(ForecastCheck).where(ForecastCheck.target_year == 2031)).scalars():
                s.delete(r)
            s.commit()
