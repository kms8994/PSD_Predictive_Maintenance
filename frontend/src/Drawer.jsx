// 부품 상세(오른쪽 패널). 주소의 open=부품 id로 열고 닫는다(router.js openPart·closePart) — 뒤로 가기로도 닫힌다
import { useEffect, useRef, useState } from "react";
import { api, catalog, dotDate, pct, yr } from "./shared.js";
import { go, closePart } from "./router.js";
import { Pill, JPill, JUDGE, CmpBars, ActText } from "./ui.jsx";

const SRC = {
  dcm: [["Nichicon 콘덴서 수명 계산기", "https://www.nichicon.com/en-us/design-support/lifetime-calculator/"], ["Norris-Landzberg 납땜 피로", "https://accendoreliability.com/norris-landzberg-solder-joint-fatigue/"], ["Peck 습도 모델", "https://metricgate.com/docs/peck-temperature-humidity-bias/"]],
  humid: [["Peck 습도 모델", "https://metricgate.com/docs/peck-temperature-humidity-bias/"]],
  motor: [["NSWC-98 식 14-4 권선 온도 계수", "https://everyspec.com/USN/NSWC/NSWC-98_RELIABILITY_HDBK_SEP1998_55321/"]],
};
// 처음 보는 담당자에게 상태별로 무엇을 하면 되는지 한 줄(2026-12-18)
const TODO = {
  빨강: "6개월 안에 고장 날 가능성이 큽니다. 다음 점검 때 가장 먼저 확인하고, 교체할 부품을 미리 준비하세요.",
  노랑: "다음 정기 점검 때 함께 확인하세요.",
  초록: "지금은 따로 챙기지 않아도 됩니다.",
};
const Src = ({ list }) => <ol className="src">{list.map(x => <li key={x[1]}><a href={x[1]} target="_blank" rel="noopener">{x[0]}</a></li>)}</ol>;

