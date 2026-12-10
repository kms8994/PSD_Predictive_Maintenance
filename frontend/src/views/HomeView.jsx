// 첫 화면 "이번 달 점검"(2026-12-01)과 챙길 것 전체("전체 보기").
// 담당자의 한 달 흐름에 맞춘 순서: 데이터가 언제까지인지 → 노선 상태 → 이번 달 할 일(점검표) → 지난 반영 이후 바뀐 것
// → 부품별로 챙길 것 → 반복 고장 의심 문. 숫자는 다른 화면과 같은 상태(앞으로 6개월 고장 가능성)를 그대로 쓴다.

import { api, catalog, dotDate, pct } from "../shared.js";
import { replaceView } from "../router.js";
import { Pill, Legend, Loaded, useLoad, goBtn, goRow } from "../ui.jsx";

const STALE_DAYS = 45;  // 마지막 기록이 이보다 오래되면 "새 기록 반영 필요"(한 달에 한 번 반영 기준)
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
const HOME_ROWS = 25;
const HOME_SEGS = [["", "높음·보통"], ["빨강", "높음"], ["노랑", "보통"], ["확인_필요", "기록 부족"]];
// 한 줄 = 역 x 부품(2026-11-30). 상태별 개수(counts)로 거르고 센다 — 높음·보통이 섞인 줄은 둘 다에 걸린다
const hitN = (x, hs) => hs ? x.counts[hs] : x.counts.빨강 + x.counts.노랑;
const partsOf = (xs, hs) => xs.reduce((a, x) => a + hitN(x, hs), 0);
// 여러 문이 묶인 줄은 그 역의 "문 목록"을 펼친 채로 연다(어느 문인지 바로 보이게)
const workTarget = x => x.part_id ? { name: "part", partId: x.part_id } : { name: "station", st: x.station_id, plist: x.part_type_code };
const expText = x => x.expected >= 0.95 ? `약 ${Math.round(x.expected)}건` : "1건 미만";
const Sub = ({ children }) => <><br /><span className="small muted" style={{ fontWeight: 400 }}>{children}</span></>;

function Where({ x, keys }) {
  if (x.count <= 1) return x.location;
  const mix = keys.filter(([k]) => x.counts[k]).map(([k, l]) => `${l} ${x.counts[k]}`).join(" · ");
  return <>문 {x.count}개 <span className="small muted">({mix})</span></>;
}

// 챙길 것 표 한 줄: 상태 · 역 · 부품 · 어디(문 N개: 높음 a · 보통 b) · 가장 높은 곳의 가능성 · 6개월 예상 고장
function HomeRow({ x, hidden }) {
  return (
    <tr hidden={hidden} {...goRow(workTarget(x))}>
      <td><Pill s={x.status} /></td><td><b>{x.station_name}</b></td>
      <td>{x.part_name}{x.repeat ? <> <span className="pill s-rep" title={`이 중 반복 고장 의심 문 ${x.repeat}곳 — 부품보다 문 자체(설치·정렬)를 함께 점검할 후보`}>↻ {x.repeat}</span></> : null}</td>
      <td className="opt"><Where x={x} keys={[["빨강", "높음"], ["노랑", "보통"], ["확인_필요", "기록 부족"]]} /></td>
      <td className="num"><b>{pct(x.prob)}</b></td><td className="num opt muted">{expText(x)}</td>
    </tr>
  );
}

