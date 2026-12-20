// 고장분석: 거르기 → 역 위치 × 날씨 × 고장 → 역별 고장 막대 → 언제(달별, 역을 누르면 그 역)
// 2026-12-20 요일별은 뺌(사용자 — 없어도 된다)
// 2026-12-18 그래프만 남김 — 요약 카드와 표(날씨별·부품 × 날씨·바닷가·역 상세·날씨 점수·역 × 달)는 화면과 코드에서 뺐다(git 이력에 있음)
import { useEffect } from "react";
import { api, dotDate, catalog } from "../shared.js";
import { go, replaceView, AN_KEYS } from "../router.js";
import { Loaded, useLoad, keyClick, tip } from "../ui.jsx";

const anQs = view => {
  const q = new URLSearchParams();
  AN_KEYS.forEach(k => { if (view[k]) q.set(k, view[k]); });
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
// 범위·건수는 숫자에 마우스를 올리면(자세히 보고 싶은 사람만)
const tipOf = (r, extra = "") => r ? `범위 ${rng(r)}${r.obs != null ? ` · 실제 ${r.obs}건` : ""}${r.exp != null ? ` · 보통 ${r.exp}건` : ""}${extra}` : "";
// 2026-12-18 그래프 정리: 많음 = 빨강, 적음 = 파랑(빨강·초록은 색약이면 구분이 어렵다).
// "확실한 차이"만 진하게·숫자를 달고, 나머지는 흐리게(숫자는 마우스를 올리면)
const MORE = "var(--red)", LESS = "var(--accent)";
const sureOf = it => it && (it.verdict ? it.verdict === "잦음" || it.verdict === "드묾" : (it.lo != null && it.lo > 1) || (it.hi != null && it.hi < 1));
// 달별: 가운데 선 = 보통, 위(빨강) = 고장 많음, 아래(파랑) = 적음(2026-12-18 — 0부터 그리면 −10%인 달도 막대가 꽉 차 보였다)
function BarsSvg({ items, label }) {  // items: [{label, ratio, lo, hi, obs, exp}]
  const W = 900, H = 170, L = 40, T = 14, B = 22, n = items.length, bw = (W - L - 6) / n, ph = H - T - B, mid = T + ph / 2;
  const dev = Math.max(0.25, ...items.map(it => it.ratio == null ? 0 : Math.abs(it.ratio - 1)));
  const lim = Math.ceil(dev * 4) / 4;  // 25% 단위로 올림
  const y = r => mid - Math.max(-1, Math.min(1, ((r ?? 1) - 1) / lim)) * ph / 2;
  const pl = v => (v > 0 ? "+" : "−") + Math.round(Math.abs(v) * 100) + "%";
  return (
    <svg className="anbars" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <text x={L - 6} y={T + 4} className="ax" textAnchor="end">{pl(lim)}</text><text x={L - 6} y={T + ph} className="ax" textAnchor="end">{pl(-lim)}</text>
      {items.map((it, i) => {
        const x0 = L + i * bw + bw * 0.18, w = bw * 0.64, r = it.ratio, yr = y(r), sure = sureOf(it);
        return <g key={i}>
          {r != null && <rect x={x0} y={Math.min(yr, mid)} width={w} height={Math.max(1, Math.abs(yr - mid))} fill={r >= 1 ? MORE : LESS} opacity={sure ? 0.9 : 0.35} rx="2" />}
          {sure && <text x={x0 + w / 2} y={r >= 1 ? yr - 4 : yr + 12} textAnchor="middle" className="ax" style={{ fontWeight: 700, fill: "var(--ink)" }}>{xr(r)}</text>}
          <text x={x0 + w / 2} y={H - 6} textAnchor="middle" className="ax">{it.label}</text>
          <rect x={L + i * bw} y={T} width={bw} height={ph} fill="transparent"><title>{`${it.label}: 보통보다 ${xr(r)}${sure ? "" : " (우연일 수 있음)"} · ${tipOf(it)}`}</title></rect></g>;
      })}
      <line x1={L} x2={W - 6} y1={mid} y2={mid} stroke="var(--muted)" strokeWidth="1.5" /><text x={L - 6} y={mid + 4} className="ax" textAnchor="end">보통</text>
    </svg>
  );
}

// 언제: 달별 막대(2026-12-11 seungwoo/preview "시기·환경별 고장"에서 가져옴). back이 있으면 역 하나를 보는 중
function WhenPanels({ w, where, back }) {
  const months = w.by_month.map(m => ({ ...m, label: m.key + "월" }));
  return (
    <div className="panel">
      <div className="headrow"><h3>언제 많이 고장 나나 — {where}</h3>{back ? <button type="button" className="linkbtn" onClick={back}>전체 역으로</button> : <span className="small muted">고장 {w.obs.toLocaleString()}건</span>}</div>
      <h4 className="anh">달별 <span className="small muted" style={{ fontWeight: 400 }}>진한 막대 = 확실한 차이</span></h4>
      <div className="locscroll monscroll"><BarsSvg items={months} label="달별 고장 비율" /></div>
    </div>
  );
}

// 역별 고장: 노선 순서, 가운데 선 = 보통, 위 = 많음(빨강)·아래 = 적음(파랑). 로그 눈금, 확실한 역만 진하게·숫자. 막대 클릭 = 그 역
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
        const sure = s.verdict === "잦음" || s.verdict === "드묾", col = r >= 1 ? MORE : LESS, sel = s.station_id === selSt;
        const label = `${s.station_name} 보통 역보다 ${xr(r)} · ${(VERDICT[s.verdict] || [s.verdict])[0]} · ${tipOf(s)}`;
        // 2026-12-18: 숫자는 확실한 역에만(모든 막대에 숫자를 달면 읽히지 않는다), 범위 선은 마우스를 올리면 나오는 글로
        return <g key={s.station_id}>
          {sel && <rect x={L + bw * i} y={T} width={bw} height={ph} fill="var(--accent-soft)" />}
          {r != null && <rect x={cx - w / 2} y={Math.min(yr, mid)} width={w} height={Math.max(1, Math.abs(yr - mid))} rx="2" fill={col} opacity={sure ? 0.9 : 0.35} />}
          {sure && <text className="ax" x={cx} y={r >= 1 ? yr - 6 : yr + 15} textAnchor="middle" style={{ fontWeight: 700, fill: "var(--ink)" }}>{xr(r)}</text>}
          <text className="lab" transform={`translate(${cx + 5},${T + ph + 26}) rotate(-45)`} textAnchor="end" style={{ fontSize: 13, ...(sel ? { fontWeight: 700 } : {}) }}>{s.station_name}</text>
          <rect className="hit" x={L + bw * i} y={T - 4} width={bw} height={ph + 8} tabIndex={0} role="button" aria-label={label} {...keyClick(() => pickSt(view, s.station_id))}><title>{label}</title></rect>
        </g>;
      })}
    </svg></div>
  );
}

