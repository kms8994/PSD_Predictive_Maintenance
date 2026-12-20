// 내년 부품 수량: 부품을 몇 개 쓰는지(지난 기록 + 내년 예상). 막대 그래프(연도별·달별·역별) + 같은 숫자의 표(CSV)
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, catalog, fmtDateKR, downloadCsv } from "../shared.js";
import { pushView, go } from "../router.js";
import { Loaded, useLoad } from "../ui.jsx";

const VCLS = v => v === "업체 1" ? "v1" : v === "업체 2" ? "v2" : "v0";
const YEAR_SPAN = 6;  // 연도별 그래프·표는 고른 해까지 최근 이만큼(해가 쌓여도 길어지지 않게)
// 연도 인덱스(2026-12-01): 첫 기록 해부터 예상 해까지 빠짐없이 — 엑셀에 새 해 기록이 들어오면 저절로 늘어난다
function usageYears(u) {
  const y0 = Math.min(...u.actual.map(r => r[0]), u.forecast_year);
  return Array.from({ length: u.forecast_year - y0 + 1 }, (_, i) => y0 + i);
}
// y0~y1: 연도별은 막대 = 해, 달별·역별은 그 기간을 더한다(표 기간 고르기, 2026-12-20)
function usageBars(u, mode, y0, y1) {
  const vend = Object.fromEntries(u.stations.map(s => [s.id, s.vendor]));
  const pname = Object.fromEntries(u.parts.map(p => [p.code, p.name]));
  const sname = Object.fromEntries(u.stations.map(s => [s.id, s.name]));
  const prank = Object.fromEntries(u.parts.map((p, i) => [p.code, i])), srank = Object.fromEntries(u.stations.map((s, i) => [s.id, i]));
  const endY = +u.data_end.slice(0, 4), endM = +u.data_end.slice(5, 7);
  const mk = label => ({ label, by: {} });  // by[업체][부품] = {a: 기록, e: 예상, st: {역 id: {a, e}}}
  const add = (bar, v, code, a, e, sid) => {
    const m = (bar.by[v] = bar.by[v] || {});
    const d = (m[code] = m[code] || { a: 0, e: 0, st: {} });
    d.a += a; d.e += e;
    if (sid != null) { const x = (d.st[sid] = d.st[sid] || { a: 0, e: 0 }); x.a += a; x.e += e; }
  };
  // 예상을 역으로 나눌 때(2026-11-30 "어느 역에서 썼나"): 내년 역 x 부품 예상(by_station)이 기준. 달별·올해 남은 기간은
  // 업체 x 부품 합계만 있어, 같은 업체·부품 안에서 역마다 내년 예상 비율로 나눈다
  const fst = {};  // 업체|부품 → [[역 id, 내년 예상]]
  u.forecast.by_station.forEach(([sid, code, e]) => (fst[(vend[sid] || "") + "|" + code] = fst[(vend[sid] || "") + "|" + code] || []).push([sid, e]));
  const spread = (bar, v, code, e) => {
    const list = fst[v + "|" + code] || [];
    const tot = list.reduce((t, [, x]) => t + x, 0);
    if (!tot) { add(bar, v, code, 0, e); return; }
    list.forEach(([sid, x]) => add(bar, v, code, 0, e * x / tot, sid));
  };
  let bars = [];
  if (mode === "year") {
    const fy = u.forecast_year;
    for (let y = y0; y <= y1; y++) bars.push(mk(`${y}년`));
    u.actual.forEach(([y, , sid, code, n]) => { if (y >= y0 && y <= y1) add(bars[y - y0], vend[sid] || "", code, n, 0, sid); });
    const thisIn = u.this_year >= y0 && u.this_year <= y1 && u.this_year < fy;
    if (thisIn) Object.entries(u.forecast.rest).forEach(([v, m]) => Object.entries(m).forEach(([code, e]) => spread(bars[u.this_year - y0], v, code, e)));
    if (fy <= y1) {
      u.forecast.by_station.forEach(([sid, code, e]) => add(bars[fy - y0], vend[sid] || "", code, 0, e, sid));
      bars[fy - y0].shown = u.totals.next;  // 막대 위 숫자는 위 카드와 같은 값
    }
    if (u.totals.this_year != null && thisIn) bars[u.this_year - y0].shown = u.totals.this_year;
  } else if (mode === "month") {
    for (let m = 1; m <= 12; m++) bars.push(mk(`${m}월`));
    u.actual.filter(r => r[0] >= y0 && r[0] <= y1).forEach(([, m, sid, code, n]) => add(bars[m - 1], vend[sid] || "", code, n, 0, sid));
    if (u.forecast_year >= y0 && u.forecast_year <= y1) Object.entries(u.forecast.monthly).forEach(([v, m]) => Object.entries(m).forEach(([code, arr]) => arr.forEach((e, i) => spread(bars[i], v, code, e))));
  } else {
    bars = u.stations.map(s => ({ ...mk(s.name), vendor: s.vendor, st: s.id }));
    const idx = Object.fromEntries(u.stations.map((s, i) => [s.id, i]));
    u.actual.filter(r => r[0] >= y0 && r[0] <= y1).forEach(([, , sid, code, n]) => { if (sid in idx) add(bars[idx[sid]], vend[sid] || "", code, n, 0); });
    if (u.forecast_year >= y0 && u.forecast_year <= y1) u.forecast.by_station.forEach(([sid, code, e]) => { if (sid in idx) add(bars[idx[sid]], vend[sid] || "", code, 0, e); });
  }
  bars.sname = sname;
  bars.forEach(b => {
    b.seg = Object.entries(b.by).map(([v, m]) => ({ v, a: Object.values(m).reduce((t, d) => t + d.a, 0), e: Object.values(m).reduce((t, d) => t + d.e, 0) }))
      .sort((x, y) => x.v.localeCompare(y.v));
    b.total = b.shown != null ? b.shown : b.seg.reduce((t, x) => t + x.a + x.e, 0);
    b.est = b.seg.some(x => x.e > 0.05);
    b.parts = Object.fromEntries(Object.entries(b.by).map(([v, m]) => [v, Object.entries(m)
      .map(([code, d]) => ({ code, name: pname[code] || code, a: d.a, e: d.e, n: d.a + d.e,
        st: Object.entries(d.st).map(([sid, x]) => ({ sid, name: sname[sid] || sid, a: x.a, e: x.e, n: x.a + x.e })).filter(x => x.n >= 0.05).sort((x, y) => (srank[x.sid] ?? 999) - (srank[y.sid] ?? 999)) }))
      .filter(x => x.n >= 0.5).sort((x, y) => (prank[x.code] ?? 999) - (prank[y.code] ?? 999))]));
    b.prank = prank; b.pname = pname;
  });
  const note = mode === "month" && y1 === endY && y0 === y1 && endM < 12
    ? `기록은 ${fmtDateKR(u.data_end)}까지라 ${endM + 1}~12월은 비어 있습니다(연도별의 ${endY}년 막대엔 남은 기간 예상이 빗금으로 들어 있습니다).`
    : mode !== "year" && endY >= y0 && endY <= y1 && endY < u.forecast_year ? `기록은 ${fmtDateKR(u.data_end)}까지라 ${endY}년은 그때까지의 실제 사용만 셉니다.` : "";
  return { bars, note };
}
function niceMax(v) {
  if (v <= 5) return 5;
  const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

// 막대 그래프. 막대에 마우스를 올리면 잠깐, 누르면 고정(다시 누르거나 바깥을 누르면 닫힘). 키보드는 Tab으로 막대를 옮겨 다닌다
function UsageChart({ bars, mode, vendors }) {
  const W = 760, H = 270, L = 40, R = 8, T = 18, B = mode === "station" ? 64 : 26;
  const ph = H - T - B, n = bars.length, bw = (W - L - R) / n, w = Math.min(bw * 0.62, 44);
  const fs = Math.max(9, Math.min(12, w * 0.32)).toFixed(1);  // 막대 위 숫자 크기는 막대 폭에 맞춘다
  const top = niceMax(Math.max(...bars.map(b => b.total), 1));
  const y = v => T + ph - v / top * ph;
  const [on, setOn] = useState(null);       // 보이는 막대
  const [pinned, setPinned] = useState(null);
  const pinRef = useRef(null); pinRef.current = pinned;
  const hideT = useRef(null), chart = useRef(null), pop = useRef(null), cols = useRef([]);
  // 바깥을 누르면 고정 풀기
  useEffect(() => {
    const out = () => { setPinned(null); setOn(null); };
    document.addEventListener("click", out);
    return () => { document.removeEventListener("click", out); clearTimeout(hideT.current); };
  }, []);
  // 2026-11-30 깜빡임: 앞 막대에서 걸어 둔 "곧 닫기"가 새 막대 위에서 터지지 않게 보일 때마다 지운다
  const show = i => { clearTimeout(hideT.current); setOn(i); };
  // 막대에서 상자로 마우스를 옮기는 사이 닫히지 않게 잠깐 기다린다 — 상자 안에서 부품을 눌러 역별을 펼 수 있게
  const hide = () => { clearTimeout(hideT.current); hideT.current = setTimeout(() => { if (!pop.current?.matches(":hover")) if (pinRef.current == null) setOn(null); }, 180); };
  const click = (e, i) => { e.stopPropagation(); if (pinned === i) { setPinned(null); hide(); } else { setPinned(i); show(i); } };
  // 상자가 마우스 아래 막대를 덮으면 깜빡인다 — 막대 옆 넓은 쪽에, 모자라면 업체를 위아래로 쌓아 좁게
  useLayoutEffect(() => {
    const p = pop.current, g = cols.current[on];
    if (on == null || !p || !g) return;
    const cr = chart.current.getBoundingClientRect(), gr = g.getBoundingClientRect();
    const right = cr.right - gr.right - 8, left = gr.left - cr.left - 8, room = Math.max(right, left);
    p.style.width = mode !== "station" ? "" : Math.max(Math.min(room, 300), 200) + "px";
    const pw = p.offsetWidth;
    const want = right >= pw || right >= left ? gr.right - cr.left + 8 : gr.left - cr.left - 8 - pw;
    p.style.left = Math.max(0, Math.min(want, cr.width - pw)) + "px";
    p.style.top = "0px";
  }, [on, mode]);
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].map(f => Math.round(f * top * 10) / 10);  // niceMax는 5로 나누어떨어진다
  return (
    <div className="uchart" ref={chart}>
      <svg className="usvg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="부품 사용 막대 그래프">
        {/* 2026-12-18: 예상 조각은 빗금(옅은 색만으로는 어두운 화면에서 배경에 묻혔다) */}
        <defs>{["v0", "v1", "v2"].map(v => <pattern key={v} id={"uh-" + v} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" style={{ fill: `var(--${v})`, fillOpacity: 0.3 }} /><rect width="3" height="6" style={{ fill: `var(--${v})` }} /></pattern>)}</defs>
        {ticks.map(t => <g key={t}><line className="ug" x1={L} x2={W - R} y1={y(t)} y2={y(t)} /><text className="ax" x={L - 6} y={y(t) + 4} textAnchor="end">{t}</text></g>)}
        <line className="ubase" x1={L} x2={W - R} y1={y(0)} y2={y(0)} />
        {bars.map((b, i) => {
          const x = L + i * bw + (bw - w) / 2;
          let acc = 0;
          const segs = [];
          b.seg.forEach(sg => [["a", ""], ["e", " est"]].forEach(([k, extra]) => {
            const v = sg[k];
            if (v < 0.05) return;
            const y0 = y(acc), y1 = y(acc + v);
            acc += v;
            segs.push(<rect key={sg.v + k} className={`us ${VCLS(sg.v)}${extra}`} x={x} y={y1} width={w} height={Math.max(y0 - y1 - 2, 0.5)} />);  // 조각 사이 2px 틈
          }));
          return (
            <g key={i} ref={el => (cols.current[i] = el)} className={"ucol" + (on === i ? " on" : "")} tabIndex={0} role="button"
              aria-label={`${b.label} 부품 ${Math.round(b.total)}개${b.est ? "(예상 포함)" : ""} — 부품별 보기`}
              onMouseEnter={() => { if (pinned == null) show(i); }} onMouseLeave={hide} onFocus={() => { if (pinned == null) show(i); }} onBlur={hide}
              onClick={e => click(e, i)} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); click(e, i); } }}>
              <rect className="uhit" x={L + i * bw} y={T} width={bw} height={ph} />{segs}
              {b.total >= 0.5 && <text className={"uval" + (b.est ? " est" : "")} x={x + w / 2} y={y(b.total) - 5} textAnchor="middle" style={{ fontSize: fs + "px" }}>{Math.round(b.total)}</text>}
              {mode === "station"
                ? <text className="ax" transform={`translate(${x + w / 2 + 4},${H - B + 10}) rotate(-50)`} textAnchor="end">{b.label}</text>
                : <text className="ax" x={x + w / 2} y={H - B + 16} textAnchor="middle">{b.label}</text>}
            </g>
          );
        })}
      </svg>
      {on != null && bars[on] && <div className={"upop" + (mode !== "station" ? " two" : "") + (pinned === on ? " pinned" : "")} ref={pop}
        onMouseEnter={() => clearTimeout(hideT.current)} onMouseLeave={hide} onClick={e => e.stopPropagation()}>
        <UsagePop b={bars[on]} mode={mode} vendors={vendors} /></div>}
    </div>
  );
}

