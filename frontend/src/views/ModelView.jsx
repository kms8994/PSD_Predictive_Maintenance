// AI 관리: 상태 기준·수동 수명, 날씨 학습 끄기, (개발자용) 위험도 모델 순위·성능·학습 이력·가상 현장
import { useEffect, useRef, useState } from "react";
import { api, apiPost, toast, catalog, dotDate, pct, reloadStatusDefault, rememberWho } from "../shared.js";
import { go } from "../router.js";
import { Pill, Loaded, useLoad, goRow, tip } from "../ui.jsx";
import { xr } from "./AnalysisView.jsx";

const MODEL_STATUS = { active: ["사용 중", "s-green"], candidate: ["후보", "s-info"], rejected: ["기준 미달", "s-amber"], retired: ["이전", "s-check"] };
const TRIGGER = { consent: "담당자 동의", upload: "기록 업로드", undo: "업로드 되돌리기", manual: "직접 다시 학습", script: "스크립트", pretrained: "데스크탑 사전 학습" };
export function riskFactors(f) {
  return [f.fails_total ? `고장 ${f.fails_total}건(전체 교체 뒤 ${f.fails_since_full}건)` : "고장 기록 없음",
    f.fails_total ? `마지막 고장 ${f.yrs_since_fail.toFixed(1)}년 전` : "",
    `같은 문 최근 3년 고장 ${f.door_fail_36m}건`, `마지막 전체 교체 뒤 ${f.age_full.toFixed(1)}년`].filter(Boolean).join(" · ");
}
// 지금 쓰는 모델 이름(2026-12-20 사용자: 모델명을 보이게, 쉬운 말로). 수명 = psd/calibrate.py, AI = psd/risk.py(ALGOS)
const LIFE_NAME = "와이블 수명 모델";
const evText = ev => ev ? ev.auc.toFixed(2) : "-";
const ymd = d => dotDate(String(d).slice(0, 10));
function ModelsInUse({ a, models, view }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="panel"><h3>사용 중인 모델</h3>
      <div className="scroll"><table className="ptable"><thead><tr><th>용도</th><th>모델</th><th>쓰는 곳</th></tr></thead><tbody>
        <tr><td><b>수명 예측</b></td><td>{LIFE_NAME}</td><td>상태 · 부품수량</td></tr>
        <tr><td><b>고장 위험 AI</b></td><td>{a ? <>{a.algo_name}{" "}
          <button type="button" className="btn ghost sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>모델 변경</button></>
          : <span className="muted">없음</span>}</td>
          <td>위험 순위(참고용)</td></tr>
      </tbody></table></div>
      {open && <ModelDialog onClose={() => setOpen(false)}><ModelPicker models={models} view={view} /></ModelDialog>}
    </div>
  );
}
// 따로 뜨는 창(브라우저 dialog — Esc·바깥 클릭으로 닫힘)
function ModelDialog({ onClose, children }) {
  const ref = useRef(null);
  useEffect(() => { const d = ref.current; d.showModal(); return () => d.open && d.close(); }, []);
  return (
    <dialog ref={ref} className="mdlg" aria-labelledby="mdlg-t" onClose={onClose} onClick={e => { if (e.target === ref.current) onClose(); }}>
      <div className="drawer-h"><b id="mdlg-t">고장 위험 AI 모델 변경</b><button className="xbtn" type="button" aria-label="닫기" onClick={onClose}>×</button></div>
      <div className="mdlg-b">{children}</div>
    </dialog>
  );
}
// 고장 위험 AI 모델 변경(2026-12-20 사용자: 보유 모델과 담당자가 판단할 수 있는 점수). 점수는 학습 때 안 본 같은 기간으로 채점한 것끼리만
// 비교되므로 가장 최근 평가 기간 점수가 있는 모델만 보인다. 열마다 가장 좋은 값은 굵게
function ModelPicker({ models, view }) {
  const [busy, setBusy] = useState(false);
  const scored = models.filter(m => m.usable && m.last_eval);
  const latest = scored.reduce((x, m) => (m.last_eval.holdout[1] > x ? m.last_eval.holdout[1] : x), "");
  const rows = scored.filter(m => m.last_eval.holdout[1] === latest || m.status === "active")
    .sort((x, y) => y.last_eval.auc - x.last_eval.auc).slice(0, 8);
  if (!rows.length) return <p className="small muted">점수 있는 모델 없음</p>;
  const hits = ev => Math.round(ev.top_k_precision * (ev.top_k || 100));
  const best = f => Math.max(...rows.map(m => f(m.last_eval)));
  const top = { hits: best(hits), lift: best(ev => ev.lift), auc: best(ev => ev.auc) };
  const B = (v, on) => on ? <b>{v}</b> : v;
  const ev0 = rows[0].last_eval;
  const pick = async m => {
    const who = prompt(`${m.algo_name}(으)로 변경 — 이름`, rememberWho("") || "");
    if (!who || !who.trim()) return;
    setBusy(true);
    try {
      await apiPost(`/api/risk-models/${m.version}/select`, { chosen_by: rememberWho(who.trim()) });
      toast(`${m.algo_name} 사용`);
      reopen(view);
    } catch (e) { toast(e.message); setBusy(false); }
  };
  return <>
    <p className="small muted" style={{ margin: "4px 0" }}>시험 기간 {ymd(ev0.holdout[0]).slice(0, 7)} ~ {ymd(ev0.holdout[1]).slice(0, 7)} · 학습 때 안 본 기록으로 채점 · 평균 고장률 {pct(ev0.base_rate)}</p>
    <div className="scroll"><table className="ptable"><thead><tr><th>모델</th><th className="hide-sm">학습일</th>
      <th title="AI가 6개월 내 고장 위험이 가장 높다고 꼽은 100개 중 실제로 고장 난 수">위험 상위 100개 중 실제 고장</th>
      <th title="아무 부품이나 100개 고를 때보다 몇 배 더 잘 찾는지">무작위보다</th>
      <th title="0.5 = 찍기 · 1 = 완벽">맞힘 점수</th><th></th></tr></thead>
      <tbody>{rows.map(m => { const ev = m.last_eval; return <tr key={m.version}>
        <td><b>{m.algo_name}</b></td>
        <td className="num small hide-sm">{ymd(m.trained_at)}</td>
        <td className="num">{B(hits(ev) + "개", hits(ev) === top.hits)}</td>
        <td className="num">{B(ev.lift.toFixed(1) + "배", ev.lift === top.lift)}</td>
        <td className="num">{B(evText(ev), ev.auc === top.auc)}</td>
        <td>{m.status === "active" ? <span className="small muted">사용 중</span>
          : <button type="button" className="btn ghost sm" disabled={busy} onClick={() => pick(m)}>사용</button>}</td></tr>; })}
      </tbody></table></div>
  </>;
}
const partName = code => code === "*" ? "모든 부품 기본" : ((catalog.part[code] || {}).name || code);
const reopen = view => go({ ...view, keep: true });

