"""DB 연결 (설계_v2.md 5단계). SQLite(기본, 설치 없음) 또는 MySQL.

- `.env`(또는 환경변수)에 `DB_HOST`가 있으면 MySQL: DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD.
- 없으면 SQLite 파일 하나: `data/private/psd.db`(`DB_SQLITE_PATH`로 바꿈). 2026-12-10 — 코레일 PC에 MySQL을
  따로 설치하지 않아도 되게. 서버 하나가 한 PC에서 도는 지금 방식과 수년치 기록(연 수천 건)이면 충분하다.
- `DB_BACKEND=sqlite|mysql`로 직접 고를 수도 있다.
"""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import NullPool

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")


class Base(DeclarativeBase):
    pass


def backend() -> str:
    b = os.environ.get("DB_BACKEND", "").strip().lower()
    if b in ("sqlite", "mysql"):
        return b
    return "mysql" if os.environ.get("DB_HOST") else "sqlite"


def sqlite_path() -> Path:
    p = os.environ.get("DB_SQLITE_PATH")
    return Path(p).resolve() if p else ROOT / "data" / "private" / "psd.db"


def model_dir() -> Path:
    """AI 위험도 모델 파일(risk_v{번호}.joblib) 폴더. 번호가 DB의 risk_models 표 번호라 DB마다 따로 둔다 —
    SQLite면 DB 파일 옆 `<이름>_models/`(시연용 DB와 실제 DB가 같은 번호 파일을 덮어쓰지 않게), MySQL이면 예전대로 `models/`."""
    if backend() == "sqlite":
        p = sqlite_path()
        return p.parent / f"{p.stem}_models"
    return ROOT / "models"


def database_url() -> str:
    if backend() == "sqlite":
        return f"sqlite:///{sqlite_path().as_posix()}"
    # .env가 없어도 불러오기는 되게 한다(데스크탑에서 DB 없이 더미 생성·사전 학습만 할 때, 2026-11-24). 실제로 DB에 붙을 때 실패한다
    user = os.environ.get("DB_USER", "psd_app")
    password = os.environ.get("DB_PASSWORD", "")
    host = os.environ.get("DB_HOST", "localhost")
    port = os.environ.get("DB_PORT", "3306")
    name = os.environ.get("DB_NAME", "psd")
    return f"mysql+pymysql://{user}:{password}@{host}:{port}/{name}?charset=utf8mb4"


def _make_engine():
    if backend() != "sqlite":
        return create_engine(database_url(), pool_pre_ping=True)
    sqlite_path().parent.mkdir(parents=True, exist_ok=True)
    # 서버 안에서 화면 요청·연동 파일 감시·미리 계산·재학습이 스레드로 같이 돈다. 다른 쪽이 쓰는 중이면 기다린다(timeout 초).
    # 연결은 세션마다 새로 열고 닫는다(NullPool): 돌려쓰면 끝까지 안 읽은 SELECT가 연결에 남아 읽기 시점이 묶이고,
    # 그 연결로 다음 요청이 쓰려 하면 기다리지도 않고 "database is locked"가 났다(2026-12-10, 감시 스레드와 기록 입력)
    eng = create_engine(database_url(), poolclass=NullPool, connect_args={"check_same_thread": False, "timeout": 60})

    @event.listens_for(eng, "savepoint")
    def _write_lock_first(conn, _name):
        # 파이썬 sqlite3는 INSERT·UPDATE·DELETE 앞에서만 트랜잭션을 연다. SAVEPOINT(begin_nested)는 그 밖이라
        # 읽기 트랜잭션으로 시작되는데, 안에서 오래 읽는 사이(반영 직전 상태 = 부품 7천여 개 상태 계산) 다른 스레드가 쓰면
        # 첫 쓰기에서 기다리지도 않고 "database is locked"가 났다 — 쓰기 잠금을 먼저 잡고(다른 쪽이 쓰는 중이면 기다림) 연다
        dbapi = conn.connection.dbapi_connection
        if not dbapi.in_transaction:
            dbapi.execute("BEGIN IMMEDIATE")

    @event.listens_for(eng, "connect")
    def _pragmas(dbapi_conn, _rec):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")  # MySQL(InnoDB)처럼 외래 키를 지킨다
        cur.execute("PRAGMA journal_mode=WAL")  # 쓰는 중에도 읽기가 막히지 않게
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA busy_timeout=60000")
        cur.close()

    return eng


engine = _make_engine()
SessionLocal = sessionmaker(bind=engine)


def get_session() -> Session:
    return SessionLocal()
