// 역별 현황 = 첫 화면(2026-12-11, 이번 달 점검 탭을 빼고 seungwoo/preview처럼 역 탭을 첫 화면으로).
// 정비기록 기간 → 노선 상태 → 기준·점검표 → 역 목록(이름으로 찾기) 또는 역 x 부품 격자
import { useState } from "react";
import { api, catalog, dotDate, pct, openPlan, STATE } from "../shared.js";
import { Loaded, useLoad, goBtn, goRow } from "../ui.jsx";
import TrainOffer from "../TrainOffer.jsx";
import { useLink } from "../link.js";

const STALE_DAYS = 45;  // 마지막 기록이 이보다 오래되면 "새 기록 반영 필요"(한 달에 한 번 반영 기준)
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);

function Fresh({ h }) {
  const d = h.data, b = d.last_batch;
  const linked = !!(useLink() || {}).path;  // 엑셀을 연동했으면 올리기 칸이 없다 — "올리기" 대신 정비기록 탭으로(2026-12-19)
  const link = <button className="linkbtn" style={{ padding: 0, whiteSpace: "nowrap" }} {...goBtn({ name: "records" })}>{linked ? "정비기록 보기 ›" : "정비기록 올리기 ›"}</button>;
  if (!d.records) return <div className="fresh stale"><span><b>정비기록이 아직 없습니다</b> — 기록을 올려야 고장 가능성을 계산합니다.</span>{link}</div>;
  const gap = daysBetween(d.to, h.today), stale = gap > STALE_DAYS;
  // 2026-12-18 처음 보는 담당자용으로 줄임: "마지막 반영·화면에서 올림"은 정비기록 탭 업로드 이력에 있다
  return (
    <div className={"fresh" + (stale ? " stale" : "")} title={b ? `마지막으로 올린 날 ${dotDate(b.uploaded_at.slice(0, 10))}` : undefined}>
      <span>정비기록 <b>{d.records.toLocaleString()}건</b> 기준 <span className="muted">({dotDate(d.from)} ~ {dotDate(d.to)})</span>
        {stale && <><br /><span className="stale-note">최근 기록 <b>{gap}일 전</b> → {linked ? "연동 엑셀에 새 기록 필요" : "새 정비기록 필요"}</span></>}</span>
      {link}
    </div>
  );
}

const stationDot = s => !s.in_service ? "x" : s.counts.빨강 ? "r" : s.counts.노랑 ? "y" : "";  // 기록 부족은 칠하지 않는다(거의 모든 역에 있어 묻힌다)
// 역 상세 위에도 쓴다(2026-12-20 — 왼쪽 역 목록 대신). cur = 지금 보는 역
export function RouteMap({ stations, cur }) {
  return (
    <section className="map" aria-label="노선 상태">
      <div className="map-head"><h3>노선 상태</h3>{cur != null && <span className="small muted">역을 누르면 그 역으로</span>}</div>
      <div className="map-scroll"><div className="rail">{stations.map(s => {
        const d = stationDot(s);
        const label = !s.in_service ? "개통 전" : d === "r" ? "높음 있음" : d === "y" ? "보통 있음" : "낮음";
        const lab = s.name + " · " + label + (s.repeat_doors ? ` · 반복 고장 의심 문 ${s.repeat_doors}곳` : "");
        return <button key={s.id} className={"stn" + (d && d !== "x" ? " hl" : "")} aria-current={s.id === cur ? "page" : undefined} aria-label={lab} title={lab} {...goBtn({ name: "station", st: s.id })}><span className={"dot " + d}></span><span className="nm">{s.name}</span></button>;
      })}</div></div>
      <div className="maplegend"><span><i style={{ background: "color-mix(in srgb, var(--red) 82%, var(--surface))" }}></i>고장 가능성 높은 부품 있음</span>
        <span><i style={{ background: "color-mix(in srgb, var(--amber-dot) 82%, var(--surface))" }}></i>보통 있음</span><span><i style={{ border: "3px solid var(--map-line)" }}></i>낮음</span>
        {stations.some(s => !s.in_service) && <span><i style={{ border: "2px dashed var(--line)" }}></i>개통 전</span>}</div>
    </section>
  );
}