// 꺾은선(가상 현장 결과). 축 하나, 2px 선, 열마다 마우스를 올리면 그 기준일의 모든 계열 값(data-tip)
function LineChart({ xs, series, fmt, yMin = 0, yMax, aria }) {
  const W = 640, H = 200, L = 44, R = 96, T = 10, B = 26;
  const vals = series.flatMap(s => s.v).filter(v => v != null);
  const hi = yMax ?? Math.max(...vals) * 1.08, lo = yMin;
  const x = i => L + (xs.length > 1 ? i * (W - L - R) / (xs.length - 1) : 0);
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const ticks = [0, 1, 2, 3, 4].map(k => lo + (hi - lo) * k / 4);
  // 선 끝 이름표: 겹치면 아래로 밀지 않고 범례·툴팁에 맡긴다
  const ends = series.map(s => { const i = s.v.map((v, k) => v == null ? -1 : k).filter(k => k >= 0).pop(); return i == null ? null : { s, yy: y(s.v[i]), xx: x(i) }; }).filter(Boolean).sort((a, b) => a.yy - b.yy);
  const colW = (W - L - R) / Math.max(1, xs.length - 1);
  return (
    <div className="lc">
      <div className="key">{series.map(s => <span key={s.n}><i style={{ borderColor: `var(${s.c})`, ...(s.dash ? { borderTopStyle: "dashed" } : {}) }}></i>{s.n}</span>)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
        {ticks.map((t, k) => <g key={k}><line className="grid" x1={L} x2={W - R} y1={y(t)} y2={y(t)} /><text className="ax" x={L - 6} y={y(t) + 4} textAnchor="end">{fmt(t)}</text></g>)}
        {xs.map((c, i) => c.endsWith("12-31") ? <text key={c} className="ax" x={x(i)} y={H - 6} textAnchor="middle">{c.slice(0, 4)}말</text> : null)}
        {series.map(s => {
          const pts = s.v.map((v, i) => v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
          const segs = pts.reduce((a, pt) => { if (pt) a.at(-1).push(pt); else if (a.at(-1).length) a.push([]); return a; }, [[]]).filter(g => g.length);
          return segs.map((g, k) => <polyline key={s.n + k} className="ln" points={g.join(" ")} style={{ stroke: `var(${s.c})`, ...(s.dash ? { strokeDasharray: "5 4" } : {}) }} />);
        })}
        {ends.filter((e, k) => k === 0 || e.yy - ends[k - 1].yy > 12).map(e => <text key={e.s.n} className="lab" x={e.xx + 6} y={e.yy + 4}>{e.s.short || e.s.n}</text>)}
        {xs.map((c, i) => <rect key={"h" + c} className="hit" x={x(i) - colW / 2} y={T} width={colW} height={H - T - B} tabIndex={0} {...tip(dotDate(c) + " 기준", series.map(s => [s.n, s.v[i] == null ? "-" : fmt(s.v[i])]))} />)}
      </svg>
    </div>
  );
}

function VfPanel({ vf }) {
  const names = [...new Set(vf.rows.map(r => r.scenario))];
  const [sc, setSc] = useState(names[0]);
  if (!vf.rows.length) return <div className="panel"><h3>가상 현장 시험</h3><p className="small muted">결과 없음 · 데스크탑에서 <code>python scripts/virtual_field.py</code> 실행 → <code>data/processed/virtual_field.csv</code> 복사(데스크탑_작업_안내.md 3장)</p></div>;
  const xs = [...new Set(vf.rows.map(r => r.cutoff))].sort();
  const at = (n, c, k) => { const r = vf.rows.find(r => r.scenario === n && r.cutoff === c); return r ? r[k] : null; };
  const cols = ["--s1", "--s2", "--s3", "--s4"];
  const pctf = v => (v * 100).toFixed(0) + "%";
  const cur = names.includes(sc) ? sc : names[0];
  const last = xs.filter(c => at(cur, c, "ml_auc") != null).pop();
  const share = c => (at(cur, c, "ml_auc") - 0.5) / (at(cur, c, "oracle_auc") - 0.5);
  return (
    <div className="panel">
      <div className="headrow"><h3>가상 현장 시험 — 기록이 쌓일수록 정확도 변화</h3></div>
      <p className="small muted">정답을 숨긴 시뮬레이터로 시험 · 분기마다 재학습 → 정답과 비교 · 가정이 맞을 때의 결과</p>
      <h4 style={{ margin: "10px 0 0" }}>교체주기 오차 <span className="small muted">숨은 정답 대비, 역 x 부품 평균 · 낮을수록 좋음</span></h4>
      <LineChart xs={xs} fmt={pctf} aria="기록 기간에 따른 교체주기 오차(숨은 정답 대비), 시나리오별"
        series={names.map((n, i) => ({ n: `${n} (공식 오차 ${pctf(at(n, xs[0], "calib_formula_err"))})`, short: n.split(" ")[0] === "공식이" ? n.replace("공식이 ", "") : n.split("(")[0].trim(), c: cols[i], v: xs.map(c => at(n, c, "calib_err")) }))} />
      <div className="headrow" style={{ marginTop: 12 }}><h4 style={{ margin: 0 }}>고장 위험 AI 맞힘 점수(AUC) <span className="small muted">그 뒤 실제 6개월 내 고장으로 채점 · 높을수록 좋음</span></h4>
        <select aria-label="시나리오 고르기" value={cur} onChange={e => setSc(e.target.value)}>{names.map(n => <option key={n}>{n}</option>)}</select></div>
      <LineChart xs={xs} fmt={v => v.toFixed(2)} yMin={0.5} yMax={0.85} aria="기록 기간에 따른 고장 위험 AI 맞힘 점수" series={[
        { n: "고장 위험 AI", short: "AI", c: "--s1", v: xs.map(c => at(cur, c, "ml_auc")) },
        { n: "정답 아는 모델(최대치)", short: "최대치", c: "--sref", dash: true, v: xs.map(c => at(cur, c, "oracle_auc")) },
        { n: "단순 비교: 오래 쓴 순", short: "오래 쓴 순", c: "--s2", v: xs.map(c => at(cur, c, "base_auc")) },
      ]} />
      {last && <p className="small">{dotDate(last)} 기준 AI 성능: 최대치 대비 <b>{Math.round(share(last) * 100)}%</b> <span className="muted">(찍기 수준 0.5부터 계산)</span></p>}
      <details className="more"><summary>표로 보기</summary><div className="scroll"><table><tbody>
        <tr><th>시나리오</th><th>기준일</th><th>반영 고장</th><th>공식 오차</th><th>보정 오차</th><th>80% 범위 적중</th><th>AI 점수</th><th>최대치 점수</th><th>상위 100개 적중(AI)</th></tr>
        {vf.rows.map((r, i) => <tr key={i}><td className="small">{r.scenario}</td><td className="num">{dotDate(r.cutoff)}</td><td className="num">{r.fails_known.toLocaleString()}</td><td className="num">{pctf(r.calib_formula_err)}</td><td className="num">{pctf(r.calib_err)}</td><td className="num">{pctf(r.calib_cover80)}</td>
          <td className="num">{r.ml_auc?.toFixed(3) ?? "-"}</td><td className="num">{r.oracle_auc?.toFixed(3) ?? "-"}</td><td className="num">{r.ml_top100 == null ? "-" : pct(r.ml_top100)}</td></tr>)}
      </tbody></table></div></details>
    </div>
  );
}

// 문·부품별 6개월 안 고장 확률 순위. 역은 서버에서, 부품은 받은 줄에서 거른다
const RISK_ROWS = 50, RISK_FIRST = 15;  // 처음엔 15줄, "더 보기"로 50줄까지
function RiskTable({ r, stations, view }) {
  const [more, setMore] = useState(false);
  if (!r.model) return null;
  const pname = view.apart && catalog.part[view.apart] ? catalog.part[view.apart].name : null;  // API 줄엔 부품 이름만 있다
  const rows = r.parts.filter(x => !pname || x.part_name === pname).slice(0, RISK_ROWS);
  const max = 0.2;  // 막대는 20%를 끝으로 고정한다 — 거른 줄 안에서 맞추면 6%도 꽉 차 보였다
  return (
    <div className="panel">
      <div className="headrow"><h2>고장 위험 순위 <span className="small muted">6개월 내 고장 확률</span></h2></div>
      <div className="filters">
        <select aria-label="역으로 거르기" value={view.ast || ""} onChange={e => go({ ...view, ast: Number(e.target.value) || undefined, keep: true })}><option value="">모든 역</option>
          {stations.filter(s => s.in_service).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <select aria-label="부품으로 거르기" value={view.apart || ""} onChange={e => go({ ...view, apart: e.target.value || undefined, keep: true })}><option value="">모든 부품</option>
          {catalog.partTypes.map(p => <option key={p.code} value={p.code}>{p.name}</option>)}</select>
        <span className="small muted">부품 평균 {pct(r.mean_prob)} · 상위 {RISK_ROWS}개 · 줄 클릭 → 부품 상세</span>
      </div>
      {rows.length ? <>
        <div className="scroll"><table className="wtable risktable"><thead><tr><th className="opt">순위</th><th>역</th><th>위치</th><th>부품</th><th>고장 확률</th></tr></thead>
          <tbody>{rows.map((x, i) => <tr key={x.part_id} hidden={!more && i >= RISK_FIRST} title={riskFactors(x.factors)} {...goRow({ name: "part", partId: x.part_id })}>
            <td className="num muted opt">{x.rank.toLocaleString()}</td><td><b>{x.station_name}</b></td><td>{x.location}</td><td>{x.part_name}</td>
            <td className="riskcell"><span className="riskbar" style={{ width: Math.min(100, Math.round(x.prob / max * 100)) + "%" }}></span><b className="num">{pct(x.prob)}</b></td></tr>)}</tbody></table></div>
        {!more && rows.length > RISK_FIRST && <button type="button" className="linkbtn" style={{ padding: 0 }} onClick={() => setMore(true)}>더 보기 ({rows.length - RISK_FIRST}개) ›</button>}
      </> : <p className="small muted">조건에 맞는 부품 없음</p>}
    </div>
  );
}

// ---------- 상태 기준·수동 수명 (2026-11-28, 코레일 요구 "학습값이 아니다 싶으면 기준을 고칠 수 있게") ----------
const per = v => v == null ? "" : Math.round(v * 100);
const Who = ({ st }) => st ? <span className="small muted" title={st.reason || ""}>{st.updated_by || "담당자"} · {dotDate(String(st.updated_at).slice(0, 10))}{st.reason ? " · " + st.reason : ""}</span> : <span className="small muted">자동</span>;
const Shown = ({ set, auto, unit }) => set ? <><b>{set}{unit}</b> <span className="small muted">담당자</span></> : <span className="muted">{auto}{unit}</span>;
const NUM_STYLE = { width: 72, font: "inherit", padding: "6px 8px", border: "1px solid var(--line)", borderRadius: 3, background: "var(--surface)", color: "var(--ink)" };

// 평소엔 값만 보이고 "바꾸기"를 눌러야 입력칸이 열린다(2026-11-30 — 줄마다 입력칸 4개·버튼 2개가 다 보여 복잡했다)
function RuleRow({ code, st, view, first, now, life, autoLife, autoHigh, autoMid, label, style }) {
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [v, setV] = useState({});
  const tr = useRef(null);
  useEffect(() => { if (edit) tr.current.querySelector(".e input[data-first]")?.focus(); }, [edit]);
  const val = k => v[k] !== undefined ? v[k] : k === "manual_years" ? (st && st.manual_years) ?? "" : per(st && st[k === "high_pct" ? "high_prob" : "mid_prob"]);
  const num = (k, ph, step, min, max, aria) => <input type="number" value={val(k)} placeholder={ph} step={step} min={min} max={max} aria-label={aria} style={NUM_STYLE}
    data-first={k === first || undefined} onChange={e => setV(x => ({ ...x, [k]: e.target.value }))} />;
  const send = async save => {
    const name = partName(code);
    const n = k => { const s = val(k); return s === "" || s == null ? null : Number(s); };
    const body = { part_type_code: code, high_pct: null, mid_pct: null, manual_years: null, reason: null };
    if (save) {
      Object.assign(body, { high_pct: n("high_pct"), mid_pct: n("mid_pct"), manual_years: code === "*" ? null : n("manual_years") });
      if (body.high_pct == null && body.mid_pct == null && body.manual_years == null) { toast("바꿀 값 입력 필요 · 전부 비우기는 '자동으로'"); return; }
      const reason = prompt(`${name} 기준 변경 — 이유(선택)`, "");
      if (reason === null) return;
      body.reason = reason;
    } else if (!confirm(`${name} 담당자 설정 삭제 → 자동 값(기본·배운 값)으로 되돌릴까요?`)) return;
    setBusy(true);
    try {
      await apiPost("/api/status-settings", body);
      if (code === "*") await reloadStatusDefault();
      toast(save ? `${name} 기준 변경 완료 · 상태 다시 계산` : `${name} 자동 값으로 복귀`);
      reopen(view);
    } catch (e) { toast(e.message); setBusy(false); }
  };
  const unit = u => <span className="small muted">{u}</span>;
  return (
    <tr ref={tr} className={edit ? "editing" : undefined} style={style}>
      <td>{label}{st && <div><Who st={st} /></div>}</td>
      <td>{now}</td>
      {code === "*" ? <td className="muted small">부품마다 배움</td>
        : <td><span className="v num">{life}</span><span className="e">{num("manual_years", "배운 값", 0.5, 0.5, 10, "수동 수명(년)")} {unit("년")}</span></td>}
      <td><span className="v num"><Shown set={per(st && st.high_prob) || null} auto={autoHigh} unit="%" /></span><span className="e">{num("high_pct", autoHigh, 1, 1, 99, "높음 기준(%)")} {unit("%")}</span></td>
      <td><span className="v num"><Shown set={per(st && st.mid_prob) || null} auto={autoMid} unit="%" /></span><span className="e">{num("mid_pct", autoMid, 1, 1, 99, "보통 기준(%)")} {unit("%")}</span></td>
      <td style={{ whiteSpace: "nowrap" }}>
        <span className="v"><button type="button" className="btn ghost sm" onClick={() => { setV({}); setEdit(true); }}>바꾸기</button></span>
        <span className="e"><button type="button" className="btn" disabled={busy} onClick={() => send(true)}>저장</button> <button type="button" className="linkbtn small" onClick={() => setEdit(false)}>취소</button>
          {st && <> <button type="button" className="linkbtn small" disabled={busy} onClick={() => send(false)}>자동으로</button></>}</span>
      </td>
    </tr>
  );
}
function StatusRules({ ss, view }) {
  const D = ss.default, dst = D.setting;
  return (
    <div className="panel" id="srules">
      <div className="headrow"><h3>상태 기준 <span className="small muted">높음·보통을 나누는 기준과 수명</span></h3></div>
      <p className="small muted">6개월 내 고장 가능성 <b>{pct(D.high_prob)} 이상 = 높음</b> · {pct(D.mid_prob)} 이상 = 보통</p>
      <details className="more"><summary className="small">변경 기준</summary><ul className="small muted" style={{ margin: "4px 0 0", paddingLeft: 20 }}>
        <li>높음이 너무 많거나 적을 때 → 부품별 기준 변경</li>
        <li><b>수명</b>: 현장과 다르면 직접 입력 → 전 역 적용</li>
        <li>흐린 글씨 = 자동 · 굵은 글씨 = 담당자 지정 · 변경자·날짜·이유 기록</li></ul></details>
      <div className="scroll"><table className="ptable antable ssrules"><thead><tr><th>부품</th><th>지금 상태</th><th>수명<br /><span className="small muted" style={{ fontWeight: 400 }}>배운 값 · 역마다 다름</span></th><th>높음 기준</th><th>보통 기준</th><th></th></tr></thead>
        <tbody>
          <RuleRow code="*" st={dst} view={view} first="high_pct" style={{ background: "var(--amber-soft)" }} now={null}
            label={<><b>모든 부품 기본</b><div className="small muted">부품마다 따로 정하지 않으면 이 값</div></>} autoHigh={per(ss.builtin.high_prob)} autoMid={per(ss.builtin.mid_prob)} />
          {ss.parts.map(x => {
            const st = x.setting, c = x.counts;
            const learned = x.learned_max - x.learned_min > 0.05 ? `${x.learned_min.toFixed(1)}~${x.learned_max.toFixed(1)}년` : `${x.learned_min.toFixed(1)}년`;
            const now = x.failures < ss.min_known_failures ? <><Pill s="확인_필요" /> <span className="small muted">고장 {x.failures}건</span></>
              : <>{c.빨강 ? <><Pill s="빨강" /> {c.빨강} </> : null}{c.노랑 ? <><Pill s="노랑" /> {c.노랑}</> : null}{!c.빨강 && !c.노랑 && <span className="small muted">모두 낮음</span>}</>;
            const life = st && st.manual_years ? <><b>{st.manual_years}년</b> <span className="small muted">담당자 · 배운 값 {learned}</span></> : learned;
            return <RuleRow key={x.code} code={x.code} st={st} view={view} first="manual_years" now={now} life={life}
              label={<><b>{x.name}</b> <span className="small muted">{x.group}</span></>} autoHigh={per(x.high_prob)} autoMid={per(x.mid_prob)} />;
          })}
        </tbody></table></div>
    </div>
  );
}

// ---------- 교체주기 모델의 날씨 민감도 + 담당자 수동 0 (2026-11-27, psd/calibrate.py, 설계 3장) ----------
const WS_LABEL = { humid: "습기", heat: "더위", cold: "추위", wind: "바람" };
function WsButton({ code, bundle, off, view }) {
  const [busy, setBusy] = useState(false);
  const click = async () => {
    const name = partName(code);
    let reason = null;
    if (!off) {
      reason = prompt(`${name} ${WS_LABEL[bundle]} 학습 끄기(영향 0 고정) — 이유(선택)`, "");
      if (reason === null) return;
    }
    setBusy(true);
    try {
      await apiPost("/api/weather-sensitivity", { part_type_code: code, bundle, enabled: off, reason });
      toast(off ? `${name} ${WS_LABEL[bundle]} 학습 다시 켬` : `${name} ${WS_LABEL[bundle]} 학습 끔`);
      reopen(view);
    } catch (e) { toast(e.message); setBusy(false); }
  };
  return <button type="button" className="linkbtn small" style={{ padding: 0 }} disabled={busy} onClick={click}>{off ? "다시 켜기" : "끄기"}</button>;
}
function WeatherSens({ ws, view }) {
  const cell = (x, b) => {
    const off = x.off.includes(b);
    const btn = <WsButton code={x.code} bundle={b} off={off} view={view} />;
    const s = x.settings[b];
    if (off) return <td key={b}>{s && !s.enabled ? <span className="small muted" title={(s.reason || "") + (s.updated_by ? " · " + s.updated_by : "")}>담당자가 끔</span> : <span className="small muted">꺼짐</span>}<br />{btn}</td>;
    if (!x.estimated) return <td key={b} className="muted small">-</td>;  // 아직 재지 않음 — 끌 것도 없다(2026-11-30)
    const w = x.w[b] || 0, pr = x.p[b] || 0, r = x.rr && x.rr[b];
    // 민감도 w: 그 날씨가 평소의 2배인 날 나이를 (1 + w)배 먹는다. 0.3 이상 큼, 0.1 이상 조금 — 예측에 실제로 쓰는 값 기준
    // (2026-12-20: 확률 80% 미만을 "없음"으로 보이면 오른쪽 역별 수명 차이와 어긋났다. 덜 확실하면 "불확실" 글자)
    const level = w >= 0.3 ? ["큼", "s-red"] : w >= 0.1 ? ["조금", "s-amber"] : ["없음", "s-check"];
    const dim = level[0] !== "없음" && pr < 0.8;
    const t = `민감도 ${w.toFixed(2)}(영향 있을 확률 ${Math.round(pr * 100)}%)` + (r ? ` · 같은 역·같은 달 안에서 평년보다 ${WS_LABEL[b]} 높은 날 고장 ${xr(r.rr)}(고장 ${r.obs}건)` : "");
    // '없음'은 이미 영향이 거의 0이라 끄기 버튼을 두지 않는다 — 현장 판단으로 끌 것은 '조금·큼'뿐
    return <td key={b} title={t}><span className={"pill " + level[1]}>{level[0]}</span>{dim && <span className="small muted"> 불확실</span>}{level[0] !== "없음" && <><br />{btn}</>}</td>;
  };
  // 2026-12-20 사용자: 날씨로 예측하는 게 기본 → 접지 않고 위로. 설명은 한 줄
  const life = v => { const p = Math.round((1 / v - 1) * 100); return (p > 0 ? "+" : p < 0 ? "−" : "") + Math.abs(p) + "%"; };
  return (
    <div className="panel" id="wsens"><div className="headrow"><h3>날씨가 수명에 주는 영향</h3><span className="small muted">고장 기록으로 학습 · 현장과 다르면 끄기</span></div>
      <p className="small muted" style={{ margin: 0 }}>큼·조금 = 그 날씨가 센 날 더 빨리 닳음 · 불확실 = 영향 있을 확률 80% 미만</p>
      <div className="scroll"><table className="ptable antable"><thead><tr><th>부품</th>{ws.bundles.map(b => <th key={b}>{WS_LABEL[b]}</th>)}<th title="역 날씨 때문에 수명이 평균 날씨 역보다 몇 % 바뀌나(가장 짧은 역 ~ 가장 긴 역)">역별 수명 차이</th></tr></thead>
        <tbody>{ws.parts.map(x => <tr key={x.code}><td><b>{x.name}</b> <span className="small muted">{x.group}</span><div className="small muted">{x.estimated ? `고장 ${x.failures}건` : x.reason}</div></td>
          {ws.bundles.map(b => cell(x, b))}
          <td className="num small">{x.speed_max - x.speed_min > 0.005 ? `${life(x.speed_max)} ~ ${life(x.speed_min)}` : <span className="muted">-</span>}</td></tr>)}</tbody></table></div>
    </div>
  );
}

export default function ModelView({ view, nonce }) {
  const load = useLoad(() => Promise.all([api("/api/risk-models"), api("/api/virtual-field"),
    api("/api/risk?limit=200" + (view.ast ? "&station_id=" + view.ast : "")).catch(() => ({ model: null, parts: [] })), api("/api/stations"),
    api("/api/weather-sensitivity").catch(() => null), api("/api/status-settings").catch(() => null)]), [nonce]);
  return <Loaded load={load}>{([d, vf, risk, st, ws, ss]) => {
    const a = d.active, rt = d.retrain;
    const sc = (x, k) => x ? (k === "auc" ? x.auc.toFixed(3) : pct(x.top_k_precision)) : "-";
    // 데스크탑 사전 학습 모델은 앱 기록을 안 봐서 data_end에 2000-01-01을 넣어 둔다 — 날짜 대신 그 뜻을 보인다.
    // 또 가져올 때는 그때 쓰던 모델과 겨루지 않는다(그 모델은 검증 기간을 학습에 썼을 수 있어 점수가 부풀려진다).
    const isPre = m => m.trigger === "pretrained";
    const seen = m => isPre(m) ? `앱 기록 안 봄(가상 노선${m.metrics.pretrained ? " " + m.metrics.pretrained.lines + "벌" : ""}로 학습)` : `기록 ~${dotDate(m.data_end)}`;
    return (
      <section className="view">
        <div><h2 style={{ margin: 0 }}>기준</h2><p className="small muted" style={{ margin: "4px 0 0" }}>현장 판단과 다를 때만 변경 · 변경 이력 기록</p></div>
        <ModelsInUse a={a} models={d.models} view={view} />
        {ws && <WeatherSens ws={ws} view={view} />}
        {ss && <StatusRules ss={ss} view={view} />}
        <details className="more" open={!!(view.ast || view.apart || rt.running) || undefined}><summary><b>고장 위험 AI</b> <span className="small muted">개발자용 · 위험 순위 · 성능 · 학습 이력</span></summary>
          {rt.running && <p className="small"><b>학습 중…</b> {dotDate(String(rt.started_at).slice(0, 10))} 시작 · 1분 안팎 · 끝나면 화면 다시 열기</p>}
          {rt.error && <p className="err">지난 학습 실패: {rt.error} → 지금 모델 계속 사용</p>}
          <RiskTable key={nonce} r={risk} stations={st.stations} view={view} />
          {a ? <div className="panel">
            <div className="headrow"><h2>{a.algo_name} v{a.version}</h2><span className="pill s-green">사용 중</span></div>
            <p className="small muted">{dotDate(String(a.trained_at).slice(0, 10))} 학습 · {TRIGGER[a.trigger] || a.trigger} · {seen(a)} · 학습 데이터 {a.train_rows.toLocaleString()}행(부품 × 월)</p>
            <p className="small">{a.reason}</p>
            <div className="scroll"><table><tbody><tr><th>검증 기간 {dotDate(a.metrics.holdout[0])} ~ {dotDate(a.metrics.holdout[1])}</th><th>맞힘 점수(AUC)</th><th>위험 상위 100개 중 실제 고장</th></tr>
              <tr><td><b>이 모델</b></td><td className="num">{sc(a.metrics.challenger, "auc")}</td><td className="num">{sc(a.metrics.challenger)} (평균 {pct(a.metrics.challenger.base_rate)}의 {a.metrics.challenger.lift.toFixed(1)}배)</td></tr>
              {a.metrics.champion && <tr className={isPre(a) ? "muted" : undefined}><td>이전 모델{isPre(a) ? " *" : ""}</td><td className="num">{sc(a.metrics.champion, "auc")}</td><td className="num">{sc(a.metrics.champion)}</td></tr>}
              <tr><td>단순 비교: 오래 쓴 순</td><td className="num">{sc(a.metrics.baseline, "auc")}</td><td className="num">{sc(a.metrics.baseline)}</td></tr></tbody></table></div>
            <p className="small muted" style={{ margin: 0 }}>맞힘 점수: 0.5 = 찍기 수준 · 1 = 완벽</p>
            {isPre(a) && a.metrics.champion && <p className="small muted">* 이전 모델은 검증 기간도 학습에 써서 점수 부풀려짐(참고용) · 이 모델 점수는 앱 기록 안 본 상태 → 새 현장 성능에 가까움</p>}
            <details className="more"><summary>모델이 중요하게 보는 항목</summary><ul className="small" style={{ margin: 0, paddingLeft: 20 }}>{a.importance.map(([n, v]) => <li key={n}>{n} <span className="muted">(빼면 점수 −{v.toFixed(3)})</span></li>)}</ul></details>
          </div> : <div className="panel"><h2>AI 모델 없음</h2><p className="small muted">아직 학습 전 · 고장 기록이 쌓이면 점검 탭 맨 위 알림에서 학습</p></div>}
          <div className="panel">
            <div className="headrow"><h3>학습 이력</h3></div>
            <ul className="small muted" style={{ margin: 0, paddingLeft: 20 }}>
              <li>월 1회 · 점검 탭 맨 위 알림 · 담당자 동의 시에만</li>
              <li>3종 학습 → 최근 기간으로 채점 → 담당자가 "모델 변경"에서 선택</li>
              <li>기록 변화 없으면 학습 안 함</li></ul>
            {d.models.length ? <div className="scroll"><table><tbody><tr><th>버전</th><th>모델</th><th>학습</th><th>계기</th><th>기록</th><th>마지막 평가 점수</th><th>상태</th><th>이유</th></tr>
              {d.models.map(m => <tr key={m.version} className={m.status === "active" ? undefined : "muted"}><td className="num">v{m.version}</td><td className="small">{m.algo_name}</td><td className="num small">{String(m.trained_at).replace("T", " ").slice(0, 16)}</td><td className="small">{TRIGGER[m.trigger] || m.trigger}</td><td className="num small">{isPre(m) ? "앱 기록 안 봄" : "~" + dotDate(m.data_end)}</td>
                <td className="num">{evText(m.last_eval)}</td>
                <td><span className={"pill " + MODEL_STATUS[m.status][1]}>{MODEL_STATUS[m.status][0]}</span></td><td className="small">{m.reason}</td></tr>)}</tbody></table></div>
              : <p className="small muted">학습 이력 없음</p>}
          </div>
          <VfPanel vf={vf} />
          <div className="panel"><h3>고장 위험 AI란</h3><ul className="small" style={{ margin: 0, paddingLeft: 20 }}>
            <li>부품별 6개월 내 고장 확률 · 담당자가 고른 모델</li>
            <li>매달 1일 기준 그 전 기록으로 부품 특징 생성 → 그 뒤 6개월 고장 여부 학습</li>
            {catalog.dummy && <li>지금 기록 = <b>더미 데이터</b>(시뮬레이션) · 실제 현장 성능은 실제 기록 필요</li>}
            <li>상태·부품수량은 {LIFE_NAME} · AI 값은 여기서만</li></ul></div>
        </details>
      </section>
    );
  }}</Loaded>;
}
