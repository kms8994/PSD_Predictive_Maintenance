// AI 관리: 상태 기준·수동 수명, 날씨 학습 끄기, (개발자용) 위험도 모델 순위·성능·학습 이력·가상 현장
import { useEffect, useRef, useState } from "react";
import { api, apiPost, toast, catalog, dotDate, pct, reloadStatusDefault } from "../shared.js";
import { go } from "../router.js";
import { Pill, Loaded, useLoad, goRow, tip } from "../ui.jsx";
import { xr } from "./AnalysisView.jsx";

const MODEL_STATUS = { active: ["사용 중", "s-green"], rejected: ["보류", "s-amber"], retired: ["이전", "s-check"] };
const TRIGGER = { upload: "기록 업로드", undo: "업로드 되돌리기", manual: "직접 다시 학습", script: "스크립트", pretrained: "데스크탑 사전 학습" };
export function riskFactors(f) {
  return [f.fails_total ? `고장 ${f.fails_total}건(전체 교체 뒤 ${f.fails_since_full}건)` : "고장 기록 없음",
    f.fails_total ? `마지막 고장 ${f.yrs_since_fail.toFixed(1)}년 전` : "",
    `같은 문 최근 3년 고장 ${f.door_fail_36m}건`, `마지막 전체 교체 뒤 ${f.age_full.toFixed(1)}년`].filter(Boolean).join(" · ");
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
  if (!vf.rows.length) return <div className="panel"><h3>가상 현장</h3><p className="small muted">결과가 없습니다. 데스크탑에서 <code>python scripts/virtual_field.py</code>로 만들어 <code>data/processed/virtual_field.csv</code>를 옮겨 오면 여기에 그래프가 나옵니다(데스크탑_작업_안내.md 3장).</p></div>;
  const xs = [...new Set(vf.rows.map(r => r.cutoff))].sort();
  const at = (n, c, k) => { const r = vf.rows.find(r => r.scenario === n && r.cutoff === c); return r ? r[k] : null; };
  const cols = ["--s1", "--s2", "--s3", "--s4"];
  const pctf = v => (v * 100).toFixed(0) + "%";
  const cur = names.includes(sc) ? sc : names[0];
  const last = xs.filter(c => at(cur, c, "ml_auc") != null).pop();
  const share = c => (at(cur, c, "ml_auc") - 0.5) / (at(cur, c, "oracle_auc") - 0.5);
  return (
    <div className="panel">
      <div className="headrow"><h3>가상 현장: 기록이 쌓이면 얼마나 좋아지나</h3></div>
      <p className="small muted">실데이터가 없어 숨은 정답이 있는 시뮬레이터를 가상 현장으로 썼습니다. 분기마다 그날까지 올라온 기록만으로 다시 보정·학습하고, 정답(주기)과 <b>그 뒤 실제로 일어난 고장</b>(위험도)으로 채점합니다. 시나리오마다 정답 설정이 다르고 모델은 그걸 모릅니다. "시뮬레이터 가정이 맞다면"의 결과입니다.</p>
      <h4 style={{ margin: "10px 0 0" }}>교체주기 오차 <span className="small muted">숨은 정답 대비, 역 x 부품 평균 · 낮을수록 좋음</span></h4>
      <LineChart xs={xs} fmt={pctf} aria="기록 기간에 따른 교체주기 오차(숨은 정답 대비), 시나리오별"
        series={names.map((n, i) => ({ n: `${n} (공식 오차 ${pctf(at(n, xs[0], "calib_formula_err"))})`, short: n.split(" ")[0] === "공식이" ? n.replace("공식이 ", "") : n.split("(")[0].trim(), c: cols[i], v: xs.map(c => at(n, c, "calib_err")) }))} />
      <div className="headrow" style={{ marginTop: 12 }}><h4 style={{ margin: 0 }}>AI 위험도 모델 AUC <span className="small muted">그 뒤 석 달의 실제 6개월 안 고장으로 채점 · 높을수록 좋음</span></h4>
        <select aria-label="시나리오 고르기" value={cur} onChange={e => setSc(e.target.value)}>{names.map(n => <option key={n}>{n}</option>)}</select></div>
      <LineChart xs={xs} fmt={v => v.toFixed(2)} yMin={0.5} yMax={0.85} aria="기록 기간에 따른 위험도 모델 AUC" series={[
        { n: "AI 위험도 모델", short: "AI 모델", c: "--s1", v: xs.map(c => at(cur, c, "ml_auc")) },
        { n: "정답을 아는 모델(천장)", short: "정답 아는 모델", c: "--sref", dash: true, v: xs.map(c => at(cur, c, "oracle_auc")) },
        { n: "기준: 수명을 많이 쓴 순", short: "기준", c: "--s2", v: xs.map(c => at(cur, c, "base_auc")) },
      ]} />
      {last && <p className="small">{dotDate(last)} 기준 AI 모델은 "정답을 아는 모델"이 기준선(0.5)에서 올라간 몫의 <b>{Math.round(share(last) * 100)}%</b>를 얻었습니다.</p>}
      <details className="more"><summary>표로 보기</summary><div className="scroll"><table><tbody>
        <tr><th>시나리오</th><th>기준일</th><th>반영 고장</th><th>공식 오차</th><th>보정 오차</th><th>80% 범위 적중</th><th>AI AUC</th><th>정답 아는 모델 AUC</th><th>상위 100개 적중(AI)</th></tr>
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
      <div className="headrow"><h2>고장 위험도 순위 <span className="small muted">앞으로 6개월 안 고장 확률</span></h2></div>
      <div className="filters">
        <select aria-label="역으로 거르기" value={view.ast || ""} onChange={e => go({ ...view, ast: Number(e.target.value) || undefined, keep: true })}><option value="">모든 역</option>
          {stations.filter(s => s.in_service).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <select aria-label="부품으로 거르기" value={view.apart || ""} onChange={e => go({ ...view, apart: e.target.value || undefined, keep: true })}><option value="">모든 부품</option>
          {catalog.partTypes.map(p => <option key={p.code} value={p.code}>{p.name}</option>)}</select>
        <span className="small muted">부품 평균 {pct(r.mean_prob)} · 위에서 {RISK_ROWS}개까지 · 줄을 누르면 부품 상세</span>
      </div>
      {rows.length ? <>
        <div className="scroll"><table className="wtable risktable"><thead><tr><th className="opt">순위</th><th>역</th><th>위치</th><th>부품</th><th>고장 확률</th></tr></thead>
          <tbody>{rows.map((x, i) => <tr key={x.part_id} hidden={!more && i >= RISK_FIRST} title={riskFactors(x.factors)} {...goRow({ name: "part", partId: x.part_id })}>
            <td className="num muted opt">{x.rank.toLocaleString()}</td><td><b>{x.station_name}</b></td><td>{x.location}</td><td>{x.part_name}</td>
            <td className="riskcell"><span className="riskbar" style={{ width: Math.min(100, Math.round(x.prob / max * 100)) + "%" }}></span><b className="num">{pct(x.prob)}</b></td></tr>)}</tbody></table></div>
        {!more && rows.length > RISK_FIRST && <button type="button" className="linkbtn" style={{ padding: 0 }} onClick={() => setMore(true)}>더 보기 ({rows.length - RISK_FIRST}개) ›</button>}
      </> : <p className="small muted">고른 조건에 해당하는 부품이 없습니다.</p>}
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
      if (body.high_pct == null && body.mid_pct == null && body.manual_years == null) { toast("바꿀 값을 적어 주세요. 모두 비우려면 '자동으로'를 누르세요."); return; }
      const reason = prompt(`${name} 기준을 바꿉니다. 이유를 적어 주세요(선택).`, "");
      if (reason === null) return;
      body.reason = reason;
    } else if (!confirm(`${name}의 담당자 설정을 지우고 자동(기본·배운 값)으로 되돌릴까요?`)) return;
    setBusy(true);
    try {
      await apiPost("/api/status-settings", body);
      if (code === "*") await reloadStatusDefault();
      toast(save ? `${name} 기준을 바꿨습니다. 상태를 다시 계산합니다.` : `${name}을(를) 자동으로 되돌렸습니다.`);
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
        <span className="v"><button type="button" className="btn ghost" onClick={() => { setV({}); setEdit(true); }}>바꾸기</button></span>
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
      <p className="small muted">6개월 안에 고장 날 가능성이 <b>{pct(D.high_prob)} 이상이면 높음</b>, {pct(D.mid_prob)} 이상이면 보통입니다.</p>
      <details className="more"><summary className="small">언제 바꾸나요?</summary><p className="small muted">높음이 너무 많이(적게) 걸리면 부품마다 기준을 바꿀 수 있습니다.
        <b>수명</b>은 기록으로 배운 값(역마다 다름)인데, 현장 경험과 너무 다르면 직접 정할 수 있습니다 — 그 부품의 모든 역에 그 수명을 씁니다. 흐린 글씨는 자동 값, 굵은 글씨는 담당자가 정한 값입니다. 바꾼 사람·때·이유를 남깁니다.</p></details>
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
const WS_LABEL = { humid: "습기", heat: "열", cold: "추위", wind: "바람" };
function WsButton({ code, bundle, off, view }) {
  const [busy, setBusy] = useState(false);
  const click = async () => {
    const name = partName(code);
    let reason = null;
    if (!off) {
      reason = prompt(`${name}의 ${WS_LABEL[bundle]} 학습을 끕니다(민감도 0으로 고정). 이유를 적어 주세요(선택).`, "");
      if (reason === null) return;
    }
    setBusy(true);
    try {
      await apiPost("/api/weather-sensitivity", { part_type_code: code, bundle, enabled: off, reason });
      toast(off ? `${name} ${WS_LABEL[bundle]} 학습을 다시 켰습니다.` : `${name} ${WS_LABEL[bundle]} 학습을 껐습니다.`);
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
    // 민감도 w: 그 날씨가 평소의 2배인 날 나이를 (1 + w)배 먹는다. 0.3 이상 큼, 0.1 이상 조금(영향 있을 확률 80% 이상일 때)
    const level = pr >= 0.8 && w >= 0.3 ? ["큼", "s-red"] : pr >= 0.8 && w >= 0.1 ? ["조금", "s-amber"] : ["없음", "s-check"];
    const t = `민감도 ${w.toFixed(2)}(영향 있을 확률 ${Math.round(pr * 100)}%)` + (r ? ` · 같은 역·같은 달 안에서 평년보다 ${WS_LABEL[b]} 높은 날 고장 ${xr(r.rr)}(고장 ${r.obs}건)` : "");
    // '없음'은 이미 영향이 거의 0이라 끄기 버튼을 두지 않는다 — 현장 판단으로 끌 것은 '조금·큼'뿐
    return <td key={b} title={t}><span className={"pill " + level[1]}>{level[0]}</span>{level[0] !== "없음" && <><br />{btn}</>}</td>;
  };
  // 2026-12-18: 처음 보는 담당자는 거의 쓰지 않는 칸이라 접어 둔다(제목만 보임)
  return (
    <details className="more panel" id="wsens"><summary><b>날씨가 수명에 주는 영향</b> <span className="small muted">부품마다 기록으로 배움 · 보통은 그대로 두면 됩니다</span></summary>
      <p className="small muted">습한(더운·추운·바람 센) 날에 부품이 더 빨리 닳는지를 기록으로 배웁니다. 기록이 충분히 보여 줄 때만 "조금·큼"이 되고, 아니면 "없음"에 머뭅니다. 고장이 {ws.min_failures}건 안 되는 부품과 날씨 공식이 이미 있는 모터·DCU는 재지 않습니다. "조금·큼"인데 현장에서 보기에 상관없는 날씨면 <b>끄기</b> — 영향을 0으로 고정하고 이력을 남깁니다. 칸에 마우스를 올리면 숫자가 보입니다. 오른쪽 칸은 날씨 때문에 역마다 부품이 닳는 속도가 평균보다 얼마나 빠르거나 느린지입니다.</p>
      <div className="scroll"><table className="ptable antable"><thead><tr><th>부품</th>{ws.bundles.map(b => <th key={b}>{WS_LABEL[b]}</th>)}<th title="날씨 때문에 역마다 부품이 닳는 속도가 평균보다 얼마나 다른지">역마다 닳는 속도<br /><span className="small muted" style={{ fontWeight: 400 }}>평균 대비</span></th></tr></thead>
        <tbody>{ws.parts.map(x => <tr key={x.code}><td><b>{x.name}</b> <span className="small muted">{x.group}</span><div className="small muted">{x.estimated ? `고장 ${x.failures}건` : x.reason}</div></td>
          {ws.bundles.map(b => cell(x, b))}
          <td className="num small">{x.speed_max - x.speed_min > 0.005 ? `${xr(x.speed_min)} ~ ${xr(x.speed_max)}` : <span className="muted">-</span>}</td></tr>)}</tbody></table></div>
    </details>
  );
}

function Retrain({ running, view }) {
  const [busy, setBusy] = useState(false);
  const click = async () => {
    setBusy(true);
    try { await apiPost("/api/risk-models/retrain?force=true", {}); toast("다시 학습을 시작했습니다. 30초쯤 뒤 이 화면을 다시 여세요."); setTimeout(() => reopen(view), 1500); }
    catch (ex) { toast(ex.message); setBusy(false); }
  };
  return <button className="btn ghost" type="button" disabled={running || busy} onClick={click}>{busy ? "학습 시작함" : "지금 다시 학습"}</button>;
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
        <div><h2 style={{ margin: 0 }}>기준</h2><p className="small muted" style={{ margin: "4px 0 0" }}>처음에는 바꿀 필요가 없습니다. 현장 판단과 너무 다를 때만 부품별로 기준이나 수명을 바꾸세요 — 바꾸면 모든 화면에 바로 반영되고, 바꾼 사람·때·이유가 남습니다.</p></div>
        {ss && <StatusRules ss={ss} view={view} />}
        {ws && <WeatherSens ws={ws} view={view} />}
        <details className="more" open={!!(view.ast || view.apart || rt.running) || undefined}><summary><b>AI 모델</b> <span className="small muted">개발자용 — 머신러닝 위험도 순위, 성능, 학습 이력</span></summary>
          {rt.running && <p className="small"><b>학습하는 중…</b> {dotDate(String(rt.started_at).slice(0, 10))} 시작. 30초 안팎 걸립니다. 끝나면 이 화면을 다시 열어 보세요.</p>}
          {rt.error && <p className="err">지난 학습이 실패했습니다: {rt.error} — 지금 모델을 그대로 씁니다.</p>}
          <RiskTable key={nonce} r={risk} stations={st.stations} view={view} />
          {a ? <div className="panel">
            <div className="headrow"><h2>지금 쓰는 모델 v{a.version}</h2><span className="pill s-green">사용 중</span></div>
            <p className="small muted">{dotDate(String(a.trained_at).slice(0, 10))} 학습 · {TRIGGER[a.trigger] || a.trigger} · {seen(a)} · 학습 {a.train_rows.toLocaleString()}행(부품 x 월)</p>
            <p className="small">{a.reason}</p>
            <div className="scroll"><table><tbody><tr><th>검증 기간 {dotDate(a.metrics.holdout[0])} ~ {dotDate(a.metrics.holdout[1])}</th><th>AUC</th><th>위험도 상위 100개 중 실제 6개월 안 고장</th></tr>
              <tr><td><b>이 모델</b></td><td className="num">{sc(a.metrics.challenger, "auc")}</td><td className="num">{sc(a.metrics.challenger)} (평균 {pct(a.metrics.challenger.base_rate)}의 {a.metrics.challenger.lift.toFixed(1)}배)</td></tr>
              {a.metrics.champion && <tr className={isPre(a) ? "muted" : undefined}><td>그때 쓰던 모델{isPre(a) ? " *" : ""}</td><td className="num">{sc(a.metrics.champion, "auc")}</td><td className="num">{sc(a.metrics.champion)}</td></tr>}
              <tr><td>기준: 수명을 많이 쓴 순</td><td className="num">{sc(a.metrics.baseline, "auc")}</td><td className="num">{sc(a.metrics.baseline)}</td></tr></tbody></table></div>
            {isPre(a) && a.metrics.champion && <p className="small muted">* 그때 쓰던 모델은 이 검증 기간을 학습에 써서 점수가 높게 나옵니다(참고용). 이 모델은 앱 기록을 한 번도 안 본 채로 맞힌 점수라, 처음 보는 현장에서의 성능에 더 가깝습니다.</p>}
            <details className="more"><summary>모델이 많이 보는 것</summary><ul className="small" style={{ margin: 0, paddingLeft: 20 }}>{a.importance.map(([n, v]) => <li key={n}>{n} <span className="muted">(빼면 AUC {v.toFixed(3)} 떨어짐)</span></li>)}</ul></details>
          </div> : <div className="panel"><h2>AI 모델 없음</h2><p className="small muted">아직 학습한 모델이 없습니다. 아래 "지금 다시 학습"을 누르거나 <code>python scripts/train_risk_model.py</code>를 실행하세요.</p></div>}
          <div className="panel">
            <div className="headrow"><h3>학습 이력</h3><Retrain running={rt.running} view={view} /></div>
            <p className="small muted">정비기록을 올리거나 되돌리면 자동으로 다시 학습합니다. 새 모델과 지금 모델을 <b>둘 다 학습 때 못 본 최근 기간</b>으로 맞혀 보고, 새 모델이 지지 않을 때만 바꿉니다(AUC 0.005 이내는 같은 것으로 봄). 기록이 그대로면 학습하지 않습니다.</p>
            {d.models.length ? <div className="scroll"><table><tbody><tr><th>버전</th><th>학습</th><th>계기</th><th>기록</th><th>새 모델 AUC</th><th>그때 모델 AUC</th><th>결과</th><th>이유</th></tr>
              {d.models.map(m => <tr key={m.version} className={m.status === "active" ? undefined : "muted"}><td className="num">v{m.version}</td><td className="num small">{String(m.trained_at).replace("T", " ").slice(0, 16)}</td><td className="small">{TRIGGER[m.trigger] || m.trigger}</td><td className="num small">{isPre(m) ? "앱 기록 안 봄" : "~" + dotDate(m.data_end)}</td>
                <td className="num">{sc(m.metrics.challenger, "auc")}</td><td className="num">{sc(m.metrics.champion, "auc")}{isPre(m) && m.metrics.champion && <> <span className="muted" title="그때 모델은 검증 기간을 학습에 써서 점수가 높게 나옴">(참고)</span></>}</td>
                <td><span className={"pill " + MODEL_STATUS[m.status][1]}>{MODEL_STATUS[m.status][0]}</span></td><td className="small">{m.reason}</td></tr>)}</tbody></table></div>
              : <p className="small muted">학습 이력이 없습니다.</p>}
          </div>
          <VfPanel vf={vf} />
          <div className="panel"><h3>이 모델은</h3><ul className="small" style={{ margin: 0, paddingLeft: 20 }}>
            <li>문·부품 하나하나의 "앞으로 6개월 안 고장 확률"을 냅니다(그래디언트 부스팅, scikit-learn). 교체주기(역 x 부품 종류마다 하나)와 함께 봅니다.</li>
            <li>매달 1일마다 그 전 기록만으로 부품 특징을 만들고, 그 뒤 6개월 안 고장 여부를 맞히도록 학습합니다.</li>
            {catalog.dummy && <li>지금 기록은 <b>더미 데이터</b>(숨은 정답이 있는 시뮬레이션)라, 점수는 "시뮬레이터 가정이 맞다면"의 성능입니다. 실제 현장 성능은 실제 기록이 와야 압니다.</li>}
            <li>화면의 상태(높음·보통)는 이 모델이 아니라 수명 모델(내년 준비와 같은 것)로 냅니다. 이 모델 값은 담당자 화면에는 내지 않고 여기서만 봅니다(같은 질문에 숫자가 둘이면 헷갈려서).</li></ul></div>
        </details>
      </section>
    );
  }}</Loaded>;
}
