// 부품 상세(오른쪽 패널). 주소의 open=부품 id로 열고 닫는다(router.js openPart·closePart) — 뒤로 가기로도 닫힌다
import { useEffect, useRef, useState } from "react";
import { api, catalog, dotDate, pct, yr } from "./shared.js";
import { go, closePart } from "./router.js";
import { Pill, JPill, JUDGE, ActText, WxTag } from "./ui.jsx";

const SRC = {
  dcm: [["Nichicon 콘덴서 수명 계산기", "https://www.nichicon.com/en-us/design-support/lifetime-calculator/"], ["Norris-Landzberg 납땜 피로", "https://accendoreliability.com/norris-landzberg-solder-joint-fatigue/"], ["Peck 습도 모델", "https://metricgate.com/docs/peck-temperature-humidity-bias/"]],
  humid: [["Peck 습도 모델", "https://metricgate.com/docs/peck-temperature-humidity-bias/"]],
  motor: [["NSWC-98 식 14-4 권선 온도 계수", "https://everyspec.com/USN/NSWC/NSWC-98_RELIABILITY_HDBK_SEP1998_55321/"]],
};
// 처음 보는 담당자에게 상태별로 무엇을 하면 되는지 한 줄(2026-12-18)
const TODO = {
  빨강: "다음 점검 때 먼저 확인 · 교체 부품 준비",
  노랑: "다음 정기 점검 때 함께 확인",
  초록: "지금은 따로 챙길 것 없음",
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
    <p className="small muted">원인 비중 가정에 따라 {yr(cycle.lo_years)}–{yr(cycle.hi_years)} · 세로선 = 권장 10년</p>
  </>;
  let basis;
  if (!weather_basis) {
    basis = cycle.judgment === "공식없음" ? null
      : <ol className="src"><li>근거: NSWC-98 기계부품 신뢰성 핸드북(날씨 입력 없음){part.part_type_code === "PSC" ? " · 종합제어반 = 실내 설비" : ""} — <a href="https://everyspec.com/USN/NSWC/NSWC-98_RELIABILITY_HDBK_SEP1998_55321/" target="_blank" rel="noopener">EverySpec</a></li></ol>;
  } else {
    const wb = weather_basis;
    // 권장 주기 = 10년 ÷ Σ(비중 × 열화 속도). 비중은 기본값(문자열 맨 앞 %), 열화 속도는 24개 역 평균 날씨 대비
    const formula = `10년 ÷ (${wb.causes.map(c => `${c.name} ${parseFloat(c.weight_default)}% × ${c.af.toFixed(2)}`).join(" + ")}) ≈ ${yr(cycle.base_years)}`;
    basis = <>
      <div className="formula">{formula}</div>
      <p className="small muted">열화 속도 = 24개 역 평균 대비 닳는 속도(1 초과 = 빠름)</p>
      <div className="scroll"><table><tbody><tr><th>날씨(관측 평균)</th><th>이 역({wb.observatory})</th><th>24개 역 평균</th></tr>
        <tr><td>연평균 기온</td><td className="num">{wb.station_climate.T.toFixed(1)}°C</td><td className="num">{wb.reference_climate.T.toFixed(1)}°C</td></tr>
        <tr><td>평균 습도</td><td className="num">{wb.station_climate.RH.toFixed(1)}%</td><td className="num">{wb.reference_climate.RH.toFixed(1)}%</td></tr>
        <tr><td>평균 일교차</td><td className="num">{wb.station_climate.DT.toFixed(1)}°C</td><td className="num">{wb.reference_climate.DT.toFixed(1)}°C</td></tr></tbody></table></div>
      <div className="scroll"><table><tbody><tr><th>고장 원인</th><th>날씨 변수</th><th>열화 속도</th><th>비중(범위)</th></tr>
        {wb.causes.map(r => <tr key={r.name}><td>{r.name}</td><td>{r.variable}</td><td className="num">{r.af.toFixed(2)}배</td><td className="num">{r.weight_default}</td></tr>)}</tbody></table></div>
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
        <span className="small muted">6개월 내 고장 가능성</span>
        <span className="big" style={status === "빨강" ? { color: "var(--red)" } : undefined}>{pct(p.prob)}</span>
        <span className="small muted">사용 {yr(p.age)}({fromRep ? "마지막 교체" : "설치"} {dotDate(p.install_date)}부터) · 이 역 같은 부품 평균 수명 약 {yr(p.cycle_years)}</span>
        {cal && Math.abs(cal.wx_pct) >= 3 && <span className="small">날씨 영향: <WxTag c={cal} /> <span className="muted">(평균 날씨 역 대비)</span></span>}
      </div>
      {status === "확인_필요" ? <p className="small">기록 부족 · 전 역 고장 기록 {cal ? cal.type_failures : 0}건 → 수명 신뢰 낮음 · 기록이 쌓이면 자동 갱신</p>
        : <p className="small"><b>할 일:</b> {TODO[status]}</p>}
      <section className="panel"><h3>이 부품의 교체·점검 이력 <span className="small muted">{part.door_label}</span></h3>
        {history.length ? <div className="list">{history.map((r, i) => <div key={i} className="row" style={{ cursor: "default" }}><span className="pill s-check">{catalog.reasons[r.reason]}</span>
          <span className="what">{dotDate(r.replaced_on)} · <ActText r={r} /></span><span className="small muted">{r.created_by || ""}</span></div>)}</div> : <p className="muted small">기록 없음</p>}</section>
      {/* 2026-12-18: 수명 계산 설명(버티는 기간·날씨 수명)은 처음 보는 담당자에겐 너무 많아 한 번 더 접었다 */}
      <details className="more panel"><summary><b>수명 계산 방법</b> <span className="small muted">평균 수명 {yr(p.cycle_years)}</span></summary>
      <section className="panel">
        <h3>이 역 평균 수명</h3>
        <div className="cycle"><span className="big">{yr(p.cycle_years)}</span>{cal && cal.manual_years ? <span className="pill s-amber">담당자가 정한 수명</span> : null}</div>
        <p className="small">{cal && cal.failures
          ? <>{startLabel} {yr(cal.formula_years)} → 이 역 고장 {cal.failures}건 반영 → <b>{yr(p.cycle_years)}</b> · 80% 범위 {yr(cal.lo_years)}~{yr(cal.hi_years)}</>
          : <>고장 기록 없음 → {startLabel} {yr(cal ? cal.formula_years : p.cycle_years)}</>}</p>
        {cal && cal.capped && <p className="small muted">계산값 {yr(cal.raw_years)} · 표시는 10년까지</p>}
        <p className="small muted">이 역 같은 부품 전체 기록으로 계산 · 수리 = 나이 유지, 교체 = 새것</p>
        {cal && <details className="more"><summary className="small">계산 자세히</summary><ul className="small muted" style={{ margin: 0, paddingLeft: 20 }}>
          <li>와이블 모델 + 베이지안 보정 · 기록 비중 {Math.round(cal.data_share * 100)}%</li>
          <li>형상 β {cal.shape.toFixed(2)} (80% {cal.shape_lo.toFixed(2)}~{cal.shape_hi.toFixed(2)}) · 1 = 우연 고장, 3 = 마모 고장</li>
          <li>처음 값 보정 κ ×{cal.bias.toFixed(2)} (전 역 기록 기준)</li>
          <li>관찰 {cal.observed_years.toLocaleString()}부품·년</li></ul></details>}
      </section>
      <section className="panel">
        <div className="headrow"><h3>{weather_basis ? `날씨 반영 수명 ${yr(cycle.base_years)}` : "날씨 영향"}</h3><JPill j={cycle.judgment} /></div>
        <p className="small">{weather_basis
          ? `${weather_basis.observatory} 관측소 날씨로 권장 10년 조정 · ${JUDGE[cycle.judgment][2]}`
          : cal && Math.abs(cal.wx_pct) >= 3 ? <>이 역 날씨: <WxTag c={cal} /> · 고장 기록으로 배운 날씨 민감도</>
          : cycle.judgment === "공식없음" ? "이 역 날씨로 수명 차이 거의 없음 · 고장 기록으로 학습"
          : JUDGE.날씨무관[2]}</p>
        {weather_basis ? <details className="more"><summary className="small">계산 자세히</summary>{range}{basis}</details> : basis}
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
        : s.err && s.id === id ? <>{head("불러오기 실패")}<div className="drawer-b"><p className="small muted">{s.err}</p></div></>
        : head("불러오는 중…"))}
    </aside>
  </>;
}
