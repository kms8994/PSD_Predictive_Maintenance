"""DB 표 (설계_v2.md 5단계 "데이터 구조" 초안을 그대로 옮김)."""
from __future__ import annotations

import datetime as dt

from sqlalchemy import JSON, BigInteger, Date, Float, ForeignKey, String, func
from sqlalchemy import DateTime as _DateTime
from sqlalchemy.dialects import sqlite as _sqlite
from sqlalchemy.orm import Mapped, mapped_column, relationship

from psd.db import Base

# SQLite(psd/db.py 기본)는 시각을 마이크로초까지 저장한다 — MySQL DATETIME처럼 초까지만 둬서 화면·엑셀에 두 DB가 같게 보이게(2026-12-10)
DateTime = _DateTime().with_variant(
    _sqlite.DATETIME(storage_format="%(year)04d-%(month)02d-%(day)02d %(hour)02d:%(minute)02d:%(second)02d"), "sqlite")


class Station(Base):
    """역: 고정 파일 data/stations/동해선_역목록.xlsx(psd/stations.py)를 scripts/init_db.py가 옮겨 둔다. id는 영구 번호, seq는 노선 순서.

    날씨는 DB에 두지 않는다 — 역마다 가장 가까운 AWS 지점(psd/cycle.py STATIONS의 aws_stn)의
    data/processed/aws_weather_daily.csv를 읽는다. 예전 관측소 표(observatories)와 일별 날씨 표(daily_weather)는
    쓰는 곳이 없어 2026-11-23에 지웠다(scripts/init_db.py _DROP_TABLES).
    """

    __tablename__ = "stations"

    id: Mapped[int] = mapped_column(primary_key=True)  # 영구 번호(역 목록 파일의 ID) — 바뀌지 않는다
    seq: Mapped[int] = mapped_column(default=0)  # 노선 순서(화면·보고서 정렬). 역이 중간에 생기면 이것만 바뀐다
    name: Mapped[str] = mapped_column(String(30), unique=True)
    open_date: Mapped[dt.date] = mapped_column(Date)  # 스크린도어 설치일로 가정(멘토 확인 대기)
    lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    lon: Mapped[float | None] = mapped_column(Float, nullable=True)
    near_water: Mapped[bool] = mapped_column(default=False)  # 바다·하천 인접 추정(psd/cycle.py STATIONS 주석, 확인 필요)
    in_service: Mapped[bool] = mapped_column(default=True)  # PSD 실제 운영 중인지(psd/cycle.py Station.in_service 참고)
    # 역 환경(구조 등 카테고리별 고정 값)은 DB가 아니라 고정 파일 data/private/역환경.xlsx에 있다(psd/stations.py environment()).
    # 2026-11-23에 만든 coast_km·daily_riders·env_note 칸은 그 파일로 옮기며 지웠다(2026-11-24)
    structure: Mapped[str | None] = mapped_column(String(10), nullable=True)  # 정비기록 양식의 "PSD설치"(지상/지하)
    # 2026-11-24 v3: 장애 이력 양식의 역 정보 칸. 업로드한 기록에서 가장 최근 값으로 채운다(psd/api.py _update_station_info).
    # structure(위)는 양식의 "PSD설치"(지상/지하)로 채운다. 화면 표시와 AI 특징 후보용 — 아직 계산에는 안 쓴다
    hq: Mapped[str | None] = mapped_column(String(20), nullable=True)  # 본부
    line_name: Mapped[str | None] = mapped_column(String(20), nullable=True)  # 노선
    office: Mapped[str | None] = mapped_column(String(30), nullable=True)  # 관할사업소
    install_year: Mapped[int | None] = mapped_column(nullable=True)  # 설치년도(사용개시일 추정엔 아직 안 씀 — 멘토 확인)
    manufacturer: Mapped[str | None] = mapped_column(String(30), nullable=True)  # 제조업체
    control_system: Mapped[str | None] = mapped_column(String(30), nullable=True)  # 제어시스템
    dcu_vendor: Mapped[str | None] = mapped_column(String(30), nullable=True)  # DCU(MCU)업체
    install_owner: Mapped[str | None] = mapped_column(String(30), nullable=True)  # 설치주체

    doors: Mapped[list["Door"]] = relationship(back_populates="station")
    parts: Mapped[list["Part"]] = relationship(back_populates="station")


