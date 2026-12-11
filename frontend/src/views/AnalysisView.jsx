// 날씨·고장: 요약 카드 → 역 위치 × 날씨 × 고장 → 역별 고장 막대 → 언제(달별·요일별) → 어떤 날씨에 어떤 부품이(역 기록 섞기) → 바닷가 비교 → 더 보기(날씨 점수·역 × 달)
// 2026-12-11 seungwoo/preview 고장 경향에서 요약 카드·역별 막대·달별/요일별을 가져와 밖으로 꺼냄
import { useEffect, useState } from "react";
import { api, apiPost, toast, dotDate } from "../shared.js";
import { go, replaceView, AN_KEYS } from "../router.js";
import { Loaded, useLoad, goRow, keyClick, tip } from "../ui.jsx";

const anQs = (view, skip = []) => {
  const q = new URLSearchParams();
  AN_KEYS.forEach(k => { if (view[k] && !skip.includes(k)) q.set(k, view[k]); });
  const s = q.toString();
  return s ? "?" + s : "";
};
// 2026-11-28 화면 정리: "1.24배" 대신 "평소보다 +24%". 평소 = 같은 부품·같은 나이라면 생길 만큼
export const xr = r => {
  if (r == null || !isFinite(r)) return "-";
  const d = Math.round((r - 1) * 100);
  return d === 0 ? "±0%" : (d > 0 ? "+" : "−") + Math.abs(d) + "%";
};
const rng = x => x && x.lo != null && x.hi != null ? `${xr(x.lo)} ~ ${xr(x.hi)}` : "-";
const VERDICT = { 잦음: ["많음", "s-red"], 드묾: ["적음", "s-green"], "차이 모름": ["보통", "s-check"] };
export function VChip({ v }) {
  const [t, cls] = VERDICT[v] || [v || "모름", ""];
  return <span className={"pill " + cls}>{t}</span>;
}
// 범위·건수는 숫자에 마우스를 올리면(자세히 보고 싶은 사람만)
const tipOf = (r, extra = "") => r ? `범위 ${rng(r)}${r.obs != null ? ` · 실제 ${r.obs}건` : ""}${r.exp != null ? ` · 보통 ${r.exp}건` : ""}${extra}` : "";
// 고장 비율 막대(1 = 기대만큼). 막대 + 80% 범위 선
function RatioBar({ r, lo, hi, max = 2 }) {
  const W = 160, x = v => Math.max(0, Math.min(W, (v / max) * W));
  const col = r == null ? "var(--muted)" : r >= 1 ? "var(--red)" : "var(--green)";
  return <svg className="rbar" viewBox={`0 0 ${W} 14`} width={W} height="14" aria-hidden="true"><rect x="0" y="4" width={x(r || 0)} height="6" rx="2" fill={col} opacity="0.55" />
    {lo != null && hi != null && <line x1={x(lo)} x2={x(hi)} y1="7" y2="7" stroke="var(--ink)" strokeWidth="1.5" />}<line x1={x(1)} x2={x(1)} y1="0" y2="14" stroke="var(--muted)" strokeDasharray="2 2" /></svg>;
}
function HeatCell({ r }) {
  if (r == null) return <td className="num muted">-</td>;
  const a = Math.min(1, Math.abs(r - 1) / 0.6) * 0.75;
  const bg = r >= 1 ? `rgba(220,38,38,${a.toFixed(2)})` : `rgba(37,99,235,${a.toFixed(2)})`;
  return <td className="num hcell" style={{ background: bg }} title={xr(r)}>{xr(r).replace("%", "")}</td>;
}
function BarsSvg({ items, label }) {  // items: [{label, ratio, lo, hi, obs, exp}]
  const W = 560, H = 140, n = items.length, bw = (W - 40) / n, y = v => H - 22 - Math.min(2, v || 0) / 2 * (H - 40);
  return (
    <svg className="anbars" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <line x1="26" x2={W - 6} y1={y(1)} y2={y(1)} stroke="var(--muted)" strokeDasharray="3 3" /><text x="2" y={y(1) + 4} className="ax">보통</text><text x="2" y={y(2) + 8} className="ax">2배</text>
      {items.map((it, i) => {
        const x0 = 30 + i * bw + bw * 0.15, w = bw * 0.7, r = it.ratio;
        const col = r == null ? "var(--muted)" : r >= 1 ? "var(--red)" : "var(--green)";
        return <g key={i}><rect x={x0} y={y(r)} width={w} height={H - 22 - y(r)} fill={col} opacity="0.55" rx="2"><title>{`${it.label} 보통 역보다 ${xr(r)} · ${tipOf(it)}`}</title></rect>
          {it.lo != null && it.hi != null && <line x1={x0 + w / 2} x2={x0 + w / 2} y1={y(it.hi)} y2={y(it.lo)} stroke="var(--ink)" strokeWidth="1.2" />}
          <text x={x0 + w / 2} y={H - 6} textAnchor="middle" className="ax">{it.label}</text></g>;
      })}
    </svg>
  );
}
const RrRow = ({ label, r, extra = null }) => <tr><td>{label}</td><td className="num" title={tipOf(r)}><b>{xr(r && r.rr)}</b></td><td><VChip v={r && r.verdict} /></td>{extra}</tr>;
const WeekCell = ({ r }) => <td className="num small" title={tipOf(r)}>{xr(r.rr)}{r.verdict === "잦음" && <> <VChip v="잦음" /></>}</td>;
const anTable = (head, body) => <div className="scroll"><table className="ptable antable"><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{body}</tbody></table></div>;

