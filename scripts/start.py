"""두 번 클릭 실행(실행.bat · 시연용_실행.bat이 부른다, 2026-12-10).

처음이면 DB(SQLite 파일)를 만들고 교체주기를 계산한 뒤, 서버를 켜고 브라우저를 연다. 이미 켜져 있으면 브라우저만 연다.

    python scripts/start.py           # 실제 운영: data/private/psd.db, http://127.0.0.1:8000/
    python scripts/start.py --demo    # 시연용(더미 기록): data/private/psd_demo.db, http://127.0.0.1:8001/

`.env`에 MySQL(DB_HOST)을 적어 두었으면 실제 운영은 그 MySQL을 쓴다(psd/db.py). 시연용은 늘 SQLite 파일이다.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEMO_DB = ROOT / "data" / "private" / "psd_demo.db"
DUMMY_DIR = ROOT / "data" / "private" / "dummy"


def say(msg: str) -> None:
    print(msg, flush=True)


def our_server(port: int) -> bool | None:
    """그 포트에 이 프로그램이 켜져 있으면 True, 다른 게 있으면 False, 아무것도 없으면 None."""
    import socket

    # 빈 포트면 바로 None — Windows는 빈 포트에 접속해 보면 거절까지 2~3초 걸려서, 먼저 묶어 본다(2026-12-11)
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", port))
            return None
        except OSError:
            pass
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/today", timeout=2) as r:
            return "today" in json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError:
        return False
    except Exception:
        import socket

        with socket.socket() as s:
            s.settimeout(1)
            return False if s.connect_ex(("127.0.0.1", port)) == 0 else None


def run(script: str, *args: str) -> None:
    say(f"  - {script} {' '.join(args)}".rstrip())
    r = subprocess.run([sys.executable, str(ROOT / "scripts" / script), *args], cwd=ROOT, env=os.environ.copy())
    if r.returncode != 0:
        raise SystemExit(f"\n[오류] {script} 실행에 실패했습니다. 위 메시지를 확인하세요.")


def db_state() -> tuple[bool, int]:
    """(표와 교체주기 계산이 되어 있는지, 정비 기록 수)."""
    from sqlalchemy import func, inspect, select

    from psd.db import engine, get_session
    from psd.models import CycleResult, ReplacementRecord

    if "cycle_results" not in inspect(engine).get_table_names():
        return False, 0
    db = get_session()
    try:
        return bool(db.scalar(select(func.count()).select_from(CycleResult))), db.scalar(select(func.count(ReplacementRecord.id)))
    finally:
        db.close()


def prepare(demo: bool) -> None:
    ready, n_records = db_state()
    if ready:
        return
    say("처음 실행이라 DB를 준비합니다(1~2분)...")
    run("init_db.py")
    run("compute_cycles.py")
    if demo and n_records == 0 and any(DUMMY_DIR.glob("초기데이터_정비기록_*.xlsx")):
        run("load_initial_records.py")
        run("train_risk_model.py")
    say("준비 끝.")


def open_when_ready(server, url: str) -> None:
    """서버가 뜨는 순간 브라우저를 연다(서버 시작을 기다리며 포트를 두드리지 않는다)."""
    for _ in range(1200):
        if server.started:
            webbrowser.open(url)
            return
        if server.should_exit:
            return
        time.sleep(0.1)
    say("[알림] 서버가 2분 안에 뜨지 않았습니다. 이 창의 메시지를 확인하세요.")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--demo", action="store_true", help="시연용 DB(더미 기록)로 켠다")
    ap.add_argument("--port", type=int, default=None)
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()
    port = a.port or (8001 if a.demo else 8000)
    if a.demo:
        os.environ["DB_BACKEND"] = "sqlite"
        os.environ["DB_SQLITE_PATH"] = str(DEMO_DB)
    url = f"http://127.0.0.1:{port}/"

    state = our_server(port)
    if state:
        say(f"이미 켜져 있습니다 → {url}")
        if not a.no_browser:
            webbrowser.open(url)
        return
    if state is False:
        raise SystemExit(f"[오류] {port}번 포트를 다른 프로그램이 쓰고 있습니다. 그 프로그램을 끄거나 --port 로 다른 번호를 주세요.")

    sys.path.insert(0, str(ROOT))
    os.chdir(ROOT)
    from psd.db import backend, sqlite_path

    where = str(sqlite_path()) if backend() == "sqlite" else "MySQL(.env)"
    say(f"동해선 스크린도어 교체 관리{' (시연용 · 더미 기록)' if a.demo else ''}")
    say(f"DB: {where}")
    prepare(a.demo)

    import uvicorn

    say(f"\n켜는 중... 브라우저가 열리면 {url} 에서 씁니다.")
    say("끄려면 이 창을 닫거나 Ctrl+C.\n")
    server = uvicorn.Server(uvicorn.Config("psd.api:app", host="127.0.0.1", port=port, log_level="warning"))
    if not a.no_browser:
        threading.Thread(target=open_when_ready, args=(server, url), daemon=True).start()
    try:
        server.run()
    except KeyboardInterrupt:
        pass
    if not server.started:  # 포트를 못 잡았거나 시작 중 오류 — 창이 바로 닫히지 않게(bat의 pause)
        raise SystemExit("\n[오류] 서버를 켜지 못했습니다. 위 메시지를 확인하세요.")


if __name__ == "__main__":
    main()