// 막대 하나의 부품별: 업체마다 가로 막대(y = 부품 이름, x = 쓴 개수). 역은 그 역 업체 하나
function UsagePop({ b, mode, vendors }) {
  const raw = mode === "station" ? [[b.vendor || "", b.parts[b.vendor || ""] || []]] : vendors.map(v => [v, b.parts[v] || []]);
  // 막대마다·업체마다 같은 목록(모든 부품, 부품 목록 순서) — 안 쓴 부품은 "–"
  const codes = Object.keys(b.prank).sort((x, y) => b.prank[x] - b.prank[y]);
  const groups = raw.map(([v, ps]) => [v, codes.map(c => ps.find(x => x.code === c) || { code: c, name: b.pname[c] || c, a: 0, e: 0, n: 0, st: [] })]);
  const mx = Math.max(1, ...groups.flatMap(([, ps]) => ps.map(x => x.n)));
  const num = x => x.n === 0 ? "–" : x.e >= 0.5 ? `약 ${Math.round(x.n)}` : x.n < 0.5 ? "1 미만" : Math.round(x.n);
  const bar = (x, v, top) => <span className="htrk"><i className={VCLS(v)} style={{ width: (x.a / top * 100).toFixed(1) + "%" }}></i><i className={"est " + VCLS(v)} style={{ width: (x.e / top * 100).toFixed(1) + "%" }}></i></span>;
  // 연도별·달별: 부품 줄을 누르면 그 부품을 어느 역에서 썼는지(역별 가로 막대, 2026-11-30)
  const hb = (x, v) => mode === "station" || !x.st || !x.st.length
    ? <div key={x.code} className="hrow"><span className="hn" title={x.name}>{x.name}</span>{bar(x, v, mx)}<b className="num">{num(x)}</b></div>
    : <details key={x.code} className="hdet"><summary className="hrow" title="누르면 어느 역에서 썼는지"><span className="hn">{x.name}</span>{bar(x, v, mx)}<b className="num">{num(x)}</b></summary>
      <div className="hst">{x.st.map(t => <div key={t.sid} className="hrow sub"><span className="hn" title={t.name}>{t.name}</span>{bar(t, v, x.st[0].n)}<b className="num">{num(t)}</b></div>)}</div></details>;
  const sum = ps => Math.round(ps.reduce((t, x) => t + x.n, 0));
  return <>
    {mode === "station" && <span className="pcorner"><i className={"sw " + VCLS(b.vendor)}></i>{b.vendor ? b.vendor + " 부품" : "업체 미정"}</span>}
    <div className="ptitle"><b>{b.label}</b> <span className="muted">부품 {b.est ? "약 " : ""}{Math.round(b.total)}개{b.est ? " · 옅은 색 = 예상" : ""}</span></div>
    <div className={groups.length > 1 ? "hcols" : ""}>{groups.map(([v, ps]) => <div key={v} className="hgrp">
      {mode !== "station" && <div className="hgh"><i className={"sw " + VCLS(v)}></i><b>{v || "업체 미정"}</b> <span className="muted">{sum(ps)}개</span></div>}
      {ps.length ? ps.map(x => hb(x, v)) : <p className="small muted" style={{ margin: "2px 0" }}>쓴 부품 없음</p>}</div>)}</div>
    <div className="small muted" style={{ marginTop: 6 }}>가로 = 쓴 개수 · {mode !== "station" ? "막대를 누르면 고정되고, 부품을 누르면 어느 역에서 썼는지 · " : "막대를 누르면 고정 · "}
      {mode === "station" && b.st ? <button className="linkbtn small" style={{ padding: 0 }} onClick={() => go({ name: "station", st: b.st })}>{b.label} 역 화면으로 ›</button> : "다시 누르면 닫힘"}</div>
  </>;
}

