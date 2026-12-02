"""지난 반영 이후 바뀐 것(2026-12-01, 첫 화면 "이번 달 할 일").

담당자는 한 달에 한 번 기록을 반영하고 "그래서 뭐가 달라졌나"부터 본다. 반영하기 직전에 모든 부품의 상태를 찍어 두고
(take_before_change), 첫 화면에서 지금 상태와 견준다(changes_since_last_batch).

- 찍는 때: 화면 업로드 "반영하기", 연동 파일 "반영", 업로드 되돌리기 — 기록을 바꾸기 바로 전(psd/api.py).
- 견주는 기준: 가장 최근 업로드 직전에 찍은 것. 그 업로드를 되돌리면 그 전 업로드가 기준이 된다.
- 첫 업로드(초기 데이터)는 그 전 상태가 없어 견줄 게 없다(None).
- 6개월 사이 나이를 먹어 오른 것, 담당자가 기준(%)을 바꿔 달라진 것도 함께 나온다 — 반영 뒤 첫 화면에서 보면 대부분은 기록 때문이다.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from psd.models import StatusSnapshot, UploadBatch
from psd.status import UnitStatus

KEEP = 30  # 최근 이만큼만 둔다(한 달 한 번 반영이면 2년 반)
LEVEL = {"빨강": 2, "노랑": 1}  # 초록·기록 부족은 0(챙길 것이 아님)


def _active_batches(db: Session) -> list[int]:
    return list(db.scalars(select(UploadBatch.id).where(UploadBatch.undone_at.is_(None)).order_by(UploadBatch.id)))


def take_before_change(db: Session, statuses: list[UnitStatus]) -> None:
    """기록을 바꾸기 직전에 부른다: 지금 상태를 '가장 최근 업로드까지 반영된 상태'로 남긴다(같은 기준이 있으면 덮어씀). flush만."""
    active = _active_batches(db)
    base = active[-1] if active else None
    cond = StatusSnapshot.base_batch_id.is_(None) if base is None else StatusSnapshot.base_batch_id == base
    db.execute(delete(StatusSnapshot).where(cond))
    db.add(StatusSnapshot(taken_at=datetime.now(), base_batch_id=base,
                          parts={str(u.part_id): [u.status, round(u.prob, 4)] for u in statuses}))
    db.flush()
    old = list(db.scalars(select(StatusSnapshot.id).order_by(StatusSnapshot.id.desc()).offset(KEEP)))
    if old:
        db.execute(delete(StatusSnapshot).where(StatusSnapshot.id.in_(old)))


def changes_since_last_batch(db: Session, statuses: list[UnitStatus]) -> dict | None:
    """가장 최근 업로드 직전과 지금을 부품마다 견준다. 견줄 게 없으면 None.

    올라감 = 챙길 단계가 오름(낮음 → 보통·높음, 보통 → 높음), 내려감 = 그 반대. 역 x 부품으로 묶어 개수를 센다.
    """
    active = _active_batches(db)
    if len(active) < 2:
        return None  # 업로드가 없거나 첫 업로드뿐 — 그 전 상태가 없다
    latest, prev = active[-1], active[-2]
    snap = db.scalar(select(StatusSnapshot).where(StatusSnapshot.base_batch_id == prev).order_by(StatusSnapshot.id.desc()).limit(1))
    if snap is None:
        return None
    before = snap.parts
    up: dict[tuple[int, str], dict] = {}
    down: dict[tuple[int, str], dict] = {}
    compared = 0
    for u in statuses:
        b = before.get(str(u.part_id))
        if b is None:
            continue  # 그 사이 새로 생긴 부품(부본선 문 등)
        compared += 1
        lb, la = LEVEL.get(b[0], 0), LEVEL.get(u.status, 0)
        if la == lb:
            continue
        side = up if la > lb else down
        g = side.setdefault((u.station_id, u.part_type_code), {"station_id": u.station_id, "part_type_code": u.part_type_code,
                                                               "to_high": 0, "to_mid": 0, "to_low": 0, "prob": 0.0, "prob_before": 0.0})
        g["to_high" if la == 2 else "to_mid" if la == 1 else "to_low"] += 1
        if u.prob >= g["prob"]:
            g["prob"], g["prob_before"] = round(u.prob, 4), b[1]
    batch = db.get(UploadBatch, latest)
    key = lambda g: (-(g["to_high"] * 100 + g["to_mid"] + g["to_low"]), -g["prob"])  # noqa: E731
    return {
        "batch": {"id": batch.id, "file_name": batch.file_name, "uploaded_at": batch.uploaded_at, "inserted": batch.inserted,
                  "updated": batch.updated, "deleted": batch.deleted, "source": batch.source},
        "before_at": snap.taken_at,
        "compared": compared,
        "up": sorted(up.values(), key=key),
        "down": sorted(down.values(), key=key),
    }