class Door(Base):
    """문: 선로별 16개(임시값, 역별 실제 문 수 확인 대기). 처음엔 상·하 본선만 있고, 기록에 부본선이 나오면 자동으로 생긴다."""

    __tablename__ = "doors"

    id: Mapped[int] = mapped_column(primary_key=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"))
    side: Mapped[str] = mapped_column(String(2))  # 선로: "U" 상선 | "D" 하선 | "UB" 상부본선 | "DB" 하부본선 (catalog.SIDES)
    car: Mapped[int] = mapped_column()  # 호차 (1~4)
    position: Mapped[int] = mapped_column()  # 문 번호 (1~4)
    label: Mapped[str] = mapped_column(String(30))  # 예: "상선 1-1"

    station: Mapped[Station] = relationship(back_populates="doors")
    parts: Mapped[list["Part"]] = relationship(back_populates="door")


class PartType(Base):
    """예측 단위: 장애 이력 양식의 장애부위 소분류(2026-11-24 v3, 분류표 파일 psd/taxonomy.py). 이름은 예전 그대로 "부품 종류"."""

    __tablename__ = "part_types"

    code: Mapped[str] = mapped_column(String(10), primary_key=True)
    name: Mapped[str] = mapped_column(String(30))
    unit: Mapped[str] = mapped_column(String(10))  # "door" | "station"
    weather_sensitive: Mapped[bool] = mapped_column()
    group_name: Mapped[str | None] = mapped_column(String(20), nullable=True)  # 대분류("구동부 장애" ...)
    formula: Mapped[str | None] = mapped_column(String(10), nullable=True)  # 날씨 공식("motor"|"dcm"|"fixed"|NULL=공식 없음)
    base_years: Mapped[float] = mapped_column(Float, default=10.0)

    parts: Mapped[list["Part"]] = relationship(back_populates="part_type")


class Part(Base):
    """부품: 역의 문마다(또는 역 단위로) 실제로 설치된 부품 1개."""

    __tablename__ = "parts"

    id: Mapped[int] = mapped_column(primary_key=True)
    part_type_code: Mapped[str] = mapped_column(ForeignKey("part_types.code"))
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"))
    door_id: Mapped[int | None] = mapped_column(ForeignKey("doors.id"), nullable=True)  # 역 단위 부품은 비움
    install_date: Mapped[dt.date] = mapped_column(Date)  # 마지막 교체일, 기록 없으면 역 개통일
    has_record: Mapped[bool] = mapped_column(default=False)  # 교체·점검 기록이 한 번이라도 있는지(확인 필요 판정용)

    part_type: Mapped[PartType] = relationship(back_populates="parts")
    station: Mapped[Station] = relationship(back_populates="parts")
    door: Mapped[Door | None] = relationship(back_populates="parts")


class UploadBatch(Base):
    """업로드 이력: 정비기록 엑셀을 한 번 올릴 때마다 1줄(psd/sync.py — 엑셀이 원본, DB는 그에 맞춘다).

    되돌리기는 가장 최근 것부터 차례로만 된다. 이 업로드로 넣은 기록은 ReplacementRecord.batch_id로,
    지운 기록은 removed(JSON)에 그대로 적어 두었다가 되돌릴 때 다시 넣는다.
    """

    __tablename__ = "upload_batches"

    id: Mapped[int] = mapped_column(primary_key=True)
    file_name: Mapped[str] = mapped_column(String(255))
    uploaded_at: Mapped[dt.datetime] = mapped_column(DateTime, default=dt.datetime.now, server_default=func.now())
    scope_from: Mapped[dt.date] = mapped_column(Date)  # 비교 범위: 파일의 가장 이른 날짜
    scope_to: Mapped[dt.date] = mapped_column(Date)  # ~ 가장 늦은 날짜
    station_count: Mapped[int] = mapped_column()  # 파일에 나온 역 수
    inserted: Mapped[int] = mapped_column()  # 새로 넣은 기록
    updated: Mapped[int] = mapped_column()  # 고친 기록(사유·부품이 달라 바꿔 넣은 것)
    deleted: Mapped[int] = mapped_column()  # 지운 기록(엑셀에서 빠진 것 + DB 중복)
    removed: Mapped[list] = mapped_column(JSON)  # 지우거나 고치기 전 기록들(되돌리기용)
    undone_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    uploaded_by: Mapped[str | None] = mapped_column(String(50), nullable=True)  # 올린 사람(화면에서 적는 이름, 로그인 전이라 확인은 안 함)
    # 어디서 왔는지: None = 화면에서 파일을 골라 올림, "link" = 연동 파일 감지(psd/link.py, 2026-11-27).
    # 예전 DB엔 이 칸이 없다 — 서버가 켜질 때·scripts/init_db.py가 더한다(psd/link.py ensure_schema)
    source: Mapped[str | None] = mapped_column(String(20), nullable=True)


class ReplacementRecord(Base):
    """정비 기록: 장애 이력 양식의 한 줄(2026-11-24 v3). 한 줄에 소분류 하나(ReplacementPart 1개)."""

    __tablename__ = "replacement_records"

    id: Mapped[int] = mapped_column(primary_key=True)
    replaced_on: Mapped[dt.date] = mapped_column(Date)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"))
    door_id: Mapped[int | None] = mapped_column(ForeignKey("doors.id"), nullable=True)
    reason: Mapped[str] = mapped_column(String(10))  # 장애인지: "fail" 사후조치 | "prev" 사전조치 (catalog.REASONS)
    # 조치사항(psd/catalog.py ACTIONS): "full" 교체 | "repair" 수리 | "adjust" 조정 | "partial" 단순교체 | "reset" 리셋 | "other" 기타.
    # 설치일(새 수명 시작)은 교체 때만 바뀐다. 장애형태(장애/보수/예방보수)는 조치로 정해져 따로 저장하지 않는다(catalog.FAULT_TYPE)
    action: Mapped[str] = mapped_column(String(10), default="full")
    symptom: Mapped[str | None] = mapped_column(String(50), nullable=True)  # 장애내용①(분류표의 소분류별 목록)
    symptom_detail: Mapped[str | None] = mapped_column(String(500), nullable=True)  # 장애내용②(상세), 자유 글
    cause_text: Mapped[str | None] = mapped_column(String(500), nullable=True)  # 고장원인, 자유 글
    action_detail: Mapped[str | None] = mapped_column(String(500), nullable=True)  # 조치사항 상세, 자유 글
    track_raw: Mapped[str | None] = mapped_column(String(30), nullable=True)  # 승강장 선로 원문(예: "상본선(#3)")
    home: Mapped[str | None] = mapped_column(String(10), nullable=True)  # 승강장 홈 번호
    receiver: Mapped[str | None] = mapped_column(String(50), nullable=True)  # 접수자
    received: Mapped[str | None] = mapped_column(String(50), nullable=True)  # 접수일(양식이 "O월 O일 OO:OO" 같은 글이라 글로 둔다)
    completed: Mapped[str | None] = mapped_column(String(50), nullable=True)  # 완료일(글)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=dt.datetime.now, server_default=func.now())
    created_by: Mapped[str | None] = mapped_column(String(50), nullable=True)  # 조치자
    batch_id: Mapped[int | None] = mapped_column(ForeignKey("upload_batches.id"), nullable=True)  # 이 기록을 넣은 업로드

    station: Mapped[Station] = relationship()
    door: Mapped[Door | None] = relationship()
    parts: Mapped[list["ReplacementPart"]] = relationship(back_populates="record")


class ReplacementPart(Base):
    """기록의 소분류. v3부터 기록 1건에 1개다(표는 v2의 1:N 구조를 그대로 둔다)."""

    __tablename__ = "replacement_parts"

    id: Mapped[int] = mapped_column(primary_key=True)
    record_id: Mapped[int] = mapped_column(ForeignKey("replacement_records.id"))
    part_type_code: Mapped[str] = mapped_column(ForeignKey("part_types.code"))

    record: Mapped[ReplacementRecord] = relationship(back_populates="parts")
    part_type: Mapped[PartType] = relationship()


class CycleResult(Base):
    """계산 결과: 역 x 부품 종류의 권장 주기. 날씨가 갱신되면 다시 계산해 덮어쓴다."""

    __tablename__ = "cycle_results"

    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), primary_key=True)
    part_type_code: Mapped[str] = mapped_column(ForeignKey("part_types.code"), primary_key=True)
    base_years: Mapped[float] = mapped_column(Float)
    lo_years: Mapped[float] = mapped_column(Float)
    hi_years: Mapped[float] = mapped_column(Float)
    judgment: Mapped[str] = mapped_column(String(10))
    computed_at: Mapped[dt.datetime] = mapped_column(DateTime, default=dt.datetime.now, server_default=func.now())

    station: Mapped[Station] = relationship()
    part_type: Mapped[PartType] = relationship()