function PartPanel({ p, view }) {
  const { part, cycle, status, weather_basis, history, calibration: cal } = p;
  // 축은 이 부품의 실제 값(+10년 기준선)이 항상 안에 들어오도록 매번 계산한다
  const rvals = [cycle.lo_years, cycle.hi_years, cycle.base_years, 10];
  const rpad = Math.max((Math.max(...rvals) - Math.min(...rvals)) * 0.15, 0.5);
  const lo = Math.max(0, Math.floor((Math.min(...rvals) - rpad) * 2) / 2);
  const hi = Math.ceil((Math.max(...rvals) + rpad) * 2) / 2;
  const pos = x => ((Math.min(Math.max(x, lo), hi) - lo) / (hi - lo) * 100).toFixed(2) + "%";
  const range = (cycle.judgment === "날씨무관" || cycle.judgment === "공식없음") ? null : <>
    <div className="rangebar" aria-hidden="true"><div className="track"></div><div className="band" style={{ left: pos(cycle.lo_years), width: `calc(${pos(cycle.hi_years)} - ${pos(cycle.lo_years)})` }}></div><div className="tick" style={{ left: pos(10) }}></div><div className="base" style={{ left: pos(cycle.base_years) }}></div></div>
    <div className="rangeaxis"><span>{yr(lo)}</span><span>{yr(hi)}</span></div>
    <p className="small muted">고장 원인(부식·노화 등)이 각각 얼마나 차지한다고 가정하느냐에 따라 {yr(cycle.lo_years)}–{yr(cycle.hi_years)}까지 달라집니다 · 세로선 = 제조사 권장 10년</p>
  </>;
  let basis;
  if (!weather_basis) {
    basis = cycle.judgment === "공식없음" ? null : <>
      <p>{JUDGE.날씨무관[2]}{part.part_type_code === "PSC" ? " 종합제어반은 실내 설비입니다." : ""}</p>
      <ol className="src"><li>NSWC-98 기계부품 신뢰성 핸드북: 벨트 장 없음, 베어링 계수에 날씨 입력 없음 — <a href="https://everyspec.com/USN/NSWC/NSWC-98_RELIABILITY_HDBK_SEP1998_55321/" target="_blank" rel="noopener">EverySpec</a></li></ol>
    </>;
  } else {
    const wb = weather_basis;
    // 권장 주기 = 10년 ÷ Σ(비중 × 열화 속도). 비중은 기본값(문자열 맨 앞 %), 열화 속도는 24개 역 평균 날씨 대비
    const formula = `10년 ÷ (${wb.causes.map(c => `${c.name} ${parseFloat(c.weight_default)}% × ${c.af.toFixed(2)}`).join(" + ")}) ≈ ${yr(cycle.base_years)}`;
    basis = <>
      <div className="formula">{formula}</div>
      <p className="small muted">열화 속도 = 이 역 날씨에서 그 원인이 24개 역 평균 날씨보다 몇 배 빨리 진행되는지(1보다 크면 빨리 닳음). 날마다 계산해 평균 낸 값이라, 평균 날씨가 비슷해도 습하거나 더운 날이 몰리면 1보다 크게 나옵니다.</p>
      <div className="scroll"><table><tbody><tr><th>날씨(기상 관측소 실측 평균)</th><th>이 역({wb.observatory})</th><th>24개 역 평균</th></tr>
        <tr><td>연평균 기온</td><td className="num">{wb.station_climate.T.toFixed(1)}°C</td><td className="num">{wb.reference_climate.T.toFixed(1)}°C</td></tr>
        <tr><td>평균 습도</td><td className="num">{wb.station_climate.RH.toFixed(1)}%</td><td className="num">{wb.reference_climate.RH.toFixed(1)}%</td></tr>
        <tr><td>평균 일교차</td><td className="num">{wb.station_climate.DT.toFixed(1)}°C</td><td className="num">{wb.reference_climate.DT.toFixed(1)}°C</td></tr></tbody></table></div>
      <details className="more"><summary>원인별 열화 속도와 비중</summary><div className="scroll"><table><tbody><tr><th>고장 원인</th><th>날씨 변수</th><th>열화 속도(평균 대비)</th><th>비중 기본값(범위)</th></tr>
        {wb.causes.map(r => <tr key={r.name}><td>{r.name}</td><td>{r.variable}</td><td className="num">{r.af.toFixed(2)}배</td><td className="num">{r.weight_default}</td></tr>)}</tbody></table></div></details>
      <Src list={SRC[part.formula] || []} />
    </>;
  }
  // 나이는 마지막 교체일(점검·수리는 안 셈)부터, 교체 기록이 없으면 PSD 설치일부터 센다
  const lastRep = history.find(r => r.action === "full");
  const fromRep = !!(lastRep && lastRep.replaced_on === p.install_date);
  const onStation = view.name === "station" && view.st === part.station_id;
  // 출발값 이름: 날씨 공식이 있는 부품(모터·DCU)만 "날씨로 계산한 값", 나머지는 제조사 권장 10년
  const startLabel = weather_basis ? "날씨로 계산한 값" : "제조사 권장";
  return <>
    <div className="drawer-h">
      <div><span className="small muted">{part.station_name} · {part.door_label}</span><h2 id="dw-title">{part.part_name}</h2><div className="legend"><Pill s={status} /></div></div>
      <button className="xbtn" type="button" aria-label="닫기" onClick={closePart}>×</button>
    </div>
    <div className="drawer-b">
      <div className="duebox">
        <span className="small muted">앞으로 6개월 안에 고장 날 가능성</span>
        <span className="big" style={status === "빨강" ? { color: "var(--red)" } : undefined}>{pct(p.prob)}</span>
        <span className="small muted">쓴 지 {yr(p.age)}({fromRep ? "마지막 교체" : "설치"} {dotDate(p.install_date)}부터) · 이 역 같은 부품은 보통 {yr(p.cycle_years)}쯤 버팁니다</span>
      </div>
      {status === "확인_필요" ? <p className="small">이 부품은 전 역 고장 기록이 {cal ? cal.type_failures : 0}건뿐이라 수명을 아직 믿기 어렵습니다(기록 부족). 기록이 쌓이면 자동으로 바뀝니다.</p>
        : <p className="small"><b>할 일:</b> {TODO[status]}</p>}
      <section className="panel"><h3>이 부품의 교체·점검 이력 <span className="small muted">{part.door_label}</span></h3>
        {history.length ? <div className="list">{history.map((r, i) => <div key={i} className="row" style={{ cursor: "default" }}><span className="pill s-check">{catalog.reasons[r.reason]}</span>
          <span className="what">{dotDate(r.replaced_on)} · <ActText r={r} /></span><span className="small muted">{r.created_by || ""}</span></div>)}</div> : <p className="muted small">기록 없음</p>}</section>
      {/* 2026-12-18: 수명 계산 설명(버티는 기간·날씨 수명)은 처음 보는 담당자에겐 너무 많아 한 번 더 접었다 */}
      <details className="more panel"><summary><b>수명은 어떻게 계산했나요?</b> <span className="small muted">이 역 보통 {yr(p.cycle_years)}</span></summary>
      <section className="panel">
        <h3>이 역에서 보통 버티는 기간</h3>
        <div className="cycle"><span className="big">{yr(p.cycle_years)}</span>{cal && cal.failures ? <span className="pill s-info">이 역 고장 {cal.failures}건으로 배움</span> : <span className="pill s-check">아직 고장 기록 없음</span>}{cal && cal.manual_years ? <span className="pill s-amber">담당자가 정한 수명</span> : null}</div>
        {cal && <CmpBars rows={[[startLabel, cal.formula_years, "b0"], ["기록으로 배운 값", cal.years, "b1"]]} refs={[[10, "권장 10년"]]} aria="처음 값과 기록으로 배운 값 비교" />}
        {cal && cal.capped && <p className="small muted">계산상 {yr(cal.raw_years)}이지만, 여기엔 제조사 권장 10년까지만 적습니다(가능성 계산엔 계산값을 씁니다).</p>}
        <p className="small">{cal && cal.failures
          ? <>처음엔 {startLabel}({yr(cal.formula_years)})에서 출발해, 이 역 {part.part_name} 고장 {cal.failures}건을 보고 고친 값이 <b>{yr(p.cycle_years)}</b>입니다. 대략 {yr(cal.lo_years)} ~ {yr(cal.hi_years)} 사이이고, 기록이 쌓일수록 좁아집니다.</>
          : <>이 역에는 아직 고장 기록이 없어 {startLabel}({yr(cal ? cal.formula_years : p.cycle_years)})을 씁니다. 고장이 기록되면 그에 맞춰 바뀝니다.</>}</p>
        <p className="small muted">문마다 따로가 아니라 이 역 {part.part_name} 전체의 기록으로 함께 정합니다 — 한 문에서 고장이 나면 같은 역 같은 부품 모두의 가능성이 조금씩 바뀝니다. 수리는 나이를 그대로, 교체는 새것으로 셉니다.</p>
        {cal && <details className="more"><summary className="small">계산 자세히</summary><ul className="small muted" style={{ margin: 0, paddingLeft: 20 }}>
          <li>처음 값을 출발점(사전값)으로 두고, 정비 기록으로 와이블 수명 분포를 베이지안 갱신합니다(지금 기록 비중 약 {Math.round(cal.data_share * 100)}%).</li>
          <li>형상모수 β = <b>{cal.shape.toFixed(2)}</b> (80% {cal.shape_lo.toFixed(2)}~{cal.shape_hi.toFixed(2)}): 오래 쓸수록 고장 위험이 얼마나 빨리 커지는지. 1에 가까우면 우연 고장, 3 근처면 마모 고장입니다.</li>
          <li>공식 치우침 κ = <b>×{cal.bias.toFixed(2)}</b>: 전 역 기록으로 볼 때 처음 값을 몇 배로 잡았어야 했는지.</li>
          <li>80% 범위 {yr(cal.lo_years)} ~ {yr(cal.hi_years)} · 반영한 고장 {cal.failures}건 · 지켜본 기간 {cal.observed_years.toLocaleString()}년(부품 기간 합)</li></ul></details>}
      </section>
      <section className="panel">
        <div className="headrow"><h3>{weather_basis ? `날씨로 계산한 수명 ${yr(cycle.base_years)}` : "날씨 영향"}</h3><JPill j={cycle.judgment} /></div>
        <p className="small">{weather_basis
          ? `이 부품은 습도·기온·일교차에 따라 빨리 닳는 원인이 있어, 이 역 가까운 기상 관측소(${weather_basis.observatory})의 실제 날씨로 제조사 권장 10년을 줄이거나 늘렸습니다. ${JUDGE[cycle.judgment][2]}`
          : cycle.judgment === "공식없음" ? "날씨 계산 공식이 없는 부품이라, 습기·더위·추위·바람이 수명에 주는 영향을 고장 기록으로 배웁니다. 부품별로 얼마나 배웠는지는 \"기준\" 탭의 \"날씨가 수명에 주는 영향\"에서 봅니다."
          : JUDGE.날씨무관[2]}</p>
        {weather_basis ? <details className="more"><summary>계산 자세히(공식·날씨·원인별 비중·출처)</summary>{range}{basis}</details> : basis}
      </section>
      </details>
      {!onStation && <button className="linkbtn" onClick={() => go({ name: "station", st: part.station_id, ...(part.door_id ? { door: part.door_id } : {}) })}>{part.station_name} 역 상세로 ›</button>}
    </div>
  </>;
}

