"""역별·시기별 고장 분석(psd/analysis.py) 테스트 — DB 없이, 효과를 심은 가짜 패널로."""
import math
from datetime import date, timedelta

import numpy as np
import pytest

from psd import analysis as A
from psd.weather import BUNDLES


def test_mh_rate_ratio_recovers_planted_ratio():
    rng = np.random.default_rng(0)
    n = 20000
    strata = rng.integers(0, 200, n)
    E = rng.uniform(0.5, 2, n) * (1 + strata % 3)  # 층마다 기준이 다름
    X = rng.random(n) < 0.3
    O = rng.poisson(E * np.where(X, 1.5, 1.0))
    r = A.mh_rate_ratio(O, E, X, strata)
    assert r["lo"] < 1.5 < r["hi"]
    assert r["rr"] == pytest.approx(1.5, rel=0.05)
    none = A.mh_rate_ratio(rng.poisson(E), E, X, strata)
    assert none["lo"] < 1 < none["hi"] or abs(none["rr"] - 1) < 0.05


def test_mh_rate_ratio_ignores_strata_without_contrast():
    O = np.array([5, 5, 3, 3])
    E = np.array([1.0, 1.0, 1.0, 1.0])
    X = np.array([True, True, True, False])
    strata = np.array([0, 0, 1, 1])  # 층 0은 조건 날만 있어 비교가 안 된다
    r = A.mh_rate_ratio(O, E, X, strata)
    assert r["strata"] == 1 and r["rr"] == pytest.approx(1.0)


def test_gamma_ci_and_shrink():
    m, lo, hi = A.gamma_ci(30, 20)
    assert m == pytest.approx(1.5) and lo < 1.5 < hi
    m2, lo2, hi2 = A.gamma_ci(30, 20, k=20)  # 당기면 1 쪽으로
    assert 1.0 < m2 < m and hi2 - lo2 < hi - lo
    exp = np.full(30, 100.0)
    assert A.shrink_strength(np.random.default_rng(1).poisson(exp), exp) >= 100  # 진짜 차이가 없으면 세게 당긴다
    obs = exp * np.r_[np.full(15, 0.7), np.full(15, 1.3)]
    assert A.shrink_strength(obs, exp) < 20  # 진짜 차이가 크면 약하게


def test_poisson_rr_finds_station_covariate():
    rng = np.random.default_rng(2)
    x = rng.normal(size=60)
    exp = np.full(60, 200.0)
    obs = rng.poisson(exp * np.exp(0.2 * x))
    r = A.poisson_rr(obs, exp, x)
    assert r["lo"] < np.exp(0.2) < r["hi"] and r["lo"] > 1
    assert A.verdict(r) == "잦음"
    assert A.verdict({"rr": 0.8, "lo": 0.7, "hi": 0.9}) == "드묾"
    assert A.verdict({"rr": 1.0, "lo": 0.9, "hi": 1.1}) == "차이 모름"


def test_holiday_file():
    h = A.load_holidays()
    assert date(2024, 2, 12) in h and date(2025, 10, 6) in h  # 대체공휴일, 추석
    assert all(d.year >= 2022 for d in h)
    assert len(h) > 80


def _fake_panel(seed: int = 3) -> A.Panel:
    """역 6곳 × 소분류 2종 × 2년. 역 0은 1.6배, 주말 1.3배, 소분류 0은 평년보다 습한 날 1.5배, 역 5는 여름에만 1.8배."""
    rng = np.random.default_rng(seed)
    days = [date(2023, 1, 1) + timedelta(days=i) for i in range(730)]
    S, C, D = 6, 2, len(days)
    E = np.full((S, C, D), 0.08, dtype=np.float32)
    wd = np.array([d.weekday() for d in days])
    mon = np.array([d.month for d in days])
    humid_anom = rng.normal(size=(S, D))
    eff = np.ones((S, C, D))
    eff[0] *= 1.6
    eff *= np.where(wd >= 5, 1.3, 1.0)[None, None, :]
    eff[:, 0, :] *= np.where(humid_anom > 0, 1.5, 1.0)
    eff[5] *= np.where(np.isin(mon, (6, 7, 8)), 1.8, 1.0)[None, :]
    O = rng.poisson(E * eff).astype(np.float32)
    weather = {b: np.ones((S, D)) for b in BUNDLES}
    weather.update({b + "_anom": rng.normal(size=(S, D)) for b in BUNDLES})
    weather["humid_anom"] = humid_anom
    cond = {k: rng.random((S, D)) < 0.1 for k in A.CONDITIONS}
    return A.Panel(days[0], days, list(range(1, S + 1)), {i: f"역{i}" for i in range(1, S + 1)}, ["MOTOR", "DCU"], O, E,
                   np.full((S, C), 32), {}, {}, weather=weather, cond=cond, holidays={})