class ForecastCheck(Base):
    """부품수량 예측 점검(2026-12-20, psd/forecast_check.py): 한 해 부품 사용량을 그해가 시작되기 전에 얼마로 예측했나.
    kind "live" = 그때 화면에 낸 예측(그해 1월 1일 전 마지막 것), "backtest" = 그해 전날까지의 기록만으로 나중에 다시 계산한 예측.
    predicted = {범위("전체"·업체): {"mean", "lo", "hi"}} — 교체 + 단순교체 수."""

    __tablename__ = "forecast_checks"

    id: Mapped[int] = mapped_column(primary_key=True)
    target_year: Mapped[int] = mapped_column(index=True)
    kind: Mapped[str] = mapped_column(String(10))
    as_of: Mapped[dt.date] = mapped_column(Date)  # 예측에 쓴 마지막 기록 날
    made_at: Mapped[dt.datetime] = mapped_column(DateTime)
    data_key: Mapped[str] = mapped_column(String(300))  # 되짚기: 기록이 바뀌면 다시 계산
    predicted: Mapped[dict] = mapped_column(JSON)


class RiskModel(Base):
    """AI 고장 위험도 모델 버전(psd/risk.py, 2026-11-16 재학습 흐름). 학습할 때마다 1줄.

    새 모델은 지금 쓰는 모델(status="active")이 학습 때 못 본 최근 기간으로 둘을 함께 맞혀 보고,
    새 모델이 지지 않을 때만 바꿔 쓴다. 진 모델은 "rejected"로 남기고, 밀려난 모델은 "retired".
    2026-12-20: 학습 때마다 모델 종류(algo)마다 1줄. 쓰는 모델은 담당자가 고른다 — 고를 수 있는 새 모델은 "candidate",
    최소 기준·기준 방법에 못 미친 것은 "rejected". last_eval = 마지막 평가 점수(같은 기간으로 다시 채점하면 고친다).
    """

    __tablename__ = "risk_models"

    id: Mapped[int] = mapped_column(primary_key=True)
    trained_at: Mapped[dt.datetime] = mapped_column(DateTime)
    trigger: Mapped[str] = mapped_column(String(20))  # "upload" | "undo" | "manual" | "script" | "pretrained"(데스크탑에서 가져옴)
    data_key: Mapped[str] = mapped_column(String(200))  # 학습한 기록 상태(같으면 다시 학습하지 않음)
    data_end: Mapped[dt.date] = mapped_column(Date)  # 학습에 쓴 기록의 마지막 날
    last_train_snapshot: Mapped[dt.date] = mapped_column(Date)  # 최종 모델이 본 마지막 스냅샷 달
    train_rows: Mapped[int] = mapped_column()
    status: Mapped[str] = mapped_column(String(10))  # "active" | "rejected" | "retired"
    reason: Mapped[str] = mapped_column(String(300))  # 바꿨거나 안 바꾼 이유
    metrics: Mapped[dict] = mapped_column(JSON)  # {"holdout": [from, to], "challenger", "champion", "baseline", ...}
    importance: Mapped[list] = mapped_column(JSON)
    file_name: Mapped[str] = mapped_column(String(100))
    # 2026-12-20 — 예전 DB엔 없는 칸이라 서버가 켜질 때 더한다(psd/link.py ensure_schema)
    algo: Mapped[str] = mapped_column(String(20), default="hgb", server_default="hgb")  # risk.ALGOS 키
    last_eval: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # {"auc", "top_k_precision", "lift", "base_rate", "holdout", "at"}
    chosen_by: Mapped[str | None] = mapped_column(String(50), nullable=True)  # 담당자가 골랐으면 그 사람
    chosen_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    chosen_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)