// 언제: 달별·요일별 막대와 계절은 늘 보이게(2026-12-11 seungwoo/preview "시기·환경별 고장"에서 가져옴), 날씨별 표·나머지는 더 보기
function WhenPanels({ w, where }) {
  const months = w.by_month.map(m => ({ ...m, label: m.key + "월" }));
  const ss = (w.station_season || []).slice(0, 8);
  return (
    <div className="panel">
      <div className="headrow"><h3>언제 많이 고장 나나 — {where}</h3><span className="small muted">고장 {w.obs.toLocaleString()}건</span></div>
      <h4 className="anh">달별 · 요일별</h4>
      <div className="an2"><BarsSvg items={months} label="달별 고장 비율" /><BarsSvg items={w.by_weekday} label="요일별 고장 비율" /></div>
      <p className="small muted">계절: {w.by_season.map((s, i) => <span key={s.key}>{i ? " · " : ""}{s.key} <b>{xr(s.ratio)}</b></span>)}</p>
      <details className="more"><summary>더 보기</summary>
        <h4 className="anh">날씨별</h4>
        {anTable(["이런 날", "그날", "판정", "그날~일주일 뒤"], [
          ...w.daily_weather.map(d => <RrRow key={"d" + d.label} label={d.label} r={d.same_day} extra={<WeekCell r={d.week} />} />),
          ...w.conditions.map(c => <RrRow key={"c" + c.label} label={`${c.label} (날의 ${Math.round(c.days_share * 100)}%)`} r={c.same_day} extra={<WeekCell r={c.week} />} />)])}
        <h4 className="anh">주말·공휴일</h4>
        {anTable(["이런 날", "보통보다", "판정"], w.calendar.map(c => <RrRow key={c.label} label={c.label} r={c} />))}
        <h4 className="anh">평년보다 습했던(더웠던 …) 달</h4>
        {anTable(["이런 달", "보통보다", "판정"], w.monthly_weather.map(m => <RrRow key={m.label} label={m.label} r={m} />))}
        {w.station_season && (ss.length ? <>
          <p className="small" style={{ margin: "10px 0 4px" }}><b>그 계절에만 많은 역</b></p>
          {anTable(["역", "계절", "전체 역보다"], ss.map((x, i) => <tr key={i}><td>{x.station_name}</td><td>{x.season}</td><td className="num" title={tipOf(x)}><b>{xr(x.rr)}</b></td></tr>))}
        </> : <p className="small muted">그 계절에만 많은 역: 없음</p>)}
      </details>
    </div>
  );
}

// ---------- 결론 카드·역별 고장 막대(2026-12-11, seungwoo/preview 고장 경향에서 가져옴) ----------
const okR = r => !!r && r.rr != null && isFinite(r.rr);
// 환경 카드: 날씨 요인(그날, 아니면 일주일 뒤까지) 중 확실히 많은 것 1위 — 같은 역·같은 달의 다른 날과 비교
function topWeather(w) {
  const all = [
    ...w.daily_weather.map(d => ({ label: d.label, day: d.same_day, week: d.week })),
    ...w.conditions.map(c => ({ label: c.label, day: c.same_day, week: c.week })),
  ].filter(f => okR(f.day));
  const hits = all.map(f => f.day.verdict === "잦음" ? { ...f, r: f.day, tag: "" } : okR(f.week) && f.week.verdict === "잦음" ? { ...f, r: f.week, tag: "일주일 뒤" } : null).filter(Boolean);
  return hits.sort((a, b) => b.r.rr - a.r.rr)[0] || null;
}
function Conclusions({ rank, w }) {
  const many = rank.stations.filter(x => x.verdict === "잦음").slice(0, 3);
  const seas = [...w.by_season].sort((a, b) => b.ratio - a.ratio);
  const wx = topWeather(w);
  const co = rank.coast && rank.coast.overall;
  const coClear = co && (co.verdict === "잦음" || co.verdict === "드묾");
  return (
    <section className="scards four" aria-label="요약">
      <div className="scard"><span className="lab">역</span><span className="big">{many.length ? many.map(x => x.station_name).join("·") : "두드러진 역 없음"}</span>
        <span className="sub">{many.length ? many.map(x => xr(x.ratio)).join(" · ") : "모두 보통"}</span></div>
      <div className="scard"><span className="lab">시기</span><span className="big">{seas[0].key} {xr(seas[0].ratio)}</span>
        <span className="sub">가장 적음: {seas.at(-1).key} {xr(seas.at(-1).ratio)}</span></div>
      <div className="scard"><span className="lab">날씨</span><span className="big" title={wx ? tipOf(wx.r) : ""}>{wx ? xr(wx.r.rr) : "뚜렷하지 않음"}</span>
        <span className="sub">{wx ? wx.label + (wx.tag ? ` (${wx.tag})` : "") : "확실히 많은 날씨 없음"}</span></div>
      <div className="scard"><span className="lab">바다·하천 인접</span><span className="big" title={co ? tipOf(co) : ""}>{!co ? "비교 못 함" : coClear ? xr(co.rr) : "차이 없음"}</span>
        <span className="sub">{co ? `인접 ${rank.coast.coastal.length}곳 vs 아닌 ${rank.coast.inland.length}곳 · ${xr(co.rr)}` : "역 구분 부족"}</span></div>
    </section>
  );
}
// 역별 고장: 노선 순서, 가운데 선 = 보통, 위 = 많음(빨강)·아래 = 적음(초록). 로그 눈금, 확실한 역만 진하게, 세로 선 = 범위. 막대 클릭 = 그 역
function StationCols({ stations, selSt, lim, view }) {
  const list = [...stations].sort((a, b) => a.station_id - b.station_id);
  const W = 1100, H = 330, L = 52, R = 8, T = 24, B = 80, ph = H - T - B, n = list.length, bw = (W - L - R) / n, mid = T + ph / 2;
  const LL = Math.log(Math.max(lim, 1.01));
  const y = v => v == null || !isFinite(v) || v <= 0 ? mid : mid - Math.max(-1, Math.min(1, Math.log(v) / LL)) * ph / 2;
  const pl = v => (v >= 1 ? "+" : "−") + Math.round(Math.abs(v - 1) * 100) + "%";
  return (
    <div className="lc locscroll"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="역별 고장 — 노선 순서, 보통 역 대비">
      <line x1={L} x2={W - R} y1={mid} y2={mid} stroke="var(--muted)" strokeWidth="1.5" />
      <text className="ax" x={L - 6} y={mid + 4} textAnchor="end">보통</text>
      <text className="ax" x={L - 6} y={T + 8} textAnchor="end">{pl(lim)}</text>
      <text className="ax" x={L - 6} y={T + ph} textAnchor="end">{pl(1 / lim)}</text>
      <text className="ax" x={L + 2} y={T - 8}>▲ 많음</text><text className="ax" x={L + 2} y={T + ph + 14}>▼ 적음</text>
      {list.map((s, i) => {
        const cx = L + bw * (i + 0.5), w = Math.min(34, bw * 0.72), r = s.ratio, yr = y(r);
        const sure = s.verdict === "잦음" || s.verdict === "드묾", col = r >= 1 ? "var(--red)" : "var(--green)", sel = s.station_id === selSt;
        const label = `${s.station_name} 보통 역보다 ${xr(r)} · ${(VERDICT[s.verdict] || [s.verdict])[0]} · ${tipOf(s)}`;
        return <g key={s.station_id}>
          {sel && <rect x={L + bw * i} y={T} width={bw} height={ph} fill="var(--accent-soft)" />}
          {r != null && <rect x={cx - w / 2} y={Math.min(yr, mid)} width={w} height={Math.max(1, Math.abs(yr - mid))} rx="2" fill={col} opacity={sure ? 0.9 : 0.4} />}
          {s.lo != null && s.hi != null && <line x1={cx} x2={cx} y1={y(s.hi)} y2={y(s.lo)} stroke="var(--ink)" strokeWidth="1" opacity=".3" />}
          <text className="ax" x={cx} y={r >= 1 ? yr - 6 : yr + 15} textAnchor="middle" style={sure ? { fontWeight: 700, fill: "var(--ink)" } : undefined}>{xr(r)}</text>
          <text className="lab" transform={`translate(${cx + 5},${T + ph + 26}) rotate(-45)`} textAnchor="end" style={{ fontSize: 13, ...(sel ? { fontWeight: 700 } : {}) }}>{s.station_name}</text>
          <rect className="hit" x={L + bw * i} y={T - 4} width={bw} height={ph + 8} tabIndex={0} role="button" aria-label={label} {...keyClick(() => pickSt(view, s.station_id))}><title>{label}</title></rect>
        </g>;
      })}
    </svg></div>
  );
}