// ---------- 역 위치 × 날씨 × 고장(2026-11-30, psd/analysis.py location_weather) ----------
// x = 역(노선 순서), 위 = 고장 건수, 아래 = 그 역 날씨. 축 두 개를 한 그래프에 겹치지 않는다 — 눈금을 어떻게 잡느냐에 따라
// 관계가 있어 보이기도 없어 보이기도 해서, 역 칸을 같이 쓰는 그래프 두 개를 위아래로 붙인다. 종합 = 날씨 5가지를 줄마다 색으로.
// 2026-12-18: 처음엔 날씨 하나(습도)만 — 다섯 줄을 겹친 것은 맨 끝 "종합"으로(2026-12-20 이름 "모두 겹쳐" → "종합")
const LOC_ORDER = ["humid", "temp", "rain", "cond", "wind", "all"];
const LOC_SHORT = { all: "종합", humid: "습도", temp: "기온", rain: "강수량", cond: "결로", wind: "풍속" };
const fmtW = (m, v) => v == null ? "-" : Number(v).toFixed(m.decimals) + (m.unit === "%" || m.unit === "℃" ? m.unit : " " + m.unit);
function niceTicks(max, n = 4) {
  max = Math.max(max, 1);
  const raw = max / n, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(k => k * p).find(s => s >= raw);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => +(i * step).toFixed(6));
}
// 바다·하천 인접 역 칸: 연한 물결 무늬(2026-12-20 — 단색 바탕은 막대·선과 헷갈렸다)
const WavePattern = ({ id }) => <pattern id={id} width="16" height="8" patternUnits="userSpaceOnUse">
  <rect width="16" height="8" className="wave-bg" /><path d="M0 5 Q4 2 8 5 T16 5" className="wave-ln" /></pattern>;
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
      {/* 평균 값은 범례에 적는다(2026-12-20 — 그래프 안 글자가 선·점과 겹쳤다) */}
      {mm.mean != null && <line x1={L} x2={W - R} y1={yy(mm.mean)} y2={yy(mm.mean)} stroke="var(--sref)" strokeDasharray="4 4" />}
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
      {ends.map(e => <text key={e.mm.key} className="lab" x={W - R + 8} y={e.y + 4} style={{ fontSize: 12, fontWeight: 700 }}><tspan fill={`var(--wx-${e.mm.key})`}>━</tspan> {LOC_SHORT[e.mm.key]}</text>)}
    </>;
  };
  const lower = key === "all" ? combined() : m ? plot(m, y2top, H2) : null;
  // 마우스 올림(2026-12-01): 막대 쪽 = 고장 상자, 선 쪽 = 점 위에 날씨 값만(종합은 5가지를 상자로)
  const midY = y1bot + GAP / 2;
  return (
    <div className="lc locscroll"><svg viewBox={`0 0 ${W} ${Htot}`} role="img" aria-label={`역별 고장 건수와 ${key === "all" ? "날씨 5가지" : m ? m.label : ""}`}>
      <defs><WavePattern id="an-wave" /></defs>
      {st.map((s, i) => s.near_water ? <rect key={i} x={(L + colW * i).toFixed(1)} y={T} width={(colW + 0.5).toFixed(1)} height={y2bot - T + 4} fill="url(#an-wave)" /> : null)}
      {ticks.map((t, k) => <g key={k}><line className="grid" x1={L} x2={W - R} y1={y1(t)} y2={y1(t)} /><text className="ax" x={L - 6} y={y1(t) + 4} textAnchor="end">{t}{k === ticks.length - 1 ? "건" : ""}</text></g>)}
      {st.map((s, i) => s.obs > 0 ? <path key={i} d={barPath(cx(i) - bw / 2, y1(s.obs), bw, y1bot - y1(s.obs))} fill="var(--fbar)" opacity={dim(i, 0.35)} /> : null)}
      <line x1={L} x2={W - R} y1={y1bot} y2={y1bot} stroke="var(--muted)" />
      {lower}
      {st.map((s, i) => <text key={i} className="ax" transform={`translate(${cx(i)},${y2bot + 12}) rotate(-45)`} textAnchor="end" style={{ fontSize: 12.5, ...(s.station_id === selSt ? { fontWeight: 700, fill: "var(--ink)" } : {}) }}>{s.station_name}</text>)}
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
function LocPanel({ loc, wkey: key, selSt, view }) {
  if (!loc || !loc.measures.length) return null;
  const m = loc.measures.find(x => x.key === key);
  return (
    <div className="panel" id="an-loc">
      <div className="headrow"><h3>위치·기상별 고장 발생 상관관계 분석</h3>
        {/* 날씨 고르기: 다시 불러오지 않고 그래프만 바꾼다(주소에는 남긴다) */}
        <div className="seg" role="group" aria-label="날씨 고르기">{LOC_ORDER.map(k => <button key={k} type="button" className="segbtn" aria-pressed={k === key} onClick={() => replaceView({ ...view, wx: k === "humid" ? undefined : k })}>{LOC_SHORT[k]}</button>)}</div></div>
      <div id="an-loc-body" className="lc">
        <div className="lockey small muted"><span><i className="kbar"></i>고장 건수</span>
          <span>{key === "all" ? <>날씨(평균 = 100): {loc.measures.map(x => <span key={x.key}><i className="kline" style={{ borderColor: `var(--wx-${x.key})` }}></i>{LOC_SHORT[x.key]} </span>)}</>
            : <><i className="kdot" style={{ background: `var(--wx-${key})` }}></i>{m ? m.label : ""}({m ? m.unit : ""}) · 점선 = 평균{m && m.mean != null ? " " + fmtW(m, m.mean) : ""}</>}</span>
          <span><svg className="kcoast" width="18" height="12" aria-hidden="true"><defs><WavePattern id="an-wave-k" /></defs><rect width="18" height="12" fill="url(#an-wave-k)" stroke="var(--line)" /></svg>바다·하천 인접</span></div>
        <LocChart loc={loc} wkey={key} selSt={selSt} view={view} />
      </div>
      <p className="small muted" style={{ margin: "8px 0 0" }}>막대를 누르면 그 역 달별</p>
    </div>
  );
}

const SEASON_MONTHS = { 봄: "3~5월", 여름: "6~8월", 가을: "9~11월", 겨울: "12~2월" };
export default function AnalysisView({ view, nonce }) {
  const load = useLoad(async () => {
    const qs = anQs(view);
    const [meta, rank, loc] = await Promise.all([api("/api/analysis/meta"), api("/api/analysis/stations" + qs), api("/api/analysis/location" + qs)]);
    const st = view.ast && rank.stations.some(s => s.station_id === view.ast) ? view.ast : null;
    const [w, sd] = await Promise.all([st ? null : api("/api/analysis/when" + qs), st ? api(`/api/analysis/stations/${st}` + qs) : null]);
    return { meta, rank, loc, st, w, sd };
  }, [nonce]);
  // 역을 고르면 그 역의 달별로 내려 준다(거르기만 바꾼 것이면 그대로)
  useEffect(() => {
    if (!load.data || !view.ast || view.keep) return;
    const el = document.getElementById("an-st");
    if (el) el.scrollIntoView({ block: "start" });
  }, [load.data]);  // eslint-disable-line react-hooks/exhaustive-deps
  return <Loaded load={load}>{({ meta, rank, loc, st, w, sd }) => {
    const wx = LOC_ORDER.includes(view.wx) ? view.wx : "humid";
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
        <div><h2 style={{ margin: 0 }}>고장분석</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>평소 대비 고장 증감(%) · {dotDate(meta.from)} ~ {dotDate(meta.to)} 기록{catalog.dummy ? " (가상)" : ""}</p></div>
        <div className="filters an-filters">
          {sel("group", "종류", "모든 종류", meta.groups.map(g => [g, g]))}
          {sel("code", "부품", "모든 부품", codes.map(c => [c.code, c.name]))}
          {sel("season", "계절", "모든 계절", meta.seasons.map(x => [x, `${x} (${SEASON_MONTHS[x] || ""})`]))}
          {sel("months", "달", "모든 달", Array.from({ length: 12 }, (_, i) => [String(i + 1), (i + 1) + "월"]))}
          <button type="button" className="btn ghost" disabled={!AN_KEYS.some(k => view[k])} title="종류·부품·계절·달을 모두 처음(전체)으로" onClick={() => go({ name: "analysis", ast: view.ast })}>초기화</button>
        </div>
        <LocPanel loc={loc} wkey={wx} selSt={st} view={view} />
        <div className="panel">
          <div className="headrow"><h3>역별 고장</h3><span className="small muted">진한 막대 = 확실한 차이 · 누르면 그 역</span></div>
          <StationCols stations={rank.stations} selSt={st} lim={maxR} view={view} />
        </div>
        {w && <WhenPanels w={w} where="노선 전체" />}
        {sd && <div id="an-st"><WhenPanels w={sd.when} where={sd.detail.station_name} back={() => pickSt(view, null)} /></div>}
      </section>
    );
  }}</Loaded>;
}