class LinkedFile(Base):
    """연동 파일 설정과 지금 상태(psd/link.py, 2026-11-27). 한 줄(id=1)만 쓴다.

    서버를 다시 켜도 이어지게 모든 상태를 여기 둔다: 무슨 파일을 보는지, 마지막으로 본 내용(해시)과
    그 비교 결과, 사람이 반영했는지. 반영은 사람이 화면에서 누를 때만 한다(자동 반영 없음, 2026-11-27 사용자 결정).
    """

    __tablename__ = "linked_files"

    id: Mapped[int] = mapped_column(primary_key=True)
    path: Mapped[str | None] = mapped_column(String(500), nullable=True)  # 서버 PC에서 보이는 전체 경로. None = 연동 안 함
    set_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    set_by: Mapped[str | None] = mapped_column(String(50), nullable=True)
    # 내용 상태(마지막으로 본 내용 seen_hash 기준): "waiting" 아직 안 봄 | "same" DB와 같음 | "pending" 바뀜·반영 기다림
    # | "error" 틀린 줄이 있어 반영 못 함 | "applied" 반영함 | "dismissed" 이번 내용은 반영 안 하기로 함 | "undone" 반영을 되돌림
    state: Mapped[str] = mapped_column(String(12), default="waiting")
    summary: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # 마지막 비교 요약(건수·범위) 또는 오류 목록
    seen_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)  # 마지막으로 비교한 내용의 SHA-256
    seen_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)  # 그 내용을 처음 본(감지한) 때
    compared_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)  # 마지막으로 비교한 때
    checked_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)  # 마지막으로 파일을 들여다본 때
    file_mtime_ns: Mapped[int | None] = mapped_column(BigInteger, nullable=True)  # 그때 파일 수정 시각(나노초) — 크기와 함께 같으면 다시 읽지 않는다
    file_size: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # 잠깐의 문제(내용 상태와 따로): None | "saving" 저장 중 | "locked" 잠김 | "missing" 파일 없음 | "failed" 비교 중 예상 못 한 오류
    issue: Mapped[str | None] = mapped_column(String(12), nullable=True)
    issue_message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    issue_since: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    excel_open: Mapped[bool] = mapped_column(default=False)  # 마지막으로 볼 때 Excel에서 열려 있었는지(~$ 파일)
    applied_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    applied_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    applied_batch_id: Mapped[int | None] = mapped_column(nullable=True)  # 그때 생긴 업로드 이력(바뀐 게 없었으면 None)