// 그래프 아래 표(2026-11-30 "표로 보기를 강화"): 줄 = 부품(또는 역), 칸 = 그래프의 막대(연도·달·역), 끝에 합계.
// 예상 칸은 "약"·기울임, 칸 바탕이 진할수록 많이 씀. CSV로 받아 엑셀에서 연다
function usageTable(bars, mode, u, tscope, trow) {
  const vs = tscope === "전체" ? [...u.vendors, ""] : [tscope];
  const rowsBy = trow === "station" && mode !== "station" ? "station" : "part";
  const rows = rowsBy === "part"
    ? u.parts.map(p => ({ key: p.code, name: p.name }))
    : u.stations.filter(s => vs.includes(s.vendor || "")).map(s => ({ key: String(s.id), name: s.name, sub: s.vendor }));
  const cols = mode === "station" ? bars.filter(b => vs.includes(b.vendor || "")) : bars;
  const val = (b, key) => {
    let a = 0, e = 0;
    vs.forEach(v => Object.entries(b.by[v] || {}).forEach(([code, d]) => {
      if (rowsBy === "part") { if (code === key) { a += d.a; e += d.e; } }
      else if (d.st[key]) { a += d.st[key].a; e += d.st[key].e; }
    }));
    return { a, e, n: a + e };
  };
  const add = (t, c) => ({ a: t.a + c.a, e: t.e + c.e, n: t.n + c.n }), Z = { a: 0, e: 0, n: 0 };
  const grid = rows.map(r => ({ ...r, cells: cols.map(b => val(b, r.key)) }))
    .map(r => ({ ...r, total: r.cells.reduce(add, Z) }))
    .filter(r => r.total.n >= 0.5);
  const colTot = cols.map((b, j) => {
    const t = grid.reduce((t, r) => add(t, r.cells[j]), Z);
    return tscope === "전체" && b.shown != null ? { ...t, n: b.shown } : t;  // 그래프·카드와 같은 합계(부품마다 반올림한 합과 1개쯤 다름)
  });
  const all = colTot.reduce(add, Z);
  const mx = Math.max(1, ...grid.flatMap(r => r.cells.map(c => c.n)));
  const txt = c => (c.e >= 0.5 ? "약 " : "") + Math.round(c.n);
  const td = (c, shade, key, bold) => c.n < 0.5 ? <td key={key} className="num z">–</td>
    : <td key={key} className={"num" + (c.e >= 0.5 ? " est" : "")} style={{ ...(shade ? { background: `color-mix(in srgb, var(--accent) ${Math.round(c.n / mx * 38)}%, transparent)` } : {}), ...(bold ? { fontWeight: 700 } : {}) }}>{txt(c)}</td>;
  // CSV: 예상 칸은 소수 한 자리, 기록은 정수. 머리에 예상 여부 표시
  const csvCell = c => c.n < 0.05 ? "0" : (c.e >= 0.05 ? (Math.round(c.n * 10) / 10) : Math.round(c.n));
  const csv = [[rowsBy === "part" ? "부품" : "역", ...cols.map(b => b.label + (b.est ? "(예상 포함)" : "")), "합계"],
    ...grid.map(r => [r.name, ...r.cells.map(csvCell), csvCell(r.total)]),
    ["합계", ...colTot.map(csvCell), csvCell(all)]];
  const html = grid.length ? <div className="scroll utable"><table className="vol"><tbody>
    <tr><th className="stk">{rowsBy === "part" ? "부품" : "역"}</th>{cols.map((b, j) => <th key={j} className="num">{b.label.replace("년", "")}</th>)}<th className="num">합계</th></tr>
    {grid.map(r => <tr key={r.key}><td className="stk"><b>{r.name}</b>{r.sub ? <> <span className="small muted">{r.sub}</span></> : null}</td>{r.cells.map((c, j) => td(c, true, j))}{td(r.total, false, "t", true)}</tr>)}
    <tr className="tot"><td className="stk"><b>합계</b></td>{colTot.map((c, j) => td(c, false, j))}{td(all, false, "t")}</tr>
  </tbody></table></div> : <p className="small muted">고른 범위에 쓴 부품이 없습니다.</p>;
  return { html, csv };
}