// 현장 의견 "지역보다 바닷가 인접 여부가 갈린다"(11/27) 확인 — 구분은 역 목록의 추정값, 모델 계산엔 안 넣음(psd/analysis.py coast_compare)
function CoastPanel({ c }) {
  if (!c || !c.overall) return null;
  const row = (x, k) => <tr key={k}><td><b>{x.name}</b></td><td className="num" title={tipOf(x)}><b>{xr(x.rr)}</b></td><td><RatioBar r={x.rr} lo={x.lo} hi={x.hi} max={Math.max(2, x.hi || 0)} /></td><td><VChip v={x.verdict} /></td><td className="num small muted">{x.coastal_obs} / {x.inland_obs}</td></tr>;
  return (
    <div className="panel" id="an-coast">
      <div className="headrow"><h3>바다·하천 가까운 역 vs 아닌 역</h3></div>
      <p className="small muted">가까운 역(지도 어림): {c.coastal.join("·")}</p>
      {anTable(["부품", "바닷가 쪽", <span className="small muted">점선 = 차이 없음</span>, "판정", "고장 건수(가까운 역 / 아닌 역)"],
        [row({ name: "모든 부품", ...c.overall }, "all"), ...c.parts.map((x, i) => row(x, i))])}
      {c.thin ? <p className="small muted" style={{ margin: "6px 0 0" }}>제외(고장 20건 미만): {c.thin}종</p> : null}
    </div>
  );
}

// ---------- 역 위치 × 날씨 × 고장(2026-11-30, psd/analysis.py location_weather) ----------
// x = 역(노선 순서), 위 = 고장 건수, 아래 = 그 역 날씨. 축 두 개를 한 그래프에 겹치지 않는다 — 눈금을 어떻게 잡느냐에 따라
// 관계가 있어 보이기도 없어 보이기도 해서, 역 칸을 같이 쓰는 그래프 두 개를 위아래로 붙인다. 종합 = 날씨 5가지를 줄마다 색으로.
const LOC_ORDER = ["all", "humid", "temp", "rain", "cond", "wind"];
const LOC_SHORT = { all: "종합", humid: "습도", temp: "기온", rain: "강수량", cond: "결로", wind: "풍속" };
// [역 쪽 높은/낮은, 날 쪽 높은/낮은]
const LOC_WORDS = {
  humid: ["습도가 높은 역", "낮은 역", "습도가 높은 날", "낮은 날"],
  temp: ["기온이 높은 역", "낮은 역", "기온이 높은 날", "낮은 날"],
  rain: ["강수량이 많은 역", "적은 역", "비 온 날", "안 온 날"],
  cond: ["결로 시간이 긴 역", "짧은 역", "결로 시간이 긴 날", "짧은 날"],
  wind: ["풍속이 센 역", "약한 역", "바람이 센 날", "약한 날"],
};
const fmtW = (m, v) => v == null ? "-" : Number(v).toFixed(m.decimals) + (m.unit === "%" || m.unit === "℃" ? m.unit : " " + m.unit);
function niceTicks(max, n = 4) {
  max = Math.max(max, 1);
  const raw = max / n, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(k => k * p).find(s => s >= raw);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => +(i * step).toFixed(6));
}
const pickSt = (view, st) => go({ ...view, ast: st || undefined, keep: false });