class LinkEvent(Base):
    """연동 감지 기록(로그): 연동 설정·바꾸기·감지·오류·반영·되돌림. 상태가 바뀔 때만 1줄(10초마다 쌓이지 않게)."""

    __tablename__ = "link_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    at: Mapped[dt.datetime] = mapped_column(DateTime)
    kind: Mapped[str] = mapped_column(String(12))  # psd/link.py EVENT_LABEL의 열쇠
    path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    file_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    message: Mapped[str] = mapped_column(String(500))


class WeatherSetting(Base):
    """교체주기 모델의 날씨 민감도 수동 설정(2026-11-27, 날씨_역분석_엑셀연동_설계.md 3장 "담당자 수동 0").

    기본은 모두 "자동"(표에 줄이 없음) — 기록이 날씨 영향을 충분히 보여 줄 때만 민감도가 커진다(psd/calibrate.py).
    담당자가 "이 장애부위는 이 날씨를 학습할 필요 없음"이라고 하면 enabled=False로 두어 민감도를 0으로 고정한다.
    줄은 지우지 않고 바꿀 때마다 덮어쓰며, 바꾼 사람·때·이유를 남긴다.
    """

    __tablename__ = "weather_settings"

    id: Mapped[int] = mapped_column(primary_key=True)
    part_type_code: Mapped[str] = mapped_column(String(20))
    bundle: Mapped[str] = mapped_column(String(10))  # "humid" | "heat" | "cold" | "wind"
    enabled: Mapped[bool] = mapped_column(default=True)  # False = 민감도 0으로 고정
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime)
    updated_by: Mapped[str | None] = mapped_column(String(50), nullable=True)
    reason: Mapped[str | None] = mapped_column(String(200), nullable=True)


class AnalysisSetting(Base):
    """고장 경향 분석의 담당자 기준(2026-11-30). 지금은 key = "station_half_n" 하나:
    역 × 부품 × 날씨 값을 섞을 때 "그 역 기록을 반만 믿는 고장 수"(psd/analysis.py mix). 줄이 없으면 기본값.
    다른 기준이 생기면 key만 더한다. 바꿀 때마다 덮어쓰고 바꾼 사람·때·이유를 남긴다. 기본으로 되돌리면 지운다."""

    __tablename__ = "analysis_settings"

    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(40), unique=True)
    value: Mapped[float] = mapped_column(Float)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime)
    updated_by: Mapped[str | None] = mapped_column(String(50), nullable=True)
    reason: Mapped[str | None] = mapped_column(String(200), nullable=True)