function StationItem({ s }) {
  const c = s.counts;
  // in_service가 false면(지금은 북울산) 부품 자체가 없어 counts가 전부 0이다 — "낮음"으로 잘못 보여 주면 안 된다
  const badges = [c.빨강 ? <span key="r" className="pill stp s-red" title="높음인 부품 수">높음 {c.빨강}개</span> : null,
    c.노랑 ? <span key="y" className="pill stp s-amber" title="보통인 부품 수">보통 {c.노랑}개</span> : null].filter(Boolean);
  const fallback = s.in_service ? <span className="pill stp s-green">낮음</span> : <span className="pill s-check">개통 전</span>;
  // 2026-12-20: "먼저 볼 부품" 줄 뺌(사용자) — 개통 전 역만 개통 예정을 적는다
  return (
    <li><button className="st" {...goBtn({ name: "station", st: s.id })}>
      <span className="body"><span className="name">{s.name}</span>{!s.in_service ? <span className="meta">{openPlan(s)}</span>
        : s.weather && s.weather.length ? <span className="meta" title="평소 날씨가 노선 기준보다 센 것">{s.weather.join(" · ")}</span> : null}</span>
      <span className="badges">{s.repeat_doors ? <span className="pill s-rep" title="같은 역 다른 문보다 고장이 유난히 잦은 문">↻ 반복 고장 문 {s.repeat_doors}곳</span> : null}{badges.length ? badges : fallback}</span>
      <span className="chev" aria-hidden="true">›</span>
    </button></li>
  );
}

// 역 x 부품 격자: 칸마다 그 역·부품에서 가장 높은 6개월 고장 가능성
function RouteGrid({ stations }) {
  const pts = catalog.partTypes;
  return (
    <div className="panel"><p className="small muted">칸 = 가장 높은 6개월 내 고장 가능성 · ? = 기록 부족</p>
      <div className="scroll"><table className="hgrid"><tbody>
        <tr><th>역</th>{pts.map(p => <th key={p.code}>{p.name}</th>)}</tr>
        {stations.map(s => !s.in_service
          ? <tr key={s.id}><td><b>{s.name}</b></td><td colSpan={pts.length} className="muted small">{openPlan(s)}</td></tr>
          : <tr key={s.id} aria-label={`${s.name} 역 상세 열기`} {...goRow({ name: "station", st: s.id })}><td><b>{s.name}</b></td>
            {pts.map(p => {
              const x = s.parts[p.code];
              if (!x) return <td key={p.code}></td>;
              const t = `${p.name} · ${STATE[x.status][0]} · 가장 높은 가능성 ${pct(x.prob)} · ${x.total}개 중 높음 ${x.counts.빨강}, 보통 ${x.counts.노랑}`;
              return <td key={p.code} title={t}>{x.status === "빨강" || x.status === "노랑"
                ? <span className={`pill stp ${STATE[x.status][1]} num`}>{pct(x.prob)}</span>
                : <span className="num muted">{x.status === "확인_필요" ? "?" : pct(x.prob)}</span>}</td>;
            })}</tr>)}
      </tbody></table></div></div>
  );
}