// 연도 고르기(2026-12-01 사용자: 연도를 누르면 목록이 나오는 상자로 — 해가 쌓여도 한 칸)
function YearPick({ years, year, label, tag, pick }) {
  const [open, setOpen] = useState(false);
  const list = useRef(null), btn = useRef(null);
  useEffect(() => {
    if (!open) return;
    (list.current.querySelector('[aria-selected="true"]') || list.current.firstElementChild).focus();
    const out = () => setOpen(false);
    document.addEventListener("click", out);
    return () => document.removeEventListener("click", out);
  }, [open]);
  const key = e => {
    if (e.key === "Escape") { setOpen(false); btn.current.focus(); }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && open) {
      e.preventDefault();
      const items = [...list.current.children], i = items.indexOf(document.activeElement);
      (items[Math.max(0, Math.min(items.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))] || items[0]).focus();
    }
  };
  return (
    <div className="ypick" onKeyDown={key}><span className="small muted">{label}</span>
      <button type="button" ref={btn} className="ypick-btn" aria-haspopup="listbox" aria-expanded={open} onClick={e => { e.stopPropagation(); setOpen(o => !o); }}><b>{year}</b>{tag(year)} <span aria-hidden="true">▾</span></button>
      <div className="ypick-list" role="listbox" hidden={!open} ref={list}>{years.slice().reverse().map(y =>
        <button key={y} type="button" role="option" aria-selected={y === year} onClick={() => { setOpen(false); pick(y); }}>{y}{tag(y)}</button>)}</div>
    </div>
  );
}

