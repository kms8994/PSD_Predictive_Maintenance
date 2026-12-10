// 역별 현황: 역 목록(이름으로 찾기) 또는 역 x 부품 격자
import { useState } from "react";
import { api, catalog, pct, openPlan, STATE } from "../shared.js";
import { Legend, Loaded, useLoad, goBtn, goRow, MiniBar } from "../ui.jsx";

function StationItem({ s }) {
  const c = s.counts;
  // in_service가 false면(지금은 북울산) 부품 자체가 없어 counts가 전부 0이다 — "낮음"으로 잘못 보여 주면 안 된다
  const badges = [c.빨강 ? <span key="r" className="pill stp s-red" title="높음인 부품 수">높음 {c.빨강}개</span> : null,
    c.노랑 ? <span key="y" className="pill stp s-amber" title="보통인 부품 수">보통 {c.노랑}개</span> : null].filter(Boolean);
  const fallback = s.in_service ? <span className="pill stp s-green">낮음</span> : <span className="pill s-check">개통 전</span>;
  const meta = s.next ? `6개월 예상 고장 약 ${Math.round(s.expected || 0)}건 · 가장 높은 것 ${catalog.part[s.next.part_type_code].name} ${pct(s.next.prob)}` : openPlan(s);
  return (
    <li><button className="st" {...goBtn({ name: "station", st: s.id })}>
      <span className="body"><span className="name">{s.name}</span><span className="meta">{meta}</span><MiniBar c={c} /></span>
      <span className="badges">{s.repeat_doors ? <span className="pill s-rep">↻ 반복 {s.repeat_doors}</span> : null}{badges.length ? badges : fallback}</span>
      <span className="chev" aria-hidden="true">›</span>
    </button></li>
  );
}

// 역 x 부품 격자: 칸마다 그 역·부품에서 가장 높은 6개월 고장 가능성
function RouteGrid({ stations }) {
  const pts = catalog.partTypes;
  return (
    <div className="panel"><p className="small muted">칸 = 그 역·부품에서 앞으로 6개월 안 고장 가능성이 가장 높은 값. "?"는 기록 부족. 줄을 누르면 역 상세가 열립니다.</p>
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
        : <div className="scard"><span className="lab">여러 역에 걸친 부품</span><span className="big">없음</span><span className="sub">높음·보통인 부품이 없습니다.</span></div>}
      <button type="button" className="scard" {...goBtn({ name: "station", st: worst.id })}><span className="lab">6개월 예상 고장이 가장 많은 역</span>
        <span className="big">{worst.name}<small>약 {Math.round(worst.expected || 0)}건</small></span>
        <span className="sub">{worst.next ? `가장 높은 것: ${catalog.part[worst.next.part_type_code].name} ${pct(worst.next.prob)} · ` : ""}누르면 역 상세</span></button>
      <div className="scard"><span className="lab">높음·보통이 없는 역</span><span className="big">{calm.length}곳<small>운영 중 {live.length}곳 중</small></span>
        <span className="sub">{calm.length ? names(calm) : "모든 역에 높음·보통인 부품이 있습니다."}</span></div>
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
  const load = useLoad(() => api("/api/stations"), [nonce]);
  return <Loaded load={load}>{data => (
    <section className="view">
      <div className="headrow"><Legend />
        <div className="seg" role="group" aria-label="보기 방식">{[[false, "목록"], [true, "격자"]].map(([g, l]) =>
          <button key={l} type="button" className="segbtn" aria-pressed={!!view.grid === g} {...goBtn({ name: "route", grid: g || undefined, keep: true })}>{l}</button>)}</div></div>
      {view.grid ? <><RoutePatterns stations={data.stations} /><RouteGrid stations={data.stations} /></> : <RouteList stations={data.stations} />}
    </section>
  )}</Loaded>;
}