export default function Drawer({ view }) {
  const id = view.open;
  const [s, setS] = useState({ id: null, p: null, err: null });
  const box = useRef(null);
  useEffect(() => {
    document.documentElement.classList.toggle("noscroll", !!id);
    if (!id) return;
    let alive = true;  // 그사이 다른 부품을 열었으면 늦게 온 응답은 버린다
    setS({ id, p: null, err: null });
    api(`/api/parts/${id}`).then(p => alive && setS({ id, p, err: null }), e => alive && setS({ id, p: null, err: e.message || String(e) }));
    return () => { alive = false; };
  }, [id]);
  useEffect(() => {
    if (!id) return;
    const key = e => { if (e.key === "Escape") closePart(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [id]);
  // 다 받으면 맨 위로, 닫기 버튼에 포커스
  useEffect(() => {
    if (!id || !box.current) return;
    box.current.scrollTop = 0;
    box.current.querySelector(".xbtn")?.focus();
  }, [s]);  // eslint-disable-line react-hooks/exhaustive-deps
  const head = t => <div className="drawer-h"><b id="dw-title">{t}</b><button className="xbtn" type="button" aria-label="닫기" onClick={closePart}>×</button></div>;
  return <>
    <div className="scrim" hidden={!id} onClick={closePart}></div>
    <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="dw-title" hidden={!id} ref={box}>
      {id && (s.p && s.id === id ? <PartPanel p={s.p} view={view} />
        : s.err && s.id === id ? <>{head("불러오지 못했습니다")}<div className="drawer-b"><p className="small muted">{s.err}</p></div></>
        : head("불러오는 중…"))}
    </aside>
  </>;
}