function LocChart({ loc, wkey: key, selSt, view }) {
  const st = loc.stations, n = st.length, ms = loc.measures, m = ms.find(x => x.key === key);
  const W = 900, L = 74, R = key === "all" ? 62 : 14, T = 10, H1 = 170, GAP = 22, H2 = key === "all" ? 190 : 120, B = 70;
  const colW = (W - L - R) / n, cx = i => L + colW * (i + 0.5);
  const y1bot = T + H1, y2top = y1bot + GAP, y2bot = y2top + H2, Htot = y2bot + B;
  const ticks = niceTicks(Math.max(...st.map(s => s.obs))), ymax = ticks.at(-1);
  const y1 = v => y1bot - v / ymax * H1;
  const bw = Math.min(22, colW * 0.62);
  const valAt = [];  // 날씨 하나를 골랐을 때 역마다 [점 y, 값 글자] — 마우스를 올리면 점 위에 띄운다
  const dim = (i, o) => selSt && st[i].station_id !== selSt ? o : undefined;
  const barPath = (x, y, w, h) => { const r = Math.min(4, h, w / 2); return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; };
  // 날씨 하나 = 꺾은선 그래프 하나(그 날씨 단위의 세로축). 종합은 5개를 한 그래프에(평균 = 100)
  const plot = (mm, top, h) => {
    const v = st.map(s => s.weather[mm.key]), ok = v.filter(x => x != null);
    if (!ok.length) return null;
    // 세로 범위는 적어도 노선 평균의 20% — 값에 꽉 맞추면 2%p 차이도 크게 보인다
    let a = Math.min(...ok), b = Math.max(...ok);
    const span = Math.max(b - a, Math.abs(mm.mean ?? (a + b) / 2) * 0.2, 10 ** -mm.decimals * 4), mid = (a + b) / 2;
    a = mid - span / 2; b = mid + span / 2;
    const tk = [a, mid, b];
    const pad = span * 0.15;
    a -= pad; b += pad;
    const yy = x => top + h - (x - a) / (b - a) * h;
    v.forEach((x, i) => { if (x != null) valAt[i] = [yy(x), fmtW(mm, x).replace(" 시간/일", "시간").replace(" mm/일", "mm")]; });
    return <>
      {tk.map((t, k) => <g key={k}><line className="grid" x1={L} x2={W - R} y1={yy(t)} y2={yy(t)} /><text className="ax" x={L - 6} y={yy(t) + 4} textAnchor="end">{fmtW(mm, t)}</text></g>)}
      {mm.mean != null && <><line x1={L} x2={W - R} y1={yy(mm.mean)} y2={yy(mm.mean)} stroke="var(--sref)" strokeDasharray="4 4" /><text className="ax" x={W - R} y={yy(mm.mean) - 5} textAnchor="end">평균 {fmtW(mm, mm.mean)}</text></>}
      <polyline className="ln" points={v.map((x, i) => x == null ? null : `${cx(i).toFixed(1)},${yy(x).toFixed(1)}`).filter(Boolean).join(" ")} style={{ stroke: `var(--wx-${mm.key})` }} />
      {v.map((x, i) => x == null ? null : <circle key={i} cx={cx(i)} cy={yy(x)} r="4.5" fill={`var(--wx-${mm.key})`} stroke="var(--surface)" strokeWidth="2" opacity={dim(i, 0.4)} />)}
    </>;
  };
  // 종합(2026-11-30 사용자: 하나로 묶고 색을 다르게): 단위가 달라 "노선 평균 = 100"으로 맞춘다(120 = 평균보다 20% 높음).
  // 색은 날씨마다 고정, 선 끝에 이름을 직접 단다(밝은 화면에서 노랑·분홍·청록은 대비가 낮다 — 색만으로 구분하지 않게)
  const combined = () => {
    const series = ms.map(mm => ({ mm, v: st.map(s => s.weather[mm.key] != null && mm.mean ? s.weather[mm.key] / mm.mean * 100 : null) }));
    const all = series.flatMap(x => x.v).filter(v => v != null);
    let a = Math.min(90, ...all), b = Math.max(110, ...all);
    const step = (b - a) > 80 ? 20 : 10;
    a = Math.floor(a / step) * step; b = Math.ceil(b / step) * step;
    const yy = x => y2bot - (x - a) / (b - a) * H2;
    const ends = series.map(({ mm, v }) => { const i = v.map((x, k) => x == null ? -1 : k).filter(k => k >= 0).pop(); return i == null ? null : { mm, y: yy(v[i]) }; }).filter(Boolean).sort((p, q) => p.y - q.y);
    ends.forEach((e, k) => { if (k && e.y - ends[k - 1].y < 12) e.y = ends[k - 1].y + 12; });  // 선 끝 이름: 겹치면 12px씩 밀어 낸다
    return <>
      {Array.from({ length: Math.round((b - a) / step) + 1 }, (_, k) => a + k * step).map(t => t === 100
        ? <g key={t}><line x1={L} x2={W - R} y1={yy(t)} y2={yy(t)} stroke="var(--sref)" strokeDasharray="4 4" /><text className="ax" x={L - 6} y={yy(t) + 4} textAnchor="end">평균 100</text></g>
        : <g key={t}><line className="grid" x1={L} x2={W - R} y1={yy(t)} y2={yy(t)} /><text className="ax" x={L - 6} y={yy(t) + 4} textAnchor="end">{t}</text></g>)}
      {series.map(({ mm, v }) => <g key={mm.key}>
        <polyline className="ln" points={v.map((x, i) => x == null ? null : `${cx(i).toFixed(1)},${yy(x).toFixed(1)}`).filter(Boolean).join(" ")} style={{ stroke: `var(--wx-${mm.key})` }} />
        {v.map((x, i) => x == null ? null : <circle key={i} cx={cx(i)} cy={yy(x)} r="4" fill={`var(--wx-${mm.key})`} stroke="var(--surface)" strokeWidth="1.5" opacity={dim(i, 0.35)} />)}</g>)}
      {ends.map(e => <text key={e.mm.key} className="lab" x={W - R + 8} y={e.y + 4} style={{ fontSize: 11, fontWeight: 700 }}><tspan fill={`var(--wx-${e.mm.key})`}>━</tspan> {LOC_SHORT[e.mm.key]}</text>)}
    </>;
  };
  const lower = key === "all" ? combined() : m ? plot(m, y2top, H2) : null;
  // 마우스 올림(2026-12-01): 막대 쪽 = 고장 상자, 선 쪽 = 점 위에 날씨 값만(종합은 5가지를 상자로)
  const midY = y1bot + GAP / 2;
  return (
    <div className="lc locscroll"><svg viewBox={`0 0 ${W} ${Htot}`} role="img" aria-label={`역별 고장 건수와 ${key === "all" ? "날씨 5가지" : m ? m.label : ""}`}>
      {st.map((s, i) => s.near_water ? <rect key={i} x={(L + colW * i).toFixed(1)} y={T} width={(colW + 0.5).toFixed(1)} height={y2bot - T + 4} fill="var(--accent-soft)" /> : null)}
      {ticks.map((t, k) => <g key={k}><line className="grid" x1={L} x2={W - R} y1={y1(t)} y2={y1(t)} /><text className="ax" x={L - 6} y={y1(t) + 4} textAnchor="end">{t}{k === ticks.length - 1 ? "건" : ""}</text></g>)}
      {st.map((s, i) => s.obs > 0 ? <path key={i} d={barPath(cx(i) - bw / 2, y1(s.obs), bw, y1bot - y1(s.obs))} fill="var(--s1)" opacity={dim(i, 0.35)} /> : null)}
      <line x1={L} x2={W - R} y1={y1bot} y2={y1bot} stroke="var(--muted)" />
      {lower}
      {st.map((s, i) => <text key={i} className="ax" transform={`translate(${cx(i)},${y2bot + 12}) rotate(-45)`} textAnchor="end" style={{ fontSize: 11, ...(s.station_id === selSt ? { fontWeight: 700, fill: "var(--ink)" } : {}) }}>{s.station_name}</text>)}
      {st.map((s, i) => {
        const x0 = (L + colW * i).toFixed(1), w = colW.toFixed(1), act = keyClick(() => pickSt(view, s.station_id));
        const wrows = (key === "all" ? ms : [m]).filter(Boolean).map(mm => [mm.label, fmtW(mm, s.weather[mm.key])]);
        const wlab = key === "all" ? "날씨" : m ? `${m.label} ${valAt[i] ? valAt[i][1] : "-"}` : "";
        return <g key={"h" + i}>
          <rect className="hit" x={x0} y={T} width={w} height={(midY - T).toFixed(1)} tabIndex={0} aria-label={`${s.station_name} 고장 ${s.obs}건`} {...act}
            {...tip(s.station_name, [["고장", `${s.obs.toLocaleString()}건`], ["보통", `${s.exp}건`], ...wrows, ["바다·하천", s.near_water ? "가까움" : "—"], ["관측소", s.aws]])} />
          <g className="hitg">{key !== "all" && valAt[i] && <text className="wxv" x={cx(i)} y={(valAt[i][0] - 10).toFixed(1)} textAnchor="middle" style={{ fill: `var(--wx-${key})` }}>{valAt[i][1]}</text>}
            <rect className="hit" x={x0} y={midY.toFixed(1)} width={w} height={(Htot - 4 - midY).toFixed(1)} tabIndex={0} aria-label={`${s.station_name} ${wlab}`} {...act}
              {...(key === "all" ? tip(s.station_name, ms.map(mm => [mm.label, fmtW(mm, s.weather[mm.key])])) : {})} /></g>
        </g>;
      })}
    </svg></div>
  );
}
function LocSummary({ loc, wkey: key }) {
  const ms = loc.measures;
  const join = xs => xs.length ? xs.map((x, i) => <span key={i}>{i ? " · " : ""}{x}</span>) : "차이 없음";
  if (key === "all") {
    const pl = ms.filter(x => x.place.verdict === "잦음").map(x => <>{LOC_WORDS[x.key][0]} <b>{xr(x.place.rr)}</b></>);
    const tm = ms.filter(x => x.time.verdict === "잦음").map(x => <>{LOC_WORDS[x.key][2]} <b>{xr(x.time.rr)}</b></>);
    return <p className="locsum"><b>어느 역이</b> {join(pl)}<br /><b>어느 날이</b> {join(tm)}</p>;
  }
  const m = ms.find(x => x.key === key);
  if (!m) return null;
  const [hiSt, loSt, hiDay, loDay] = LOC_WORDS[key], p = m.place, t = m.time;
  return <p className="locsum"><b>어느 역이</b> {hiSt} {p.high ? p.high.length : 0}곳 vs {loSt} {p.low ? p.low.length : 0}곳 → <b>{xr(p.rr)}</b> <VChip v={p.verdict} /><br />
    <b>어느 날이</b> {hiDay} vs {loDay} → <b>{xr(t.rr)}</b> <VChip v={t.verdict} /></p>;
}
function LocPanel({ loc, wkey: key, selSt, view }) {
  if (!loc || !loc.measures.length) return null;
  const pts = Math.max(...loc.measures.map(m => m.points));
  const m = loc.measures.find(x => x.key === key);
  const placeTip = p => p.high ? `높은 역: ${p.high.join("·")} · ${tipOf(p)}` : "";
  return (
    <div className="panel" id="an-loc">
      <div className="headrow"><h3>역 위치와 날씨 — 어느 역이 날씨 탓에 고장이 많나</h3>
        {/* 날씨 고르기: 다시 불러오지 않고 그래프만 바꾼다(주소에는 남긴다) */}
        <div className="seg" role="group" aria-label="날씨 고르기">{LOC_ORDER.map(k => <button key={k} type="button" className="segbtn" aria-pressed={k === key} onClick={() => replaceView({ ...view, wx: k === "all" ? undefined : k })}>{LOC_SHORT[k]}</button>)}</div></div>
      <div id="an-loc-body" className="lc">
        <LocSummary loc={loc} wkey={key} />
        <div className="lockey small muted"><span><i className="kbar"></i>고장 건수</span>
          <span>{key === "all" ? <>날씨(평균 = 100): {loc.measures.map(x => <span key={x.key}><i className="kline" style={{ borderColor: `var(--wx-${x.key})` }}></i>{LOC_SHORT[x.key]} </span>)}</>
            : <><i className="kdot" style={{ background: `var(--wx-${key})` }}></i>{m ? m.label : ""}({m ? m.unit : ""}) · 점선 = 평균</>}</span>
          <span><i className="kcoast"></i>바다·하천 인접</span></div>
        <LocChart loc={loc} wkey={key} selSt={selSt} view={view} />
        {anTable(["날씨", "높은 역 vs 낮은 역", "", "높은 날 vs 낮은 날", ""], loc.measures.map(m => (
          <tr key={m.key} className={m.key === key ? "sel" : undefined}><td><b>{m.label}</b> <span className="small muted">평균 {fmtW(m, m.mean)}</span></td>
            <td className="num" title={placeTip(m.place)}><b>{xr(m.place.rr)}</b></td><td><VChip v={m.place.verdict} /></td>
            <td className="num" title={tipOf(m.time)}><b>{xr(m.time.rr)}</b></td><td><VChip v={m.time.verdict} /></td></tr>)))}
      </div>
      <p className="small muted" style={{ margin: "8px 0 0" }}>부전 → 태화강 · 막대 클릭 = 역 상세 · 관측소 {pts}곳</p>
    </div>
  );
}

