"""psd/taxonomy.py 검증: 분류표 읽기와 소분류 이름 맞추기 (2026-11-24 v3). 공개 예시 분류표로 돈다."""
import json

import pytest

from psd import taxonomy as tx


@pytest.fixture
def sample(monkeypatch):
    monkeypatch.setenv("PSD_TAXONOMY", "sample")
    tx.load.cache_clear()
    yield tx.load()
    tx.load.cache_clear()


def test_sample_taxonomy_loads_and_resolves_name_variants(sample):
    assert sample.source == "sample"
    assert sample.resolve("모터&엔코더") == "MOTOR"
    assert sample.resolve("벨트,스크류") == sample.resolve("밸트 · 스크류") == "BELT"  # 띄어쓰기·쉼표·벨트/밸트
    assert sample.resolve("DCU") == sample.resolve("DCU(MCU)") == "DCU"  # 괄호 뺀 이름·별칭
    assert sample.resolve("없는 부위") is None
    assert sample.resolve_group("구동부") == "구동부 장애"


def test_sample_codes_are_a_subset_of_the_private_file_when_present(sample):
    """테스트는 예시 분류표의 코드만 쓴다 — 실제 분류표가 있으면 그 코드가 다 들어 있어야 어느 쪽에서도 돈다."""
    if not tx.PRIVATE_FILE.exists():
        pytest.skip("실제 분류표 없음")
    raw = json.loads(tx.PRIVATE_FILE.read_text(encoding="utf-8"))
    private = {u["code"] for u in raw["units"]}
    assert {u.code for u in sample.units} <= private


def test_guide_rail_is_its_own_part_read_from_sliding_door_symptoms(sample):
    """가이드레일은 그 이름의 부품(2026-11-29). 현장 엑셀의 가동문 줄은 장애내용①이 가이드레일 목록일 때만 가이드레일로 받고,
    가동문의 다른 장애내용은 건너뛴다. 소분류 칸에 '가이드레일'을 바로 적어도 받는다."""
    g = sample.by_code("GUIDE")
    assert (g.name, g.group, g.unit, g.formula, g.form_from) == ("가이드레일", "도어 장애", "door", None, "가동문")
    assert sample.classify("가동문", g.symptoms[0]) == "GUIDE"
    assert sample.classify("가 동 문", " " + g.symptoms[-1]) == "GUIDE"  # 띄어쓰기 무시
    assert sample.classify("가이드레일", g.symptoms[0]) == sample.classify("가이드레일") == "GUIDE"
    assert sample.classify("가동문", "유리 파손") is None and sample.classify("가동문", None) is None
    assert sample.skipped("가동문") == "가동문" and sample.skipped("UPS") == "UPS"
    assert sample.skipped("모터&엔코더") is None and sample.skipped("없는 부위") is None
    assert sample.classify("모터&엔코더", g.symptoms[0]) == "MOTOR"  # 다른 소분류는 장애내용과 상관없음


def test_taxonomy_holds_only_feedback_targets(sample):
    """분류표 = 예측 대상(구동부·센서·통신 전부 + DCU + 가이드레일). 나머지 소분류는 skip에 이름만(2026-11-29)."""
    assert {u.code for u in sample.units} == {"MOTOR", "BELT", "HANGER", "OBST", "RF", "DCU", "GUIDE"}
    assert "도어 장애" in sample.groups and "전원 장애" not in sample.groups  # 대분류도 대상이 있는 것만
    assert not any(sample.resolve(n) for n in sample.skip)


def test_private_taxonomy_holds_only_feedback_targets():
    """실제 분류표: 구동부·센서·통신 대분류 + 제어기의 DCU + 도어의 가이드레일만. 도어·전원·현시·기타 소분류는 없다."""
    if not tx.PRIVATE_FILE.exists():
        pytest.skip("실제 분류표 없음")
    raw = json.loads(tx.PRIVATE_FILE.read_text(encoding="utf-8"))
    assert all(u["group"] in ("구동부 장애", "센서 장애", "통신 장애") or u["code"] in ("DCU", "GUIDE") for u in raw["units"])
    assert {"DCU", "GUIDE", "RF", "TIP"} <= {u["code"] for u in raw["units"]}


@pytest.mark.parametrize("change, msg", [
    (lambda d: d["units"].append(dict(d["units"][0])), "겹칩니다"),
    (lambda d: d["units"][0].update(unit="track"), "door 또는 station"),
    (lambda d: d["units"][0].update(formula="sunlight"), "formula를 모릅니다"),
    (lambda d: d["units"][0].update(group="없는 대분류"), "groups에 없습니다"),
    (lambda d: d["aliases"].update(엉뚱="NOPE"), "aliases"),
    (lambda d: d.update(splits=[{"code": "X"}]), "예전 형식"),
    (lambda d: d["units"][0].update(form_from={"name": ""}), "form_from"),
    (lambda d: d["skip"].append("모터&엔코더"), "skip에 예측 대상"),
])
def test_bad_taxonomy_file_is_rejected(tmp_path, monkeypatch, change, msg):
    raw = json.loads(tx.SAMPLE_FILE.read_text(encoding="utf-8"))
    change(raw)
    f = tmp_path / "t.json"
    f.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setenv("PSD_TAXONOMY", str(f))
    tx.load.cache_clear()
    try:
        with pytest.raises(ValueError, match=msg):
            tx.load()
    finally:
        tx.load.cache_clear()