// 예측 점검(2026-12-20 사용자: 수량 예측 점수를 보이고 계속 볼 수 있게, psd/forecast_check.py). 그해 시작 전 예측 vs 실제.
// 해마다 저절로 한 줄씩 는다(내년 예측을 낼 때마다 저장 → 그해가 끝나면 실제와 비교). 지난해는 그 전해 말까지 기록으로 되짚기
function ForecastCheck({ nonce }) {
  const load = useLoad(() => api("/api/budget-check"), [nonce]);
  const [scope, setScope] = useState("전체");
  return <div className="panel" id="fcheck">
    <Loaded load={load}>{c => {
      if (!c.rows.length) return <p className="small muted">기록이 쌓이면 표시</p>;
      const sc = c.scopes.includes(scope) ? scope : "전체";
      const done = c.rows.filter(r => r.complete && r.error[sc] != null);
      const avg = done.length ? done.reduce((x, r) => x + Math.abs(r.error[sc]), 0) / done.length : null;
      const n = v => Math.round(v).toLocaleString() + "개";
      const sign = v => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(Math.round(v)) + "%";
      return <>
        <div className="headrow"><div><h3 style={{ margin: 0 }}>예측 점검</h3>
          <span className="small muted">그해 시작 전 예측 vs 실제{avg != null && <> · 평균 오차 <b>{Math.round(avg)}%</b>({done.length}년)</>}</span></div>
          <div className="filters"><div className="seg" role="group" aria-label="업체">{c.scopes.map(k =>
            <button key={k} type="button" className="segbtn" aria-pressed={k === sc} onClick={() => setScope(k)}>{k}</button>)}</div></div></div>
        <div className="scroll"><table className="ptable"><thead><tr><th>해</th><th title="교체 + 단순교체 · 괄호 = 80% 범위">예측</th><th>실제</th><th title="(예측 − 실제) / 실제">오차</th></tr></thead>
          <tbody>{c.rows.map(r => { const p = r.predicted[sc], a = r.actual && r.actual[sc] != null ? r.actual[sc] : r.actual ? 0 : null; return <tr key={r.year}>
            <td className="num">{r.year}{r.kind === "backtest" && <span className="small muted" title={`${r.year - 1}년 말까지 기록으로 다시 계산`}> 되짚기</span>}</td>
            <td className="num">{p ? <>약 {n(p.mean)} <span className="small muted">({p.lo.toLocaleString()}~{p.hi.toLocaleString()})</span></> : "-"}</td>
            <td className="num">{a == null ? <span className="muted">-</span> : <>{n(a)}{!r.complete && <span className="small muted"> (~{c.data_end.slice(5).replace("-", ".")})</span>}</>}</td>
            <td className="num">{r.error[sc] == null ? <span className="muted">-</span> : <><b>{sign(r.error[sc])}</b>{r.inside[sc] === false && <span className="small muted"> 범위 밖</span>}</>}</td></tr>; })}
          </tbody></table></div>
      </>;
    }}</Loaded>
  </div>;
}