// ---------- 역 × 부품 × 날씨: 노선 전체 값과 그 역 기록 섞기(2026-11-30, psd/analysis.py mix) ----------
// 역 기록 비중 w = n ÷ (n + K). K = "그 역 기록을 반만 믿는 고장 수" — 담당자가 곡선을 보며 정하고 저장한다.
// 화면에서 K를 움직이면 서버에 묻지 않고 바로 다시 섞는다(mix와 같은 식).
function mixJs(a, b, n, K) {
  if (!a) return { rr: null, lo: null, hi: null, w: 0, verdict: "모름" };
  const w = b && n > 0 ? n / (n + K) : 0, [lb, sb] = b || [0, 0];
  const m = w * lb + (1 - w) * a[0], se = Math.sqrt((w * sb) ** 2 + ((1 - w) * a[1]) ** 2), Z = 1.2816;
  const lo = Math.exp(m - Z * se), hi = Math.exp(m + Z * se);
  return { rr: Math.exp(m), lo, hi, w, verdict: lo > 1 ? "잦음" : hi < 1 ? "드묾" : "차이 모름" };
}
const pwCells = (pw, K) => pw.parts.map(p => ({ ...p, cells: Object.fromEntries(Object.entries(p.cells).map(([k, c]) => [k, pw.station_id ? { ...c, ...mixJs(c.a, c.b, c.n, K) } : c])) }));
const dayWord = m => LOC_WORDS[m.key] ? LOC_WORDS[m.key][2] : m.label;
function PwTable({ pw, K }) {
  const st = !!pw.station_id, rows = pwCells(pw, K);
  const cell = (c, p, m) => {
    const bg = c.verdict === "잦음" ? "var(--red-soft)" : c.verdict === "드묾" ? "var(--green-soft)" : "transparent";
    const t = st ? [["표시", `${xr(c.rr)} (${rng(c)})`], ["전체 역", xr(c.route && c.route.rr)], ["이 역만", c.b ? `${xr(c.station.rr)} (${c.n}건)` : `— (${c.n}건)`], ["이 역 반영", `${Math.round(c.w * 100)}%`]]
      : [["전체 역", `${xr(c.rr)} (${rng(c)})`]];
    return <td key={m.key} className="num pwc" style={{ background: bg }} tabIndex={0} {...tip(`${p.name} · ${dayWord(m)}`, t)}>{c.verdict === "잦음" || c.verdict === "드묾" ? <b>{xr(c.rr)}</b> : <span className="muted">{xr(c.rr)}</span>}</td>;
  };
  return (
    <div className="scroll"><table className="ptable antable pwtable"><thead><tr><th>부품</th><th>{st ? "이 역 고장" : "고장"}</th>{pw.measures.map(m => <th key={m.key}>{dayWord(m)}</th>)}{st && <th>이 역 반영</th>}</tr></thead>
      <tbody>{rows.map(p => {
        const w = Math.max(0, ...Object.values(p.cells).map(c => c.w || 0));
        return <tr key={p.code || p.name}><td><b>{p.name}</b> <span className="small muted">{p.group}</span></td><td className="num small">{st ? p.n : p.route_obs}</td>{pw.measures.map(m => cell(p.cells[m.key], p, m))}
          {st && <td style={{ whiteSpace: "nowrap" }}><span className="pww"><i style={{ width: Math.round(w * 100) + "%" }}></i></span> <span className="small">{Math.round(w * 100)}%</span></td>}</tr>;
      })}</tbody></table></div>
  );
}
function PwSummary({ pw, K }) {
  const hits = pwCells(pw, K).flatMap(p => pw.measures.map(m => ({ p, m, c: p.cells[m.key] }))).filter(x => x.c.verdict === "잦음").sort((a, b) => b.c.rr - a.c.rr);
  return hits.length ? <p className="locsum"><b>많음</b> {hits.slice(0, 6).map((x, i) => <span key={i}>{i ? " · " : ""}<b>{dayWord(x.m)} × {x.p.name}</b> {xr(x.c.rr)}</span>)}{hits.length > 6 ? ` 외 ${hits.length - 6}개` : ""}</p>
    : <p className="locsum"><b>많음</b> 없음</p>;
}
function PwCurve({ pw, K }) {
  const W = 420, H = 180, L = 40, R = 14, T = 12, B = 30;
  const ns = pw.parts.map(p => p.n), xmax = Math.max(60, Math.ceil(Math.max(...ns, 1) * 1.4 / 10) * 10, Math.min(K * 1.2, 200));
  const x = n => L + (W - L - R) * Math.min(n, xmax) / xmax, y = w => T + (H - T - B) * (1 - w);
  const curve = Array.from({ length: 61 }, (_, i) => { const n = xmax * i / 60; return `${x(n).toFixed(1)},${y(n / (n + K)).toFixed(1)}`; }).join(" ");
  const right = x(K) > W / 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="이 역 기록 반영 곡선">
      {[0, 0.5, 1].map(w => <g key={w}><line className="grid" x1={L} x2={W - R} y1={y(w)} y2={y(w)} /><text className="ax" x={L - 6} y={y(w) + 4} textAnchor="end">{w * 100}%</text></g>)}
      {[0, Math.round(xmax / 2), xmax].map(n => <text key={n} className="ax" x={x(n)} y={H - 12} textAnchor="middle">{n}건</text>)}
      <text className="ax" x={L} y={T - 2}>↑ 이 역 반영</text><text className="ax" x={W - R} y={H - 1} textAnchor="end">고장 수 →</text>
      <polyline className="ln" points={curve} style={{ stroke: "var(--s1)" }} />
      {K <= xmax ? <><line x1={x(K)} x2={x(K)} y1={y(0.5)} y2={y(0)} stroke="var(--sref)" strokeDasharray="3 3" /><text className="lab" x={right ? x(K) - 4 : x(K) + 4} y={y(0.5) - 6} textAnchor={right ? "end" : "start"}>반반 {K}건</text></>
        : <text className="lab" x={W - R} y={y(0.5) - 6} textAnchor="end">반반 {K}건 →</text>}
      {pw.parts.map((p, i) => { const w = p.n / (p.n + K); return <circle key={i} cx={x(p.n)} cy={y(w)} r="5" fill="var(--s2)" stroke="var(--surface)" strokeWidth="2" tabIndex={0} {...tip(p.name, [["이 역 고장", `${p.n}건`], ["이 역 반영", `${Math.round(w * 100)}%`]])} />; })}
    </svg>
  );
}
function PwPanel({ pw, view }) {
  const [K, setK] = useState(pw ? pw.half_n : 50);
  if (!pw) return null;
  const st = !!pw.station_id;
  const sug = pw.suggest || {}, saved = pw.half_n, set = pw.setting;
  const save = async value => {
    const reason = value == null ? (confirm(`처음 값 ${pw.half_n_default}건으로?`) ? "" : null) : prompt(`${value}건 저장 · 이유(선택)`, "");
    if (reason === null) return;
    try {
      await apiPost("/api/analysis/settings/half-n", { value, reason });
      toast(value == null ? "기준을 처음 값으로 되돌렸습니다." : `기준을 ${value}건으로 저장했습니다.`);
      go({ ...view, keep: true });
    } catch (e) { toast(e.message); }
  };
  return (
    <div className="panel" id="an-pw">
      <div className="headrow"><h3>어떤 날씨에 어떤 부품이 — {st ? pw.station_name : "전체 역"}</h3>{st && <button type="button" className="linkbtn" onClick={() => pickSt(view, null)}>전체 역으로</button>}</div>
      <p className="small muted">빨강 = 많음 · 초록 = 적음 · 흐림 = 보통{st ? "" : " · 막대 클릭 = 역별"}</p>
      <div id="an-pw-body"><PwSummary pw={pw} K={K} /><PwTable pw={pw} K={K} /></div>
      {pw.thin.length > 0 && <p className="small muted" style={{ margin: "6px 0 0" }}>제외(고장 20건 미만): {pw.thin.map(x => `${x.name} ${x.obs}건`).join(" · ")}</p>}
      {st && <div id="an-pw-knob"><div className="pwk">
        <div>
          <p style={{ margin: "0 0 6px" }}><b>반반 기준</b></p>
          <label className="small"><b><output>{K}</output>건</b> <input type="range" min="5" max="500" step="5" value={K} aria-label="반반 기준(건)" onChange={e => setK(Number(e.target.value))} /></label>
          <p className="small muted" style={{ margin: "4px 0 0" }}>← 이 역 기록 · 전체 역 →</p>
          <p className="small muted" style={{ margin: "2px 0 0" }}>적용: 위 표만 · 저장 = 모두</p>
          <div className="pwbtns"><button type="button" className="btn" disabled={K === saved} onClick={() => save(K)}>저장</button>
            <button type="button" className="btn ghost" onClick={() => { if (pw.setting) save(null); else setK(pw.half_n_default); }}>처음 값 {pw.half_n_default}</button>
            {sug.half_n != null && <button type="button" className="btn ghost" onClick={() => setK(Math.round(sug.half_n / 5) * 5)}>추천 {Math.round(sug.half_n)}</button>}</div>
          <p className={"small" + (K === saved ? " muted" : "")} style={{ margin: "6px 0 0" }}>{K === saved
            ? <>현재 <b>{saved}건</b>{set ? ` · ${dotDate(String(set.updated_at).slice(0, 10))}${set.reason ? ` · ${set.reason}` : ""}` : ""}</>
            : <><b>미저장</b> · 현재 {saved}건</>}</p>
          <p className="small muted" style={{ margin: "6px 0 0" }}>추천 {sug.half_n == null ? "—" : `${Math.round(sug.half_n)}건`}</p>
        </div>
        <div className="lc"><PwCurve pw={pw} K={K} /><p className="small muted" style={{ margin: "2px 0 0" }}>● = 이 역 부품</p></div>
      </div></div>}
    </div>
  );
}

