import os

# API 테스트가 업로드할 때마다 AI 모델을 다시 학습하지 않게(30초씩 걸리고 DB에 모델 버전이 쌓인다)
os.environ.setdefault("PSD_AUTO_RETRAIN", "0")

# 연동 파일 감시 스레드를 켜지 않는다(TestClient를 with로 써도). 감시는 tests/test_link.py가 직접 돌려 본다
os.environ.setdefault("PSD_LINK_WATCH", "0")

# 서버 시작 때 미리 계산하는 스레드도 켜지 않는다(테스트는 화면 첫 요청에서 계산)
os.environ.setdefault("PSD_WARMUP", "0")


import pytest


@pytest.fixture(scope="session", autouse=True)
def _drop_test_status_snapshots():
    """업로드·되돌리기 테스트가 반영 직전 상태(status_snapshots, 2026-12-01)를 남긴다 — 테스트가 끝나면 그 사이 생긴 줄을 지운다.
    DB가 없는 곳(데스크탑에서 DB 없이 일부 테스트만)에서는 아무것도 안 한다."""
    try:
        from sqlalchemy import delete, func, select

        from psd.db import get_session
        from psd.models import StatusSnapshot

        db = get_session()
        start = db.scalar(select(func.coalesce(func.max(StatusSnapshot.id), 0)))
        db.close()
    except Exception:
        start = None
    yield
    if start is None:
        return
    try:
        db = get_session()
        db.execute(delete(StatusSnapshot).where(StatusSnapshot.id > start))
        db.commit()
        db.close()
    except Exception:
        pass
