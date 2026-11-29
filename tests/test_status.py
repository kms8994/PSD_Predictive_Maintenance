"""psd/status.py 검증: 상태 = 앞으로 6개월 안 고장 가능성 (2026-11-28 화면 정리).

높음(빨강, 기본 25% 이상) > 보통(노랑, 10% 이상) > 낮음(초록) > 기록 부족(확인_필요, 그 부품 전 역 고장이 적음).
예전 규칙(예정일까지 남은 기간 6개월·1년)은 현장이 고장 나야 교체해 "예정일 지남"이 쌓이기만 해서 바꿨다.
"""
import math
from datetime import date, timedelta

from psd.calibrate import Calibrated, apply_rules, fail_prob
from psd.models import CycleResult, Part
from psd.status import MIN_KNOWN_FAILURES, counts, judge_status, next_due_date, to_unit_status, worst

TODAY = date(2026, 10, 15)


def _part(install_date: date, has_record: bool = True, **kw) -> Part:
    return Part(id=kw.get("id", 1), part_type_code=kw.get("part_type_code", "DCU"), station_id=1, door_id=1, install_date=install_date, has_record=has_record)


def _cycle(base_years: float, judgment: str = "같음") -> CycleResult:
    return CycleResult(station_id=1, part_type_code="DCU", base_years=base_years, lo_years=base_years, hi_years=base_years, judgment=judgment)


def _cal(mean_years: float, shape: float = 2.0, type_failures: int = 50, **kw) -> Calibrated:
    return Calibrated(mean_years, mean_years, 10, 30, 100.0, mean_years, shape=shape, type_failures=type_failures, **kw)


def _unit(age: float, mean_years: float, **kw):
    return to_unit_status(_part(TODAY, id=kw.pop("id", 1)), _cycle(10), TODAY, _cal(mean_years, **kw), age=age)


def test_fail_prob_is_conditional_weibull():
    """β = 1이면 나이와 무관(1 − e^(−0.5/η)), β > 1이면 나이가 많을수록 앞으로 6개월 가능성이 크다."""
    expo = _cal(4.0, shape=1.0)
    assert math.isclose(fail_prob(0.0, expo), 1 - math.exp(-0.5 / 4.0), rel_tol=1e-9)
    assert math.isclose(fail_prob(7.0, expo), fail_prob(0.0, expo), rel_tol=1e-9)
    wear = _cal(5.0, shape=3.0)
    assert fail_prob(0.5, wear) < fail_prob(3.0, wear) < fail_prob(6.0, wear)


def test_judge_status_by_probability_and_record_count():
    assert judge_status(0.30) == "빨강"
    assert judge_status(0.25) == "빨강"
    assert judge_status(0.12) == "노랑"
    assert judge_status(0.05) == "초록"
    assert judge_status(0.90, known=False) == "확인_필요"  # 기록이 적으면 가능성을 믿지 않는다
    assert judge_status(0.12, high_prob=0.10, mid_prob=0.05) == "빨강"  # 담당자 기준


def test_old_part_of_short_lived_type_is_high_and_new_one_is_low():
    old = _unit(age=4.5, mean_years=4.0, shape=3.0)
    new = _unit(age=0.2, mean_years=4.0, shape=3.0)
    assert old.status == "빨강" and old.prob > 0.25
    assert new.status == "초록" and new.prob < 0.10


def test_few_failures_of_that_part_type_is_record_shortage():
    u = _unit(age=9.0, mean_years=4.0, shape=3.0, type_failures=MIN_KNOWN_FAILURES - 1)
    assert u.status == "확인_필요" and not u.known
    assert u.prob > 0.25  # 가능성은 계산해 두지만 상태는 기록 부족


def test_age_defaults_to_time_since_install_date():
    part = _part(TODAY - timedelta(days=round(3 * 365.25)))
    u = to_unit_status(part, _cycle(10), TODAY, _cal(5.0))
    assert math.isclose(u.age, 3.0, abs_tol=0.01)


