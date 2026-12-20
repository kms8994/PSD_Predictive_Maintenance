"""동해선 PSD 교체주기 API (MVP_계획.md 4단계).

    uvicorn psd.api:app --reload
"""
from __future__ import annotations

import io
import math
import os
from contextlib import asynccontextmanager, contextmanager
from datetime import date, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote, urlsplit

from fastapi import BackgroundTasks, Depends, FastAPI, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import case, extract, func, select
from sqlalchemy.orm import Session, joinedload

from psd.calibrate import MAX_YEARS, PSD_START, Calibrated, calibration_map
from psd.catalog import ACTIONS, FAULT_TYPE, GROUPS, MAIN_SIDES, PART_TYPES, REASONS, SIDES, TAXONOMY
from psd.cycle import (
    SERVICE_INTERVAL_MIN,
    STATIONS,
    AWS_STATION_NAMES,
    daily_af,
    load_aws_weather,
    observatory_climate,
    period_average_af,
    reference_climate,
)
from psd import link, snapshot
from psd.db import SessionLocal, engine, get_session
from psd.excel_io import (
    REASON_CODE_TO_LABEL,
    ExcelFormatError,
    ParsedRow,
    parse_upload,
    record_row,
    rows_to_excel_bytes,
    template_bytes,
)
from psd.layout import ensure_track
from psd.models import CycleResult, Door, Part, ReplacementPart, ReplacementRecord, Station, UploadBatch
from psd.repeat import REPEAT_MIN_FAILURES, REPEAT_P_MAX, REPEAT_WINDOW_YEARS, DoorRepeat, find_repeat_doors, window_start
from psd.status import (
    RANK,
    UnitStatus,
    all_unit_statuses,
    counts,
    part_ages,
    station_unit_statuses,
    to_unit_status,
    urgency,
    worst,
)
from psd.stations import LINE_NAME, STATION_BY_ID, STATION_ID_BY_NAME, environment
from psd.sync import RecordSig, diff_records


@asynccontextmanager
async def _lifespan(_app):
    """서버가 켜질 때: 연동 표가 없으면 만들고(psd/link.py ensure_schema), 연동 파일 감시를 시작한다.
    감시를 끄려면 환경변수 PSD_LINK_WATCH=0(테스트는 TestClient를 with 없이 써서 여기를 안 탄다)."""
    try:
        for msg in link.ensure_schema(engine):
            link.log.warning("DB 구조 맞춤: %s", msg)
    except Exception:
        link.log.exception("연동 표를 만들지 못했습니다")
    try:
        _ensure_weather_table()
    except Exception:
        link.log.exception("날씨 설정 표를 만들지 못했습니다")
    if os.environ.get("PSD_LINK_WATCH", "1") != "0":
        _link_watcher.start()
    if os.environ.get("PSD_WARMUP", "1") != "0":
        # 첫 화면이 20초쯤 걸렸다(수명 보정 + 내년 예측 시뮬레이션 + 달별 비율을 처음 계산) — 켜지자마자 뒤에서 미리 계산해 둔다
        import threading

        threading.Thread(target=_warm_up, name="psd-warmup", daemon=True).start()
    yield
    _link_watcher.stop()


app = FastAPI(title="동해선 PSD 교체주기 API", lifespan=_lifespan)
# CORS는 열지 않는다: 화면(psd/web)은 같은 주소에서 나가서 필요 없고, allow_origins=["*"]로 두면 아무 웹사이트나
# 이 API의 기록·보고서를 읽어 갈 수 있었다(2026-11-02 QA). 로그인은 아직 없다 — 배포 전에 넣는다

NAME_BY_CODE = {p["code"]: p["name"] for p in PART_TYPES}
GROUP_BY_CODE = {p["code"]: p["group"] for p in PART_TYPES}
FORMULA_BY_CODE = {p["code"]: p["formula"] for p in PART_TYPES}
STATION_WIDE = "역 공통"  # 역 단위 소분류(종합제어반·UPS 등)의 위치 표시
# 장애 이력 양식에서 역에 저장하는 칸(psd/models.py Station). 키는 excel_io.ParsedRow.station_info와 같다
STATION_INFO_FIELDS = ["hq", "line_name", "office", "structure", "install_year", "manufacturer", "control_system", "dcu_vendor",
                       "install_owner"]
AWS_STN_BY_STATION = {s.name: s.aws_stn for s in STATIONS}  # 역 이름 -> 가장 가까운 AWS 지점 코드

# 고장 원인별 열화 속도·비중 기본값(4단계_계산공식_근거조사.md 1·3장). 부품 상세의 "근거"
# 표에 쓴다. 근거가 없어 균등 기본값 + 범위로 두며, 역 구분은 없다 — AWS 실측 습도가 이미
# 역(정확히는 aws_stn)마다 다르게 들어가므로(2-1) 비중까지 역별로 나눌 근거는 더 없다.
# 2026-11-24 v3: 열쇠를 부품 코드에서 분류표의 날씨 공식 이름으로 바꿨다(dcm = DCU, motor = 모터&엔코더)
CAUSES = {
    "dcm": [("콘덴서 노화", "기온", "cap", "25% (10–50%)"), ("납땜 열피로", "일교차", "sol", "25% (10–50%)"), ("습도 부식", "습도·기온", "hum", "25% (10–50%)"), ("날씨 무관", "—", None, "25% (10–50%)")],
    "humid": [("접점 부식", "습도·기온", "hum", "50% (20–80%)"), ("날씨 무관", "—", None, "50%")],
    "motor": [("권선 절연 노화", "기온", "mot", "30% (10–50%)"), ("날씨 무관(베어링 등)", "—", None, "70%")],
}


def get_db():
    db = get_session()
    try:
        yield db
    finally:
        db.close()


@lru_cache
def _weather_df():
    return load_aws_weather()


@lru_cache
def _climate() -> dict:
    """기후 요약(표시용 장기 평균). 계산은 _af_by_stn()의 기간 평균 가속 계수를 쓴다."""
    weather = _weather_df()
    return {
        "ref": reference_climate(weather),
        "obs": observatory_climate(weather),
        "start": weather["date"].min().date(),
        "end": weather["date"].max().date(),
    }


@lru_cache
def _af_by_stn() -> dict:
    """AWS 지점별 기간 평균 가속 계수(psd/cycle.py의 compute_all과 같은 방식).

    부품 상세의 "근거" 표는 이 값을 써야 "이 역의 권장 주기"(DB에 저장된 값)와 맞는다.
    station_climate의 장기 평균 T/RH/DT를 AF 공식에 한 번만 넣는 것과는 다른 결과가 나온다
    (가속 계수는 비선형이라 날마다 계산해 평균 내는 것과 평균 날씨로 한 번 계산하는 것이 다름).
    """
    weather = _weather_df()
    ref = reference_climate(weather)
    return period_average_af(daily_af(weather, ref))


def _cal_dict(cal: Calibrated | None) -> dict | None:
    if cal is None:
        return None
    return {
        "formula_years": round(cal.formula_years, 2),
        "years": round(cal.years, 2),
        "raw_years": round(cal.raw_years, 2),  # 10년 제한 전 계산값
        "capped": cal.capped,
        "failures": cal.failures,
        "units": cal.units,
        "observed_years": round(cal.observed_years, 1),
        "data_share": round(cal.data_share, 2),
        "prior_failures": round(cal.prior_weight, 1),
        "tau": round(cal.tau, 3),
        # 2026-11-16 v2: 80% 범위(10년 제한 전), 부품 종류 공통 형상모수 β와 공식 치우침 κ
        "lo_years": round(cal.lo_years, 2),
        "hi_years": round(cal.hi_years, 2),
        "shape": round(cal.shape, 2),
        "shape_lo": round(cal.shape_lo, 2),
        "shape_hi": round(cal.shape_hi, 2),
        "bias": round(cal.bias, 2),
        "wx_pct": cal.wx_pct,  # 이 역 날씨로 수명 몇 % 변하나(평균 날씨 역 대비, 2026-12-20)
        "wx_by": cal.wx_by,
        # 담당자 기준(2026-11-28): 수동 주기를 두면 years가 그 값, learned_years가 학습값
        "manual_years": cal.manual_years,
        "learned_years": round(cal.learned_years, 2) if not math.isnan(cal.learned_years) else None,
        "high_prob": cal.high_prob,
        "mid_prob": cal.mid_prob,
    }


def _unit_dict(u: UnitStatus) -> dict:
    return {
        "part_id": u.part_id,
        "part_type_code": u.part_type_code,
        "part_name": NAME_BY_CODE[u.part_type_code],
        "group": GROUP_BY_CODE[u.part_type_code],
        "formula": FORMULA_BY_CODE[u.part_type_code],
        "install_date": u.install_date,
        "has_record": u.has_record,
        "cycle": {
            "base_years": round(u.cycle.base_years, 2),
            "lo_years": round(u.cycle.lo_years, 2),
            "hi_years": round(u.cycle.hi_years, 2),
            "judgment": u.cycle.judgment,
        },
        "cycle_years": round(u.cycle_years, 2),  # 예정일에 쓴 주기(기록 반영)
        "calibration": _cal_dict(u.cal),
        "due": u.due,
        "due_lo": u.due_lo,  # 예정일 80% 범위(주기 범위로 계산, 2026-11-16)
        "due_hi": u.due_hi,
        "days_left": u.days_left,
        "status": u.status,
        "prob": u.prob,  # 앞으로 6개월 안 고장 가능성(상태의 기준, psd/status.py)
        "age": u.age,
        "known": u.known,
    }


@app.get("/api/today")
def get_today():
    """상태·예정일을 계산하는 기준일(서버의 오늘). 화면 위쪽에 "기준일"로 늘 보여 준다."""
    return {"today": date.today()}


@app.get("/api/part-types")
def list_part_types(db: Session = Depends(get_db)):
    """예측 단위(장애부위 소분류) 목록과 양식의 조치·장애인지·선로. 화면의 고정 표시용 — 계산값은 아님.
    taxonomy: 어느 분류표를 읽었는지("private" 실제 / "sample" 예시). status_default: 교체임박·주의 기본 기준(범례용).
    dummy: 더미 기록(scripts/load_initial_records.py)이 들어 있는지 — 화면의 "더미 데이터" 표시는 이때만(2026-12-10, 실제 운영 DB엔 안 뜨게)."""
    from psd.calibrate import ALL_PARTS, status_rules

    dummy = db.scalar(select(func.count(UploadBatch.id)).where(UploadBatch.file_name.like("초기데이터_정비기록_%"),
                                                               UploadBatch.undone_at.is_(None))) > 0
    return {"part_types": PART_TYPES, "groups": GROUPS, "taxonomy": TAXONOMY.source, "line": LINE_NAME, "actions": ACTIONS,
            "fault_type": FAULT_TYPE, "reasons": REASONS, "sides": SIDES, "status_default": status_rules(db)[ALL_PARTS],
            "dummy": dummy}


def _cycle_map(db: Session) -> dict[tuple[int, str], CycleResult]:
    """역 x 소분류의 계산 결과를 한 번에 읽어 온다(요청마다 한 번만).

    이걸 안 쓰고 부품마다 db.get(CycleResult, ...)을 부르면(교체 물량처럼 수천 건을
    도는 곳에서) 역-부품종류 조합 수만큼 DB를 오간다.
    """
    return {(cr.station_id, cr.part_type_code): cr for cr in db.execute(select(CycleResult)).scalars()}


def _part_cycle(part: Part, db: Session) -> CycleResult:
    cycle = db.get(CycleResult, (part.station_id, part.part_type_code))
    if cycle is None:
        raise HTTPException(500, f"계산 결과 없음: station={part.station_id} part={part.part_type_code}. "
                                  f"python scripts/compute_cycles.py 를 먼저 실행해야 함")
    return cycle


# ---------- 4-1. 노선 ----------


def _part_summary(units: list[UnitStatus], doors: dict[int, Door] | None = None) -> dict[str, dict]:
    """부품 종류마다 가장 급한 상태와 그 예정일, 상태별 개수. 역 화면의 "부품별 상태" 표와 노선 격자에 쓴다.

    doors(문 id → Door)를 주면 부품 하나하나(어느 문인지·상태·예정일)도 급한 순으로 넣는다 — 역 화면에서
    "위험 12개가 어느 문인지" 작업 지시서에 옮겨 적으려고(2026-11-02). 노선 목록(24개 역)에는 안 넣는다.
    """
    by_code: dict[str, list[UnitStatus]] = {}
    for u in units:
        by_code.setdefault(u.part_type_code, []).append(u)
    out = {}
    for code, us in by_code.items():
        w = worst(us)
        out[code] = {
            "status": w.status,
            "prob": w.prob,  # 가장 높은 6개월 고장 가능성
            "expected": round(sum(u.prob for u in us), 2),  # 앞으로 6개월 예상 고장 수(가능성 합)
            "due": w.due,
            "days_left": w.days_left,
            "part_id": w.part_id,
            "total": len(us),
            "counts": counts(us),
            "wx_pct": w.cal.wx_pct if w.cal else 0.0,  # 이 역 날씨로 수명 몇 % 변하나(2026-12-20)
            "wx_by": w.cal.wx_by if w.cal else None,
        }
        if doors is not None:
            out[code]["units"] = [
                {
                    "part_id": u.part_id,
                    "side": doors[u.door_id].side if u.door_id else None,
                    "no": f"{doors[u.door_id].car}-{doors[u.door_id].position}" if u.door_id else None,
                    "status": u.status,
                    "prob": u.prob,
                    "due": u.due,
                    "days_left": u.days_left,
                }
                for u in sorted(us, key=lambda u: (*urgency(u), u.door_id or 0))
            ]
    return out


_wx_profile: dict = {}


def _station_weather(name: str) -> list[str]:
    """이 역(가까운 관측소) 평소 날씨 중 노선 기준보다 10% 이상 센 것 — 화면 표시용 짧은 말."""
    from psd.weather import station_profile

    if "p" not in _wx_profile:
        try:
            _wx_profile["p"] = station_profile()
        except Exception:
            _wx_profile["p"] = None
    p = _wx_profile["p"]
    stn = AWS_STN_BY_STATION.get(name)
    if p is None or stn not in p.index:
        return []
    words = {"humid": "습함", "heat": "더움", "cold": "추움", "wind": "바람 셈"}
    return [words[b] for b in words if b in p.columns and p.loc[stn, b] >= 1.1]


@app.get("/api/stations")
def list_stations(db: Session = Depends(get_db)):
    by_station: dict[int, list[UnitStatus]] = {}
    statuses = all_unit_statuses(db)
    for u in statuses:  # 역마다 따로 조회하지 않고 한 번에 가져와 나눔(N+1 방지)
        by_station.setdefault(u.station_id, []).append(u)

    repeat_by_station: dict[int, int] = {}
    for r in _repeat_map(db).values():
        if r.flagged:
            repeat_by_station[r.station_id] = repeat_by_station.get(r.station_id, 0) + 1

    rows = []
    totals = {"빨강": 0, "노랑": 0, "확인_필요": 0}
    for s in db.execute(select(Station).order_by(Station.seq)).scalars():  # 노선 순서(ID는 영구 번호라 순서와 다를 수 있다)
        units = by_station.get(s.id, [])
        c = counts(units)
        for k in totals:
            totals[k] += c[k]
        top = worst(units) if units else None
        rows.append(
            {
                "id": s.id,
                "seq": s.seq,
                "name": s.name,
                "open_date": s.open_date,
                "aws_station": AWS_STATION_NAMES[AWS_STN_BY_STATION[s.name]],
                "near_water": s.near_water,
                "in_service": s.in_service,
                "weather": _station_weather(s.name),  # 평소보다 센 날씨(2026-12-20)
                "vendor": STATION_BY_ID[s.id].vendor if s.id in STATION_BY_ID else "",  # 유지보수 업체(역 목록 파일)
                "counts": c,
                "repeat_doors": repeat_by_station.get(s.id, 0),  # 반복 고장 의심 문 수(psd/repeat.py) — 노선도·역 목록 표시용
                # 역 목록에서 "이 역에서 가장 챙길 것"을 보여 주려고 — 개통 전 역은 부품이 없어 None
                "next": {
                    "status": top.status,
                    "prob": top.prob,
                    "due": top.due,
                    "days_left": top.days_left,
                    "part_type_code": top.part_type_code,
                } if top else None,
                "expected": round(sum(u.prob for u in units), 1),  # 앞으로 6개월 예상 고장 수
                "parts": _part_summary(units),
            }
        )
    # 교체 기록이 한 번도 없는 부품은 예정일을 설치일(PSD 사용개시일)로 추정한다 — 관리자가 예정일을 얼마나 믿을지 보라고 비율을 같이 준다
    data_quality = {"parts": len(statuses), "no_record": sum(1 for u in statuses if not u.has_record)}
    return {"stations": rows, "totals": totals, "data_quality": data_quality}


