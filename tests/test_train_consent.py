"""월 1회 · 담당자 동의 학습과 첫 학습 방식 고르기(2026-12-19).

- 기록을 반영해도 AI 위험도 모델을 저절로 학습하지 않는다. 한 달에 한 번, 담당자가 이름을 적고 동의해야 학습한다.
- 첫 학습 때만 방식을 고른다: 처음부터(담당 부서 기록만) / 이어서(더미 사전 학습 모델 + 담당 부서 기록, risk.ContinuedModel).
API 시험은 개발 DB를 쓰고, 학습 자체(_retrain_job)는 가짜로 바꿔 모델 버전이 쌓이지 않게 한다. 고른 방식 줄은 끝에 지운다.
"""
import pickle
from datetime import date

import numpy as np
import pytest
from fastapi.testclient import TestClient

from psd import risk


def _toy(n=4000, seed=0):
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n, len(risk.FEATURE_NAMES)))
    X[:, risk.FEATURE_NAMES.index("part")] = rng.integers(0, len(risk.PART_CODES), n)
    y = (X[:, 1] + 0.5 * rng.normal(size=n) > 1).astype(int)
    return X, y


def test_continued_model_learns_on_top_of_base_and_pickles():
    from sklearn.inspection import permutation_importance
    from sklearn.metrics import roc_auc_score

    X, y = _toy()
    base = risk.new_model().fit(*_toy(seed=1))  # 다른 데이터(더미)로 미리 학습한 모델
    m = risk.ContinuedModel(base).fit(X, y)
    p = m.predict_proba(X)[:, 1]
    assert p.shape == (len(y),) and roc_auc_score(y, p) > 0.8
    assert risk.compatible(m) and m.n_features_in_ == len(risk.FEATURE_NAMES)
    permutation_importance(m, X[:500], y[:500], scoring="roc_auc", n_repeats=1, random_state=0)  # 재학습 흐름이 부르는 것
    again = pickle.loads(pickle.dumps(m))
    assert np.allclose(again.predict_proba(X[:50]), m.predict_proba(X[:50]))


@pytest.fixture
def client():
    from psd.api import app

    return TestClient(app)


@pytest.fixture
def no_mode():
    """고른 학습 방식 줄을 비우고 시작해, 끝나면 원래대로."""
    from psd.api import _ensure_weather_table
    from psd.db import get_session
    from psd.models import AiTrainSetting

    _ensure_weather_table()
    with get_session() as s:
        row = s.get(AiTrainSetting, 1)
        saved = {c.name: getattr(row, c.name) for c in AiTrainSetting.__table__.columns} if row else None
        if row:
            s.delete(row)
            s.commit()
    yield
    with get_session() as s:
        row = s.get(AiTrainSetting, 1)
        if row:
            s.delete(row)
        if saved:
            s.add(AiTrainSetting(**saved))
        s.commit()


def test_offer_once_a_month(client):
    """오늘 이미 학습했으면 이번 달엔 권하지 않고 다음 달 1일을 알려 준다. 학습 요청도 409."""
    from psd.db import get_session
    from psd.models import RiskModel

    with get_session() as s:
        last = s.query(RiskModel).filter(RiskModel.trigger != "pretrained").order_by(RiskModel.id.desc()).first()
        if last is None:
            pytest.skip("학습한 모델이 없는 DB")
        same_month = risk.retrain_offer(s, last.trained_at.date())
        assert same_month["can"] is False and "이번 달" in same_month["why"]
        assert same_month["next_from"].day == 1 and same_month["next_from"] > last.trained_at.date()
        next_month = risk.retrain_offer(s, same_month["next_from"])
        assert "이번 달" not in next_month["why"]  # 다음 달엔 다른 조건(기록이 바뀌었나 등)으로 정한다
    if last.trained_at.date().replace(day=1) == date.today().replace(day=1):
        r = client.post("/api/risk-models/retrain", json={"agreed_by": "테스트", "mode": "scratch"})
        assert r.status_code == 409


def test_first_training_needs_name_and_mode_then_keeps_it(client, no_mode, monkeypatch):
    import psd.api as api_mod

    jobs = []
    monkeypatch.setattr(api_mod, "_retrain_job", lambda *a: jobs.append(a))
    monkeypatch.setattr(risk, "retrain_offer", lambda s, today=None: {"can": True, "why": "", "last_trained_at": None,
                                                                       "failures": 999, "next_from": None})
    monkeypatch.setattr(api_mod, "_pretrained_info", lambda: None)

    assert client.post("/api/risk-models/retrain", json={"agreed_by": ""}).status_code == 422
    r = client.post("/api/risk-models/retrain", json={"agreed_by": "담당자"})
    assert r.status_code == 400 and "방식" in r.json()["detail"]
    r = client.post("/api/risk-models/retrain", json={"agreed_by": "담당자", "mode": "continue"})
    assert r.status_code == 400 and "사전 학습 모델이 없습니다" in r.json()["detail"]
    assert client.get("/api/risk-models/offer").json()["mode"] is None and jobs == []

    r = client.post("/api/risk-models/retrain", json={"agreed_by": "담당자", "mode": "scratch"})
    assert r.status_code == 202 and r.json()["mode"] == "scratch"
    assert jobs[-1][0] == "consent" and jobs[-1][2] is None and jobs[-1][3].startswith("담당자 동의 · 처음부터")
    o = client.get("/api/risk-models/offer").json()
    assert (o["mode"], o["chosen_by"]) == ("scratch", "담당자")

    # 다음 달: 방식은 다시 묻지 않는다(보내도 처음 고른 대로)
    r = client.post("/api/risk-models/retrain", json={"agreed_by": "다른 사람", "mode": "continue"})
    assert r.status_code == 202 and r.json()["mode"] == "scratch" and jobs[-1][2] is None