def test_next_due_date_uses_365_25_days_per_year():
    install = date(2016, 12, 30)
    assert next_due_date(install, 10.0) == install + timedelta(days=round(10.0 * 365.25))


def test_worst_ranks_high_mid_low_then_record_shortage_and_ties_by_probability():
    high = _unit(4.5, 4.0, shape=3.0, id=1)
    mid = _unit(2.6, 4.0, shape=3.0, id=2)
    low = _unit(0.2, 4.0, shape=3.0, id=3)
    unknown = _unit(9.0, 4.0, shape=3.0, type_failures=0, id=4)
    assert (high.status, mid.status, low.status, unknown.status) == ("빨강", "노랑", "초록", "확인_필요")
    assert worst([unknown, low, mid, high]) is high
    assert worst([unknown, low, mid]) is mid
    assert worst([unknown, low]) is low  # 기록 부족은 낮음보다 뒤
    higher = _unit(5.0, 4.0, shape=3.0, id=5)
    assert worst([high, higher]) is higher


def test_counts_tally_all_four_statuses():
    units = [_unit(4.5, 4.0, shape=3.0), _unit(2.6, 4.0, shape=3.0), _unit(0.2, 4.0, shape=3.0), _unit(9.0, 4.0, shape=3.0, type_failures=0)]
    assert counts(units) == {"빨강": 1, "노랑": 1, "확인_필요": 1, "초록": 1}


def test_due_range_follows_cycle_range_and_caps_at_ten_years():
    """예정일(참고) 범위 = 설치일 + 주기 80% 범위(10년 제한)."""
    from psd.status import UnitStatus

    cal = Calibrated(6.0, 6.0, 5, 30, 100.0, 6.0, lo_years=5.0, hi_years=12.0)
    u = UnitStatus(1, 1, 1, "DCU", date(2022, 1, 1), True, None, date(2028, 1, 1), 0, "초록", cal)
    assert u.due_lo == date(2027, 1, 1)
    assert u.due_hi == date(2032, 1, 1)  # 12년이 아니라 10년
    assert UnitStatus(1, 1, 1, "DCU", date(2022, 1, 1), True, None, date(2028, 1, 1), 0, "초록").due_lo is None


# ---------- 담당자 기준 (psd/calibrate.py status_rules·apply_rules) ----------


def test_custom_thresholds_change_the_status():
    """높음 기준을 25%에서 40%로 올리면 30%인 부품은 높음이 아니라 보통."""
    cal = apply_rules(_cal(4.0, shape=3.0), {"high_prob": 0.40, "mid_prob": 0.10, "manual_years": None})
    u = to_unit_status(_part(TODAY), _cycle(10), TODAY, cal, age=4.0)
    assert 0.25 < u.prob < 0.40 and u.status == "노랑"


def test_manual_cycle_replaces_learned_years_and_keeps_learned_for_display():
    cal = Calibrated(formula_years=10, years=4.2, failures=12, units=30, observed_years=60, raw_years=4.2, lo_years=3.0, hi_years=6.0,
                     type_failures=50)
    out = apply_rules(cal, {"high_prob": 0.3, "mid_prob": 0.1, "manual_years": 8.0})
    assert (out.years, out.raw_years, out.lo_years, out.hi_years, out.manual_years) == (8.0, 8.0, 8.0, 8.0, 8.0)
    assert (out.learned_years, out.high_prob, out.mid_prob) == (4.2, 0.3, 0.1)
    back = apply_rules(out, {"high_prob": 0.25, "mid_prob": 0.10, "manual_years": None})
    assert back.learned_years == 4.2 and back.manual_years is None
    # 수명을 길게 잡으면 같은 나이에서 가능성이 내려간다
    assert fail_prob(4.0, out) < fail_prob(4.0, cal)