# ---------- 4-1b. 관리 현황(교체 예정 목록, 최근 교체 기록) ----------


@app.get("/api/work-items")
def work_items(db: Session = Depends(get_db)):
    """챙길 목록: 고장 가능성이 높음·보통인(또는 기록 부족인) 부품이 있는 역 x 부품을 한 줄씩, 급한 순서로.

    2026-11-28: 예전엔 예정일로 묶었는데(같은 날 개통한 역의 같은 부품 32개가 같은 예정일), 고장 나야 교체하는 현장에선 예정일이
    할 일이 되지 않아 앞으로 6개월 고장 가능성(psd/status.py)으로 바꿨다.
    2026-11-30: 역 x 부품 x 상태로 묶으면 같은 역·부품이 높음·보통 두 줄로 갈라지고 예상 고장 수도 역 화면과 어긋나서, 역 x 부품
    한 줄로 바꿨다. 상태 = 그중 가장 급한 것, prob = 가장 높은 곳의 가능성, counts = 상태별 개수, expected = 그 역 그 부품 전체의
    가능성 합(역 화면 "부품별 상태"와 같은 값).
    """
    stations = {s.id: s.name for s in db.execute(select(Station)).scalars()}
    door_labels = {d.id: d.label for d in db.execute(select(Door)).scalars()}

    rep_doors = {r.door_id for r in _repeat_map(db).values() if r.flagged}
    groups: dict[tuple[int, str], list[UnitStatus]] = {}
    for u in all_unit_statuses(db):
        groups.setdefault((u.station_id, u.part_type_code), []).append(u)

    items = []
    for (station_id, code), units in groups.items():
        flagged = sorted((u for u in units if u.status != "초록"), key=urgency)
        if not flagged:
            continue
        first = flagged[0]
        counts = {k: sum(1 for u in units if u.status == k) for k in ("빨강", "노랑", "확인_필요")}
        items.append(
            {
                "station_id": station_id,
                "station_name": stations[station_id],
                "part_type_code": code,
                "part_name": NAME_BY_CODE[code],
                "status": first.status,  # 가장 급한 상태
                "prob": first.prob,  # 가장 높은 곳의 가능성
                "counts": counts,  # 상태별 개수(높음·보통·기록 부족)
                "count": len(flagged),  # 높음·보통·기록 부족인 개수
                "total": len(units),
                "expected": round(sum(u.prob for u in units), 2),  # 그 역 그 부품 전체의 가능성 합 = 역 화면과 같은 값
                "due": first.due,  # 참고(부품 상세)
                # 1개뿐이면 화면이 바로 그 부품 상세로 갈 수 있게 id와 위치를 같이 준다
                "part_id": first.part_id if len(flagged) == 1 else None,
                "location": (door_labels[first.door_id] if first.door_id else STATION_WIDE) if len(flagged) == 1 else None,
                "doors": [door_labels[u.door_id] for u in flagged if u.door_id][:40],
                "repeat": sum(1 for u in flagged if u.door_id in rep_doors),  # 그중 반복 고장 의심 문 수
            }
        )
    items.sort(key=lambda x: (RANK[x["status"]], -x["prob"], x["station_id"], x["part_type_code"]))
    return {"today": date.today(), "items": items, "part_count": sum(x["count"] for x in items)}


@app.get("/api/replacement-records")
def recent_replacement_records(
    limit: int = 20,
    offset: int = 0,
    order: str = "created",
    station_id: int | None = None,
    part: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    reason: str | None = None,
    action: str | None = None,
    db: Session = Depends(get_db),
):
    """교체 기록 목록(교체 기록 탭의 기록 찾기, 현황의 "최근 교체 기록").

    order=created(기본): 입력 순서 최신부터. 업로드가 제대로 들어갔는지 확인하는 용도.
    한 번에 올린 기록은 입력 시각이 같아서, 그 안에서는 교체일 최신부터 늘어놓는다.
    order=replaced: 교체일 최신부터.
    station_id·part(부품 종류 코드)·교체일 기간(date_from~date_to, 양 끝 포함)·reason(사유 코드)·action(조치 코드)으로 거르고
    offset으로 쪽을 넘긴다. total은 거른 뒤의 건수.
    """
    if order not in ("created", "replaced"):
        raise HTTPException(400, "order는 created 또는 replaced여야 함")
    if reason is not None and reason not in REASON_CODE_TO_LABEL:
        raise HTTPException(400, f"reason은 {', '.join(REASON_CODE_TO_LABEL)} 중 하나여야 함")
    if action is not None and action not in ACTIONS:
        raise HTTPException(400, f"action은 {', '.join(ACTIONS)} 중 하나여야 함")
    limit = max(1, min(limit, 200))
    offset = max(0, offset)
    newest_replaced = (ReplacementRecord.replaced_on.desc(), ReplacementRecord.id.desc())
    sort = newest_replaced if order == "replaced" else (ReplacementRecord.created_at.desc(), *newest_replaced)
    where = []
    if station_id is not None:
        where.append(ReplacementRecord.station_id == station_id)
    if part:
        where.append(ReplacementRecord.id.in_(select(ReplacementPart.record_id).where(ReplacementPart.part_type_code == part)))
    if date_from:
        where.append(ReplacementRecord.replaced_on >= date_from)
    if date_to:
        where.append(ReplacementRecord.replaced_on <= date_to)
    if reason:
        where.append(ReplacementRecord.reason == reason)
    if action:
        where.append(ReplacementRecord.action == action)
    records = (
        db.execute(
            select(ReplacementRecord)
            .options(joinedload(ReplacementRecord.station), joinedload(ReplacementRecord.door),
                     joinedload(ReplacementRecord.parts))
            .where(*where)
            .order_by(*sort)
            .offset(offset)
            .limit(limit)
        )
        .unique()
        .scalars()
        .all()
    )
    total = db.scalar(select(func.count(ReplacementRecord.id)).where(*where))
    return {
        "total": total,
        "records": [
            {
                "id": r.id,
                "replaced_on": r.replaced_on,
                "station_id": r.station_id,
                "station_name": r.station.name,
                "location": r.door.label if r.door else STATION_WIDE,
                "reason": r.reason,
                "reason_label": REASONS[r.reason],
                "parts": [NAME_BY_CODE[p.part_type_code] for p in r.parts],
                **_detail_dict(_sig_of(r)),
                "created_by": r.created_by,
                "created_at": r.created_at,
            }
            for r in records
        ],
    }


# ---------- 4-1c. 반복 고장 문 (psd/repeat.py) ----------


def _repeat_map(db: Session, station_id: int | None = None) -> dict[int, DoorRepeat]:
    """문 id → 반복 고장 통계. station_id를 주면 그 역만(같은 역끼리만 비교하므로 결과는 같다)."""
    today = date.today()
    q = (
        select(ReplacementRecord.door_id, ReplacementRecord.replaced_on, ReplacementRecord.station_id, ReplacementPart.part_type_code)
        .join(ReplacementPart, ReplacementPart.record_id == ReplacementRecord.id)
        .where(ReplacementRecord.reason == "fail", ReplacementRecord.door_id.is_not(None),
               ReplacementRecord.replaced_on >= window_start(today))
    )
    dq = select(Door.id, Door.station_id)
    if station_id is not None:
        q = q.where(ReplacementRecord.station_id == station_id)
        dq = dq.where(Door.station_id == station_id)
    by_record: dict[tuple[int, date], list[str]] = {}
    for door_id, day, _, code in db.execute(q):
        by_record.setdefault((door_id, day), []).append(code)
    doors_by_station: dict[int, list[int]] = {}
    for door_id, st in db.execute(dq):
        doors_by_station.setdefault(st, []).append(door_id)
    failures = [(door_id, day, codes) for (door_id, day), codes in by_record.items()]
    return find_repeat_doors(failures, doors_by_station, today)


def _repeat_dict(r: DoorRepeat) -> dict:
    return {
        "failures": r.failures,
        "peer_mean": round(r.peer_mean, 2) if r.peer_mean is not None else None,
        "ratio": round(r.ratio, 1) if r.ratio is not None else None,
        "p_value": round(r.p_value, 4) if r.p_value is not None else None,
        "flagged": r.flagged,
        "by_part": [{"code": c, "name": NAME_BY_CODE[c], "count": n} for c, n in r.by_part.most_common()],
        "last": r.last,
    }


REPEAT_RULE = {"window_years": REPEAT_WINDOW_YEARS, "min_failures": REPEAT_MIN_FAILURES, "p_max": REPEAT_P_MAX}


# ---------- 교체주기 모델의 날씨 민감도와 담당자 수동 0 (psd/calibrate.py, 설계 3장, 2026-11-27) ----------


def _ensure_weather_table() -> None:
    from psd.models import AiTrainSetting, AnalysisSetting, StatusSetting, WeatherSetting

    WeatherSetting.__table__.create(engine, checkfirst=True)
    StatusSetting.__table__.create(engine, checkfirst=True)  # 교체임박 기준(2026-11-28)도 같이
    AnalysisSetting.__table__.create(engine, checkfirst=True)  # 고장 경향 기준(2026-11-30)도 같이
    AiTrainSetting.__table__.create(engine, checkfirst=True)  # AI 학습 방식(2026-12-19)
    from psd.models import ForecastCheck

    ForecastCheck.__table__.create(engine, checkfirst=True)  # 부품수량 예측 점검(2026-12-20)
    from psd.models import ExcelOutbox, StatusSnapshot

    StatusSnapshot.__table__.create(engine, checkfirst=True)
    ExcelOutbox.__table__.create(engine, checkfirst=True)  # 프로그램 입력 → 엑셀 쓸 차례(2026-12-01)  # 반영 직전 상태(2026-12-01, 첫 화면 "바뀐 것")


def _warm_up() -> None:
    """서버가 켜질 때 한 번: 상태(수명 보정·나이)와 내년 예측을 캐시에 채운다. 실패해도 화면은 그때 다시 계산한다."""
    try:
        with SessionLocal() as db:
            all_unit_statuses(db)
            _budget(db, None)
            _month_weights(db)
            from psd import forecast_check

            forecast_check.check(db)  # 지난해 되짚기(기록이 바뀌었을 때만 다시 계산)
    except Exception:
        link.log.exception("미리 계산하지 못했습니다(화면을 열 때 계산합니다)")


class WeatherSettingIn(BaseModel):
    part_type_code: str
    bundle: str
    enabled: bool
    updated_by: str | None = Field(default=None, max_length=50)
    reason: str | None = Field(default=None, max_length=200)


@app.get("/api/weather-sensitivity")
def weather_sensitivity(db: Session = Depends(get_db)):
    """장애부위마다 날씨 민감도(습기·열·추위·바람)와 그 근거(같은 역·같은 달 안 비율비), 담당자 설정, 역 사이 주기 차이."""
    from psd.calibrate import WEATHER_BUNDLES, WEATHER_MIN_FAILURES, W_PRIOR_ZERO, W_PRIOR_ZERO_HUMID
    from psd.models import WeatherSetting

    cal = calibration_map(db)
    try:
        settings = {(r.part_type_code, r.bundle): r for r in db.execute(select(WeatherSetting)).scalars()}
    except Exception:
        db.rollback()
        settings = {}
    out = []
    for p in PART_TYPES:
        rows = [c for (sid, code), c in cal.items() if code == p["code"]]
        if not rows:
            continue
        info = rows[0].weather or {}
        speeds = [c.speed for c in rows]
        years = [c.years for c in rows]
        out.append({
            "code": p["code"], "name": p["name"], "group": p["group"].replace(" 장애", ""), "formula": p["formula"],
            "failures": sum(c.failures for c in rows), "estimated": bool(info.get("estimated")), "reason": info.get("reason", ""),
            "w": info.get("w", {}), "p": info.get("p", {}), "rr": info.get("rr", {}), "off": info.get("off", []),
            "speed_min": round(min(speeds), 3), "speed_max": round(max(speeds), 3),
            "years_min": round(min(years), 2), "years_max": round(max(years), 2),
            "settings": {b: {"enabled": r.enabled, "updated_by": r.updated_by, "reason": r.reason, "updated_at": r.updated_at}
                         for (c, b), r in settings.items() if c == p["code"]},
        })
    return {"bundles": list(WEATHER_BUNDLES), "min_failures": WEATHER_MIN_FAILURES,
            "prior_zero": W_PRIOR_ZERO, "prior_zero_humid": W_PRIOR_ZERO_HUMID, "parts": out}