def test_continue_mode_uses_found_pretrained_file(client, no_mode, monkeypatch):
    import psd.api as api_mod

    jobs = []
    monkeypatch.setattr(api_mod, "_retrain_job", lambda *a: jobs.append(a))
    monkeypatch.setattr(risk, "retrain_offer", lambda s, today=None: {"can": True, "why": "", "last_trained_at": None,
                                                                       "failures": 999, "next_from": None})
    monkeypatch.setattr(api_mod, "_pretrained_info", lambda: {"file": "risk_pretrained_test.joblib"})
    r = client.post("/api/risk-models/retrain", json={"agreed_by": "담당자", "mode": "continue"})
    assert r.status_code == 202 and jobs[-1][2] == "risk_pretrained_test.joblib" and "이어서" in jobs[-1][3]
    assert client.get("/api/risk-models/offer").json()["base_file"] == "risk_pretrained_test.joblib"


def test_pretrained_file_must_match_app():
    ok = {"kind": "psd-risk-pretrained", "unit_codes": risk.PART_CODES, "taxonomy_key": risk.taxonomy_key(),
          "features": risk.FEATURE_NAMES}
    import sklearn

    assert risk.pretrained_problems({**ok, "sklearn": sklearn.__version__}) == []
    assert risk.pretrained_problems({**ok, "sklearn": sklearn.__version__, "unit_codes": ["X"]}) == ["분류표가 다름"]
    assert "버전" in risk.pretrained_problems({**ok, "sklearn": "0.0"})[0]


def test_run_retrain_with_pretrained_base_on_synthetic_history(monkeypatch):
    """run_retrain이 사전 학습 모델(pre)을 받아 끝까지 돈다(2026-12-19: 안의 이름 base와 겹쳐 실패했던 것)."""
    X, y = _toy(6000)
    snaps = [date(2023, m, 1) for m in range(1, 13)] + [date(2024, m, 1) for m in range(1, 13)]
    t = np.repeat([d.toordinal() for d in snaps], len(y) // len(snaps))
    n = len(t)

    class FB:
        def data_end(self):
            return date(2025, 1, 1)

        def dataset(self, ss):
            keep = np.isin(t, [d.toordinal() for d in ss])
            return X[:n][keep], y[:n][keep], t[keep]

    monkeypatch.setattr(risk, "label_complete_snapshots", lambda end: snaps)
    pre = risk.new_model().fit(*_toy(seed=2))
    r = risk.run_retrain(FB(), None, pre)
    assert isinstance(r["model"], risk.ContinuedModel) and r["model"].base is pre and r["metrics"]["challenger"]["auc"] > 0.7


def test_every_algo_learns_pickles_and_fits_features():
    """모델 종류 3가지(2026-12-20)가 다 학습·저장되고 지금 특징 목록과 맞는다. 이어서(ContinuedModel)도 종류를 따른다."""
    from sklearn.metrics import roc_auc_score

    X, y = _toy()
    for algo in risk.ALGOS:
        m = risk.new_model(algo).fit(X, y)
        assert roc_auc_score(y, m.predict_proba(X)[:, 1]) > 0.8, algo
        assert risk.compatible(m)
        again = pickle.loads(pickle.dumps(m))
        assert np.allclose(again.predict_proba(X[:20]), m.predict_proba(X[:20]))
    base = risk.new_model().fit(*_toy(seed=1))
    c = risk.ContinuedModel(base, "logit").fit(X, y)
    assert type(c.head_[-1]).__name__ == "LogisticRegression"


def test_run_retrain_scores_every_algo_on_the_same_period(monkeypatch):
    X, y = _toy(6000)
    snaps = [date(2023, m, 1) for m in range(1, 13)] + [date(2024, m, 1) for m in range(1, 13)]
    t = np.repeat([d.toordinal() for d in snaps], len(y) // len(snaps))
    n = len(t)

    class FB:
        def data_end(self):
            return date(2025, 1, 1)

        def dataset(self, ss):
            keep = np.isin(t, [d.toordinal() for d in ss])
            return X[:n][keep], y[:n][keep], t[keep]

    monkeypatch.setattr(risk, "label_complete_snapshots", lambda end: snaps)
    r = risk.run_retrain(FB(), None)
    assert [c["algo"] for c in r["candidates"]] == list(risk.ALGOS)
    assert len({tuple(c["metrics"]["holdout"]) for c in r["candidates"]}) == 1  # 같은 기간으로 채점
    assert r["best"] == max(r["candidates"], key=lambda c: c["score"]["auc"])["algo"]
    ev = risk.eval_of(r["candidates"][0]["score"], r["holdout"], date(2025, 1, 2))
    assert ev["holdout"] == r["candidates"][0]["metrics"]["holdout"] and 0 < ev["auc"] <= 1


def test_select_unknown_model_is_refused(client):
    r = client.post("/api/risk-models/999999/select", json={"chosen_by": "시험"})
    assert r.status_code == 400 and "없습니다" in r.json()["detail"]
    assert client.post("/api/risk-models/1/select", json={"chosen_by": " "}).status_code == 400
