"""장애부위 분류표 읽기 (2026-11-24, 데이터셋_v3_설계.md 6장).

코레일 장애 이력 양식의 분류(대분류·소분류·장애내용·부품)는 코레일 자료라 공개 저장소에 올리지 않는다.
실제 분류표는 data/private/장애분류.json(.gitignore)에 두고, 없으면 공개 예시 data/sample/장애분류_예시.json을 읽는다.
예시의 소분류 코드는 실제 분류표의 코드 중 일부와 같아서, 테스트는 그 코드만 쓰면 어느 쪽에서도 돈다.

환경변수 PSD_TAXONOMY로 파일을 고를 수 있다: "sample" 또는 JSON 파일 경로.

2026-11-29: 분류표에는 **예측 대상만** 둔다(코레일 담당자: 구동부·센서부 중점 + 통신(RF장치·TIP) + 제어기 DCU + 가이드레일,
나머지는 필요 없음). 도어·전원·현시·기타 등 다른 소분류는 지웠다 — 원본은 코레일 양식 파일에 그대로 있다.
현장 엑셀에는 모든 장애가 한 파일에 적히므로, 그 소분류 **이름만** skip 목록에 남겨 읽을 때 건너뛴다(오타와 구분하려고).

파일 형식:
    groups: 대분류 이름 목록("구동부 장애" ...)
    units: [{code, name, group, unit("door"|"station"), formula("motor"|"dcm"|"humid"|"fixed"|null),
             symptoms(장애내용① 목록, 비면 자유 입력), main_parts, minor_parts,
             form_from({name, symptoms} — 양식에 없는 부품일 때: 양식의 이 소분류 + 이 장애내용①이면 이 부품, 없어도 된다)}, ...]
    aliases: {현장에서 다르게 적는 소분류 표기: 코드}
    skip: [예측 대상이 아닌 양식 소분류 이름 — 읽을 때 건너뛰기만 한다]

가이드레일(GUIDE): 양식에는 없는 부품이다. 현장 엑셀의 '가동문' 줄 중 장애내용①이 가이드레일 쪽 장애(분류표에 적은 3가지)인 것이
가이드레일이다(2026-11-28 코레일 확인). 프로그램 안에서도, 내려받는 엑셀에서도 '가이드레일'이라고 쓴다(2026-11-29 사용자 결정).
가동문의 다른 장애내용은 대상이 아니라 건너뛴다.
"""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PRIVATE_FILE = ROOT / "data" / "private" / "장애분류.json"
SAMPLE_FILE = ROOT / "data" / "sample" / "장애분류_예시.json"
FORMULAS = {"motor", "dcm", "humid", "fixed", None}  # psd/cycle.py part_cycle이 아는 공식


@dataclass(frozen=True)
class Unit:
    code: str
    name: str
    group: str
    unit: str  # "door" | "station"
    formula: str | None
    symptoms: tuple[str, ...]
    main_parts: tuple[str, ...]
    minor_parts: tuple[str, ...]
    form_from: str | None = None  # 양식에 없는 부품이면 양식에서 적히는 소분류 이름(가이드레일 → 가동문)


@dataclass(frozen=True)
class Taxonomy:
    source: str  # "private" | "sample" | 파일 경로
    groups: tuple[str, ...]
    units: tuple[Unit, ...]  # 예측 대상 부품
    aliases: tuple[tuple[str, str], ...]  # (현장 표기, 코드)
    skip: tuple[str, ...] = ()  # 건너뛰는 양식 소분류 이름

    def by_code(self, code: str) -> Unit:
        return next(u for u in self.units if u.code == code)

    def classify(self, unit_text: str, symptom: str | None = None) -> str | None:
        """엑셀 한 줄의 소분류 글 + 장애내용① → 부품 코드. 못 찾거나 건너뛸 소분류면 None(skipped로 구분).
        양식의 '가동문' + 가이드레일 장애내용① → GUIDE."""
        code = self.resolve(unit_text)
        if code is not None:
            return code
        key, sym = normalize(unit_text), normalize(symptom or "")
        for u in self.units:
            if u.form_from and normalize(u.form_from) == key and sym in {normalize(s) for s in u.symptoms}:
                return u.code
        return None

    def skipped(self, unit_text: str) -> str | None:
        """예측 대상이 아니라 건너뛰는 양식 소분류면 그 이름(가이드레일 장애내용이 아닌 가동문 포함), 아니면 None."""
        key = normalize(unit_text)
        names = [*self.skip, *(u.form_from for u in self.units if u.form_from)]
        return next((n for n in names if normalize(n) == key or normalize(re.sub(r"\(.*?\)", "", n)) == key), None)

    def resolve(self, text: str) -> str | None:
        """현장이 적은 소분류 이름 → 코드. 띄어쓰기·쉼표·가운뎃점·괄호 차이는 무시한다. 못 찾으면 None."""
        return _lookup(self).get(normalize(text))

    def resolve_group(self, text: str) -> str | None:
        """대분류 이름 → 목록의 이름. "구동부"처럼 '장애'를 빼고 적어도 받는다."""
        key = normalize(text).removesuffix("장애")
        return next((g for g in self.groups if normalize(g).removesuffix("장애") == key), None)