// 상태·역·부품 거르기는 다시 받지 않고 줄만 숨긴다. 고른 값은 주소에도 남겨 상세에 갔다가 뒤로 오면 그대로 보이게 한다
function WorkList({ view, wi, stations, all }) {
  const items = wi.items;
  const segs = HOME_SEGS.map(([s, l]) => [s, l, partsOf(items, s)]).filter(([s, , n]) => !s || n);
  const limit = all ? Infinity : HOME_ROWS;
  let n = 0;
  const rows = items.map((x, i) => {
    const hit = hitN(x, view.hs) > 0 && (!view.hst || x.station_id === view.hst) && (!view.hpart || x.part_type_code === view.hpart);
    if (hit) n++;
    return <HomeRow key={i} x={x} hidden={!hit || n > limit} />;
  });
  const set = (k, v) => replaceView({ ...view, [k]: v || undefined });
  return (
    <div id="home-work" style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <div className="filters">
        <div className="seg" role="group" aria-label="상태로 거르기">{segs.map(([s, l, c]) =>
          <button key={s} type="button" className="segbtn" aria-pressed={(s || undefined) === view.hs} onClick={() => set("hs", s)}>{l} <span className="num">{c.toLocaleString()}개</span></button>)}</div>
        <select aria-label="역으로 거르기" value={view.hst || ""} onChange={e => set("hst", Number(e.target.value))}><option value="">모든 역</option>
          {stations.filter(s => s.in_service).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <select aria-label="부품으로 거르기" value={view.hpart || ""} onChange={e => set("hpart", e.target.value)}><option value="">모든 부품</option>
          {catalog.partTypes.map(p => <option key={p.code} value={p.code}>{p.name}</option>)}</select>
      </div>
      <div className="scroll"><table className="wtable"><thead><tr><th>상태</th><th>역</th><th>부품</th><th className="opt">어디</th>
        <th title="문이 여럿이면 그중 가장 높은 문의 값">6개월 안 고장 가능성<Sub>가장 높은 곳</Sub></th>
        <th className="opt" title="그 역 그 부품 전체의 가능성을 더한 값 — 몇 건쯤 날지. 역 화면과 같은 값">6개월 예상 고장<Sub>그 역 그 부품 전체</Sub></th></tr></thead>
        <tbody>{rows}</tbody></table></div>
      {n === 0 && <div className="items-empty"><b>고른 조건에 해당하는 부품이 없습니다.</b></div>}
      {!all && n > limit && <p className="small muted"><span>처음 {limit}줄만 보여 줍니다(전체 {n}줄). </span><button className="linkbtn" style={{ padding: 0 }} {...goBtn({ name: "work" })}>전체 보기 ›</button></p>}
    </div>
  );
}

function Fresh({ h }) {
  const d = h.data, b = d.last_batch;
  const link = <button className="linkbtn" style={{ padding: 0, whiteSpace: "nowrap" }} {...goBtn({ name: "records" })}>정비기록 올리기 ›</button>;
  if (!d.records) return <div className="fresh stale"><span><b>정비기록 없음</b></span>{link}</div>;
  const gap = daysBetween(d.to, h.today), stale = gap > STALE_DAYS;
  return (
    <div className={"fresh" + (stale ? " stale" : "")}>
      <span>정비기록 <b>{dotDate(d.from)} ~ {dotDate(d.to)}</b> · {d.records.toLocaleString()}건
        {b && <> · 마지막 반영 <b>{dotDate(b.uploaded_at.slice(0, 10))}</b> <span className="muted">({b.source === "link" ? "연동 파일" : "화면에서 올림"})</span></>}
        {stale && <><br /><span className="stale-note">마지막 기록 <b>{gap}일 전</b> — 새 기록 반영 필요</span></>}</span>
      {link}
    </div>
  );
}

function Changes({ c }) {
  if (!c) return null;
  const SHOW = 8;
  const list = (gs, up, title, empty) => (
    <div style={{ minWidth: 0 }}><h4 className={"chg-h " + (up ? "up" : "down")}>{title} <span className="num">{gs.length}곳</span></h4>
      {gs.length ? <>
        <div className="scroll"><table className="wtable"><thead><tr><th>역</th><th>부품</th><th>몇 개가</th><th title="그 역 그 부품에서 가장 높은 곳">가능성</th></tr></thead>
          <tbody>{gs.slice(0, SHOW).map((g, i) => {
            const moved = up ? [g.to_high && `${g.to_high}개 → 높음`, g.to_mid && `${g.to_mid}개 → 보통`] : [g.to_mid && `${g.to_mid}개 높음 → 보통`, g.to_low && `${g.to_low}개 → 낮음`];
            return <tr key={i} {...goRow({ name: "station", st: g.station_id, plist: g.part_type_code })}><td><b>{g.station_name}</b></td><td>{g.part_name}</td><td>{moved.filter(Boolean).join(" · ")}</td><td className="num">{pct(g.prob_before)} → <b>{pct(g.prob)}</b></td></tr>;
          })}</tbody></table></div>
        {gs.length > SHOW && <p className="small muted" style={{ margin: "4px 0 0" }}>외 {gs.length - SHOW}곳</p>}
      </> : <p className="small muted" style={{ margin: 0 }}>{empty}</p>}
    </div>
  );
  return (
    <section className="panel"><div className="headrow"><h3>지난 반영 이후 바뀐 것</h3><span className="small muted">{dotDate(c.batch.uploaded_at.slice(0, 10))} 반영 전과 비교</span></div>
      <div className="chg-grid">{list(c.up, true, "새로 챙길 것", "새로 높음·보통이 된 부품이 없습니다.")}{list(c.down, false, "내려간 것", "내려간 부품이 없습니다.")}</div></section>
  );
}

// 부품별로 묶은 챙길 것: 같은 부품이 역마다 줄을 차지하지 않게 부품 한 줄로 보이고, 펼치면 역별 줄(눌러서 역 상세)
function HomeParts({ h, wi }) {
  const hot = h.parts.filter(p => p.counts.빨강 + p.counts.노랑);
  const unknown = h.parts.filter(p => !(p.counts.빨강 + p.counts.노랑) && p.counts.확인_필요);
  const calm = h.parts.filter(p => !(p.counts.빨강 + p.counts.노랑) && !p.counts.확인_필요);
  const byPart = {};
  wi.items.forEach(x => { if (x.counts.빨강 + x.counts.노랑) (byPart[x.part_type_code] ||= []).push(x); });
  const names = ps => ps.map(p => p.name).join(", ");
  return <>
    {hot.length ? hot.map((p, i) => (
      <details key={p.code} className="pgrp" open={i === 0}><summary>
        <span className="pg-name"><b>{p.name}</b> <span className="small muted">{p.group}</span></span>
        <span className="pg-cnt">{p.counts.빨강 ? <><Pill s="빨강" /> <b className="num">{p.counts.빨강}</b></> : null}{p.counts.노랑 ? <> <Pill s="노랑" /> <b className="num">{p.counts.노랑}</b></> : null}<span className="small muted"> / {p.total.toLocaleString()}개 · {p.stations}개 역</span></span>
        <span className="pg-exp small" title="노선 전체 가능성 합 — 예비품 가늠용">6개월 예상 고장 <b>약 {Math.round(p.expected).toLocaleString()}건</b></span></summary>
        <div className="scroll"><table className="wtable"><thead><tr><th>상태</th><th>역</th><th>어디</th><th title="그 역에서 가장 높은 곳">가능성</th><th className="opt" title="그 역 그 부품 전체">6개월 예상 고장</th></tr></thead>
          <tbody>{(byPart[p.code] || []).map((x, j) => (
            <tr key={j} {...goRow(workTarget(x))}><td><Pill s={x.status} /></td>
              <td><b>{x.station_name}</b>{x.repeat ? <> <span className="pill s-rep" title={`이 중 반복 고장 의심 문 ${x.repeat}곳`}>↻ 반복 의심 {x.repeat}</span></> : null}</td>
              <td><Where x={x} keys={[["빨강", "높음"], ["노랑", "보통"]]} /></td><td className="num"><b>{pct(x.prob)}</b></td><td className="num opt muted">{expText(x)}</td></tr>))}</tbody></table></div>
      </details>)) : <div className="items-empty"><b>높음·보통인 부품이 없습니다.</b></div>}
    {calm.length > 0 && <p className="small muted" style={{ margin: 0 }}>모두 낮음 {calm.length}종: {names(calm)}</p>}
    {unknown.length > 0 && <p className="small muted" style={{ margin: 0 }}>기록 부족 {unknown.length}종: {names(unknown)}</p>}
  </>;
}

function Repeat({ r }) {
  const ds = r.doors, y = r.rule.window_years, SHOW = 8;
  if (!ds.length) return null;
  const head = <thead><tr><th>역</th><th>문</th><th>최근 {y}년 고장</th><th>고장 난 부품</th><th className="opt">마지막 고장</th></tr></thead>;
  const rows = list => list.map(d => (
    <tr key={d.door_id} {...goRow({ name: "station", st: d.station_id, side: d.side, door: d.door_id })}><td><b>{d.station_name}</b></td><td>{d.label}</td>
      <td className="num"><b>{d.failures}건</b> <span className="small muted">(다른 문 평균 {d.peer_mean == null ? "-" : d.peer_mean.toFixed(1)})</span></td>
      <td className="small">{d.by_part.slice(0, 3).map(p => `${p.name} ${p.count}`).join(" · ")}{d.by_part.length > 3 ? " …" : ""}</td><td className="num opt">{dotDate(d.last)}</td></tr>));
  return (
    <section className="panel" id="h-repeat"><div className="headrow"><h3><span className="pill s-rep">↻</span> 반복 고장 의심 문 {ds.length}곳</h3><span className="small muted">문 자체(설치·정렬) 점검</span></div>
      <div className="scroll"><table className="wtable">{head}<tbody>{rows(ds.slice(0, SHOW))}</tbody></table></div>
      {ds.length > SHOW && <details className="more"><summary>나머지 {ds.length - SHOW}곳 보기</summary><div className="scroll"><table className="wtable">{head}<tbody>{rows(ds.slice(SHOW))}</tbody></table></div></details>}
    </section>
  );
}

const stationDot = s => !s.in_service ? "x" : s.counts.빨강 ? "r" : s.counts.노랑 ? "y" : "";  // 기록 부족은 칠하지 않는다(거의 모든 역에 있어 묻힌다)
function RouteMap({ stations }) {
  return (
    <section className="map" aria-label="노선 상태">
      <div className="map-head"><h3>노선 상태</h3></div>
      <div className="map-scroll"><div className="rail">{stations.map(s => {
        const d = stationDot(s);
        const label = !s.in_service ? "개통 전" : d === "r" ? "높음 있음" : d === "y" ? "보통 있음" : "낮음";
        const lab = s.name + " · " + label + (s.repeat_doors ? ` · 반복 고장 의심 문 ${s.repeat_doors}곳` : "");
        return <button key={s.id} className={"stn" + (d && d !== "x" ? " hl" : "")} aria-label={lab} title={lab} {...goBtn({ name: "station", st: s.id })}><span className={"dot " + d}></span><span className="nm">{s.name}</span></button>;
      })}</div></div>
      <div className="maplegend"><span><i style={{ background: "color-mix(in srgb, var(--red) 82%, var(--surface))" }}></i>고장 가능성 높은 부품 있음</span>
        <span><i style={{ background: "color-mix(in srgb, var(--amber-dot) 82%, var(--surface))" }}></i>보통 있음</span><span><i style={{ border: "3px solid var(--map-line)" }}></i>낮음</span>
        {stations.some(s => !s.in_service) && <span><i style={{ border: "2px dashed var(--line)" }}></i>개통 전</span>}</div>
    </section>
  );
}

export default function HomeView({ view, nonce }) {
  const load = useLoad(() => Promise.all([api("/api/home"), api("/api/work-items"), api("/api/stations")]), [nonce]);
  return <Loaded load={load}>{([h, wi, data]) => {
    const t = data.totals, d = catalog.statusDefault;
    const hiSt = data.stations.filter(s => s.in_service && s.counts.빨강).length;
    const nRep = h.repeat.doors.length;
    return (
      <section className="view">
        <Fresh h={h} />
        <RouteMap stations={data.stations} />
        <div className="headrow"><div><h2 style={{ margin: 0 }}>이번 달 할 일</h2><p className="small muted" style={{ margin: "4px 0 0" }}>6개월 안 고장 가능성{catalog.dummy ? " · 더미 데이터" : ""}</p></div>
          <div className="filters"><a className="btn" href="/api/checklist?level=all" download style={{ textDecoration: "none" }} title="업체 → 역 → 문 순서 · 점검 결과·조치·점검자 칸이 비어 있는 엑셀 · 반복 고장 의심 문 시트 포함">점검표 내려받기 (높음·보통)</a>
            <a className="btn ghost" href="/api/checklist?level=high" download style={{ textDecoration: "none" }}>높음만</a></div></div>
        <section className="scards">
          <div className="scard"><span className="lab"><Pill s="빨강" /> 고장 가능성 {pct(d.high_prob)} 이상</span><span className="big">{t.빨강.toLocaleString()}<small>개 부품 · {hiSt}개 역</small></span><span className="sub">먼저 점검하거나 예비품을 챙길 것</span></div>
          <div className="scard"><span className="lab"><Pill s="노랑" /> {pct(d.mid_prob)} 이상</span><span className="big">{t.노랑.toLocaleString()}<small>개 부품</small></span><span className="sub">다음 정기 점검 때 같이 볼 것</span></div>
          <button type="button" className="scard" disabled={!nRep} onClick={() => document.getElementById("h-repeat")?.scrollIntoView({ behavior: "smooth", block: "start" })}>
            <span className="lab"><span className="pill s-rep">↻</span> 반복 고장 의심 문</span><span className="big">{nRep}<small>곳</small></span><span className="sub">{nRep ? "아래 목록 ›" : "없음"}</span></button>
        </section>
        <Changes c={h.changes} />
        <section style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
          <div className="headrow"><h3 style={{ margin: 0 }}>챙길 부품</h3>
            <div className="seg" role="group" aria-label="챙길 것 보기 방식">{[["", "부품별"], ["list", "역별 목록"]].map(([v, l]) =>
              <button key={l} type="button" className="segbtn" aria-pressed={(view.hv || "") === v} {...goBtn({ name: "home", hv: v || undefined, keep: true })}>{l}</button>)}</div></div>
          {view.hv === "list" ? <WorkList view={view} wi={wi} stations={data.stations} all={false} /> : <HomeParts h={h} wi={wi} />}
        </section>
        <Repeat r={h.repeat} />
      </section>
    );
  }}</Loaded>;
}

export function WorkView({ view, nonce }) {
  const load = useLoad(() => Promise.all([api("/api/work-items"), api("/api/stations")]), [nonce]);
  return <Loaded load={load}>{([wi, data]) => (
    <section className="view">
      <nav className="crumbs"><button {...goBtn({ name: "home" })}>이번 달 점검</button><span>›</span><span>전체</span></nav>
      <h2>앞으로 6개월 챙길 것 — 전체</h2>
      <Legend checkN={data.totals.확인_필요} />
      <WorkList view={view} wi={wi} stations={data.stations} all />
    </section>
  )}</Loaded>;
}

