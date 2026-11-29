"""문·부품의 현재 상태 — 앞으로 6개월 안에 고장 날 가능성 (2026-11-28 화면 정리).

예전(설계_v2.md 6-3)엔 예정일(설치일 + 주기)까지 남은 기간으로 빨강(6개월 이하)·노랑(1년 이하)을 정했다. 그런데 현장은 고장이 나야
교체하고, 주기가 평균 수명이라 절반쯤은 원래 예정일을 넘긴다 — "교체 임박 · 856일 지남"인 부품이 수백 개 쌓여 할 일이 되지 않았다.
그래서 같은 수명 모델(psd/calibrate.py, 내년 예산 psd/demand.py와 같은 것)로 "지금 나이까지 버틴 이 부품이 앞으로 6개월 안에
고장 날 가능성"을 내고 그것으로 나눈다:

    빨강 = 높음(가능성 ≥ high_prob, 기본 25%) > 노랑 = 보통(≥ mid_prob, 기본 10%) > 초록 = 낮음 > 확인_필요 = 기록 부족

- 기록 부족: 그 장애부위의 전 역 고장이 MIN_KNOWN_FAILURES건 안 되면 수명이 사전값(공식·10년)뿐이라 가능성을 믿기 어렵다.
- 상태 코드(빨강·노랑·확인_필요·초록)는 API·보고서와 맞추려고 그대로 두고, 화면 글자만 높음·보통·기록 부족·낮음으로 바꿨다.
- 예정일(due)은 참고로 남긴다(부품 상세 화면).
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from psd.calibrate import MAX_YEARS, Calibrated, calibration_map, current_ages, data_version, fail_prob
from psd.models import CycleResult, Part

RANK = {"빨강": 0, "노랑": 1, "초록": 2, "확인_필요": 3}  # 기록 부족은 맨 뒤(가능성을 믿기 어려워 챙길 순서로는 뒤)
HORIZON_YEARS = 0.5  # 앞으로 6개월
MIN_KNOWN_FAILURES = 10  # 장애부위 전 역 고장이 이보다 적으면 "기록 부족"


@dataclass(frozen=True)
class UnitStatus:
    part_id: int
    station_id: int
    door_id: int | None
    part_type_code: str
    install_date: date
    has_record: bool
    cycle: CycleResult
    due: date
    days_left: int
    status: str
    cal: Calibrated | None = None  # 기록 반영 주기(psd/calibrate.py). 없으면 날씨 공식 주기 그대로
    prob: float = 0.0  # 앞으로 6개월 안 고장 가능성(0~1)
    age: float = 0.0  # 지금 가상 나이(년)
    known: bool = True  # False면 기록 부족

    @property
    def due_lo(self) -> date | None:
        """예정일 범위 앞 끝: 설치일 + 주기 80% 범위의 아래 끝(10년 제한). 보정이 없으면 None (2026-11-16 7단계)."""
        return next_due_date(self.install_date, min(self.cal.lo_years, MAX_YEARS)) if self.cal else None

    @property
    def due_hi(self) -> date | None:
        """예정일 범위 뒤 끝: 설치일 + 주기 80% 범위의 위 끝(10년 제한)."""
        return next_due_date(self.install_date, min(self.cal.hi_years, MAX_YEARS)) if self.cal else None

    @property
    def cycle_years(self) -> float:
        """예정일 계산에 쓴 주기: 기록 반영 주기가 있으면 그것, 없으면 날씨 공식 주기(둘 다 10년 이하)."""
        return self.cal.years if self.cal else min(self.cycle.base_years, MAX_YEARS)


def next_due_date(install_date: date, base_years: float) -> date:
    return install_date + timedelta(days=round(base_years * 365.25))


def judge_status(prob: float, known: bool = True, high_prob: float = 0.25, mid_prob: float = 0.10) -> str:
    """6개월 고장 가능성 → 상태 코드. high_prob·mid_prob는 담당자 기준(psd/calibrate.py status_rules)."""
    if not known:
        return "확인_필요"
    if prob >= high_prob:
        return "빨강"
    if prob >= mid_prob:
        return "노랑"
    return "초록"


def to_unit_status(part: Part, cycle: CycleResult, today: date | None = None, cal: Calibrated | None = None,
                   age: float | None = None) -> UnitStatus:
    """age: 기록으로 이어 센 가상 나이(psd/calibrate.py current_ages). 없으면 설치일(마지막 교체일)부터 센 나이."""
    today = today or date.today()
    due = next_due_date(part.install_date, cal.years if cal else min(cycle.base_years, MAX_YEARS))
    days_left = (due - today).days
    if age is None:
        age = max((today - part.install_date).days / 365.25, 0.0)
    if cal is not None:
        prob, known = fail_prob(age, cal, HORIZON_YEARS), cal.type_failures >= MIN_KNOWN_FAILURES
        status = judge_status(prob, known, cal.high_prob, cal.mid_prob)
    else:  # 보정 결과가 없으면(테스트·계산 전) 공식 주기를 평균 수명(형상 2)으로 본다
        from psd.calibrate import Calibrated as _C

        base = min(cycle.base_years, MAX_YEARS)
        prob, known = fail_prob(age, _C(base, base, 0, 0, 0.0, base)), True
        status = judge_status(prob)
    return UnitStatus(
        part_id=part.id,
        station_id=part.station_id,
        door_id=part.door_id,
        part_type_code=part.part_type_code,
        install_date=part.install_date,
        has_record=part.has_record,
        cycle=cycle,
        due=due,
        days_left=days_left,
        status=status,
        cal=cal,
        prob=round(prob, 4),
        age=round(age, 3),
        known=known,
    )


@dataclass(frozen=True)
class CycleView:
    """계산 결과(cycle_results) 한 행의 값 복사본. 캐시에 ORM 객체를 두면 그 세션이 닫히거나 커밋된 뒤 읽을 수 없다."""

    station_id: int
    part_type_code: str
    base_years: float
    lo_years: float
    hi_years: float
    judgment: str


_rows_cache: dict = {}  # {"key": 데이터 버전, "rows": [(부품 행, CycleView), ...]}


def _joined_parts(session: Session, station_id: int | None = None):
    """부품(열 값만) + 그 역 x 부품 종류의 계산 결과.

    부품 4,400개를 ORM 객체로 만들면 0.6초, 열만 읽어도 MySQL에서 받아오는 데 0.2초가 걸려 현황 화면
    (API 세 개를 동시에 부름)이 3~4초씩 걸렸다. 부품 설치일은 교체 기록을 넣거나 지울 때만 바뀌므로
    psd/calibrate.py와 같은 데이터 버전으로 묶어 두고, 바뀌었을 때만 다시 읽는다.
    """
    key = data_version(session, date.today())
    if _rows_cache.get("key") != key:
        cycles = {
            (c.station_id, c.part_type_code): CycleView(c.station_id, c.part_type_code, c.base_years, c.lo_years, c.hi_years, c.judgment)
            for c in session.execute(select(CycleResult)).scalars()
        }
        part_q = select(Part.id, Part.station_id, Part.door_id, Part.part_type_code, Part.install_date, Part.has_record)
        rows = [(row, cycles[(row.station_id, row.part_type_code)]) for row in session.execute(part_q)
                if (row.station_id, row.part_type_code) in cycles]
        _rows_cache.update(key=key, rows=rows, ages=current_ages(session, date.today()))
    rows = _rows_cache["rows"]
    return rows if station_id is None else [r for r in rows if r[0].station_id == station_id]


def part_ages(session: Session) -> dict[int, float]:
    """부품 id → 오늘 가상 나이. _joined_parts와 같은 데이터 버전으로 묶어 둔다."""
    _joined_parts(session)
    return _rows_cache.get("ages", {})


def station_unit_statuses(session: Session, station_id: int, today: date | None = None) -> list[UnitStatus]:
    cal = calibration_map(session, today, station_id)
    rows = _joined_parts(session, station_id)
    ages = part_ages(session)
    return [to_unit_status(part, cycle, today, cal.get((part.station_id, part.part_type_code)), ages.get(part.id))
            for part, cycle in rows]


def all_unit_statuses(session: Session, today: date | None = None) -> list[UnitStatus]:
    cal = calibration_map(session, today)
    rows = _joined_parts(session)
    ages = part_ages(session)
    return [to_unit_status(part, cycle, today, cal.get((part.station_id, part.part_type_code)), ages.get(part.id))
            for part, cycle in rows]


def urgency(u: UnitStatus) -> tuple:
    """급한 순서 열쇠: 상태 > 가능성 높은 순 > 예정일 이른 순."""
    return (RANK[u.status], -u.prob, u.days_left)


def worst(statuses: list[UnitStatus]) -> UnitStatus:
    return min(statuses, key=urgency)


def counts(statuses: list[UnitStatus]) -> dict[str, int]:
    out = {"빨강": 0, "노랑": 0, "확인_필요": 0, "초록": 0}
    for u in statuses:
        out[u.status] += 1
    return out