@app.post("/api/weather-sensitivity")
def set_weather_setting(body: WeatherSettingIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    """담당자가 장애부위 × 묶음의 날씨 학습을 끄거나(민감도 0 고정) 다시 켠다. 바꾼 사람·때·이유를 남긴다.
    주기가 다시 계산되고(캐시 열쇠에 이 표가 들어 있다), AI 위험도 모델도 기록이 바뀐 것처럼 다시 학습한다."""
    from psd.calibrate import WEATHER_BUNDLES
    from psd.models import WeatherSetting

    if body.part_type_code not in NAME_BY_CODE:
        raise HTTPException(400, "모르는 장애부위입니다")
    if body.bundle not in WEATHER_BUNDLES:
        raise HTTPException(400, "모르는 날씨 묶음입니다")
    _ensure_weather_table()
    row = db.execute(select(WeatherSetting).where(WeatherSetting.part_type_code == body.part_type_code,
                                                  WeatherSetting.bundle == body.bundle)).scalar_one_or_none()
    if row is None:
        row = WeatherSetting(part_type_code=body.part_type_code, bundle=body.bundle)
        db.add(row)
    row.enabled = body.enabled
    row.updated_at = datetime.now().replace(microsecond=0)
    row.updated_by = (body.updated_by or "").strip() or None
    row.reason = (body.reason or "").strip() or None
    db.commit()
    return {"ok": True, "part_type_code": body.part_type_code, "bundle": body.bundle, "enabled": body.enabled}


# ---------- 상태 기준·수동 주기 (2026-11-28, psd/models.py StatusSetting) ----------
# 코레일 담당자: "교체임박 기준을 적을 수 있게, 학습된 값이 너무 아니다 싶으면 고칠 수 있게".
# 상태 = 앞으로 6개월 안 고장 가능성(psd/status.py). 기준은 %로 받아 0~1로 저장한다.

class StatusSettingIn(BaseModel):
    part_type_code: str = Field(max_length=20)  # "*" = 모든 부품 기본
    high_pct: int | None = Field(default=None, ge=1, le=99)  # 이 % 이상이면 높음
    mid_pct: int | None = Field(default=None, ge=1, le=99)  # 이 % 이상이면 보통
    manual_years: float | None = Field(default=None, ge=0.5, le=MAX_YEARS)
    updated_by: str | None = Field(default=None, max_length=50)
    reason: str | None = Field(default=None, max_length=200)


@app.get("/api/status-settings")
def status_settings(db: Session = Depends(get_db)):
    """부품마다 지금 쓰는 높음·보통 기준(0~1), 수동 주기, 학습한 주기(역 사이 범위), 상태별 개수, 바꾼 사람·때·이유."""
    from psd.calibrate import ALL_PARTS, DEFAULT_RULE, status_rules
    from psd.models import StatusSetting

    cal = calibration_map(db)
    rules = status_rules(db)
    try:
        rows = {r.part_type_code: r for r in db.execute(select(StatusSetting)).scalars()}
    except Exception:
        db.rollback()
        rows = {}
    by_code: dict[str, list[UnitStatus]] = {}
    for u in all_unit_statuses(db):
        by_code.setdefault(u.part_type_code, []).append(u)
    who = lambda r: {"high_prob": r.high_prob, "mid_prob": r.mid_prob, "manual_years": r.manual_years,  # noqa: E731
                     "updated_by": r.updated_by, "reason": r.reason, "updated_at": r.updated_at} if r else None
    parts = []
    for p in PART_TYPES:
        cs = [c for (sid, code), c in cal.items() if code == p["code"]]
        if not cs:
            continue
        learned = [c.learned_years for c in cs]
        parts.append({"code": p["code"], "name": p["name"], "group": p["group"].replace(" 장애", ""), "unit": p["unit"],
                      "learned_min": round(min(learned), 2), "learned_max": round(max(learned), 2),
                      "failures": cs[0].type_failures, "counts": counts(by_code.get(p["code"], [])),
                      **rules.get(p["code"], rules[ALL_PARTS]), "setting": who(rows.get(p["code"]))})
    from psd.status import MIN_KNOWN_FAILURES

    return {"default": {**rules[ALL_PARTS], "setting": who(rows.get(ALL_PARTS))}, "builtin": DEFAULT_RULE,
            "min_known_failures": MIN_KNOWN_FAILURES, "parts": parts}


@app.post("/api/status-settings")
def set_status_setting(body: StatusSettingIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    """높음·보통 기준(%)과 수동 주기(년)를 정한다. 모두 비우면 그 줄을 지워 자동(기본·학습값)으로 되돌린다.
    수동 주기를 바꾸면 예정일·가능성이 바뀌므로 AI 위험도 모델도 기록이 바뀐 것처럼 다시 학습한다."""
    from psd.calibrate import ALL_PARTS
    from psd.models import StatusSetting

    code = body.part_type_code
    if code != ALL_PARTS and code not in NAME_BY_CODE:
        raise HTTPException(400, "모르는 부품입니다")
    if code == ALL_PARTS and body.manual_years is not None:
        raise HTTPException(400, "수동 주기는 부품마다 정합니다(부품마다 수명이 달라서)")
    if body.high_pct is not None and body.mid_pct is not None and body.mid_pct >= body.high_pct:
        raise HTTPException(400, "보통 기준은 높음 기준보다 낮아야 합니다")
    _ensure_weather_table()
    row = db.execute(select(StatusSetting).where(StatusSetting.part_type_code == code)).scalar_one_or_none()
    empty = body.high_pct is None and body.mid_pct is None and body.manual_years is None
    if empty:
        if row is not None:
            db.delete(row)
    else:
        if row is None:
            row = StatusSetting(part_type_code=code)
            db.add(row)
        row.high_prob = body.high_pct / 100 if body.high_pct is not None else None
        row.mid_prob = body.mid_pct / 100 if body.mid_pct is not None else None
        row.manual_years = round(body.manual_years, 2) if body.manual_years is not None else None
        row.updated_at = datetime.now().replace(microsecond=0)
        row.updated_by = (body.updated_by or "").strip() or None
        row.reason = (body.reason or "").strip() or None
    db.commit()
    return {"ok": True, "part_type_code": code, "cleared": empty}


# ---------- 역별·시기별 고장 분석 (psd/analysis.py, 날씨_역분석_엑셀연동_설계.md 1·2장, 2026-11-27) ----------


def _analysis_args(panel, group, code, months, season, daytype, holiday):
    from psd import analysis as A

    ms = sorted({int(m) for m in (months or "").split(",") if m.strip().isdigit() and 1 <= int(m) <= 12}) or None
    cm = A.code_mask(panel, group or None, code or None)
    if not cm.any():
        raise HTTPException(400, "고른 장애부위가 없습니다")
    dm = A.day_mask(panel, ms, season or None, daytype or None, holiday or None)
    if not dm.any():
        raise HTTPException(400, "거른 조건에 맞는 날이 없습니다")
    key = (group or "", code or "", tuple(ms or ()), season or "", daytype or "", holiday or "")
    return cm, dm, key


@app.get("/api/analysis/meta")
def analysis_meta(db: Session = Depends(get_db)):
    """분석 화면 고르기 목록: 대분류, 날씨 조건, 기간, 공휴일 파일, 날씨 자료로 채운 비율."""
    from psd import analysis as A

    panel = A.get_panel(db)
    groups = []
    for p in PART_TYPES:
        g = A.group_of(p)
        if g not in groups:
            groups.append(g)
    return A.clean({
        "from": panel.days[0], "to": panel.days[-1], "groups": groups,
        "codes": [{"code": p["code"], "name": p["name"], "group": A.group_of(p)} for p in PART_TYPES],
        "seasons": list(A.SEASONS), "conditions": [{"key": k, "label": v[0]} for k, v in A.CONDITIONS.items()],
        "holidays": len(panel.holidays), "holiday_to": max(panel.holidays) if panel.holidays else None,
        "weather_filled_share": float(panel.filled.mean()) if panel.filled is not None else None,
        "env_filled": any(v for vals in environment().values.values() for v in vals.values()),
    })


@app.get("/api/analysis/stations")
def analysis_stations(group: str | None = None, code: str | None = None, months: str | None = None, season: str | None = None,
                      daytype: str | None = None, holiday: str | None = None, db: Session = Depends(get_db)):
    """질문 1: 어느 역이 가장 고장이 잦은가(기대 대비, 노선 평균 쪽으로 당김) + 역 날씨·환경으로 설명."""
    from psd import analysis as A

    panel = A.get_panel(db)
    cm, dm, key = _analysis_args(panel, group, code, months, season, daytype, holiday)
    return A.clean(A.cached("stations", key, lambda: A.station_ranking(panel, cm, dm)))


@app.get("/api/analysis/location")
def analysis_location(group: str | None = None, code: str | None = None, months: str | None = None, season: str | None = None,
                      daytype: str | None = None, holiday: str | None = None, db: Session = Depends(get_db)):
    """역 위치 × 날씨 × 고장(2026-11-30): 노선 순서대로 역별 고장 건수와 역 날씨(습도·기온·비·결로·바람), 날씨마다 장소·시기 연관."""
    from psd import analysis as A

    panel = A.get_panel(db)
    cm, dm, key = _analysis_args(panel, group, code, months, season, daytype, holiday)
    return A.clean(A.cached("location", key, lambda: A.location_weather(panel, cm, dm)))


HALF_N_KEY = "station_half_n"


def _half_n_setting(db: Session):
    """역 기록을 반만 믿는 고장 수(담당자 기준) — (값, 줄 또는 None)."""
    from psd import analysis as A
    from psd.models import AnalysisSetting

    try:
        row = db.execute(select(AnalysisSetting).where(AnalysisSetting.key == HALF_N_KEY)).scalar_one_or_none()
    except Exception:  # 표가 아직 없는 DB
        db.rollback()
        row = None
    return (row.value if row else A.STATION_HALF_N_DEFAULT), row


@app.get("/api/analysis/part-weather")
def analysis_part_weather(st: int | None = None, group: str | None = None, code: str | None = None, months: str | None = None,
                          season: str | None = None, daytype: str | None = None, holiday: str | None = None,
                          db: Session = Depends(get_db)):
    """역 × 부품 × 날씨(2026-11-30): 부품마다 어떤 날씨(습도·기온·비·결로·바람이 높은 날)에 고장이 많은가.
    역(st)을 고르면 노선 전체 값과 그 역 기록을 '역 기록을 반만 믿는 고장 수'(담당자 기준)로 섞은 값, 안 고르면 노선 전체 값."""
    from psd import analysis as A

    panel = A.get_panel(db)
    if st is not None and st not in panel.station_ids:
        raise HTTPException(404, "운영 중인 역이 아닙니다")
    cm, dm, key = _analysis_args(panel, group, code, months, season, daytype, holiday)
    grid = A.cached("pw_grid", key[2:], lambda: A.part_weather_grid(panel, dm))
    half_n, row = _half_n_setting(db)
    view = A.part_weather_view(panel, grid, cm, half_n, st)
    return A.clean({**view, "station_id": st, "station_name": panel.station_names.get(st) if st else None,
                    "half_n": half_n, "half_n_default": A.STATION_HALF_N_DEFAULT,
                    "suggest": A.cached("pw_suggest", key[2:], lambda: A.suggest_half_n(grid)),
                    "setting": {"value": row.value, "updated_at": row.updated_at, "updated_by": row.updated_by, "reason": row.reason} if row else None})


class HalfNIn(BaseModel):
    value: float | None = Field(default=None, ge=1, le=1000)  # None = 기본값으로 되돌림
    updated_by: str | None = Field(default=None, max_length=50)
    reason: str | None = Field(default=None, max_length=200)


@app.post("/api/analysis/settings/half-n")
def set_half_n(body: HalfNIn, db: Session = Depends(get_db)):
    """역 기록을 반만 믿는 고장 수(담당자 기준)를 정한다. 비우면 줄을 지워 기본값으로. 계산은 그때그때 섞으므로 다시 학습할 것은 없다."""
    from psd.models import AnalysisSetting

    _ensure_weather_table()
    row = db.execute(select(AnalysisSetting).where(AnalysisSetting.key == HALF_N_KEY)).scalar_one_or_none()
    if body.value is None:
        if row is not None:
            db.delete(row)
    else:
        if row is None:
            row = AnalysisSetting(key=HALF_N_KEY)
            db.add(row)
        row.value = round(float(body.value), 1)
        row.updated_at = datetime.now().replace(microsecond=0)
        row.updated_by = (body.updated_by or "").strip() or None
        row.reason = (body.reason or "").strip() or None
    db.commit()
    return {"ok": True, "value": body.value}


@app.get("/api/analysis/stations/{station_id}")
def analysis_station(station_id: int, group: str | None = None, code: str | None = None, months: str | None = None,
                     season: str | None = None, daytype: str | None = None, holiday: str | None = None, db: Session = Depends(get_db)):
    """한 역: 잦은 장애부위·문(질문 1)과 언제 잦은가(질문 2)."""
    from psd import analysis as A

    panel = A.get_panel(db)
    if station_id not in panel.station_ids:
        raise HTTPException(404, "운영 중인 역이 아닙니다")
    cm, dm, key = _analysis_args(panel, group, code, months, season, daytype, holiday)
    return A.clean(A.cached("station", (station_id, *key), lambda: {
        "detail": A.station_detail(panel, station_id, cm, dm), "when": A.when(panel, cm, dm, station_id)}))


@app.get("/api/analysis/when")
def analysis_when(group: str | None = None, code: str | None = None, months: str | None = None, season: str | None = None,
                  daytype: str | None = None, holiday: str | None = None, db: Session = Depends(get_db)):
    """질문 2(노선 전체): 달·계절·요일, 날씨 조건, 평년보다 습한 날 등, 공휴일, 역 × 달 히트맵, 이 역만 그 계절에 유독."""
    from psd import analysis as A

    panel = A.get_panel(db)
    cm, dm, key = _analysis_args(panel, group, code, months, season, daytype, holiday)
    return A.clean(A.cached("when", key, lambda: A.when(panel, cm, dm)))


@app.get("/api/analysis/parts")
def analysis_parts(months: str | None = None, season: str | None = None, daytype: str | None = None, holiday: str | None = None,
                   db: Session = Depends(get_db)):
    """장애부위마다 날씨 영향(평년보다 습한 날 등 · 날씨 조건 뒤 일주일 · 주말). 고장 20건 미만은 재지 않는다. 처음엔 몇 초 걸린다."""
    from psd import analysis as A

    panel = A.get_panel(db)
    _cm, dm, key = _analysis_args(panel, None, None, months, season, daytype, holiday)
    return A.clean({"parts": A.cached("parts", key, lambda: A.part_weather_table(panel, dm))})


@app.get("/api/repeat-doors")
def repeat_doors(db: Session = Depends(get_db)):
    """같은 역 다른 문보다 유난히 고장이 잦은 문(반복 고장 의심). 우연일 확률이 낮은 순."""
    doors = {d.id: d for d in db.execute(select(Door).options(joinedload(Door.station))).scalars()}
    flagged = sorted((r for r in _repeat_map(db).values() if r.flagged), key=lambda r: (r.p_value, -r.failures))
    return {
        "today": date.today(),
        "since": window_start(date.today()),
        "rule": REPEAT_RULE,
        "doors_checked": len(doors),
        "doors": [
            {
                "door_id": r.door_id,
                "station_id": r.station_id,
                "station_name": doors[r.door_id].station.name,
                "side": doors[r.door_id].side,
                "label": doors[r.door_id].label,
                "no": f"{doors[r.door_id].car}-{doors[r.door_id].position}",
                **_repeat_dict(r),
            }
            for r in flagged
        ],
    }


# ---------- 4-2. 역 ----------


@app.get("/api/stations/{station_id}")
def get_station(station_id: int, db: Session = Depends(get_db)):
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(404, "역 없음")

    statuses = station_unit_statuses(db, station_id)
    by_door: dict[int | None, list[UnitStatus]] = {}
    station_units = []  # 역 단위 소분류(종합제어반·UPS 등)
    for u in statuses:
        if u.door_id is None:
            station_units.append(u)
        else:
            by_door.setdefault(u.door_id, []).append(u)

    doors = db.execute(select(Door).where(Door.station_id == station_id).order_by(Door.side, Door.car, Door.position)).scalars().all()
    repeat = _repeat_map(db, station_id)
    sides: dict[str, list[dict]] = {side: [] for side in SIDES if any(d.side == side for d in doors)}  # 이 역에 있는 선로만
    for d in doors:
        door_units = by_door.get(d.id)
        if not door_units:
            raise HTTPException(
                500, f"문 {d.id}의 계산 결과 없음. python scripts/compute_cycles.py 를 먼저 실행해야 함"
            )
        w = worst(door_units)
        sides[d.side].append(
            {
                "id": d.id,
                "car": d.car,
                "position": d.position,
                "label": d.label,
                "no": f"{d.car}-{d.position}",
                "worst_status": w.status,
                "worst_prob": w.prob,
                "worst_days_left": w.days_left,
                "repeat": repeat[d.id].flagged,  # 반복 고장 의심(psd/repeat.py)
            }
        )

    return {
        "station": {
            "id": station.id,
            "name": station.name,
            "open_date": station.open_date,
            "aws_station": AWS_STATION_NAMES[AWS_STN_BY_STATION[station.name]],
            "near_water": station.near_water,
            "in_service": station.in_service,
            "vendor": STATION_BY_ID[station.id].vendor if station.id in STATION_BY_ID else "",
            "psd_install_date": PSD_START[station.id],  # 역 화면에 개통일과 따로 보여 준다(개통 2016인데 PSD는 2022인 역이 있다)
            "service_interval_min": SERVICE_INTERVAL_MIN,  # 참고용, 계산에는 안 씀 — psd/cycle.py 주석 참고
            # 장애 이력 양식의 역 정보 칸(기록에서 채움, 2026-11-24 v3). 없으면 None
            "info": {k: getattr(station, k) for k in STATION_INFO_FIELDS},
            "seq": station.seq,
            "aliases": list(STATION_BY_ID[station.id].aliases) if station.id in STATION_BY_ID else [],
        },
        # 역 환경(고정 파일 data/private/역환경.xlsx, psd/stations.py): 카테고리마다 항목·값. 표시용, 계산엔 안 씀
        "environment": (lambda e: {"source": e.source, "categories": e.for_station(station.id), "warnings": e.warnings[:20]})(environment()),
        "station_units": [_unit_dict(u) for u in sorted(station_units, key=lambda u: list(NAME_BY_CODE).index(u.part_type_code))],
        "sides": {sid: {"label": SIDES[sid], "doors": sides[sid]} for sid in sides},
        "counts": counts(statuses),
        "parts": _part_summary(statuses, {d.id: d for d in doors}),
        "repeat_rule": REPEAT_RULE,
    }


# ---------- 4-3. 문 ----------


@app.get("/api/doors/{door_id}")
def get_door(door_id: int, db: Session = Depends(get_db)):
    door = db.get(Door, door_id)
    if door is None:
        raise HTTPException(404, "문 없음")
    station = db.get(Station, door.station_id)
    parts = db.execute(select(Part).where(Part.door_id == door_id)).scalars().all()
    cal = calibration_map(db, station_id=door.station_id)
    ages = part_ages(db)
    units = [to_unit_status(p, _part_cycle(p, db), cal=cal.get((p.station_id, p.part_type_code)), age=ages.get(p.id)) for p in parts]
    units.sort(key=lambda u: list(NAME_BY_CODE).index(u.part_type_code) if u.part_type_code in NAME_BY_CODE else 0)
    return {
        "door": {
            "id": door.id,
            "station_id": station.id,
            "station_name": station.name,
            "side": door.side,
            "side_label": SIDES[door.side],
            "car": door.car,
            "position": door.position,
            "label": door.label,
            "no": f"{door.car}-{door.position}",
        },
        "units": [_unit_dict(u) for u in units],
        "repeat": _repeat_dict(_repeat_map(db, door.station_id)[door.id]),
        "repeat_rule": REPEAT_RULE,
    }


# ---------- 4-4. 부품 상세 ----------


@app.get("/api/parts/{part_id}")
def get_part(part_id: int, db: Session = Depends(get_db)):
    part = db.get(Part, part_id, options=[joinedload(Part.station), joinedload(Part.door), joinedload(Part.part_type)])
    if part is None:
        raise HTTPException(404, "부품 없음")
    cycle = _part_cycle(part, db)
    cal = calibration_map(db, station_id=part.station_id).get((part.station_id, part.part_type_code))
    unit = to_unit_status(part, cycle, cal=cal, age=part_ages(db).get(part.id))

    weather_basis = None
    if part.part_type.formula in CAUSES:
        climate = _climate()
        aws_stn = AWS_STN_BY_STATION[part.station.name]
        sc, ref = climate["obs"][aws_stn], climate["ref"]
        af = _af_by_stn()[aws_stn]  # 기간 평균 가속 계수 — "이 역의 권장 주기"와 같은 계산
        weather_basis = {
            "observatory": AWS_STATION_NAMES[aws_stn],
            "station_climate": sc,
            "reference_climate": ref,
            "weather_period": {"start": climate["start"], "end": climate["end"]},
            "causes": [
                {"name": name, "variable": var, "af": round(af[key], 2) if key else 1.0, "weight_default": weight}
                for name, var, key, weight in CAUSES[part.part_type.formula]
            ],
        }

    history = (
        db.execute(
            select(ReplacementRecord, ReplacementPart)
            .join(ReplacementPart, ReplacementPart.record_id == ReplacementRecord.id)
            .where(
                ReplacementPart.part_type_code == part.part_type_code,
                ReplacementRecord.station_id == part.station_id,
                ReplacementRecord.door_id == part.door_id,
            )
            .order_by(ReplacementRecord.replaced_on.desc())
        )
        .all()
    )

    return {
        "part": {
            "id": part.id,
            "part_type_code": part.part_type_code,
            "part_name": part.part_type.name,
            "group": part.part_type.group_name,
            "formula": part.part_type.formula,
            "station_id": part.station_id,
            "station_name": part.station.name,
            "door_id": part.door_id,
            "door_label": part.door.label if part.door else STATION_WIDE,
        },
        "cycle": {
            "base_years": round(cycle.base_years, 2),
            "lo_years": round(cycle.lo_years, 2),
            "hi_years": round(cycle.hi_years, 2),
            "judgment": cycle.judgment,
        },
        "cycle_years": round(unit.cycle_years, 2),
        "calibration": _cal_dict(cal),
        "install_date": unit.install_date,
        "due": unit.due,
        "due_lo": unit.due_lo,
        "due_hi": unit.due_hi,
        "days_left": unit.days_left,
        "status": unit.status,
        "prob": unit.prob,
        "age": unit.age,
        "known": unit.known,
        "weather_basis": weather_basis,
        "risk": (lambda r: _risk_dict(r) if r else None)((_risk_preds(db) or {}).get(part.id)),
        "history": [
            {"replaced_on": rec.replaced_on, "reason": rec.reason, "reason_label": REASONS[rec.reason],
             "created_by": rec.created_by, **_detail_dict(_sig_of(rec))}
            for rec, _rp in history
        ],
    }


# ---------- 4-4b. 고장 위험도 ML 모델 (psd/risk.py, 2026-11-16) ----------

RISK_FACTORS = ["fails_since_full", "fails_total", "door_fail_36m", "age_full", "yrs_since_fail"]  # 화면에 보여 줄 특징


def _risk_preds(db: Session) -> dict | None:
    from psd import risk

    return risk.predict_all(db)


def _model_row_dict(m) -> dict:
    from psd import risk

    algo = m.algo or "hgb"
    # 마지막 평가 점수: 2026-12-20 전 버전엔 없다 — 학습 때 채점한 값으로 채운다
    ev = m.last_eval or ({**{k: m.metrics["challenger"][k] for k in ("auc", "top_k_precision", "lift", "base_rate")},
                          "holdout": m.metrics["holdout"], "at": m.trained_at.date().isoformat()}
                         if (m.metrics or {}).get("challenger") else None)
    return {"version": m.id, "trained_at": m.trained_at, "trigger": m.trigger, "data_end": m.data_end,
            "last_train_snapshot": m.last_train_snapshot, "train_rows": m.train_rows, "status": m.status, "reason": m.reason,
            "metrics": m.metrics, "importance": m.importance[:6], "algo": algo, "algo_name": risk.ALGOS.get(algo, algo),
            "last_eval": ev, "chosen_by": m.chosen_by, "chosen_at": m.chosen_at, "chosen_reason": m.chosen_reason,
            "usable": risk._model_file(m.id).exists()}


def _risk_model_info(db: Session) -> dict | None:
    from psd import risk

    row = risk.active_row(db)
    return {**_model_row_dict(row), "horizon_days": risk.HORIZON_DAYS} if row is not None else None


# AI 위험도 모델 학습은 한 달에 한 번, 담당자가 동의했을 때만 뒤에서 돈다(2026-12-19 — 예전엔 업로드·되돌리기마다).
import threading  # noqa: E402

_retrain_lock = threading.Lock()
_retrain_state: dict = {"running": False, "last": None, "error": None, "started_at": None}


def _retrain_job(trigger: str, force: bool = False, base_file: str | None = None, note: str = "") -> None:
    """AI 위험도 모델 학습(뒤에서 돈다). 2026-12-19부터 기록을 반영해도 저절로 돌지 않는다 —
    한 달에 한 번 담당자가 동의했을 때만(/api/risk-models/retrain). base_file이면 그 사전 학습 모델에 이어서 학습."""
    from psd import risk

    with _retrain_lock:
        if _retrain_state["running"]:
            return
        _retrain_state.update(running=True, error=None, started_at=datetime.now())
    db = get_session()
    try:
        base = risk.load_pretrained(risk.PRETRAINED_DIR / base_file) if base_file else None
        _retrain_state["last"] = {**risk.retrain(db, trigger, force=force, base=base, who=note),
                                  "finished_at": datetime.now().isoformat(timespec="seconds")}
    except Exception as e:  # 실패해도 지금 모델을 그대로 쓴다 — 화면에 알린다
        db.rollback()
        _retrain_state["error"] = f"{type(e).__name__}: {e}"
    finally:
        db.close()
        _retrain_state["running"] = False


def _train_setting(db: Session):
    from psd.models import AiTrainSetting

    _ensure_weather_table()
    return db.get(AiTrainSetting, 1)


def _pretrained_info() -> dict | None:
    from psd import risk

    found = risk.find_pretrained()
    if not found:
        return None
    path, meta = found
    return {"file": path.name, "lines": meta["lines"], "created_at": meta["created_at"], "train_rows": meta["train_rows"],
            "auc": round(meta["metrics"]["val_lines"]["auc"], 3), "baseline_auc": round(meta["metrics"]["baseline"]["auc"], 3)}


@app.get("/api/risk-models/offer")
def retrain_offer(db: Session = Depends(get_db)):
    """첫 화면 알림: 지금 학습을 권할지(한 달에 한 번, 기록이 바뀌었고 충분할 때), 학습 방식(정했으면)과 고를 수 있는 것."""
    from psd import risk

    st = _train_setting(db)
    offer = risk.retrain_offer(db)
    if _retrain_state["running"]:
        offer.update(can=False, why="지금 학습하는 중입니다")
    return {**offer, "running": _retrain_state["running"], "error": _retrain_state["error"], "last_result": _retrain_state["last"],
            "modes": risk.MODES, "mode": st.mode if st else None, "base_file": st.base_file if st else None,
            "chosen_at": st.chosen_at if st else None, "chosen_by": st.chosen_by if st else None, "pretrained": _pretrained_info()}


class RetrainIn(BaseModel):
    agreed_by: str = Field(min_length=1, max_length=50)  # 동의한 담당자(학습 기록에 남는다)
    mode: str | None = Field(None, pattern="^(scratch|continue)$")  # 첫 학습 때만: 학습 방식


@app.get("/api/risk-models")
def list_risk_models(limit: int = 20, db: Session = Depends(get_db)):
    """AI 모델 버전 이력(최근부터)과 지금 쓰는 모델, 재학습 상태."""
    from psd.models import RiskModel

    rows = db.execute(select(RiskModel).order_by(RiskModel.id.desc()).limit(max(1, min(limit, 100)))).scalars().all()
    st = _retrain_state
    return {"active": _risk_model_info(db), "models": [_model_row_dict(m) for m in rows],
            "retrain": {"running": st["running"], "started_at": st["started_at"], "last": st["last"], "error": st["error"]}}


class SelectModelIn(BaseModel):
    chosen_by: str = Field(min_length=1, max_length=50)
    reason: str | None = Field(None, max_length=200)


@app.post("/api/risk-models/{version}/select")
def select_risk_model(version: int, body: SelectModelIn, db: Session = Depends(get_db)):
    """담당자가 쓸 AI 모델을 고른다(2026-12-20). 마지막 평가 점수를 보고 고르고, 고른 사람·때·이유를 남긴다."""
    from psd import risk

    who = body.chosen_by.strip()
    if not who:
        raise HTTPException(400, "고른 사람 이름을 적으세요")
    if _retrain_state["running"]:
        raise HTTPException(409, "지금 학습하는 중입니다 — 끝난 뒤 고르세요")
    try:
        return risk.select_model(db, version, who, (body.reason or "").strip())
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/virtual-field")
def virtual_field():
    """가상 현장 결과(scripts/virtual_field.py → data/processed/virtual_field.csv). 없으면 rows=[]."""
    import csv

    path = Path(__file__).resolve().parent.parent / "data" / "processed" / "virtual_field.csv"
    if not path.exists():
        return {"rows": []}
    num = lambda v: float(v) if v not in ("", None) else None  # noqa: E731
    with path.open(encoding="utf-8-sig") as fh:
        rows = [{k: (v if k in ("scenario", "cutoff") else num(v)) for k, v in r.items()} for r in csv.DictReader(fh)]
    return {"rows": rows}


@app.post("/api/risk-models/retrain", status_code=202)
def retrain_risk_model(body: RetrainIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    """담당자가 동의한 학습(한 달에 한 번). 첫 학습이면 mode로 방식을 정해 저장한다(그 뒤엔 바꾸지 않음)."""
    from psd import risk
    from psd.models import AiTrainSetting

    who = body.agreed_by.strip()
    if not who:
        raise HTTPException(400, "동의한 사람 이름을 적으세요")
    if _retrain_state["running"]:
        raise HTTPException(409, "지금 학습하는 중입니다")
    offer = risk.retrain_offer(db)
    if not offer["can"]:
        raise HTTPException(409, offer["why"])
    st = _train_setting(db)
    if st is None:
        if body.mode is None:
            raise HTTPException(400, "첫 학습이라 학습 방식을 골라야 합니다")
        base = None
        if body.mode == "continue":
            pre = _pretrained_info()
            if pre is None:
                raise HTTPException(400, "이어서 학습할 사전 학습 모델이 없습니다(models/pretrained) — 처음부터를 고르세요")
            base = pre["file"]
        st = AiTrainSetting(id=1, mode=body.mode, base_file=base, chosen_at=datetime.now().replace(microsecond=0), chosen_by=who)
        db.add(st)
        db.commit()
    note = f"{who} 동의 · {'이어서' if st.mode == 'continue' else '처음부터'} · "
    background.add_task(_retrain_job, "consent", False, st.base_file if st.mode == "continue" else None, note)
    return {"queued": True, "mode": st.mode}


def _risk_dict(r: dict) -> dict:
    f = r["features"]
    return {"prob": round(r["prob"], 4), "rank": r["rank"], "of": r["of"],
            "factors": {k: round(f[k], 2) for k in RISK_FACTORS}}


@app.get("/api/risk")
def risk_ranking(limit: int = 20, station_id: int | None = None, db: Session = Depends(get_db)):
    """6개월 안 고장 확률이 높은 부품(문·부품 하나하나). 모델이 없으면 model=None(scripts/train_risk_model.py로 만든다)."""
    from psd import risk

    preds = risk.predict_all(db)
    if preds is None:
        return {"model": None, "parts": []}
    limit = max(1, min(limit, 200))
    ids = sorted(preds, key=lambda i: preds[i]["rank"])
    parts = {p.id: p for p in db.execute(select(Part).options(joinedload(Part.station), joinedload(Part.door))
                                          .where(Part.id.in_(ids[:2000]))).scalars()}
    rows = []
    for pid in ids:
        p = parts.get(pid)
        if p is None or (station_id is not None and p.station_id != station_id):
            continue
        rows.append({"part_id": pid, "station_id": p.station_id, "station_name": p.station.name,
                     "location": p.door.label if p.door else STATION_WIDE, "part_name": NAME_BY_CODE[p.part_type_code],
                     **_risk_dict(preds[pid])})
        if len(rows) >= limit:
            break
    probs = [r["prob"] for r in preds.values()]
    return {"model": _risk_model_info(db), "mean_prob": round(sum(probs) / len(probs), 4), "parts": rows}


# ---------- 4-6-1. 내년 부품 사용량(예산) 계획 (2026-11-28, psd/demand.py) ----------
# 코레일 요구: 연간 계획 예산 — 내년에 부품을 몇 개 쓸지 모델로, 전체와 업체별로. 교체 계획(예정일 하나씩)과 달리
# 한 부품이 여러 번 고장 나는 것·돌발 고장·사전조치 교체까지 센다. 시뮬레이션이 몇 초 걸려 기록이 그대로면 결과를 다시 쓴다.

_budget_cache: dict = {}


def _budget(db: Session, year: int | None) -> dict:
    from psd.calibrate import data_version
    from psd.demand import forecast

    today = date.today()
    year = year or today.year + 1
    if not today.year < year <= today.year + 3:
        raise HTTPException(400, f"예측할 해는 {today.year + 1}~{today.year + 3}년 중 하나여야 합니다")
    key = (data_version(db, today), year)
    if _budget_cache.get("key") != key:
        try:
            _budget_cache.update(key=key, value=forecast(db, year, today))
        except ValueError as e:
            raise HTTPException(400, str(e))
        try:  # 내년 예측을 "당시 예측"으로 남긴다 — 그해가 끝나면 실제와 맞춰 본다(psd/forecast_check.py)
            from psd import forecast_check

            _ensure_weather_table()
            forecast_check.save_live(db, _budget_cache["value"], today)
        except Exception:
            db.rollback()
            link.log.exception("예측 점검 기록을 남기지 못했습니다")
    return _budget_cache["value"]


@app.get("/api/budget-check")
def budget_check(db: Session = Depends(get_db)):
    """부품수량 예측 점검: 해마다 예측(80% 범위) vs 실제 교체·단순교체 수, 오차."""
    from psd import forecast_check

    _ensure_weather_table()
    return forecast_check.check(db)


@app.get("/api/budget-plan")
def budget_plan(year: int | None = None, db: Session = Depends(get_db)):
    """내년(year) 부품 사용량: 소분류 × (전체·업체 1·업체 2), 교체(주요 부품)·단순교체(부속 부품), 평균과 80% 범위.
    비교용으로 재작년 실적, 올해 기록(마지막 기록 날까지)과 올해 예상(기록 + 모델이 채운 나머지)."""
    out = dict(_budget(db, year))
    by_station = out.pop("by_station")  # 줄마다는 엑셀 '역별' 시트. 화면엔 역 합계만
    tot: dict[int, dict] = {}
    for x in by_station:
        t = tot.setdefault(x["station_id"], {"station_id": x["station_id"], "station": x["station"], "vendor": x["vendor"], "uses": 0.0})
        t["uses"] += x["full"] + x["partial"]
    out["station_totals"] = sorted(({**t, "uses": round(t["uses"], 1)} for t in tot.values()), key=lambda t: -t["uses"])
    # 달별: 수명 모델은 계절을 따로 보지 않아 달마다 고르게 나온다. "언제 몰리나"는 고장 경향에서 잰 달별 비율
    # (같은 부품·같은 나이라면 생길 고장 대비, psd/analysis.py)로 한 해 합계를 나눈다 — 합계는 그대로
    w = _month_weights(db)
    out["seasonal"] = w is not None
    if w is not None:
        out["totals"] = {k: {**v, "monthly": [round(sum(v["monthly"]) * x, 1) for x in w]} for k, v in out["totals"].items()}
    return out


@app.get("/api/usage-chart")
def usage_chart(db: Session = Depends(get_db)):
    """내년 준비 탭의 막대 그래프(2026-11-30): 부품 사용 수(교체 + 단순교체)를 연도별·달별·역별로, 업체·부품까지 나눠.

    actual: 기록의 실제 사용 [연, 월, 역 id, 소분류, 건수] — 화면이 연·달·역으로 묶는다.
    forecast: 내년 예측(/api/budget-plan과 같은 계산) — 역 x 소분류, 업체 x 소분류 x 달(고장 경향의 달별 비율로 나눔),
    올해 남은 기간(마지막 기록 날 뒤 ~ 연말) 업체 x 소분류. 평균값이라 소수다.
    """
    from psd.stations import VENDORS

    rows = db.execute(
        select(extract("year", ReplacementRecord.replaced_on), extract("month", ReplacementRecord.replaced_on), ReplacementRecord.station_id,
               ReplacementPart.part_type_code, func.count())
        .join(ReplacementPart, ReplacementPart.record_id == ReplacementRecord.id)
        .where(ReplacementRecord.action.in_(("full", "partial")))
        .group_by(extract("year", ReplacementRecord.replaced_on), extract("month", ReplacementRecord.replaced_on), ReplacementRecord.station_id,
                  ReplacementPart.part_type_code)
    ).all()
    fc = _budget(db, None)
    w = _month_weights(db)
    monthly: dict[str, dict[str, list[float]]] = {}
    rest: dict[str, dict[str, float]] = {}
    for r in fc["rows"]:
        for v in VENDORS:
            b = r["by"][v]
            m = b["monthly"]
            if w is not None:
                m = [sum(m) * x for x in w]
            monthly.setdefault(v, {})[r["code"]] = [round(x, 2) for x in m]
            rest.setdefault(v, {})[r["code"]] = b["rest"]["uses"]["mean"]
    by_station: dict[tuple[int, str], float] = {}
    for x in fc["by_station"]:
        by_station[(x["station_id"], x["code"])] = by_station.get((x["station_id"], x["code"]), 0.0) + x["full"] + x["partial"]
    stations = [{"id": s.id, "name": s.name, "vendor": STATION_BY_ID[s.id].vendor if s.id in STATION_BY_ID else ""}
                for s in db.execute(select(Station).order_by(Station.id)).scalars() if s.in_service]
    stations.sort(key=lambda s: STATION_BY_ID[s["id"]].seq if s["id"] in STATION_BY_ID else 999)
    return {
        "vendors": list(VENDORS), "data_end": fc["data_end"], "forecast_year": fc["year"], "this_year": date.today().year,
        "parts": [{"code": p["code"], "name": p["name"]} for p in PART_TYPES], "stations": stations,
        "actual": [[int(y), int(m), sid, code, int(n)] for y, m, sid, code, n in rows],
        "forecast": {"by_station": [[sid, code, round(v, 2)] for (sid, code), v in by_station.items()],
                     "monthly": monthly, "rest": rest},
        # 막대 위 숫자는 위 카드와 같은 합계로(부품마다 반올림한 값을 더하면 1~2개 어긋난다)
        "totals": {"next": fc["totals"]["전체"]["next"]["uses"]["mean"],
                   "this_year": (fc["totals"]["전체"]["this_year_expected"] or {}).get("uses")},
    }


def _month_weights(db: Session) -> list[float] | None:
    """달마다 한 해 고장 중 몫(합 1). 고장 경향의 달별 비율 × 그 달 날 수. 잴 수 없으면 None."""
    try:
        from psd import analysis as A

        panel = A.get_panel(db)
        cm, dm = A.code_mask(panel), A.day_mask(panel)
        by_month = A.cached("when", ("", "", (), "", "", ""), lambda: A.when(panel, cm, dm))["by_month"]
        days = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        raw = [(m.get("ratio") or 1.0) * d for m, d in zip(by_month, days)]
        tot = sum(raw)
        return [x / tot for x in raw] if len(raw) == 12 and tot > 0 else None
    except Exception:
        return None


@app.get("/api/budget-plan/export")
def export_budget_plan(year: int | None = None, db: Session = Depends(get_db)):
    """예산 계획 엑셀: 범위별 시트(전체·업체 1·업체 2 — 부품 x 교체/단순교체 평균·범위·비교), "역별"(역 x 부품 평균), "설명"."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter

    r = _budget(db, year)
    Y = r["year"]
    wb = Workbook()
    head_fill = PatternFill("solid", fgColor="1D5EA8")

    def sheet(ws, header: list[str], rows: list[list], widths: list[int]):
        ws.append(header)
        for cell in ws[1]:
            cell.font, cell.fill = Font(bold=True, color="FFFFFF"), head_fill
        for row in rows:
            ws.append(row)
        ws.freeze_panes = "B2"
        for i, w in enumerate(widths, start=1):
            ws.column_dimensions[get_column_letter(i)].width = w

    rng = lambda x: f"{x['lo']}~{x['hi']}"  # noqa: E731
    first = True
    for scope in ("전체", *r["vendors"]):
        ws = wb.active if first else wb.create_sheet()
        ws.title = scope
        first = False
        rows = []
        for row in [*r["rows"], {"name": "합계", "by": r["totals"]}]:
            b = row["by"][scope]
            ly, ty = b["last_year"], b["this_year_expected"]
            rows.append([row["name"], round(b["next"]["full"]["mean"]), rng(b["next"]["full"]), round(b["next"]["partial"]["mean"]),
                         rng(b["next"]["partial"]), round(b["next"]["uses"]["mean"]), rng(b["next"]["uses"]),
                         round(b["next_fail"]["failures"]["mean"]), ly["uses"] if ly else "", round(ty["uses"]) if ty else "",
                         b["this_year_recorded"]["uses"]])
        sheet(ws, ["부품", f"{Y} 교체(주요 부품)", "범위", f"{Y} 단순교체(부속)", "범위", f"{Y} 부품 합계", "범위(80%)", f"{Y} 고장 출동",
                   f"{Y - 2} 실적", f"{Y - 1} 예상", f"{Y - 1} 기록(~{r['data_end']:%m/%d})"], rows,
              [16, 14, 10, 15, 10, 13, 11, 12, 10, 10, 15])
        for cell in ws[ws.max_row]:
            cell.font = Font(bold=True)
    st = [[x["station"], x["vendor"], x["name"], x["full"], x["partial"], round(x["full"] + x["partial"], 2)] for x in r["by_station"]
          if x["full"] or x["partial"]]
    ws = wb.create_sheet("역별")
    sheet(ws, ["역", "업체", "부품", f"{Y} 교체(평균)", f"{Y} 단순교체(평균)", "합계"], st, [12, 9, 16, 14, 16, 10])
    ws.auto_filter.ref = ws.dimensions
    note = wb.create_sheet("설명")
    for line in [
        f"{Y}년 부품 사용량 예측 — 만든 날 {r['today']}, 기록은 {r['data_end']}까지(그 뒤는 모델로 채움), 시뮬레이션 {r['n_sims']}번",
        "부품 사용 = 조치가 교체(주요 부품) 또는 단순교체(부속 부품)인 건수. 수리·조정·리셋·기타는 부품을 사지 않는 것으로 봄",
        "방법: 부품마다 지금 나이에서 출발해, 기록으로 보정한 수명(역 x 부품)으로 고장을 뽑고, 조치는 그 부품의 지난 고장 조치 비율대로. "
        "사전조치 교체는 지난 1년 비율로 더함",
        "범위(80%): 시뮬레이션 10번 중 8번이 이 안. 평균만 잡으면 절반은 모자라니 예비 몫은 범위 위 끝을 참고",
        "업체: 역 목록 파일(data/stations/동해선_역목록.xlsx)의 업체 칸. 비어 있는 역은 전체에만 들어감",
        "한계: 사전조치가 나이를 되돌리는 효과는 넣지 않아 고장 쪽이 조금 많게 나올 수 있음. 더미 기록이면 시뮬레이터 가정이 맞을 때의 값",
    ]:
        note.append([line])
    note.column_dimensions["A"].width = 140
    buf = io.BytesIO()
    wb.save(buf)
    return _xlsx_response(buf.getvalue(), f"부품사용량_예산계획_{Y}.xlsx", f"budget_plan_{Y}.xlsx")


# ---------- 4-7. 교체 기록 올리기 (엑셀이 원본, psd/sync.py) ----------
# 2026-11-01: 한 건 입력 화면·API는 없앴다. 현장 정비기록(엑셀)이 유일한 원본이어야 다음 업로드 때
# "엑셀에 없는 기록"이 헷갈리지 않는다. 고칠 때도 엑셀을 고쳐 다시 올린다.


def _resolve_rows(db: Session, parsed: list[ParsedRow], skip_bad: bool = False
                  ) -> tuple[list[tuple[ParsedRow, RecordSig]], list[str], list[str]]:
    """엑셀 행의 역·선로·출입문·소분류를 DB id로 바꾼다. 돌려주는 것: ([(행, 기록)], 새로 만든 선로 목록, 뺀 줄).

    skip_bad가 아니면 한 행이라도 틀리면 아무것도 하지 않는다(all-or-nothing). skip_bad면(2026-12-19 사용자 결정 —
    엑셀이 원본인 현장에서 한 줄 오타로 전체가 막히지 않게) 틀린 행만 빼고 "N행: 이유"로 돌려준다.
    처음 보는 부본선(상부본선·하부본선)이 나오면 그 선로의 문과 부품을 만든다(데이터셋_v3_설계.md 4장) — 커밋은 부르는 쪽이 정한다.
    """
    # 행마다 Door·Station·Part를 따로 조회하면 업로드 1건에 수천 번 DB 왕복이 생긴다(N+1). 미리 한 번씩만 읽어 딕셔너리로 찾는다
    station_by_id = {s.id: s for s in db.execute(select(Station)).scalars()}
    # 역 이름 → 역: 역 목록 파일의 옛 이름도 받는다(예: 선암 → 개운포)
    station_by_name = {n: station_by_id[i] for n, i in STATION_ID_BY_NAME.items() if i in station_by_id}
    door_by_key = {(d.station_id, d.side, d.car, d.position): d for d in db.execute(select(Door)).scalars()}
    tracks = {(k[0], k[1]) for k in door_by_key}
    part_keys = {(p.station_id, p.door_id, p.part_type_code) for p in db.execute(select(Part)).scalars()}

    errors: list[str] = []
    resolved = []
    added: list[str] = []
    for row in parsed:
        station = station_by_name.get(row.station_name)
        if station is None:
            errors.append(f"{row.row_no}행: 역 이름을 못 찾음: {row.station_name!r}")
            continue
        if not station.in_service:
            errors.append(f"{row.row_no}행: {station.name}은(는) 아직 PSD 운영 전인 역입니다")
            continue
        # PSD 사용개시 전 날짜(2026을 2016으로 치는 오타 등)가 들어가면 설치일이 그날로 바뀌어 부품이 수천 일 지난 "위험"이 됐다(2026-11-02 QA)
        if row.replaced_on < PSD_START[station.id]:
            errors.append(f"{row.row_no}행: 발생일 {row.replaced_on}이 {station.name} PSD 사용개시일({PSD_START[station.id]})보다 앞섭니다")
            continue

        door_id = None
        if row.side:
            car, position = (int(x) for x in row.door_no.split("-"))
            if (station.id, row.side) not in tracks and row.side not in MAIN_SIDES:
                new_doors = ensure_track(db, station.id, row.side, PSD_START[station.id])
                db.flush()
                for d in new_doors:
                    door_by_key[(d.station_id, d.side, d.car, d.position)] = d
                part_keys |= {(p.station_id, p.door_id, p.part_type_code) for p in db.execute(
                    select(Part).where(Part.door_id.in_([d.id for d in new_doors]))).scalars()}
                tracks.add((station.id, row.side))
                added.append(f"{station.name} {SIDES[row.side]}")
            door = door_by_key.get((station.id, row.side, car, position))
            if door is None:
                errors.append(f"{row.row_no}행: {station.name} {SIDES[row.side]} {row.door_no} 문을 못 찾음(지금은 선로마다 1-1 ~ 4-4)")
                continue
            door_id = door.id

        if (station.id, door_id, row.unit_code) not in part_keys:
            errors.append(f"{row.row_no}행: {station.name}에 {NAME_BY_CODE[row.unit_code]} 부품이 없음")
            continue
        resolved.append((row, _sig_from_row(station.id, door_id, row)))

    if errors and (not skip_bad or not resolved):
        raise HTTPException(400, {"message": f"{len(errors)}건 오류 — 아무것도 저장하지 않았습니다", "errors": errors})
    return resolved, added, errors


def _sig_from_row(station_id: int, door_id: int | None, row: ParsedRow) -> RecordSig:
    return RecordSig(station_id, door_id, row.replaced_on, row.reason_code, (row.unit_code,), row.action_code, row.symptom,
                     row.symptom_detail, row.cause_text, row.action_detail, row.track_raw, row.home, row.receiver, row.received,
                     row.completed, row.created_by)


_SIG_TEXT = ["symptom", "symptom_detail", "cause_text", "action_detail", "track_raw", "home", "receiver", "received", "completed"]


def _sig_of(r: ReplacementRecord) -> RecordSig:
    return RecordSig(r.station_id, r.door_id, r.replaced_on, r.reason, tuple(sorted(p.part_type_code for p in r.parts)),
                     r.action or "full", *(getattr(r, k) for k in _SIG_TEXT), r.created_by)


def _detail_dict(sig: RecordSig) -> dict:
    """화면에 보여 줄 양식 칸(조치·장애형태·장애내용·원인 ...)."""
    return {"action": sig.action, "action_label": ACTIONS[sig.action], "fault_type": FAULT_TYPE[sig.action],
            **{k: getattr(sig, k) for k in _SIG_TEXT}}


def _record_dict(r: ReplacementRecord) -> dict:
    """지우는 기록을 그대로 적어 둔다(UploadBatch.removed — 되돌릴 때 이걸로 다시 넣는다)."""
    sig = _sig_of(r)
    return {**{k: getattr(sig, k) for k in RecordSig.__dataclass_fields__}, "replaced_on": r.replaced_on.isoformat(),
            "parts": list(sig.parts), "created_at": r.created_at.isoformat() if r.created_at else None, "batch_id": r.batch_id}


def _sig_from_dict(x: dict) -> RecordSig:
    fields = {k: x.get(k) for k in RecordSig.__dataclass_fields__}
    fields.update(replaced_on=date.fromisoformat(x["replaced_on"]), parts=tuple(x["parts"]), action=x.get("action") or "full")
    return RecordSig(**fields)


def _add_record(db: Session, sig: RecordSig, batch_id: int | None, created_at: datetime | None = None) -> None:
    record = ReplacementRecord(replaced_on=sig.replaced_on, station_id=sig.station_id, door_id=sig.door_id, reason=sig.reason,
                               action=sig.action, created_by=sig.worker, batch_id=batch_id, **{k: getattr(sig, k) for k in _SIG_TEXT})
    if created_at is not None:
        record.created_at = created_at
    record.parts = [ReplacementPart(part_type_code=code) for code in sig.parts]
    db.add(record)


def _update_station_info(db: Session, resolved: list[tuple[ParsedRow, RecordSig]]) -> list[str]:
    """양식의 역 정보 칸(본부·PSD설치·설치년도·업체 ...)을 역에 저장한다 — 역마다 가장 최근 기록의 값. 바뀐 역 이름 목록."""
    latest: dict[int, dict] = {}
    for row, sig in sorted(resolved, key=lambda x: x[1].replaced_on):
        latest.setdefault(sig.station_id, {}).update(row.station_info)
    changed = []
    for sid, info in latest.items():
        st = db.get(Station, sid)
        diff = {k: v for k, v in info.items() if k in STATION_INFO_FIELDS and getattr(st, k) != v}
        for k, v in diff.items():
            setattr(st, k, v)
        if diff:
            changed.append(st.name)
    return changed


def _delete_record(db: Session, r: ReplacementRecord) -> None:
    for p in r.parts:
        db.delete(p)
    db.delete(r)


def _recompute_parts(db: Session, part_keys: set[tuple[int, int | None, str]]) -> None:
    """부품의 설치일(마지막 전체 교체일)과 기록 여부를 남은 기록으로 다시 맞춘다.

    기록을 넣고 지운 뒤 한 번만 부른다. 넣은 기록마다 설치일을 앞뒤로 비교해 바꾸던 예전 방식은
    지우기가 함께 있으면 순서에 따라 틀릴 수 있어서, 끝난 상태에서 한 번에 다시 센다.
    설치일(새 수명 시작)은 조치가 "교체"일 때만 바뀐다 — 단순교체·수리·조정·리셋·기타는 부품이 새것이 되는 게 아니다
    (향후_방향_MVP이후.md 5절). 기록 여부(has_record)는 어떤 기록이든 켠다.
    """
    if not part_keys:
        return
    station_ids = {sid for sid, _door, _code in part_keys}
    agg = {
        (sid, door_id, code): (last, n)
        for sid, door_id, code, last, n in db.execute(
            select(ReplacementRecord.station_id, ReplacementRecord.door_id, ReplacementPart.part_type_code,
                   func.max(case((ReplacementRecord.action == "full", ReplacementRecord.replaced_on))),
                   func.count(ReplacementRecord.id))
            .join(ReplacementPart, ReplacementPart.record_id == ReplacementRecord.id)
            .where(ReplacementRecord.station_id.in_(station_ids))
            .group_by(ReplacementRecord.station_id, ReplacementRecord.door_id, ReplacementPart.part_type_code)
        )
    }
    # 업로드 두 개가 겹쳐 같은 부품을 동시에 바꾸지 않게 부품 행을 잠근다(SELECT ... FOR UPDATE).
    # populate_existing=True가 있어야 이 세션에 캐시된 옛 값이 아니라 DB의 최신 값을 받는다.
    parts = db.execute(
        select(Part).where(Part.station_id.in_(station_ids)).with_for_update().execution_options(populate_existing=True)
    ).scalars()
    for p in parts:
        key = (p.station_id, p.door_id, p.part_type_code)
        if key in part_keys:
            last, n = agg.get(key, (None, 0))
            p.install_date = last or PSD_START[p.station_id]
            p.has_record = n > 0


class _Labels:
    """화면에 보여 줄 기록 한 줄(역 이름·문 이름·부품 이름)."""

    def __init__(self, db: Session):
        self.station = {s.id: s.name for s in db.execute(select(Station)).scalars()}
        self.door = {d.id: d.label for d in db.execute(select(Door)).scalars()}

    def row(self, sig: RecordSig) -> dict:
        return {
            "replaced_on": sig.replaced_on, "station_id": sig.station_id, "station_name": self.station[sig.station_id],
            "location": self.door[sig.door_id] if sig.door_id else STATION_WIDE, "reason": sig.reason,
            "reason_label": REASONS[sig.reason], "parts": [NAME_BY_CODE[c] for c in sig.parts], **_detail_dict(sig),
            "created_by": sig.worker,
        }


SHOW_ROWS = 300  # 비교 결과에 줄 단위로 보여 줄 최대 수(건수는 전부 센다)
MISSING_WARN = 20  # 엑셀에서 빠진 기록이 이만큼 넘으면 "다른 파일을 고른 것 같다"고 경고


def _sync(db: Session, content: bytes, file_name: str, delete_missing: bool | None, uploaded_by: str | None = None,
          source: str | None = None, counts_only: bool = False, with_changes: bool = True, skip_bad: bool = True) -> dict:
    """엑셀을 DB와 비교하고 엑셀에 맞춘다(flush까지만). 커밋·롤백은 부르는 쪽이 정한다 —
    비교 화면·정비기록 시연은 롤백, "반영하기"는 커밋. source="link"는 연동 파일 감지로 반영한 것(업로드 이력에 표시).
    counts_only면 건수·줄만 내고 기록은 넣지 않는다 — 교체주기 영향(changes) 계산이 수십 초 걸려서, 연동 파일 감지는 이것만 쓴다.

    - 엑셀에만 있음 → 넣는다 / 같은 역·문·날짜·소분류인데 다른 칸이 다름 → 고친다
    - DB에만 있음(비교 범위 안) → 엑셀에서 지운 것으로 보고 지운다. delete_missing이 None(기본, 2026-12-19)이면
      저절로 정한다: 지운다, 단 MISSING_WARN건 넘게 빠졌거나(다른 파일을 고른 것 같음) 틀린 줄이 있으면(고친 줄에 오타가
      나서 빠진 것일 수 있음) 이번엔 지우지 않는다(delete_held). True/False는 화면에서 사람이 고른 것.
    - 틀린 줄은 빼고 넣는다(skip_bad, bad_rows로 알린다). 읽을 수 있는 줄이 하나도 없으면 400
    - DB에 같은 기록이 여러 번 → 하나만 남긴다
    - 역 정보 칸(본부·PSD설치·업체 ...)은 역에 저장하고, 처음 보는 부본선은 문을 만든다
    """
    try:
        parsed = parse_upload(content, skip_bad=skip_bad)
    except ExcelFormatError as e:
        raise HTTPException(400, str(e))
    resolved, added_tracks, bad_resolve = _resolve_rows(db, parsed.rows, skip_bad=skip_bad)
    bad_rows = parsed.bad_rows + bad_resolve
    sigs = [sig for _row, sig in resolved]
    info_changed = _update_station_info(db, resolved)

    station_ids = {s.station_id for s in sigs}
    scope_from, scope_to = min(s.replaced_on for s in sigs), max(s.replaced_on for s in sigs)
    in_scope = (
        db.execute(
            select(ReplacementRecord).options(joinedload(ReplacementRecord.parts))
            .where(ReplacementRecord.station_id.in_(station_ids), ReplacementRecord.replaced_on.between(scope_from, scope_to))
        ).unique().scalars().all()
    )
    by_id = {r.id: r for r in in_scope}
    d = diff_records(sigs, [(r.id, _sig_of(r)) for r in in_scope])
    delete_held = False
    if delete_missing is None:
        delete_missing = len(d.missing) < MISSING_WARN
        if delete_missing and bad_rows and d.missing:
            delete_missing, delete_held = False, True

    removed_ids = d.db_duplicates + [rid for rid, _sig in d.changed] + (d.missing if delete_missing else [])
    to_delete = [by_id[rid] for rid in removed_ids]
    to_insert = d.new + [sig for _rid, sig in d.changed]
    part_keys = ({(s.station_id, s.door_id, c) for s in to_insert for c in s.parts}
                 | {(r.station_id, r.door_id, p.part_type_code) for r in to_delete for p in r.parts})
    keys = {(sid, code) for sid, _door, code in part_keys}

    labels = _Labels(db)
    old_row = lambda rid: labels.row(_sig_of(by_id[rid]))  # noqa: E731
    result = {
        "file": file_name,
        "sheet": parsed.sheet,
        "header_row": parsed.header_row,
        "skipped_other_line": parsed.skipped_other_line,  # 동해선이 아니라 건너뛴 줄
        # 예측 대상이 아니라 건너뛴 줄: 모두 몇 줄, 소분류별로(많은 순)
        "skipped_not_target": sum(parsed.skipped_not_target.values()),
        "skipped_not_target_by": [{"name": n, "rows": c} for n, c in parsed.skipped_not_target.most_common()],
        "warnings": parsed.warnings[:SHOW_ROWS],  # 받았지만 확인할 것(장애형태 규칙과 다름 등)
        "warning_count": len(parsed.warnings),
        "added_tracks": added_tracks,  # 기록에 처음 나와 문을 만든 선로
        "station_info_changed": info_changed,
        # 범위의 양 끝이 엑셀 몇 행인지도 준다 — 이번 달 파일에 옛날 정정 한 줄만 섞여도 범위가 몇 년으로 넓어져
        # "엑셀에 없는 기록"이 수백 건 뜨는데, 왜 그런지 찾을 수 있게(2026-11-02)
        "scope": {"from": scope_from, "to": scope_to, "stations": len(station_ids),
                  "from_row": min(row.row_no for row, sig in resolved if sig.replaced_on == scope_from),
                  "to_row": min(row.row_no for row, sig in resolved if sig.replaced_on == scope_to)},
        "counts": {"new": len(d.new), "changed": len(d.changed), "missing": len(d.missing), "db_duplicates": len(d.db_duplicates),
                   "same": d.same, "file_duplicates": d.file_duplicates},
        "delete_missing": delete_missing,
        "delete_held": delete_held,  # 틀린 줄이 있어 엑셀에서 빠진 기록을 이번엔 지우지 않음
        "missing_warn": len(d.missing) >= MISSING_WARN,
        "bad_rows": bad_rows[:SHOW_ROWS],  # 틀려서 뺀 줄
        "bad_count": len(bad_rows),
        "new": [labels.row(s) for s in d.new[:SHOW_ROWS]],
        "changed": [{"before": old_row(rid), "after": labels.row(s)} for rid, s in d.changed[:SHOW_ROWS]],
        "missing": [old_row(rid) for rid in d.missing[:SHOW_ROWS]],
        "inserted": len(to_insert),
        "post": sum(1 for s in to_insert if s.reason == "fail"),  # 사후조치
        "pre": sum(1 for s in to_insert if s.reason == "prev"),  # 사전조치
        "deleted": len(to_delete) - len(d.changed),
        "batch_id": None,
        "changes": [],
    }
    if counts_only or (not to_insert and not to_delete):
        return result  # 바뀌는 게 없으면 이력도 남기지 않는다

    before = _group_snapshot(db, keys) if with_changes else None  # 수명 보정을 두 번 다시 계산해 몇 초 걸린다 — 한 건 입력은 생략
    batch = UploadBatch(
        file_name=file_name[:255], scope_from=scope_from, scope_to=scope_to, station_count=len(station_ids),
        inserted=len(d.new), updated=len(d.changed), deleted=result["deleted"], removed=[_record_dict(r) for r in to_delete],
        uploaded_by=(uploaded_by or "").strip()[:50] or None, source=source,
    )
    db.add(batch)
    db.flush()
    for r in to_delete:
        _delete_record(db, r)
    for s in to_insert:
        _add_record(db, s, batch.id)
    db.flush()
    _recompute_parts(db, part_keys)
    db.flush()
    result["batch_id"] = batch.id
    result["changes"] = _changes(db, before, _group_snapshot(db, keys)) if with_changes else []
    return result


def _group_snapshot(db: Session, keys: set[tuple[int, str]]) -> dict[tuple[int, str], dict]:
    """역 x 부품 종류 묶음마다 지금의 주기·예정일·상태 개수를 찍어 둔다.

    기록을 넣기 전과 넣은 뒤에 한 번씩 불러 "무엇이 바뀌었는지"를 화면에 보여 주는 데 쓴다.
    값을 dict로 복사해 두므로, 그 뒤에 부품 행이 바뀌어도(설치일 갱신) 찍어 둔 값은 그대로다.
    """
    today = date.today()
    out: dict[tuple[int, str], dict] = {}
    cycle_map = _cycle_map(db)
    cal = calibration_map(db, today, use_cache=False)  # 커밋 전 상태를 봐야 한다. 형상·치우침을 전 역으로 함께 추정해 한 번에 계산
    from psd.calibrate import current_ages

    ages = current_ages(db, today)
    for station_id in {s for s, _ in keys}:
        units: dict[str, list[UnitStatus]] = {}
        for p in db.execute(select(Part).where(Part.station_id == station_id)).scalars():
            if (station_id, p.part_type_code) in keys:
                key = (station_id, p.part_type_code)
                units.setdefault(p.part_type_code, []).append(to_unit_status(p, cycle_map[key], today, cal[key], ages.get(p.id)))
        for code, us in units.items():
            c = cal[(station_id, code)]
            soon = worst(us)
            out[(station_id, code)] = {
                "prob": soon.prob,
                "expected": round(sum(u.prob for u in us), 2),
                "years": round(c.years, 2),
                "formula_years": round(c.formula_years, 2),
                "failures": c.failures,
                "units": c.units,
                "parts": len(us),
                "next_due": soon.due,
                "days_left": soon.days_left,
                "counts": counts(us),
            }
    return out


def _changes(db: Session, before: dict, after: dict) -> list[dict]:
    names = {s.id: s.name for s in db.execute(select(Station)).scalars()}
    rows = [
        {
            "station_id": sid,
            "station_name": names[sid],
            "part_type_code": code,
            "part_name": NAME_BY_CODE[code],
            "before": before[(sid, code)],
            "after": after[(sid, code)],
        }
        for sid, code in before
        if (sid, code) in after
    ]
    rows.sort(key=lambda r: -abs(r["after"]["years"] - r["before"]["years"]))
    return rows


@app.post("/api/replacement-records/compare")
async def compare_replacement_records(file: UploadFile, delete_missing: bool | None = Form(None), db: Session = Depends(get_db)):
    """올리기 전에 DB와 비교만 한다(무엇이 들어가고·고쳐지고·빠지는지, 교체주기가 어떻게 바뀌는지). 저장하지 않는다."""
    try:
        result = _sync(db, await file.read(), file.filename or "업로드.xlsx", delete_missing)
    finally:
        db.rollback()
    del result["batch_id"]  # 롤백해서 없는 이력
    return result


@app.post("/api/replacement-records/sync", status_code=201)
async def sync_replacement_records(background: BackgroundTasks, file: UploadFile, delete_missing: bool | None = Form(None),
                                   uploaded_by: str | None = Form(None), db: Session = Depends(get_db)):
    """비교 화면의 "반영하기": 엑셀에 맞춰 DB를 고치고 업로드 이력을 남긴다(열 형식은 psd/excel_io.py).
    uploaded_by는 화면에서 적은 올린 사람 이름(선택) — 이력에서 누가 올렸는지 보려고(2026-11-02)."""
    content = await file.read()
    _snapshot_before_change(db)
    result = _sync(db, content, file.filename or "업로드.xlsx", delete_missing, uploaded_by)
    db.commit()
    if result["batch_id"]:
        _recheck_link(background, db, result["batch_id"])
    return result


def _recheck_link(background: BackgroundTasks, db: Session, batch_id: int) -> None:
    """연동 파일이 아닌 길(파일 올리기·되돌리기)로 DB가 바뀌면 연동 파일과의 비교를 다시 한다(2026-12-10).
    감시는 파일이 바뀔 때만 비교해서, 예: 프로그램 입력을 되돌리면 엑셀엔 그 줄이 남았는데 "DB와 같음"으로 남아 있었다.
    연동 파일로 반영한 업로드를 되돌린 경우는 "되돌림" 상태를 그대로 둔다(link.on_batch_undone)."""
    from psd.models import LinkedFile

    st = db.get(LinkedFile, 1)
    if st is None or not st.path or st.applied_batch_id == batch_id:
        return
    background.add_task(link.check_once, _link_compare, full=True, recompare=True)


# ---------- 원본 엑셀 연동(psd/link.py, 날씨_역분석_엑셀연동_설계.md 4장, 2026-11-27) ----------
# 연동 파일이 바뀌면 서버가 비교만 해 두고(감시 스레드), 사람이 화면에서 비교 결과를 보고 "반영"을 눌러야 저장한다.


def _link_compare(content: bytes, file_name: str, delete_missing: bool | None = None, counts_only: bool = True) -> dict:
    """연동 파일을 DB와 비교만 한다(자기 세션을 열고 롤백 — 감시 스레드에서도 부른다). 파일이 틀렸으면 link.CompareFailed.
    건수·줄만(counts_only, 1~2초) — 교체주기 영향은 반영한 뒤 결과 화면에서 본다(2026-12-19)."""
    db = get_session()
    try:
        r = _sync(db, content, file_name, delete_missing, counts_only=counts_only)
    except HTTPException as e:
        if e.status_code == 400:
            raise link.CompareFailed(e.detail)
        raise
    finally:
        db.rollback()
        db.close()
    r.pop("batch_id", None)  # 롤백해서 없는 이력
    return r


def _link_try_compare(content: bytes, file_name: str, delete_missing: bool | None = None,
                      counts_only: bool = True) -> tuple[dict | None, dict | None]:
    try:
        return _link_compare(content, file_name, delete_missing, counts_only), None
    except link.CompareFailed as e:
        return None, link.error_summary(e.detail)


_link_watcher = link.Watcher(_link_compare)
_link_watcher.extra = lambda: _flush_outbox()  # 10초마다: 프로그램 입력 중 엑셀에 아직 못 쓴 줄(엑셀이 열려 있었음)을 쓴다

_HASH = r"^[0-9a-f]{64}$"


class LinkPathIn(BaseModel):
    path: str = Field(max_length=1000)


class LinkSetIn(LinkPathIn):
    hash: str = Field(pattern=_HASH)  # 미리 비교해 본 내용 — 그 사이 파일이 바뀌었으면 바꾸지 않는다
    set_by: str | None = Field(None, max_length=100)
    apply: bool = False  # 연동하면서 바로 반영(2026-12-19 — 처음 연동을 한 번에)


class LinkCompareIn(BaseModel):
    delete_missing: bool | None = None  # None = 저절로(_sync)


class LinkApplyIn(LinkCompareIn):
    hash: str = Field(pattern=_HASH)  # 사람이 본 비교 결과의 내용
    uploaded_by: str | None = Field(None, max_length=100)


class LinkHashIn(BaseModel):
    hash: str = Field(pattern=_HASH)


def _link_path(raw: str):
    try:
        return link.validate_path(raw)
    except link.LinkPathError as e:
        raise HTTPException(400, str(e))


def _link_read(p) -> link.Snapshot:
    try:
        return link.read_stable(p)
    except link.FileNotReady as e:
        raise HTTPException(409, str(e))
    except link.LinkPathError as e:
        raise HTTPException(400, str(e))


@contextmanager
def _link_exclusive():
    """감지·비교·반영은 한 번에 하나. 다른 것이 30초 넘게 돌고 있으면 409."""
    try:
        with link.exclusive(timeout=30):
            yield
    except link.LinkBusy as e:
        raise HTTPException(409, str(e))


def _linked_state(db: Session):
    st = link.get_state(db)
    if not st.path:
        raise HTTPException(404, "연동 파일이 정해져 있지 않습니다")
    return st


def _snap_info(p, snap: link.Snapshot) -> dict:
    return {"path": str(p), "file_name": p.name, "hash": snap.hash, "size": snap.size, "excel_open": snap.excel_open,
            "modified": datetime.fromtimestamp(snap.mtime_ns / 1e9).replace(microsecond=0)}


@app.get("/api/link")
def link_status(db: Session = Depends(get_db)):
    """연동 상태(경로·마지막 확인·감지·반영·알림·감지 기록). 화면 위 알림이 10초마다 부른다."""
    return link.status_dict(db, _link_watcher)


_BROWSE_SCRIPT = r"""
import sys, tkinter as tk
from tkinter import filedialog
root = tk.Tk(); root.withdraw(); root.attributes("-topmost", True)
p = filedialog.askopenfilename(title="연동할 정비기록 엑셀 고르기", filetypes=[("Excel", "*.xlsx")])
root.destroy()
sys.stdout.buffer.write((p or "").encode("utf-8"))
"""


@app.post("/api/link/browse")
def link_browse(request: Request):
    """처음 연동할 때 "파일 고르기"(2026-12-01): 서버 PC에 Windows 파일 고르기 창을 띄워 전체 경로를 돌려준다.
    브라우저는 고른 파일의 경로를 알려 주지 않아서다. 창은 서버 PC에 뜨므로 그 PC에서 연 화면(localhost)에서만 된다 —
    다른 PC에서는 경로를 직접 적는다. 창은 따로 띄운 파이썬에서 열어(tkinter는 서버 스레드에서 불안정) 2분 안에 고르지 않으면 닫는다."""
    import subprocess
    import sys

    host = request.client.host if request.client else ""
    if host not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(403, "파일 고르기 창은 서버 PC에서만 열 수 있습니다 — 경로를 직접 적으세요")
    try:
        out = subprocess.run([sys.executable, "-I", "-c", _BROWSE_SCRIPT], capture_output=True, timeout=120,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        return {"path": None, "cancelled": True}
    p = out.stdout.decode("utf-8", "replace").strip()
    if not p:
        return {"path": None, "cancelled": True}
    return {"path": str(Path(p)), "cancelled": False}


@app.post("/api/link/preview")
def link_preview(body: LinkPathIn, db: Session = Depends(get_db)):
    """연동할(바꿀) 파일을 미리 비교만 한다. 아무것도 바꾸지 않는다. 틀린 파일이면 result 대신 error."""
    p = _link_path(body.path)
    snap = _link_read(p)
    result, error = _link_try_compare(snap.content, p.name)
    cur = db.get(link.LinkedFile, 1)
    return {**_snap_info(p, snap), "current_path": cur.path if cur else None, "result": result, "error": error}


@app.post("/api/link")
def link_set(body: LinkSetIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    """미리 비교해 본 파일로 연동한다(처음 정하기·바꾸기). apply면 사람이 본 그 비교 결과를 바로 반영까지 한다
    (2026-12-19: 예전엔 연동 → 비교 결과 보기 → 반영하기 세 번이었다). 반영 결과는 "applied"로 준다."""
    p = _link_path(body.path)
    applied = None
    with _link_exclusive():
        snap = _link_read(p)
        if snap.hash != body.hash:
            raise HTTPException(409, "비교해 본 뒤 파일이 또 바뀌었습니다. 다시 비교해 보세요")
        result, error = _link_try_compare(snap.content, p.name)
        st = link.get_state(db)
        link.set_link(db, st, p, body.set_by)
        st.checked_at = datetime.now()
        link.note_compare(db, st, snap, result, error)
        if body.apply and error is None:
            _snapshot_before_change(db)
            applied = _sync(db, snap.content, p.name, None, body.set_by, source="link")
            link.mark_applied(db, st, snap, applied)
        db.commit()
    return {**link.status_dict(db, _link_watcher), "applied": applied}


@app.delete("/api/link")
def link_unset(db: Session = Depends(get_db)):
    """연동을 끊는다(파일 감시를 멈춤). 이미 반영한 기록과 업로드 이력은 그대로다."""
    with _link_exclusive():
        link.unset_link(db, link.get_state(db))
        db.commit()
    return link.status_dict(db, _link_watcher)


@app.post("/api/link/check")
def link_check_now(db: Session = Depends(get_db)):
    """"지금 확인": 기다리지 않고 바로 파일을 읽어 다시 비교한다."""
    if link.check_once(_link_compare, full=True, recompare=True) is None:
        raise HTTPException(409, "다른 확인·반영이 진행 중입니다. 잠시 뒤 다시 하세요")
    db.expire_all()
    return link.status_dict(db, _link_watcher)


@app.post("/api/link/compare")
def link_compare(body: LinkCompareIn, db: Session = Depends(get_db)):
    """연동 파일의 지금 내용을 비교한다(저장 안 함). 화면의 "비교 결과 보기". 돌려준 hash를 반영할 때 다시 보낸다."""
    with _link_exclusive():
        st = _linked_state(db)
        p = _link_path(st.path)
        try:
            snap = link.read_stable(p)
        except link.FileNotReady as e:
            link.set_issue(db, st, e.issue, str(e))
            db.commit()
            raise HTTPException(409, str(e))
        # 건수·줄만(1~2초). 교체주기 영향까지 미리 계산하면 30초쯤 걸려 반영 뒤 결과 화면에서 보여 준다(2026-12-19)
        result, error = _link_try_compare(snap.content, p.name, body.delete_missing)
        st.checked_at = datetime.now()
        link.clear_issue(db, st)
        link.note_compare(db, st, snap, result, error)
        db.commit()
        state = st.state
    return {**_snap_info(p, snap), "state": state, "result": result, "error": error}


@app.post("/api/link/apply", status_code=201)
def link_apply(body: LinkApplyIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    """사람이 비교 결과를 보고 누른 "반영": 연동 파일에 맞춰 DB를 고친다. 업로드 이력에 "연동 파일 감지"로 남아 되돌릴 수 있다.
    비교한 뒤 파일이 또 바뀌었으면(hash가 다름) 저장하지 않고 최신 내용으로 다시 비교해 둔 뒤 409."""
    with _link_exclusive():
        st = _linked_state(db)
        p = _link_path(st.path)
        snap = _link_read(p)
        if snap.hash != body.hash:
            result, error = _link_try_compare(snap.content, p.name)
            link.note_compare(db, st, snap, result, error)
            db.commit()
            raise HTTPException(409, "비교한 뒤 연동 파일이 또 바뀌었습니다 — 최신 내용으로 다시 비교하세요")
        _snapshot_before_change(db)
        result = _sync(db, snap.content, p.name, body.delete_missing, body.uploaded_by, source="link")
        link.mark_applied(db, st, snap, result)
        db.commit()
    return result


@app.post("/api/link/dismiss")
def link_dismiss(body: LinkHashIn, db: Session = Depends(get_db)):
    """이번 변경은 반영하지 않는다(알림을 내림). 파일이 또 바뀌면 다시 알린다."""
    with _link_exclusive():
        st = _linked_state(db)
        if st.seen_hash != body.hash:
            raise HTTPException(409, "그 사이 연동 파일이 또 바뀌었습니다. 화면을 새로 고치세요")
        link.dismiss(db, st)
        db.commit()
    return link.status_dict(db, _link_watcher)


# ---------- 첫 화면 "이번 달 할 일"(2026-12-01) ----------
# 담당자의 한 달 흐름(반영 → 바뀐 것 → 챙길 것 → 점검표)에 맞춘 요약. 계산은 화면들과 같은 상태(psd/status.py)를 그대로 쓴다.


def _snapshot_before_change(db: Session) -> None:
    """기록을 바꾸기 직전: 지금 상태를 남겨 첫 화면에서 "지난 반영 이후 바뀐 것"을 보여 준다(psd/snapshot.py). 실패해도 반영은 한다."""
    try:
        with db.begin_nested():
            snapshot.take_before_change(db, all_unit_statuses(db))
    except Exception:
        link.log.exception("반영 전 상태를 남기지 못했습니다(바뀐 것 비교만 빠짐)")


@app.get("/api/home")
def home_summary(db: Session = Depends(get_db)):
    """첫 화면 요약: 데이터가 언제까지인지, 지난 반영 이후 바뀐 것, 부품별로 묶은 챙길 것, 반복 고장 의심 문."""
    statuses = all_unit_statuses(db)
    names = {s.id: s.name for s in db.execute(select(Station)).scalars()}
    first, last, n = db.execute(select(func.min(ReplacementRecord.replaced_on), func.max(ReplacementRecord.replaced_on),
                                       func.count(ReplacementRecord.id))).one()
    latest = _latest_active_batch_id(db)
    b = db.get(UploadBatch, latest) if latest else None

    by_code: dict[str, list[UnitStatus]] = {}
    for u in statuses:
        by_code.setdefault(u.part_type_code, []).append(u)
    parts = []
    for p in PART_TYPES:
        us = by_code.get(p["code"], [])
        if not us:
            continue
        hot = [u for u in us if u.status in ("빨강", "노랑")]
        parts.append({
            "code": p["code"], "name": p["name"], "group": GROUP_BY_CODE[p["code"]],
            "counts": counts(us), "total": len(us),
            "stations": len({u.station_id for u in hot}),  # 높음·보통이 있는 역 수
            "prob": round(max(u.prob for u in us), 4),
            "expected": round(sum(u.prob for u in us), 1),  # 노선 전체 6개월 예상 고장 = 예비품을 가늠하는 값
        })
    parts.sort(key=lambda x: (-x["counts"]["빨강"], -x["counts"]["노랑"], -x["expected"]))

    ch = snapshot.changes_since_last_batch(db, statuses)
    if ch:
        for g in ch["up"] + ch["down"]:
            g["station_name"], g["part_name"] = names[g["station_id"]], NAME_BY_CODE[g["part_type_code"]]

    rd = repeat_doors(db)
    return {
        "today": date.today(),
        "data": {"records": n, "from": first, "to": last,
                 "last_batch": {"id": b.id, "file_name": b.file_name, "uploaded_at": b.uploaded_at, "inserted": b.inserted,
                                "updated": b.updated, "deleted": b.deleted, "source": b.source} if b else None},
        "changes": ch,
        "parts": parts,
        "repeat": {"rule": rd["rule"], "doors": rd["doors"]},
    }


def _last_failures(db: Session) -> dict[tuple[int, int | None, str], date]:
    """(역, 문, 부품 종류) → 마지막 사후조치(고장) 날. 점검표의 "마지막 고장"."""
    q = (select(ReplacementRecord.station_id, ReplacementRecord.door_id, ReplacementPart.part_type_code,
                func.max(ReplacementRecord.replaced_on))
         .join(ReplacementPart, ReplacementPart.record_id == ReplacementRecord.id)
         .where(ReplacementRecord.reason == "fail")
         .group_by(ReplacementRecord.station_id, ReplacementRecord.door_id, ReplacementPart.part_type_code))
    return {(st, door, code): day for st, door, code, day in db.execute(q)}


@app.get("/api/checklist")
def download_checklist(level: str = "all", db: Session = Depends(get_db)):
    """이번 달 점검표(엑셀): 업체 → 역(노선 순) → 문 → 부품 순서의 체크리스트와 반복 고장 의심 문.
    level = "high"면 높음만, 그 밖엔 높음·보통. 점검 결과·조치·점검자·날짜 칸은 비워 현장에서 적게 한다."""
    from psd.report_excel import build_checklist_workbook

    if level not in ("high", "all"):
        raise HTTPException(400, "level은 high 또는 all")
    today = date.today()
    want = {"빨강"} if level == "high" else {"빨강", "노랑"}
    stations = {s.id: s for s in db.execute(select(Station)).scalars()}
    doors = {d.id: d for d in db.execute(select(Door)).scalars()}
    rd = repeat_doors(db)
    rep_ids = {d["door_id"] for d in rd["doors"]}
    last = _last_failures(db)
    side_rank = {k: i for i, k in enumerate(SIDES)}
    part_rank = {p["code"]: i for i, p in enumerate(PART_TYPES)}

    def vendor(sid: int) -> str:
        return STATION_BY_ID[sid].vendor if sid in STATION_BY_ID else ""

    rows = []
    for u in all_unit_statuses(db):
        if u.status not in want:
            continue
        d = doors.get(u.door_id) if u.door_id else None
        rows.append({
            "vendor": vendor(u.station_id), "seq": stations[u.station_id].seq, "station": stations[u.station_id].name,
            "side": SIDES.get(d.side, d.side) if d else "역 장비", "door": f"{d.car}-{d.position}" if d else "-",
            "sort": (side_rank.get(d.side, 9), d.car, d.position) if d else (99, 0, 0),
            "part": NAME_BY_CODE[u.part_type_code], "part_rank": part_rank[u.part_type_code],
            "status": u.status, "prob": u.prob, "repeat": bool(u.door_id and u.door_id in rep_ids),
            "last_fail": last.get((u.station_id, u.door_id, u.part_type_code)),
        })
    rows.sort(key=lambda r: (r["vendor"] or "~", r["seq"], r["sort"], r["part_rank"]))
    repeat_rows = sorted(
        ({"vendor": vendor(x["station_id"]), "seq": stations[x["station_id"]].seq, "station": x["station_name"],
          "side": SIDES.get(x["side"], x["side"]), "door": x["no"], "failures": x["failures"], "peer_mean": x["peer_mean"],
          "parts": ", ".join(f"{p['name']} {p['count']}" for p in x["by_part"]), "last": x["last"]} for x in rd["doors"]),
        key=lambda r: (r["vendor"] or "~", r["seq"], r["side"], r["door"]))
    label = "높음" if level == "high" else "높음·보통"
    wb = build_checklist_workbook(rows, repeat_rows, f"동해선 PSD 점검표 — 앞으로 6개월 고장 가능성 {label}", today,
                                  rd["rule"]["window_years"])
    buf = io.BytesIO()
    wb.save(buf)
    return _xlsx_response(buf.getvalue(), f"PSD_점검표_{label}_{today:%Y%m%d}.xlsx", "PSD_checklist.xlsx")


# ---------- 프로그램에서 기록 입력 → DB + 연동 엑셀(2026-12-01, psd/excel_write.py) ----------


class EntryIn(BaseModel):
    day: date
    station_id: int
    unit_code: str = Field(max_length=20)
    reason: str = Field(pattern="^(fail|prev)$")
    action: str = Field(max_length=20)
    side: str | None = Field(default=None, max_length=2)
    door_no: str | None = Field(default=None, max_length=10)
    symptom: str | None = Field(default=None, max_length=50)
    cause: str | None = Field(default=None, max_length=500)
    action_detail: str | None = Field(default=None, max_length=500)
    worker: str | None = Field(default=None, max_length=50)
    entered_by: str | None = Field(default=None, max_length=50)


def _flush_outbox() -> dict:
    from psd import excel_write

    with SessionLocal() as db:
        return excel_write.flush(db)


@app.post("/api/replacement-records/entry", status_code=201)
def enter_record(body: EntryIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    """정비기록 한 건을 프로그램에서 입력한다: DB에 바로 넣고(업로드 이력 "프로그램 입력", 되돌리기 됨), 연동 파일이 있으면 그 엑셀
    마지막 줄 아래에도 같은 양식으로 쓴다. Excel에서 열려 있으면 닫힌 뒤 감시 스레드가 쓴다. 엑셀이 원본이라는 원칙은 그대로 —
    엑셀에 쓴 줄은 DB와 같아 연동 비교에서 "같음"으로 넘어간다."""
    from psd.models import ExcelOutbox

    st = db.get(Station, body.station_id)
    if st is None or not st.in_service:
        raise HTTPException(400, "운영 중인 역이 아닙니다")
    if body.unit_code not in NAME_BY_CODE:
        raise HTTPException(400, "부품을 고르세요")
    if body.action not in ACTIONS:
        raise HTTPException(400, "조치사항을 고르세요")
    if body.day > date.today():
        raise HTTPException(400, "발생일은 미래일 수 없습니다")
    unit = next(p for p in PART_TYPES if p["code"] == body.unit_code)
    if unit["unit"] == "door" and (body.side not in SIDES or not body.door_no):
        raise HTTPException(400, "문 단위 부품은 선로와 출입문을 고르세요")
    clean = lambda s: (s or "").strip() or None  # noqa: E731
    info = {k: getattr(st, k) for k in STATION_INFO_FIELDS if getattr(st, k, None) not in (None, "")}
    row = record_row(day=body.day, station=st.name, reason=body.reason, unit_code=body.unit_code, action=body.action,
                     side=body.side if unit["unit"] == "door" else None, door_no=body.door_no if unit["unit"] == "door" else None,
                     symptom=clean(body.symptom), cause_text=clean(body.cause), action_detail=clean(body.action_detail),
                     worker=clean(body.worker), station_info=info)
    _snapshot_before_change(db)
    result = _sync(db, rows_to_excel_bytes([row]), "프로그램 입력", False, body.entered_by, source="entry", with_changes=False)
    if result["counts"]["changed"] or result["counts"]["db_duplicates"]:
        db.rollback()
        raise HTTPException(409, "같은 날 같은 곳·같은 부품 기록이 이미 있습니다 — 그 기록은 엑셀에서 고치세요")
    if not result["batch_id"]:
        db.rollback()
        raise HTTPException(409, "똑같은 기록이 이미 있습니다")
    from psd.models import LinkedFile

    lf = db.get(LinkedFile, 1)
    path = lf.path if lf else None
    if path:
        db.add(ExcelOutbox(created_at=datetime.now(), path=path, batch_id=result["batch_id"], row=row))
    db.commit()
    excel = {"linked": bool(path), "path": path, "written": False, "row_no": None, "waiting": 0, "error": None}
    if path:
        f = _flush_outbox()
        excel.update(written=f["written"] > 0 and f["waiting"] == 0, row_no=f["row_no"], waiting=f["waiting"], error=f["error"])
    return {"batch_id": result["batch_id"], "excel": excel}


@app.get("/api/replacement-records/outbox")
def excel_outbox_status(db: Session = Depends(get_db)):
    """엑셀에 아직 못 쓴 입력 기록(Excel이 열려 있는 등)."""
    from psd import excel_write

    return excel_write.pending_status(db)


# ---------- 업로드 이력·되돌리기 ----------


def _latest_active_batch_id(db: Session) -> int | None:
    return db.scalar(select(func.max(UploadBatch.id)).where(UploadBatch.undone_at.is_(None)))


@app.get("/api/upload-batches")
def list_upload_batches(limit: int = 20, db: Session = Depends(get_db)):
    """업로드 이력(최근 것부터). 되돌리기는 아직 안 되돌린 것 중 가장 최근 것만 된다(can_undo)."""
    limit = max(1, min(limit, 100))
    latest = _latest_active_batch_id(db)
    batches = db.execute(select(UploadBatch).order_by(UploadBatch.id.desc()).limit(limit)).scalars().all()
    return {
        "total": db.scalar(select(func.count(UploadBatch.id))),
        "batches": [
            {
                "id": b.id, "file_name": b.file_name, "uploaded_at": b.uploaded_at,
                "scope_from": b.scope_from, "scope_to": b.scope_to, "station_count": b.station_count,
                "inserted": b.inserted, "updated": b.updated, "deleted": b.deleted,
                "undone_at": b.undone_at, "can_undo": b.id == latest, "uploaded_by": b.uploaded_by,
                "source": b.source, "source_label": {"link": "연동 파일 감지", "entry": "프로그램 입력"}.get(b.source, "화면에서 올림"),
            }
            for b in batches
        ],
    }


@app.post("/api/upload-batches/{batch_id}/undo")
def undo_upload_batch(batch_id: int, background: BackgroundTasks, db: Session = Depends(get_db)):
    """업로드 한 번을 되돌린다: 그때 넣은 기록은 지우고, 그때 지우거나 고친 기록은 원래대로 다시 넣는다.

    나중 업로드가 이 업로드의 기록을 또 고쳤을 수 있어서, 가장 최근 업로드부터 차례로만 되돌린다.
    """
    batch = db.execute(select(UploadBatch).where(UploadBatch.id == batch_id).with_for_update()).scalar_one_or_none()
    if batch is None:
        raise HTTPException(404, "업로드 이력 없음")
    if batch.undone_at is not None:
        raise HTTPException(409, "이미 되돌린 업로드입니다")
    if batch.id != _latest_active_batch_id(db):
        raise HTTPException(409, "가장 최근 업로드부터 차례로 되돌릴 수 있습니다")

    _snapshot_before_change(db)
    added = (
        db.execute(select(ReplacementRecord).options(joinedload(ReplacementRecord.parts)).where(ReplacementRecord.batch_id == batch.id))
        .unique().scalars().all()
    )
    restore = [(_sig_from_dict(x), x) for x in batch.removed]
    part_keys = ({(r.station_id, r.door_id, p.part_type_code) for r in added for p in r.parts}
                 | {(s.station_id, s.door_id, c) for s, _x in restore for c in s.parts})

    for r in added:
        _delete_record(db, r)
    for s, x in restore:
        _add_record(db, s, x["batch_id"], datetime.fromisoformat(x["created_at"]) if x["created_at"] else None)
    db.flush()
    _recompute_parts(db, part_keys)
    batch.undone_at = datetime.now()
    link.on_batch_undone(db, batch.id)
    db.commit()
    _recheck_link(background, db, batch.id)
    return {"file": batch.file_name, "deleted": len(added), "restored": len(restore)}


@app.get("/api/replacement-records/template")
def download_upload_template():
    """업로드 양식(코레일 장애 이력 양식과 같은 칸): 첫 시트 "고장현황 전체"는 머리글만, 둘째 시트 "작성 예시"에 예시.
    업로드는 "고장현황 전체" 시트만 읽어서, 예시를 안 지워도 가짜 기록이 들어가지 않는다. 현장의 코레일 양식 파일을 그대로 올려도 된다."""
    door_unit = next(p for p in PART_TYPES if p["unit"] == "door")
    station_unit = next((p for p in PART_TYPES if p["unit"] == "station"), door_unit)
    sym = lambda p: p["symptoms"][0] if p["symptoms"] else ""  # noqa: E731
    day = date.today() - timedelta(days=7)
    info = {"hq": "부산경남", "line_name": "동해선"}
    examples = [
        record_row(day=day, station="거제해맞이", reason="fail", unit_code=door_unit["code"], action="full", side="U", door_no="1-1",
                   track_raw="상본선(#3)", home="3", symptom=sym(door_unit), symptom_detail=f"{door_unit['name']} {sym(door_unit)}",
                   cause_text="마모", action_detail="주요 부품 교체", receiver="홍길동", received=f"{day.month}월 {day.day}일 08:10",
                   completed=f"{day.month}월 {day.day}일 09:30", worker="정비1팀", station_info=info),
        record_row(day=day, station="거제해맞이", reason="fail", unit_code=door_unit["code"], action="adjust", side="D", door_no="2-3",
                   track_raw="하본선(#2)", home="2", symptom=sym(door_unit), cause_text="위치 틀어짐", action_detail="간격 조정",
                   receiver="홍길동", worker="정비1팀", station_info=info),
        record_row(day=day, station="거제해맞이", reason="prev", unit_code=station_unit["code"], action="partial",
                   symptom=sym(station_unit), cause_text="정기 점검 중 열화 발견", action_detail="부속 부품 교체", worker="정비1팀",
                   station_info=info),
    ]
    return _xlsx_response(template_bytes(examples), "PSD_장애이력_업로드양식.xlsx", "PSD_upload_template.xlsx")


@app.get("/api/replacement-records/export")
def export_replacement_records(db: Session = Depends(get_db)):
    """DB의 기록 전부를 업로드 양식(장애 이력 양식 칸) 그대로 내려받는다(발생일 순). 원본 엑셀을 잃어버렸을 때
    이 파일을 원본 삼아 이어 쓰면 되고, 그대로 다시 올리면 "변경 없음"이 나온다."""
    records = (
        db.execute(
            select(ReplacementRecord)
            .options(joinedload(ReplacementRecord.station), joinedload(ReplacementRecord.door), joinedload(ReplacementRecord.parts))
            .order_by(ReplacementRecord.replaced_on, ReplacementRecord.id)
        ).unique().scalars().all()
    )
    rows = []
    for r in records:
        sig = _sig_of(r)
        rows.append(record_row(
            day=r.replaced_on, station=r.station.name, reason=r.reason, unit_code=sig.parts[0], action=sig.action,
            side=r.door.side if r.door else None, door_no=f"{r.door.car}-{r.door.position}" if r.door else None,
            **{k: getattr(sig, k) for k in _SIG_TEXT}, worker=sig.worker,
            station_info={k: getattr(r.station, k) for k in STATION_INFO_FIELDS},
        ))
    today = date.today().isoformat()
    return _xlsx_response(rows_to_excel_bytes(rows), f"PSD_장애이력_전체_{today}.xlsx", f"PSD_records_{today}.xlsx")


def _xlsx_response(content: bytes, filename: str, ascii_name: str) -> StreamingResponse:
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"},
    )


# ---------- 4-8. 보고서 출력 (2026-10-25 사용자 지시) ----------


def _recent_failures(db: Session, today: date, station_id: int | None = None) -> dict[tuple[int, str], int]:
    """(역, 부품) → 지난 1년 고장으로 바꾼 부품 수. 계획·보고서의 예비품 참고(예정 교체엔 돌발 고장이 없다)."""
    q = (select(ReplacementRecord.station_id, ReplacementPart.part_type_code, func.count())
         .join(ReplacementRecord, ReplacementRecord.id == ReplacementPart.record_id)
         .where(ReplacementRecord.reason == "fail", ReplacementRecord.replaced_on > today - timedelta(days=365))
         .group_by(ReplacementRecord.station_id, ReplacementPart.part_type_code))
    if station_id is not None:
        q = q.where(ReplacementRecord.station_id == station_id)
    return {(sid, code): n for sid, code, n in db.execute(q)}


def _usage_by_station(db: Session) -> tuple[dict[tuple[int, str], tuple[float, float]], int | None]:
    """(역, 부품) → 내년 (주요 부품 교체, 부속 교체) 예상, 그 해. 예측을 못 하면 빈 값(보고서엔 0으로)."""
    try:
        b = _budget(db, None)
    except HTTPException:
        return {}, None
    return {(x["station_id"], x["code"]): (x["full"], x["partial"]) for x in b["by_station"]}, b["year"]


def _door_positions(db: Session, station_id: int | None = None) -> dict:
    """문 id → 보고서용 위치(psd/report_common.DoorPos)."""
    from psd.report_common import DoorPos

    q = select(Door) if station_id is None else select(Door).where(Door.station_id == station_id)
    return {d.id: DoorPos(d.side, d.car, d.position) for d in db.execute(q).scalars()}


@app.get("/api/report")
def download_report(station_id: int | None = None, db: Session = Depends(get_db)):
    """교체 보고서(엑셀). station_id 없으면 운영 중인 역 전체. 시트 구성은 psd/report_excel.py."""
    from psd.report_excel import build_report_workbook

    today = date.today()
    if station_id is not None:
        station = db.get(Station, station_id)
        if station is None:
            raise HTTPException(404, "역 없음")
        statuses = station_unit_statuses(db, station_id)
        title, filename = f"{station.name}역 PSD 부품 보고서", f"PSD_보고서_{station.name}_{today:%Y%m%d}.xlsx"
    else:
        statuses = all_unit_statuses(db)
        title, filename = "동해선 PSD 부품 보고서(전체 역)", f"PSD_보고서_전체_{today:%Y%m%d}.xlsx"

    station_names = {s.id: s.name for s in db.execute(select(Station)).scalars() if any(u.station_id == s.id for u in statuses)}
    usage, year = _usage_by_station(db)
    if station_id is not None:
        usage = {k: v for k, v in usage.items() if k[0] == station_id}
    wb = build_report_workbook(statuses, station_names, _door_positions(db, station_id), PSD_START,
                               _recent_failures(db, today, station_id), title, today, usage=usage, usage_year=year)
    buf = io.BytesIO()
    wb.save(buf)
    # 한글 파일명은 filename*=UTF-8''(RFC 5987)로 준다 — HTTP 헤더는 latin-1만 돼서 그냥 넣으면 응답 생성이 죽었다
    return _xlsx_response(buf.getvalue(), filename, "PSD_report.xlsx")


def _station_pdf(db: Session, station: Station, usage_all: tuple | None = None) -> bytes:
    """역 1곳의 PSD 부품 교체 현황 보고서(PDF, A4 2쪽). 양식은 psd/report_pdf.py."""
    from psd.report_pdf import DoorInfo, RecordInfo, build_station_pdf

    doors = [
        DoorInfo(d.id, d.side, d.car, d.position, d.label)
        for d in db.execute(select(Door).where(Door.station_id == station.id)).scalars()
    ]
    recent = (
        db.execute(
            select(ReplacementRecord)
            .options(joinedload(ReplacementRecord.door), joinedload(ReplacementRecord.parts))
            .where(ReplacementRecord.station_id == station.id)
            .order_by(ReplacementRecord.replaced_on.desc(), ReplacementRecord.id.desc())
            .limit(6)  # 2쪽 안에 들게(안전문 표 아래)
        )
        .unique()
        .scalars()
        .all()
    )
    total = db.scalar(select(func.count()).select_from(ReplacementRecord).where(ReplacementRecord.station_id == station.id))
    usage, year = usage_all or _usage_by_station(db)
    return build_station_pdf(
        station_id=station.id,
        station_name=station.name,
        psd_install_date=PSD_START[station.id],
        station_seq=station.seq,
        statuses=station_unit_statuses(db, station.id),
        doors=doors,
        records=[
            RecordInfo(r.replaced_on, r.door.label if r.door else STATION_WIDE, [p.part_type_code for p in r.parts], r.reason, r.created_by, r.action)
            for r in recent
        ],
        record_total=total,
        recent_failures={code: n for (_sid, code), n in _recent_failures(db, date.today(), station.id).items()},
        usage={code: v for (sid, code), v in usage.items() if sid == station.id},
        usage_year=year,
    )


def _pdf_response(pdf: bytes, filename: str) -> StreamingResponse:
    # 엑셀 보고서와 같은 이유로 한글 파일명은 filename*(RFC 5987)로만 준다
    return StreamingResponse(
        io.BytesIO(pdf),
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=\"PSD_station_report.pdf\"; filename*=UTF-8''{quote(filename)}"},
    )


@app.get("/api/stations/{station_id}/report.pdf")
def download_station_report_pdf(station_id: int, db: Session = Depends(get_db)):
    """역 1곳의 보고서(PDF, A4 2쪽)."""
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(404, "역 없음")
    if not station.in_service:
        raise HTTPException(409, "개통 전 역이라 보고서에 넣을 부품이 없음")
    return _pdf_response(_station_pdf(db, station), f"PSD_역보고서_{station.name}_{date.today():%Y%m%d}.pdf")


@app.get("/api/report.pdf")
def download_all_stations_report_pdf(db: Session = Depends(get_db)):
    """운영 중인 역 전부의 보고서를 역 순서대로 한 PDF로 묶는다(역마다 2쪽, 2026-11-01 보고서 형식 고르기)."""
    from pypdf import PdfWriter

    writer = PdfWriter()
    usage_all = _usage_by_station(db)  # 예측은 한 번만
    for station in db.execute(select(Station).where(Station.in_service).order_by(Station.seq)).scalars():
        writer.append(io.BytesIO(_station_pdf(db, station, usage_all)))
    buf = io.BytesIO()
    writer.write(buf)
    return _pdf_response(buf.getvalue(), f"PSD_역보고서_전체_{date.today():%Y%m%d}.pdf")


# ---------- 화면 (설계_v2.md 6-3, MVP_계획.md 5단계) ----------
# 목업(목업/동해선_PSD_교체주기_목업.html)은 그대로 두고, 실제 API로 연결한 화면만 여기서 띄운다.

# React 빌드 결과(frontend → psd/web_dist, 2026-12-03)가 있으면 그걸 띄우고, 없으면 옛 한 파일 화면(psd/web)을 띄운다
_DIST_DIR = Path(__file__).resolve().parent / "web_dist"
WEB_DIR = _DIST_DIR if (_DIST_DIR / "index.html").exists() else Path(__file__).resolve().parent / "web"


_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1", "testserver"} | {
    h.strip().lower() for h in os.environ.get("PSD_ALLOWED_HOSTS", "").split(",") if h.strip()}
_UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


def _host_name(netloc: str) -> str:
    netloc = netloc.strip().lower()
    if netloc.startswith("["):  # [::1]:8000
        return netloc[1:netloc.find("]")] if "]" in netloc else netloc
    return netloc.rsplit(":", 1)[0] if netloc.count(":") == 1 else netloc


@app.middleware("http")
async def _local_only(request, call_next):
    """같은 PC 브라우저로 연 다른 웹사이트가 이 서버에 몰래 쓰지 못하게(2026-12-20 보안 점검).
    - Host가 이 PC 이름(127.0.0.1·localhost)이 아니면 거절: DNS 리바인딩으로 남의 도메인을 이 서버에 붙여 읽고 쓰는 것을 막는다.
    - 쓰기 요청(POST 등)은 다른 출처(Origin·Sec-Fetch-Site)에서 오면 거절: 폼·파일 업로드처럼 브라우저가 미리 묻지 않고 보내는
      요청으로 가짜 정비기록을 올리거나 업로드를 되돌리는 것을 막는다. 화면은 같은 주소에서 나가므로 영향 없다.
    다른 PC에서 이 이름으로 접속하게 열 땐 PSD_ALLOWED_HOSTS=이름1,이름2."""
    host = request.headers.get("host", "")
    if _host_name(host) not in _LOCAL_HOSTS:
        return JSONResponse({"detail": "허용되지 않은 주소"}, status_code=403)
    if request.method in _UNSAFE and request.url.path.startswith("/api/"):
        site = request.headers.get("sec-fetch-site", "")
        origin = request.headers.get("origin", "")
        cross = site in ("cross-site", "same-site")
        if origin and origin != "null":
            cross = cross or urlsplit(origin).netloc.lower() != host.lower()
        elif origin == "null":
            cross = True
        if cross:
            return JSONResponse({"detail": "다른 사이트에서 온 요청은 받지 않음"}, status_code=403)
    return await call_next(request)


@app.middleware("http")
async def _revalidate_web(request, call_next):
    """화면 파일은 매번 바뀌었는지 서버에 물어보게 한다(바뀌지 않았으면 304라 가볍다).
    헤더가 없으면 브라우저가 옛 index.html을 그대로 써서, 코드를 고친 뒤에도 강력 새로고침 전까진 옛 화면이 떴다(2026-11-02)."""
    response = await call_next(request)
    if not request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-cache"
    return response


app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