class StatusSetting(Base):
    """교체임박 기준·수동 주기(2026-11-28, 미팅/코레일_피드백_정리_1127.md 1장 ②).

    코레일 담당자: 교체임박 기준을 적을 수 있게, 학습된 값을 보고 너무 아니다 싶으면 기준을 고칠 수 있게.
    - part_type_code = "*"는 모든 장애부위의 기본 기준, 그 밖엔 그 장애부위만(기본보다 앞선다).
    - high_prob / mid_prob: 앞으로 6개월 안 고장 가능성(0~1)이 이 이상이면 높음 / 보통. 비우면 기본(25% / 10%).
      (처음엔 남은 기간(일)으로 정했는데, 현장은 고장 나야 교체해 "예정일 지남"이 할 일이 되지 않아 같은 날 가능성으로 바꿨다)
    - manual_years: 학습한 주기 대신 쓸 주기(전 역 공통). 비우면 학습값. 학습값은 계속 계산해 옆에 보여 준다.
    줄은 바꿀 때마다 덮어쓰고, 모두 비우면 지운다(자동으로 되돌림). 바꾼 사람·때·이유를 남긴다.
    """

    __tablename__ = "status_settings"

    id: Mapped[int] = mapped_column(primary_key=True)
    part_type_code: Mapped[str] = mapped_column(String(20), unique=True)
    high_prob: Mapped[float | None] = mapped_column(Float, nullable=True)
    mid_prob: Mapped[float | None] = mapped_column(Float, nullable=True)
    manual_years: Mapped[float | None] = mapped_column(Float, nullable=True)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime)
    updated_by: Mapped[str | None] = mapped_column(String(50), nullable=True)
    reason: Mapped[str | None] = mapped_column(String(200), nullable=True)


class AiTrainSetting(Base):
    """AI 위험도 모델 학습 방식(2026-12-19). 한 줄(id=1)만 쓴다. 담당자가 첫 학습 때 한 번 고른다:
    mode = "scratch"(담당 부서 기록만으로 처음부터) | "continue"(더미로 미리 학습한 모델 base_file에 담당 부서 기록을 더해 학습).
    그 뒤 매달 학습은 이 방식을 따른다(psd/risk.py retrain_offer · ContinuedModel)."""

    __tablename__ = "ai_train_settings"

    id: Mapped[int] = mapped_column(primary_key=True)
    mode: Mapped[str] = mapped_column(String(10))
    base_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    chosen_at: Mapped[dt.datetime] = mapped_column(DateTime)
    chosen_by: Mapped[str | None] = mapped_column(String(50), nullable=True)


class StatusSnapshot(Base):
    """기록을 반영하기 직전의 부품 상태(2026-12-01, 첫 화면 "지난 반영 이후 바뀐 것" — psd/snapshot.py).

    base_batch_id = 찍을 때 가장 최근(안 되돌린) 업로드 id — "그 업로드까지 반영된 상태"라는 뜻. 업로드가 없으면 비운다.
    같은 base로 다시 찍으면 덮어쓴다(반영 직전 값이 맞아야 해서). parts = {부품 id: [상태 코드, 6개월 고장 가능성]}.
    """

    __tablename__ = "status_snapshots"

    id: Mapped[int] = mapped_column(primary_key=True)
    taken_at: Mapped[dt.datetime] = mapped_column(DateTime)
    base_batch_id: Mapped[int | None] = mapped_column(nullable=True)
    parts: Mapped[dict] = mapped_column(JSON)


class ExcelOutbox(Base):
    """프로그램에서 입력한 정비기록을 연동 엑셀에 쓸 차례(2026-12-01, psd/excel_write.py).

    기록은 입력하자마자 DB에 들어가고, 엑셀엔 여기 줄을 차례로 쓴다. Excel에서 열려 있으면 기다렸다가(감시 스레드가 10초마다)
    닫히면 쓴다. written_at이 차면 끝, row_no = 엑셀 몇 행에 썼는지.
    """

    __tablename__ = "excel_outbox"

    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime)
    path: Mapped[str] = mapped_column(String(500))
    batch_id: Mapped[int | None] = mapped_column(nullable=True)  # 이 기록을 넣은 업로드 이력(되돌리기와 짝)
    row: Mapped[dict] = mapped_column(JSON)  # 양식 한 줄(psd/excel_io.record_row)
    written_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    row_no: Mapped[int | None] = mapped_column(nullable=True)
    attempts: Mapped[int] = mapped_column(default=0)
    error: Mapped[str | None] = mapped_column(String(300), nullable=True)