// 격자 위 카드 세 장: 여러 역에 걸친 부품, 가장 급한 역, 높음·보통이 없는 역
function RoutePatterns({ stations }) {
  const live = stations.filter(s => s.in_service);
  const bad = s => s.counts.빨강 + s.counts.노랑;
  const names = arr => arr.slice(0, 6).map(s => s.name).join("·") + (arr.length > 6 ? ` 외 ${arr.length - 6}곳` : "");
  const top = catalog.partTypes.map(p => ({ p, sts: live.filter(s => s.parts[p.code] && (s.parts[p.code].status === "빨강" || s.parts[p.code].status === "노랑")) }))
    .sort((a, b) => b.sts.length - a.sts.length)[0];
  const worst = live.reduce((a, s) => ((s.expected || 0) > (a.expected || 0) ? s : a));
  const calm = live.filter(s => !bad(s));
  return (
    <section className="scards" aria-label="눈에 띄는 것">
      {top && top.sts.length
        ? <div className="scard"><span className="lab">여러 역에 걸친 부품</span><span className="big">{top.p.name}<small>{top.sts.length}개 역</small></span><span className="sub">{names(top.sts)} — 높음·보통</span></div>
        : <div className="scard"><span className="lab">여러 역에 걸친 부품</span><span className="big">없음</span><span className="sub">높음·보통 부품 없음</span></div>}
      <button type="button" className="scard" {...goBtn({ name: "station", st: worst.id })}><span className="lab">6개월 예상 고장이 가장 많은 역</span>
        <span className="big">{worst.name}<small>약 {Math.round(worst.expected || 0)}건</small></span>
        <span className="sub">{worst.next ? `가장 높은 것: ${catalog.part[worst.next.part_type_code].name} ${pct(worst.next.prob)}` : ""}</span></button>
      <div className="scard"><span className="lab">높음·보통이 없는 역</span><span className="big">{calm.length}곳<small>운영 중 {live.length}곳 중</small></span>
        <span className="sub">{calm.length ? names(calm) : "모든 역에 높음·보통 부품 있음"}</span></div>
    </section>
  );
}

function RouteList({ stations }) {
  const [q, setQ] = useState("");
  const t = q.trim();
  const shown = stations.filter(s => !t || s.name.includes(t));
  return <>
    <div className="stfilter-wrap"><input type="search" className="stfilter" placeholder="역 이름으로 찾기 (예: 태화강)" aria-label="역 이름으로 찾기" value={q} onChange={e => setQ(e.target.value)} /></div>
    <ul className="route" id="route-list">{shown.map(s => <StationItem key={s.id} s={s} />)}</ul>
    {!shown.length && <p className="route-empty">"{t}" 역이 없습니다.</p>}
  </>;
}

export default function RouteView({ view, nonce }) {
  const load = useLoad(() => Promise.all([api("/api/stations"), api("/api/home")]), [nonce]);
  return <Loaded load={load}>{([data, h]) => (
    <section className="view">
      <TrainOffer />
      <Fresh h={h} />
      <RouteMap stations={data.stations} />
      {/* 2026-12-18: 색 설명은 노선 상태 아래 한 줄로 충분해 가능성 % 범례는 뺐다(역 화면·설정에 있음). "높음만" 버튼도 하나로 */}
      <div className="headrow"><p className="small muted" style={{ margin: 0 }}>높음 = 6개월 안에 고장 날 가능성 큼 · 보통 = 다음 점검 때 함께 확인</p>
        <div className="filters">
          <a className="btn" href="/api/checklist?level=all" download style={{ textDecoration: "none" }} title="업체 → 역 → 문 순서 · 점검 결과·조치·점검자 칸이 비어 있는 엑셀 · 반복 고장 의심 문 시트 포함">점검표 엑셀 받기</a>
          <div className="seg" role="group" aria-label="보기 방식">{[[false, "목록"], [true, "격자"]].map(([g, l]) =>
            <button key={l} type="button" className="segbtn" aria-pressed={!!view.grid === g} {...goBtn({ name: "route", grid: g || undefined, keep: true })}>{l}</button>)}</div></div></div>
      {view.grid ? <><RoutePatterns stations={data.stations} /><RouteGrid stations={data.stations} /></> : <RouteList stations={data.stations} />}
    </section>
  )}</Loaded>;
}