// 더 보기 안: 날씨 점수(습기·열·추위·바람)로 본 부품별 영향 — 계산이 몇 초 걸려 누를 때만 받는다
const ANCOND = { rain: "비 온 날", heavy_rain: "폭우", cond: "결로", heat: "폭염", cold: "한파", thaw: "해동", wind: "강풍·비바람" };
function AnParts({ view }) {
  const [s, setS] = useState({ busy: false, r: null });
  const load = async () => {
    setS(x => ({ ...x, busy: true }));
    try { setS({ busy: false, r: await api("/api/analysis/parts" + anQs(view, ["group", "code"])) }); }
    catch (e) { toast(e.message); setS(x => ({ ...x, busy: false })); }
  };
  const B = [["humid", "습기"], ["heat", "열"], ["cold", "추위"], ["wind", "바람"]];
  const cell = (x, k) => x ? <td key={k} className="num">{x.verdict === "잦음" ? <><b>{xr(x.rr)}</b> <VChip v="잦음" /></> : <>{xr(x.rr)}{x.verdict === "드묾" && <> <VChip v="드묾" /></>}</>}</td> : <td key={k}></td>;
  return (
    <div className="panel" id="an-parts">
      <div className="headrow"><h3>날씨 점수(습기·열·추위·바람)로 본 부품별 영향</h3><button type="button" className="btn ghost" disabled={s.busy} onClick={load}>불러오기 (처음엔 몇 초)</button></div>
      <div id="an-parts-body">{s.busy && !s.r ? <p className="small muted">계산하는 중…</p> : s.r && anTable(["부품", "고장", ...B.map(([, l]) => `${l} 높은 날`), "그 뒤 일주일에 많음", "토·일"], s.r.parts.map((x, i) => x.too_few
        ? <tr key={i}><td><b>{x.name}</b> <span className="small muted">{x.group}</span></td><td className="num small muted">{x.obs}</td><td colSpan={6} className="small muted">기록이 더 필요함(고장 {x.obs}건)</td></tr>
        : <tr key={i}><td><b>{x.name}</b> <span className="small muted">{x.group}</span></td><td className="num small muted">{x.obs}</td>{B.map(([k]) => cell(x.daily[k], k))}
          <td className="small">{Object.entries(x.week).filter(([, v]) => v.verdict === "잦음").map(([k, v]) => `${ANCOND[k] || k} ${xr(v.rr)}`).join(" · ") || <span className="muted">-</span>}</td>
          <td className="num">{xr(x.weekend.rr)}{x.weekend.verdict === "잦음" && <> <VChip v="잦음" /></>}</td></tr>))}</div>
    </div>
  );
}