def test_fake_panel_station_ranking_and_when():
    p = _fake_panel()
    cm = np.ones(2, dtype=bool)
    dm = np.ones(len(p.days), dtype=bool)
    rank = A.station_ranking(p, cm, dm)
    assert rank["stations"][0]["station_name"] == "역1" and rank["stations"][0]["verdict"] == "잦음"
    w = A.when(p, cm, dm)
    weekend = w["calendar"][0]
    assert weekend["lo"] < 1.3 < weekend["hi"] and weekend["verdict"] == "잦음"
    assert any(s["station_name"] == "역6" and s["season"] == "여름" for s in w["station_season"])
    # 습기는 소분류 0(MOTOR)만
    only0 = A.when(p, np.array([True, False]), dm)
    only1 = A.when(p, np.array([False, True]), dm)
    hum0 = next(x for x in only0["daily_weather"] if x["bundle"] == "humid")["same_day"]
    hum1 = next(x for x in only1["daily_weather"] if x["bundle"] == "humid")["same_day"]
    assert hum0["verdict"] == "잦음" and 1.25 < hum0["rr"] < 1.8  # 심은 값 1.5(80% 범위는 20%쯤 비껴갈 수 있다)
    assert hum1["verdict"] != "잦음"


def test_coast_compare_finds_planted_coastal_effect_per_part(monkeypatch):
    """바다·하천 가까운 역 vs 아닌 역(2026-11-29): 소분류 0만 가까운 역에서 1.5배로 심으면 그 부품만 '잦음'."""
    from types import SimpleNamespace

    from psd import stations

    rng = np.random.default_rng(5)
    days = [date(2023, 1, 1) + timedelta(days=i) for i in range(730)]
    S, C, D = 12, 2, len(days)
    near = np.arange(S) % 2 == 0
    E = np.full((S, C, D), 0.08, dtype=np.float32)
    eff = np.ones((S, C, D))
    eff[near, 0, :] *= 1.5
    O = rng.poisson(E * eff).astype(np.float32)
    ids = list(range(101, 101 + S))
    monkeypatch.setattr(stations, "STATION_BY_ID", {sid: SimpleNamespace(near_water=bool(n)) for sid, n in zip(ids, near)})
    p = A.Panel(days[0], days, ids, {sid: f"역{sid}" for sid in ids}, ["MOTOR", "DCU"], O, E, np.full((S, C), 32), {}, {})
    r = A.coast_compare(p, np.ones(C, dtype=bool), np.ones(D, dtype=bool))
    assert len(r["coastal"]) == len(r["inland"]) == 6 and r["estimated"]
    by = {x["code"]: x for x in r["parts"]}
    assert by["MOTOR"]["verdict"] == "잦음" and by["MOTOR"]["lo"] < 1.5 < by["MOTOR"]["hi"]
    assert by["DCU"]["verdict"] != "잦음"
    assert r["overall"]["coastal_obs"] + r["overall"]["inland_obs"] == r["overall"]["obs"] == int(O.sum())
    monkeypatch.setattr(stations, "STATION_BY_ID", {sid: SimpleNamespace(near_water=False) for sid in ids})
    assert A.coast_compare(p, np.ones(C, dtype=bool), np.ones(D, dtype=bool))["overall"] is None  # 한쪽이 3곳 안 되면 비교 안 함


def test_location_weather_separates_place_and_day(monkeypatch):
    """역 위치 × 날씨(2026-11-30): 습한 역 6곳은 고장 1.5배(장소), 비 온 날은 모든 역 1.4배(시기)로 심으면 각각 그쪽만 '잦음'."""
    from types import SimpleNamespace

    from psd import stations

    rng = np.random.default_rng(11)
    days = [date(2023, 1, 1) + timedelta(days=i) for i in range(730)]
    S, C, D = 12, 1, len(days)
    humid_st = np.arange(S) < 6
    humid = np.where(humid_st[:, None], 75.0, 60.0) + rng.normal(0, 8, (S, D))  # 역 평균 차이 + 날마다 흔들림(고장과 무관)
    rain = (rng.random((S, D)) < 0.25) * 100.0
    E = np.full((S, C, D), 0.1, dtype=np.float32)
    eff = np.ones((S, C, D))
    eff[humid_st] *= 1.5
    eff *= np.where(rain > 0, 1.4, 1.0)[:, None, :]
    O = rng.poisson(E * eff).astype(np.float32)
    ids = list(range(201, 201 + S))
    monkeypatch.setattr(stations, "STATION_BY_ID", {sid: SimpleNamespace(near_water=i % 2 == 0, aws_stn="940") for i, sid in enumerate(ids)})
    p = A.Panel(days[0], days, ids, {sid: f"역{sid}" for sid in ids}, ["MOTOR"], O, E, np.full((S, C), 32), {}, {},
                raw={"humid": humid, "rain": rain})
    r = A.location_weather(p, np.ones(C, dtype=bool), np.ones(D, dtype=bool))
    assert [s["station_id"] for s in r["stations"]] == ids and r["stations"][0]["aws"] == "동래"
    assert sum(s["obs"] for s in r["stations"]) == r["total_obs"] == int(O.sum())
    by = {m["key"]: m for m in r["measures"]}
    assert set(by) == {"humid", "rain"}  # 패널에 없는 날씨는 건너뛴다
    assert by["humid"]["place"]["verdict"] == "잦음" and by["humid"]["place"]["lo"] < 1.5 < by["humid"]["place"]["hi"]
    assert sorted(by["humid"]["place"]["high"]) == sorted(f"역{sid}" for sid in ids[:6])
    assert by["humid"]["time"]["verdict"] != "잦음"  # 날마다 흔들린 습도는 고장과 무관
    assert by["rain"]["time"]["verdict"] == "잦음" and 1.2 < by["rain"]["time"]["rr"] < 1.6
    assert 70 < r["stations"][0]["weather"]["humid"] < 80 and 20 < r["stations"][0]["weather"]["rain"] < 30