export default function PlanView({ view, nonce }) {
  const load = useLoad(() => Promise.all([api("/api/budget-plan"), api("/api/usage-chart")]), [nonce]);
  return <Loaded load={load}>{([r, u]) => {
    // 위쪽 전체·업체 버튼과 요약 카드 3장은 빼 달라고 함(2026-11-30) — 같은 숫자가 아래 그래프·표에 있다
    const Y = r.year;
    const set = (k, v) => pushView({ ...view, [k]: v });  // 받은 데이터로 다시 그리기만(뒤로 가기로 돌아올 수 있게)
    const modes = [["year", "연도별"], ["month", "달별"], ["station", "역별"]];
    const mode = modes.some(m => m[0] === view.bmode) ? view.bmode : "year";
    const years = usageYears(u);
    const year = years.includes(view.byear) ? view.byear : u.forecast_year;
    const yFrom = Math.max(years[0], year - YEAR_SPAN + 1);
    const { bars, note } = mode === "year" ? usageBars(u, "year", yFrom, year) : usageBars(u, mode, year, year);
    const ytag = y => y === u.forecast_year ? <span className="small muted"> 예상</span> : y === u.this_year ? <span className="small muted"> ~{u.data_end.slice(5).replace("-", "/")}</span> : null;
    const title = mode === "year" ? `연도별 부품 사용 ${yFrom}~${year}` : mode === "month" ? `${year}년 달별 부품 사용` : `${year}년 역별 부품 사용`;
    const sub = mode === "station" ? "가로 = 역, 세로 = 그 역에서 쓴 부품 수 · 막대 색 = 그 역 업체" : mode === "month" ? "가로 = 달, 세로 = 쓴 부품 수 · 업체별로 쌓음" : "가로 = 연도, 세로 = 쓴 부품 총수 · 업체별로 쌓음";
    const tscopes = ["전체", ...u.vendors];
    const tscope = tscopes.includes(view.tscope) ? view.tscope : "전체";
    const trow = mode !== "station" && view.trow === "station" ? "station" : "part";
    // 표 기간(2026-12-20 사용자: 연 단위로 정하고 바꿀 수 있게). 안 정했으면 그래프와 같은 기간. 달별·역별은 기간을 더한다
    const [d0, d1] = mode === "year" ? [yFrom, year] : [year, year];
    let t0 = years.includes(view.ty0) ? view.ty0 : d0, t1 = years.includes(view.ty1) ? view.ty1 : d1;
    if (t0 > t1) [t0, t1] = [t1, t0];
    const tsame = t0 === d0 && t1 === d1, tbars = tsame ? { bars, note } : usageBars(u, mode, t0, t1);
    const tb = usageTable(tbars.bars, mode, u, tscope, trow);
    const tspan = t0 === t1 ? `${t0}년` : `${t0}~${t1}년`;
    const mname = modes.find(m => m[0] === mode)[1];
    const csvName = `부품사용_${tspan}_${mname}_${trow === "station" ? "역" : "부품"}${tscope === "전체" ? "" : "_" + tscope}.csv`;
    const ysel = (key, cur, label) => <select aria-label={label} value={cur} onChange={e => set(key, Number(e.target.value))}>{years.map(y =>
      <option key={y} value={y}>{y}{y === u.forecast_year ? " (예측)" : y === u.this_year ? ` (~${u.data_end.slice(5).replace("-", "/")})` : ""}</option>)}</select>;
    const chartSet = (k, v) => pushView({ ...view, [k]: v, ty0: undefined, ty1: undefined });  // 그래프를 바꾸면 표도 그래프 기간으로
    // 줄 바꾸기와 업체 거르기를 세로선으로 나눈다(이름표는 빼 달라고 함)
    const tSeg = (key, opts, cur, label) => <div className="tgroup"><div className="seg" role="group" aria-label={label}>{opts.map(([k, l]) =>
      <button key={k} type="button" className="segbtn" aria-pressed={k === cur} onClick={() => set(key, k)}>{l}</button>)}</div></div>;
    return (
      <section className="view" id="budget">
        <div><h2 style={{ margin: 0 }}>부품수량</h2><p className="small muted" style={{ margin: "4px 0 0" }}>연간 예산·자재 계획용{catalog.dummy && <> · 지금은 <b>가상 기록</b>으로 계산한 값</>}</p></div>
        {/* 2026-12-18: 이 탭의 답(내년에 몇 개)을 맨 위 한 줄로. 그래프·표는 그 근거 */}
        {u.totals.next != null && <div className="panel"><span className="small muted">{u.forecast_year}년에 필요한 부품(교체·단순교체)</span>
          <div style={{ fontSize: 28, fontWeight: 700, margin: "2px 0" }}>약 {Math.round(u.totals.next).toLocaleString()}개</div>
          <span className="small muted">{u.totals.this_year != null ? `올해(${u.this_year}년) 약 ${Math.round(u.totals.this_year).toLocaleString()}개 · ` : ""}역별 날씨 반영(평년 날씨 기준)</span></div>}
        <div className="panel" id="usage">
          <div className="headrow"><div><h3 style={{ margin: 0 }}>{title}</h3><span className="small muted">막대를 누르면 부품별</span></div>
            <div className="filters"><div className="seg" role="group" aria-label="보기">{modes.map(([k, l]) =>
              <button key={k} type="button" className="segbtn" aria-pressed={k === mode} onClick={() => chartSet("bmode", k)}>{l}</button>)}</div></div></div>
          <YearPick years={years} year={year} label={mode === "year" ? "마지막 해" : "연도"} tag={ytag} pick={y => chartSet("byear", y)} />
          <div className="ulegend small"><span><i className="sw v1"></i>업체 1</span><span><i className="sw v2"></i>업체 2</span><span><i className="sw v1 est"></i><i className="sw v2 est"></i>빗금 = 향후 수량 예측</span></div>
          <UsageChart key={mode + year} bars={bars} mode={mode} vendors={u.vendors} />
          {note && <p className="small muted" style={{ margin: 0 }}>{note}</p>}
        </div>
        <div className="panel" id="utable">
          <div className="headrow"><div><h3 style={{ margin: 0 }}>표 — {tspan} {mname}</h3><span className="small muted">"약"이 붙은 칸은 예측{mode !== "year" && t0 !== t1 ? " · 기간을 더한 값" : ""}</span></div>
            <div className="filters tctl"><div className="tgroup"><span className="small muted">기간</span>{ysel("ty0", t0, "표 시작 해")}<span className="small muted">~</span>{ysel("ty1", t1, "표 끝 해")}</div>{mode !== "station" && tSeg("trow", [["part", "부품별"], ["station", "역별"]], trow, "줄")}{tSeg("tscope", tscopes.map(k => [k, k]), tscope, "업체")}</div></div>
          {tb.html}
          {!tsame && tbars.note && <p className="small muted" style={{ margin: 0 }}>{tbars.note}</p>}
          <div className="filters" style={{ justifyContent: "flex-end" }}><button type="button" className="btn ghost" onClick={() => downloadCsv(tb.csv, csvName)}>이 표 엑셀로 받기</button>
            <a className="btn ghost" href="/api/budget-plan/export" download style={{ textDecoration: "none" }} title={`${Y}년 예상: 전체·업체별 시트, 역별 시트, 80% 범위, 방법 설명`}>{Y}년 예상 엑셀(자세히)</a></div>
        </div>
        <ForecastCheck nonce={nonce} />
        <details className="more"><summary className="small">어떻게 셌나</summary><ul className="small muted" style={{ margin: "6px 0 0", paddingLeft: 20 }}>
          <li>부품 사용 = 교체 + 단순교체 (수리·조정·리셋 제외)</li>
          <li>지난해 = 정비 기록 · 올해 남은 기간·{Y}년 = 예측(역 날씨 반영 수명으로 500번 모의한 평균)</li>
          <li>달별 = 고장분석의 달별 차이로 나눔{r.seasonal ? "" : "(지금은 고르게)"} · 사전조치 교체 = 지난 1년 비율</li>
          <li>사전조치의 수명 회복 효과는 미반영 → 조금 많게 나올 수 있음</li>
        </ul></details>
      </section>
    );
  }}</Loaded>;
}
