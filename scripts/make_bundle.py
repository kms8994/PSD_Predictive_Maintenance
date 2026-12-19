"""코레일 제출본(두 번 클릭 실행 폴더) 만들기 (2026-12-10).

설치할 것 없이 압축을 풀고 `실행.bat`을 두 번 클릭하면 켜지게: 파이썬과 패키지를 폴더 안에 넣고, DB는 SQLite 파일(psd/db.py)로.

    python scripts/make_bundle.py            # 제출본/동해선_PSD_교체관리/ 와 같은 이름의 .zip

만들어지는 것:
    실행.bat              실제 운영(빈 DB로 시작, data/private/psd.db) — http://127.0.0.1:8000/
    시연용_실행.bat        더미 기록이 든 시연용 DB(data/private/psd_demo.db) — http://127.0.0.1:8001/
    시연자료/              시연 때 연동해 볼 정비기록 엑셀(더미 다음 두 달치)
    program/              파이썬(python/), 프로그램(psd/, scripts/), 고정 자료(data/)

코레일 분류표(data/private/장애분류.json)가 들어가므로 공개 저장소·외부에 올리지 않는다(제출본/은 .gitignore).
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NAME = "동해선_PSD_교체관리"
OUT = ROOT / "제출본" / NAME
PROG = OUT / "program"
PY_SRC = Path(sys.base_prefix)
PY = PROG / "python"

RUNTIME_REQS = [l.strip() for l in (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines()
                if l.strip() and not l.startswith("#") and not l.lower().startswith("pytest")]
LIB_SKIP = {"site-packages", "test", "idlelib", "ensurepip", "turtledemo", "__pycache__", "tests", "lib2to3"}
SCRIPTS = ["start.py", "init_db.py", "compute_cycles.py", "load_initial_records.py", "train_risk_model.py", "import_risk_model.py"]

BAT = r"""@echo off
setlocal
set PYTHONHOME=
set PYTHONPATH=
set PYTHONUTF8=1
set PYTHONNOUSERSITE=1
set PYTHONDONTWRITEBYTECODE=
title PSD {title}
cd /d "%~dp0program"
"python\python.exe" "scripts\start.py" {args} %*
if errorlevel 1 pause
"""


def say(msg: str) -> None:
    print(msg, flush=True)


def ignore_lib(_dir: str, names: list[str]) -> set[str]:
    return {n for n in names if n in LIB_SKIP or n.endswith((".pyc",))}


def copy_python() -> None:
    say(f"파이썬 복사: {PY_SRC}")
    PY.mkdir(parents=True)
    for f in PY_SRC.iterdir():
        if f.is_file() and f.suffix.lower() in (".exe", ".dll", ".txt"):
            shutil.copy2(f, PY / f.name)
    # Visual C++ 런타임 중 파이썬 폴더에 없는 것(greenlet 등이 찾음) — VC++ 재배포 패키지가 안 깔린 PC 대비(앱 폴더 배포 허용 DLL)
    sys32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
    for dll in ("msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll"):
        if (sys32 / dll).exists() and not (PY / dll).exists():
            shutil.copy2(sys32 / dll, PY / dll)
    shutil.copytree(PY_SRC / "DLLs", PY / "DLLs")
    shutil.copytree(PY_SRC / "Lib", PY / "Lib", ignore=ignore_lib)
    shutil.copytree(PY_SRC / "tcl", PY / "tcl", ignore=shutil.ignore_patterns("tix*", "*.lib"))  # 파일 고르기 창(tkinter)
    (PY / "Lib" / "site-packages").mkdir()
    say("패키지 설치: " + ", ".join(RUNTIME_REQS))
    # 하위 패키지(numpy·python-dateutil 등)도 이 PC에서 돌려 본 버전 그대로(최신판을 받으면 검증 안 된 조합이 된다)
    freeze = subprocess.run([sys.executable, "-m", "pip", "freeze", "--disable-pip-version-check"], capture_output=True,
                            text=True, check=True).stdout.splitlines()
    pins = [l for l in freeze if re.fullmatch(r"[A-Za-z0-9_.\-]+==[A-Za-z0-9_.+!\-]+", l.strip())]
    cons = OUT.parent / "_constraints.txt"
    cons.write_text("\n".join(pins), encoding="utf-8")
    subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--no-warn-script-location",
                    "-c", str(cons), "--target", str(PY / "Lib" / "site-packages"), *RUNTIME_REQS], check=True)
    cons.unlink()


def copy_app() -> None:
    say("프로그램 복사")
    shutil.copytree(ROOT / "psd", PROG / "psd", ignore=shutil.ignore_patterns("__pycache__"))
    (PROG / "scripts").mkdir()
    for s in SCRIPTS:
        shutil.copy2(ROOT / "scripts" / s, PROG / "scripts" / s)
    for f in ("requirements.txt", "README.md", ".env.example"):
        shutil.copy2(ROOT / f, PROG / f)
    data = PROG / "data"
    for d in ("calendar", "stations", "sample"):
        shutil.copytree(ROOT / "data" / d, data / d)
    (data / "processed").mkdir(parents=True)
    for f in ("aws_weather_daily.csv", "aws_weather_daily_report.json", "virtual_field.csv"):
        shutil.copy2(ROOT / "data" / "processed" / f, data / "processed" / f)
    (data / "private").mkdir()
    for f in ("장애분류.json", "역환경.xlsx"):
        if (ROOT / "data" / "private" / f).exists():
            shutil.copy2(ROOT / "data" / "private" / f, data / "private" / f)
    if not (data / "private" / "장애분류.json").exists():
        say("[주의] data/private/장애분류.json이 없어 예시 분류표로 돕니다")


def copy_pretrained() -> None:
    """더미로 미리 학습한 위험도 모델(models/pretrained, 이 분류표와 맞는 가장 최근 것)을 넣는다 — 담당 부서가 첫 학습 때
    "이어서"를 고르면 이 모델에 현장 기록을 더해 학습한다(2026-12-19, psd/risk.py ContinuedModel)."""
    sys.path.insert(0, str(ROOT))
    from psd import risk

    found = risk.find_pretrained()
    if not found:
        say("[주의] models/pretrained에 이 분류표와 맞는 사전 학습 모델이 없어 첫 학습 때 '이어서'를 고를 수 없습니다 "
            "— python scripts/pretrain_risk_model.py --lines 20 --jobs 8")
        return
    path, meta = found
    dst = PROG / "models" / "pretrained"
    dst.mkdir(parents=True, exist_ok=True)
    for f in (path, path.with_suffix(".json")):
        shutil.copy2(f, dst / f.name)
    say(f"사전 학습 모델: {path.name} (가상 노선 {meta['lines']}벌)")


def build_demo_db() -> None:
    """시연용 DB를 제출본의 파이썬으로 미리 만든다(받는 쪽에서 기다리지 않게 + 제출본 파이썬이 실제로 도는지 확인)."""
    say("시연용 DB 만들기(제출본 파이썬으로)")
    dummy_src = ROOT / "data" / "private" / "dummy"
    dummy = PROG / "data" / "private" / "dummy"
    files = sorted(dummy_src.glob("초기데이터_정비기록_*건.xlsx"))
    if len(files) != 1:
        raise SystemExit("data/private/dummy/초기데이터_정비기록_*건.xlsx가 하나여야 합니다 — scripts/generate_dummy_records.py --save")
    dummy.mkdir()
    shutil.copy2(files[0], dummy / files[0].name)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("PYTHON", "DB_"))}
    env.update(PYTHONUTF8="1", PYTHONNOUSERSITE="1", DB_BACKEND="sqlite",
               DB_SQLITE_PATH=str(PROG / "data" / "private" / "psd_demo.db"))
    for s in ("init_db.py", "compute_cycles.py", "load_initial_records.py", "train_risk_model.py"):
        subprocess.run([str(PY / "python.exe"), str(PROG / "scripts" / s)], cwd=PROG, env=env, check=True)
    shutil.rmtree(dummy)
    samples = sorted(dummy_src.glob("정비기록_샘플_*건.xlsx"))
    (OUT / "시연자료").mkdir()
    if samples:
        shutil.copy2(samples[0], OUT / "시연자료" / "정비기록_다음두달_샘플.xlsx")


def write_launchers() -> None:
    for name, title, args in (("실행.bat", "", ""), ("시연용_실행.bat", "demo", "--demo")):
        (OUT / name).write_bytes(BAT.format(title=title or "real", args=args).replace("\n", "\r\n").encode("ascii"))
    manual = ROOT / "제출본" / "사용설명서.pdf"
    if manual.exists():
        shutil.copy2(manual, OUT / "사용설명서.pdf")


def clean_pycache() -> None:
    for p in list(PROG.rglob("__pycache__")):
        if "python" not in p.relative_to(PROG).parts[:1]:
            shutil.rmtree(p, ignore_errors=True)
    for f in ("psd_demo.db-wal", "psd_demo.db-shm"):
        (PROG / "data" / "private" / f).unlink(missing_ok=True)


def precompile() -> None:
    """.pyc를 미리 만들어 넣는다 — 없으면 코레일 PC에서 처음 켤 때 import만 40초쯤 걸렸다(2026-12-11).
    checked-hash라 압축을 풀며 파일 시각이 바뀌어도 그대로 쓰고, 원본이 바뀌면 다시 만든다. -f: pip이 만든 시각 방식 .pyc도 바꾼다."""
    say("미리 컴파일(.pyc)")
    r = subprocess.run([str(PY / "python.exe"), "-m", "compileall", "-q", "-f", "-j", "0", "--invalidation-mode", "checked-hash",
                        str(PY / "Lib"), str(PROG / "psd"), str(PROG / "scripts")], cwd=PROG,
                       env={**os.environ, "PYTHONHOME": "", "PYTHONPATH": ""}, stdout=subprocess.DEVNULL)
    if r.returncode:  # 패키지 안 일부러 깨진 예시 파일 등은 못 만들어도 된다 — 그 파일만 처음 import 때 다시 시도
        say("  (일부 파일은 컴파일 못 함 — 실행에는 상관없음)")


def make_zip() -> Path:
    z = OUT.parent / f"{NAME}.zip"
    z.unlink(missing_ok=True)
    say(f"압축: {z}")
    with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for f in sorted(OUT.rglob("*")):
            if f.is_file():
                zf.write(f, Path(NAME) / f.relative_to(OUT))
    return z


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    copy_python()
    copy_app()
    copy_pretrained()
    build_demo_db()
    clean_pycache()
    precompile()
    write_launchers()
    z = make_zip()
    size = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file())
    say(f"끝: {OUT} ({size / 2**20:.0f} MB), 압축 {z.stat().st_size / 2**20:.0f} MB")


if __name__ == "__main__":
    main()