def normalize(text: str) -> str:
    """비교용 표기: 공백·쉼표·가운뎃점·빗금을 빼고, '벨트'는 양식 목록 표기('밸트')로 맞춘다."""
    t = re.sub(r"[\s,·/]", "", str(text or ""))
    return t.replace("벨트", "밸트")


@lru_cache(maxsize=None)
def _lookup(tax: Taxonomy) -> dict[str, str]:
    out: dict[str, str] = {}
    for u in tax.units:
        out[normalize(u.name)] = u.code
        out[normalize(re.sub(r"\(.*?\)", "", u.name))] = u.code  # "RF장치(지상)" → "RF장치"도
        out[normalize(u.code)] = u.code
    for alias, code in tax.aliases:
        out[normalize(alias)] = code
    return out


def _path() -> tuple[Path, str]:
    env = os.environ.get("PSD_TAXONOMY", "").strip()
    if env == "sample":
        return SAMPLE_FILE, "sample"
    if env:
        return Path(env), env
    return (PRIVATE_FILE, "private") if PRIVATE_FILE.exists() else (SAMPLE_FILE, "sample")


@lru_cache(maxsize=None)
def load() -> Taxonomy:
    path, source = _path()
    raw = json.loads(path.read_text(encoding="utf-8"))
    if raw.get("splits"):
        raise ValueError(f"분류표 {path}: 예전 형식(splits)입니다 — 가이드레일은 units에 form_from으로 적습니다(2026-11-29)")
    units = []
    for u in raw["units"]:
        ff = u.get("form_from") or None
        if ff is not None and not (ff.get("name") and u.get("symptoms")):
            raise ValueError(f"분류표 {path}: {u['name']}의 form_from에는 양식 소분류 이름(name)과 부품의 symptoms가 필요합니다")
        units.append(Unit(u["code"], u["name"], u["group"], u["unit"], u.get("formula"), tuple(u.get("symptoms") or ()),
                          tuple(u.get("main_parts") or ()), tuple(u.get("minor_parts") or ()), ff["name"] if ff else None))
    units = tuple(units)
    codes = [u.code for u in units]
    if len(set(codes)) != len(codes):
        raise ValueError(f"분류표 {path}: 소분류 코드가 겹칩니다")
    for u in units:
        if u.unit not in ("door", "station"):
            raise ValueError(f"분류표 {path}: {u.name}의 unit은 door 또는 station이어야 합니다: {u.unit!r}")
        if u.formula not in FORMULAS:
            raise ValueError(f"분류표 {path}: {u.name}의 formula를 모릅니다: {u.formula!r}")
        if u.group not in raw["groups"]:
            raise ValueError(f"분류표 {path}: {u.name}의 대분류 {u.group!r}가 groups에 없습니다")
    unknown = {c for c in raw.get("aliases", {}).values() if c not in codes}
    if unknown:
        raise ValueError(f"분류표 {path}: aliases가 없는 코드를 가리킵니다: {sorted(unknown)}")
    tax = Taxonomy(source, tuple(raw["groups"]), units, tuple(raw.get("aliases", {}).items()), tuple(raw.get("skip") or ()))
    clash = [n for n in tax.skip if tax.resolve(n)]
    if clash:
        raise ValueError(f"분류표 {path}: skip에 예측 대상 소분류가 있습니다: {clash}")
    return tax