function StationPanel({ sd }) {
  const d = sd.detail;
  // 기대 고장이 1건도 안 되고 실제도 거의 없는 장애부위(역 공통 장비 대부분)는 비교할 거리가 없어 따로 묶는다
  const thinOf = x => x.exp < 1 && x.obs < 3;
  const thin = d.parts.filter(thinOf), parts = d.parts.filter(x => !thinOf(x));
  return <>
    <div className="panel" id="an-st">
      <div className="headrow"><h3>{d.station_name} — 어떤 부품·문이 많이 고장 나나</h3><button type="button" className="linkbtn" onClick={() => pickSt(sd.view, null)}>전체 역으로 돌아가기</button></div>
      {anTable(["부품", "보통 역보다", "", "판정"], parts.map((x, i) => <tr key={i}><td><b>{x.name}</b> <span className="small muted">{x.group}{x.unit === "station" ? " · 역 장비" : ""}</span></td>
        <td className="num" title={tipOf(x)}><b>{xr(x.ratio)}</b></td><td><RatioBar r={x.ratio} lo={x.lo} hi={x.hi} max={Math.max(2, x.hi || 0)} /></td><td><VChip v={x.verdict} /></td></tr>))}
      {thin.length > 0 && <p className="small muted" style={{ margin: "6px 0 0" }}>제외(기록 부족): {thin.map(x => `${x.name} ${x.obs}건`).join(" · ")}</p>}
      <p className="small" style={{ margin: "12px 0 4px" }}><b>고장이 많은 문</b> <span className="muted">전체 기간 · 클릭 = 문</span></p>
      {anTable(["문", "고장", "문 하나 보통", "많이 고장 난 부품"], d.doors.map(x => <tr key={x.door_id} className="prow" {...goRow({ name: "station", st: d.station_id, door: x.door_id })}>
        <td><b>{x.label}</b></td><td className="num"><b>{x.obs}</b></td><td className="num small muted">{x.exp}</td><td className="small">{x.top_parts.map(t => `${t.name} ${t.obs}`).join(" · ")}</td></tr>))}
    </div>
    <WhenPanels w={sd.when} where={d.station_name} />
  </>;
}