def test_mix_moves_from_route_to_station_as_records_grow():
    """역 기록 비중 w = n/(n+K): n = K면 log 척도로 딱 중간, n = 0이거나 역 값이 없으면 노선 값 그대로."""
    a, b = (math.log(1.2), 0.05), (math.log(2.0), 0.3)
    half = A.mix(a, b, 50, 50.0)
    assert abs(half["w"] - 0.5) < 1e-12 and abs(half["rr"] - math.sqrt(1.2 * 2.0)) < 1e-9
    assert abs(A.mix(a, None, 50, 50.0)["rr"] - 1.2) < 1e-12 and A.mix(a, b, 0, 50.0)["w"] == 0
    assert A.mix(a, b, 500, 50.0)["rr"] > A.mix(a, b, 5, 50.0)["rr"]  # 기록이 쌓일수록 역 값(2.0) 쪽으로
    assert A.mix(None, b, 50, 50.0)["verdict"] == "모름"


def test_part_weather_grid_finds_station_specific_effect_and_suggests_k(monkeypatch):
    """역 1곳만 비 온 날 고장 2.5배로 심으면: 그 역 값은 크게 나오고, 작은 K로 섞으면 그 역만 '많음',
    아주 큰 K면 노선 값(대부분 역은 차이 없음)에 가깝다. 역 사이 차이가 있으니 제안 K는 상한(500)보다 작다."""
    rng = np.random.default_rng(21)
    days = [date(2022, 1, 1) + timedelta(days=i) for i in range(1095)]
    S, C, D = 10, 1, len(days)
    rain = (rng.random((S, D)) < 0.25) * 100.0
    E = np.full((S, C, D), 0.12, dtype=np.float32)
    eff = np.ones((S, C, D))
    eff[0, 0] *= np.where(rain[0] > 0, 2.5, 1.0)
    O = rng.poisson(E * eff).astype(np.float32)
    p = A.Panel(days[0], days, list(range(1, S + 1)), {i: f"역{i}" for i in range(1, S + 1)}, ["MOTOR"], O, E,
                np.full((S, C), 32), {}, {}, raw={"rain": rain})
    dm = np.ones(D, dtype=bool)
    grid = A.part_weather_grid(p, dm)
    b0, n0 = grid["B"][("rain", 0, 0)]
    assert n0 > 100 and math.exp(b0[0]) > 1.8
    small = A.part_weather_view(p, grid, np.ones(C, dtype=bool), 10.0, station_id=1)["parts"][0]["cells"]["rain"]
    big = A.part_weather_view(p, grid, np.ones(C, dtype=bool), 100000.0, station_id=1)["parts"][0]["cells"]["rain"]
    other = A.part_weather_view(p, grid, np.ones(C, dtype=bool), 10.0, station_id=5)["parts"][0]["cells"]["rain"]
    assert small["verdict"] == "잦음" and small["w"] > 0.9 and big["rr"] < small["rr"] and big["w"] < 0.01
    assert other["verdict"] != "잦음" or other["rr"] < small["rr"]
    sug = A.suggest_half_n(grid, min_n=5)
    assert sug["tau"] > 0 and sug["half_n"] < 500


def test_station_log_se_handles_zero_failures_on_high_days():
    """그 역 높은 날 고장이 0건이어도 잴 수 없음(None)으로 빠지지 않고 1보다 작은 값이 나온다(위로 치우치지 않게)."""
    O = np.array([0, 0, 1, 2, 0, 1], dtype=float)
    E = np.full(6, 0.2)
    X = np.array([True, True, False, False, True, False])
    r = A._station_log_se(O, E, X, np.zeros(6))
    assert r is not None and r[0] < 0


def test_day_mask_filters():
    p = _fake_panel()
    assert A.day_mask(p, months=[7]).sum() == 62  # 2년 × 31일
    assert A.day_mask(p, season="겨울").sum() == (31 + 28 + 31) + (31 + 29 + 30)  # 2023-01·02·12, 2024-01·02·12(12/30까지)
    m = A.day_mask(p, daytype="weekend")
    assert all(p.days[i].weekday() >= 5 for i in np.flatnonzero(m))


def test_clean_makes_json_safe():
    out = A.clean({"a": np.float32(1.5), "b": [np.int64(2), float("nan")], 3: np.bool_(True)})
    assert out == {"a": 1.5, "b": [2, None], "3": True}
