"""부품수량 예측 점검(2026-12-20 사용자: 예측 점수를 보이고, 계속 볼 수 있게).

한 해 부품 사용량(교체 + 단순교체) 예측이 실제와 얼마나 맞았는지 해마다 쌓아 보여 준다.

- 당시 예측(live): 부품수량 화면이 내년 예측을 계산할 때마다 그 해 몫을 저장한다. 그해 1월 1일이 지나면 더 고치지 않는다
  → "그해가 시작되기 전 마지막 예측"이 남는다. 앞으로 해마다 저절로 쌓인다.
- 되짚기(backtest): 당시 예측이 없는 지난해는 그 전해 12월 31일까지의 기록만으로 지금 다시 예측한다(psd/demand.py as_of).
  기록이 바뀌면(업로드·되돌리기) 다시 계산한다.
- 실제: 그해 기록의 교체 + 단순교체 수. 기록이 그해 말까지 다 왔을 때만 오차를 낸다(덜 온 해는 "지금까지"만).

부품 하나하나는 해마다 몇 건뿐이라 흔들림이 커서, 합계(전체·업체별)로만 점검한다.
"""
from __future__ import annotations

import threading
from collections import Counter
from datetime import date, datetime

from sqlalchemy import select

from psd.demand import USES

_lock = threading.Lock()


def _key(session) -> str:
    from psd.calibrate import data_version

    return repr(data_version(session, date(2000, 1, 1)))[:300]


def _pred(fc: dict) -> dict:
    return {scope: dict(b["next"]["uses"]) for scope, b in fc["totals"].items()}


def save_live(session, fc: dict, today: date | None = None) -> None:
    """화면이 낸 내년 예측을 저장(그해가 시작되기 전까지만 고친다). 실패해도 화면엔 지장 없게 부르는 쪽에서 감싼다."""
    from psd.models import ForecastCheck

    today = today or date.today()
    y = fc["year"]
    if today >= date(y, 1, 1) or y != today.year + 1:
        return
    row = session.execute(select(ForecastCheck).where(ForecastCheck.target_year == y, ForecastCheck.kind == "live")).scalars().first()
    if row is None:
        row = ForecastCheck(target_year=y, kind="live")
        session.add(row)
    row.as_of, row.made_at, row.data_key, row.predicted = fc["data_end"], datetime.now().replace(microsecond=0), "", _pred(fc)
    session.commit()


def actuals(session) -> tuple[dict[int, dict[str, int]], date | None, date | None]:
    """연도 → {범위: 교체 + 단순교체 수}, 첫 기록 날, 마지막 기록 날."""
    from psd.models import ReplacementPart, ReplacementRecord
    from psd.stations import STATION_BY_ID

    out: dict[int, Counter] = {}
    first = last = None
    for sid, d, action in session.execute(
            select(ReplacementRecord.station_id, ReplacementRecord.replaced_on, ReplacementRecord.action)
            .join(ReplacementPart, ReplacementPart.record_id == ReplacementRecord.id)):
        first = d if first is None or d < first else first
        last = d if last is None or d > last else last
        if action not in USES:
            continue
        c = out.setdefault(d.year, Counter())
        c["전체"] += 1
        v = STATION_BY_ID[sid].vendor if sid in STATION_BY_ID else ""
        if v:
            c[v] += 1
    return {y: dict(c) for y, c in out.items()}, first, last


def _backtests(session, years: list[int]) -> None:
    """years의 되짚기를 (기록이 바뀌었으면) 다시 계산해 저장."""
    from psd.demand import forecast
    from psd.models import ForecastCheck

    key = _key(session)
    have = {r.target_year: r for r in session.execute(select(ForecastCheck).where(ForecastCheck.kind == "backtest")).scalars()}
    for y in years:
        row = have.get(y)
        if row is not None and row.data_key == key:
            continue
        fc = forecast(session, y, as_of=date(y - 1, 12, 31))
        if row is None:
            row = ForecastCheck(target_year=y, kind="backtest")
            session.add(row)
        row.as_of, row.made_at, row.data_key, row.predicted = fc["data_end"], datetime.now().replace(microsecond=0), key, _pred(fc)
    session.commit()


def check(session, today: date | None = None) -> dict:
    """해마다 예측 vs 실제. rows: 오래된 해부터 {year, kind, as_of, predicted, actual, complete, error(범위별 %), inside(80% 범위 안)}."""
    from psd.models import ForecastCheck
    from psd.stations import VENDORS

    today = today or date.today()
    act, first, last = actuals(session)
    if first is None:
        return {"rows": [], "data_end": None, "scopes": ["전체", *VENDORS]}
    # 되짚기: 그 전해에 기록이 있고, 그해가 지금까지 와 있는 해(첫 기록 다음 해 ~ 마지막 기록 해)
    years = list(range(first.year + 1, last.year + 1))
    with _lock:
        live = {r.target_year: r for r in session.execute(select(ForecastCheck).where(ForecastCheck.kind == "live")).scalars()}
        _backtests(session, [y for y in years if y not in live])
        back = {r.target_year: r for r in session.execute(select(ForecastCheck).where(ForecastCheck.kind == "backtest")).scalars()}
    rows = []
    for y in sorted(set(years) | set(live)):
        r = live.get(y) or back.get(y)
        if r is None:
            continue
        complete = last >= date(y, 12, 31) or (y < last.year)
        a = act.get(y, {}) if y <= last.year else None
        err, inside = {}, {}
        if complete and a is not None:
            for scope, p in r.predicted.items():
                n = a.get(scope, 0)
                err[scope] = round((p["mean"] - n) / n * 100, 1) if n else None
                inside[scope] = p["lo"] <= n <= p["hi"]
        rows.append({"year": y, "kind": r.kind, "as_of": r.as_of, "predicted": r.predicted, "actual": a,
                     "complete": complete, "error": err, "inside": inside})
    return {"rows": rows, "data_end": last, "scopes": ["전체", *VENDORS]}