const SEASON_MONTHS = { 봄: "3~5월", 여름: "6~8월", 가을: "9~11월", 겨울: "12~2월" };
export default function AnalysisView({ view, nonce }) {
  const load = useLoad(async () => {
    const qs = anQs(view);
    const pwQs = (() => { const q = new URLSearchParams(qs.slice(1)); if (view.ast) q.set("st", view.ast); const s = q.toString(); return s ? "?" + s : ""; })();
    const [meta, rank, loc, pw] = await Promise.all([api("/api/analysis/meta"), api("/api/analysis/stations" + qs), api("/api/analysis/location" + qs),
      api("/api/analysis/part-weather" + pwQs).catch(() => null)]);
    const st = view.ast && rank.stations.some(s => s.station_id === view.ast) ? view.ast : null;
    const [w, sd] = await Promise.all([st ? null : api("/api/analysis/when" + qs), st ? api(`/api/analysis/stations/${st}` + qs) : null]);
    return { meta, rank, loc, pw, st, w, sd };
  }, [nonce]);
  // 역을 고르면 그 역 패널로 내려 준다(거르기만 바꾼 것이면 그대로)
  useEffect(() => {
    if (!load.data || !view.ast || view.keep) return;
    const el = document.getElementById("an-pw") || document.getElementById("an-st");
    if (el) el.scrollIntoView({ block: "start" });
  }, [load.data]);  // eslint-disable-line react-hooks/exhaustive-deps
  return <Loaded load={load}>{({ meta, rank, loc, pw, st, w, sd }) => {
    const wx = LOC_ORDER.includes(view.wx) ? view.wx : "all";
    const codes = meta.codes.filter(c => !view.group || c.group === view.group);
    // 2026-11-30 사용자: 거르기는 접지 않고 다 보이게, 종류·부품·계절·달만
    const setF = (k, val) => {
      const v = { ...view, [k]: val || undefined, keep: true };
      if (k === "group") v.code = undefined;
      if (k === "season" && val) v.months = undefined;
      if (k === "months" && val) v.season = undefined;
      go(v);
    };
    const sel = (k, label, all, opts) => <select aria-label={label} value={view[k] || ""} onChange={e => setF(k, e.target.value)}><option value="">{all}</option>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
    const maxR = Math.max(1.25, ...rank.stations.map(s => Math.max(s.hi || 0, s.lo > 0 ? 1 / s.lo : 0)));  // 역별 고장 막대 양 끝
    return (
      <section className="view" id="analysis">
        <div><h2 style={{ margin: 0 }}>날씨·고장</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>+24% = 보통 역 대비 · <VChip v="잦음" /> <VChip v="드묾" /> 확실 · <VChip v="차이 모름" /> 우연 가능 · {dotDate(meta.from)} ~ {dotDate(meta.to)} · 가상 기록</p></div>
        <div className="filters an-filters">
          {sel("group", "종류", "모든 종류", meta.groups.map(g => [g, g]))}
          {sel("code", "부품", "모든 부품", codes.map(c => [c.code, c.name]))}
          {sel("season", "계절", "모든 계절", meta.seasons.map(x => [x, `${x} (${SEASON_MONTHS[x] || ""})`]))}
          {sel("months", "달", "모든 달", Array.from({ length: 12 }, (_, i) => [String(i + 1), (i + 1) + "월"]))}
          <button type="button" className="btn ghost" disabled={!AN_KEYS.some(k => view[k])} title="종류·부품·계절·달을 모두 처음(전체)으로" onClick={() => go({ name: "analysis", ast: view.ast })}>초기화</button>
        </div>
        {w && <Conclusions rank={rank} w={w} />}
        <LocPanel loc={loc} wkey={wx} selSt={st} view={view} />
        <div className="panel">
          <div className="headrow"><h3>역별 고장</h3><span className="small muted">보통 역 대비 · 진한 막대 = 확실 · 클릭 = 역 상세</span></div>
          <StationCols stations={rank.stations} selSt={st} lim={maxR} view={view} />
          <details className="more"><summary className="small">표로 보기</summary>
            {anTable(["순위", "역", "보통 역보다", <span className="small muted">점선 = 보통</span>, "판정"], rank.stations.map((s, i) => (
              <tr key={s.station_id} className="prow" tabIndex={0} aria-selected={s.station_id === st} {...keyClick(() => pickSt(view, s.station_id))}>
                <td className="num">{i + 1}</td><td><b>{s.station_name}</b></td><td className="num" title={tipOf(s)}><b>{xr(s.ratio)}</b></td><td><RatioBar r={s.ratio} lo={s.lo} hi={s.hi} max={Math.max(2, ...rank.stations.map(x => x.hi || 0))} /></td><td><VChip v={s.verdict} /></td></tr>)))}
            <details className="more"><summary className="small">역의 날씨 점수로 설명하면(자세히)</summary>
              <p className="small muted">관측소 {rank.weather_points}곳</p>
              {anTable(["날씨", "보통 역보다", "판정"], rank.explain.map((e, i) => <tr key={i}><td>{e.label}{e.kind !== "env" && <> <span className="small muted">(높은 역: {(e.top || []).join("·")})</span></>}</td>
                <td className="num" title={tipOf(e)}><b>{xr(e.rr)}</b></td><td><VChip v={e.verdict} /></td></tr>))}
            </details>
          </details>
        </div>
        {w && <WhenPanels w={w} where="노선 전체" />}
        <PwPanel key={nonce} pw={pw} view={view} />
        {sd && <StationPanel sd={{ ...sd, view }} />}
        {!st && <CoastPanel c={rank.coast} />}
        <details className="more panel an-rest"><summary><b>더 보기</b> </summary>
          <AnParts key={nonce} view={view} />
          {w && <div className="panel"><div className="headrow"><h3>역 × 달</h3><span className="small muted">빨강 = 많음 · 파랑 = 적음</span></div>
            <div className="scroll"><table className="hgrid heat"><tbody><tr><th>역</th>{Array.from({ length: 12 }, (_, i) => <th key={i}>{i + 1}월</th>)}</tr>
              {(w.heatmap || []).map(r => <tr key={r.station_id}><td><button type="button" className="linkbtn" style={{ padding: 0 }} onClick={() => pickSt(view, r.station_id)}>{r.station_name}</button></td>{r.months.map((c, i) => <HeatCell key={i} r={c.ratio} />)}</tr>)}</tbody></table></div></div>}
        </details>
      </section>
    );
  }}</Loaded>;
}
