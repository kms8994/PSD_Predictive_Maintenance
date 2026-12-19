// 역 상세: 왼쪽 역 목록, 역 요약·보고서, 점검할 부품(높음·보통만, 나머지는 접음), 승강장 안전문(처음엔 가장 나쁜 문, 누르면 그 문 칸),
// 맨 아래 "더 보기"(문마다 전체 표 · 역 장비 그림 · 역 정보) — 2026-12-18 역 화면 간소화
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, catalog, toast, pct, yr, dotDate, fmtDateKR, openLabel, openPlan, copyText, downloadCsv, STATE, RANK, byUrgency } from "../shared.js";
import { go, pushView, replaceView } from "../router.js";
import { Pill, Legend, Loaded, useLoad, goBtn, goRow, keyClick, MiniBar, ReportBox } from "../ui.jsx";
import psdPhoto from "../assets/psd-front.jpg";

// 반복 고장 의심 문(psd/repeat.py): 건수만 보면 절반이 넘는 문이 걸려서, 같은 역 다른 문 평균과 비교해
// 우연이라 보기 어려운 문만 보여 준다. 판정 기준은 API가 준 값을 그대로 적는다
const repeatRuleText = rule => `최근 ${rule.window_years}년 고장이 같은 역 다른 문 평균보다 유난히 많은 문(${rule.min_failures}건 이상, 우연일 확률 ${Math.round(rule.p_max * 100)}% 미만)`;
const peerText = r => r.peer_mean === null ? "" : `같은 역 다른 문 평균 ${r.peer_mean.toFixed(1)}건${r.ratio ? `의 ${r.ratio.toFixed(1)}배` : ""}`;
function RepeatNote({ d }) {
  const r = d.repeat, y = d.repeat_rule.window_years;
  if (!r.flagged) return <p className="repnote small muted">최근 {y}년 고장 {r.failures ? r.failures + "건" : "없음"}{r.peer_mean === null ? "" : " · " + peerText({ ...r, ratio: null })}</p>;
  return (
    <div className="repnote on"><b>↻ 반복 고장 의심 문</b> — 최근 {y}년 고장 {r.failures}건, {peerText(r)}입니다.
      부품을 바꿔도 이 문에서 다시 고장 나는지, 문 자체(설치·정렬·주변 환경)를 함께 점검할 후보입니다.
      <span className="small muted" style={{ display: "block", marginTop: 4 }}>고장 부품: {r.by_part.map(p => `${p.name} ${p.count}`).join(", ")} · 마지막 고장 {dotDate(r.last)} · {repeatRuleText(d.repeat_rule)}</span></div>
  );
}
function dailyTrips(interval) {
  const SERVICE_SPAN_MIN = 18.5 * 60; // 첫차 05:30~막차 24:00 가정(상세 운행시간표 미확보, 추정)
  const PEAK_MIN = 4 * 60; // 출퇴근 피크 합 4시간(아침·저녁 2시간씩) 가정
  return Math.round(PEAK_MIN / interval.peak + (SERVICE_SPAN_MIN - PEAK_MIN) / interval.offpeak);
}

function StationNav({ stations, st }) {
  const nav = useRef(null);
  // 지금 역이 목록 가운데 오게
  useLayoutEffect(() => {
    const cur = nav.current?.querySelector("[aria-current]");
    if (cur) nav.current.scrollTop = cur.offsetTop - nav.current.clientHeight / 2 + cur.offsetHeight / 2;
  }, [st]);
  return (
    <nav className="stnav" aria-label="역 바꾸기" ref={nav}>{stations.map(x => {
      const c = x.counts, n = c.빨강 + c.노랑;
      const sub = !x.in_service ? "개통 전" : c.빨강 ? `높음 ${c.빨강}개` + (c.노랑 ? ` · 보통 ${c.노랑}개` : "") : c.노랑 ? `보통 ${c.노랑}개` : "모두 낮음";
      return <button key={x.id} className="snav" title="높음·보통인 부품 수(문마다 부품을 하나씩 셈)" aria-current={x.id === st ? "page" : undefined} {...goBtn({ name: "station", st: x.id })}>
        <b>{x.name}</b><span>{sub}{x.repeat_doors ? <> · <span className="snrep">↻ 반복 {x.repeat_doors}</span></> : null}</span>{n ? <MiniBar c={c} /> : null}</button>;
    })}</nav>
  );
}
function Switcher({ stations, st }) {
  const at = stations.findIndex(x => x.id === st), prev = stations[at - 1], next = stations[at + 1];
  return (
    <div className="switcher">
      <button className="swbtn" disabled={!prev} {...(prev ? goBtn({ name: "station", st: prev.id }) : {})}>‹ {prev ? prev.name : "이전 역 없음"}</button>
      <select aria-label="다른 역으로 이동" value={st} onChange={e => go({ name: "station", st: Number(e.target.value) })}>{stations.map(x => <option key={x.id} value={x.id}>{x.seq}. {x.name}</option>)}</select>
      <button className="swbtn" disabled={!next} {...(next ? goBtn({ name: "station", st: next.id }) : {})}>{next ? next.name : "다음 역 없음"} ›</button>
    </div>
  );
}

// 장애 이력 양식에서 저장한 역 정보(기록을 올리면 채워진다). 빈 칸은 안 보인다
const STATION_INFO = [["structure", "PSD 설치"], ["install_year", "설치년도"], ["manufacturer", "제조업체"], ["control_system", "제어시스템"],
  ["dcu_vendor", "DCU(MCU) 업체"], ["office", "관할사업소"], ["install_owner", "설치주체"]];
// 역 환경(고정 파일 data/private/역환경.xlsx): 카테고리마다 항목. 아직 안 적은 값은 "미입력"
function EnvPanel({ env }) {
  if (!env || !env.categories.length) return null;
  const filled = env.categories.reduce((n, c) => n + c.items.filter(i => i.value !== null && i.value !== undefined).length, 0);
  // 화면엔 파일 경로를 적지 않는다(2026-11-30 — 담당자에겐 뜻 없는 개발자 글). 경로는 README·역환경 파일 안내 시트에 있다
  const note = env.source === "sample" ? "아직 실제 역 환경 파일이 없습니다 — 관리자가 넣으면 여기에 보입니다." :
    filled ? "역 환경 파일에서 읽은 값 · 계산에는 아직 쓰지 않습니다." : "아직 적은 값이 없습니다 — 관리자가 역 환경 파일에 적으면 여기에 보입니다.";
  return (
    <details className="more" open={filled > 0 || undefined}><summary><b>역 환경</b> <span className="small muted">{note}</span></summary>
      {env.categories.map(c => <div key={c.category}><h4 style={{ margin: "6px 0" }}>{c.category}</h4><dl className="kv">{c.items.map(i => <FragKV key={i.name} t={i.name} title={i.desc || ""}>
        {i.value === null || i.value === undefined ? <span className="muted small">미입력</span> : String(i.value) + (i.unit ? " " + i.unit : "")}</FragKV>)}</dl></div>)}
      {env.warnings.length > 0 && <details className="more"><summary className="small">역 환경 파일 확인할 것 {env.warnings.length}건</summary><ul className="small muted" style={{ margin: 0, paddingLeft: 20 }}>{env.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>}
    </details>
  );
}
const FragKV = ({ t, title, children }) => <><dt title={title}>{t}</dt><dd>{children}</dd></>;

// 그 부품이 높음·보통인 문들을 상태로 묶는다. 현황에서 "문 12개"를 눌러 와도 어느 문인지 승강장 그림을 방향마다 밀어 가며 찾아야 했다(2026-11-02)
function doorGroups(x) {
  const groups = [];
  (x.units || []).filter(u => u.status === "빨강" || u.status === "노랑").forEach(u => {
    let g = groups.find(g => g.status === u.status);
    if (!g) groups.push(g = { status: u.status, units: [] });
    g.units.push(u);
  });
  return groups.sort((a, b) => RANK[a.status] - RANK[b.status]);
}
const doorKey = no => String(no || "").split("-").map(n => parseInt(n, 10) || 0);
const byDoorNo = (a, b) => { const [x, y] = [doorKey(a.no), doorKey(b.no)]; return x[0] - y[0] || x[1] - y[1]; };
function doorListText(stName, p, groups) {
  const lines = [`${stName} ${p.name} — 앞으로 6개월 고장 가능성`];
  groups.forEach(g => {
    lines.push(`[${STATE[g.status][0]}] ${g.units.length}개`);
    Object.entries(catalog.sides).forEach(([sid, label]) => {
      const nos = g.units.filter(u => u.side === sid).sort(byDoorNo).map(u => u.no);
      if (nos.length) lines.push(`  ${label}: ${nos.join(", ")}`);
    });
  });
  return lines.join("\n");
}
function DoorListRow({ stName, p, x, open }) {
  const groups = doorGroups(x);
  const safe = x.counts.초록 + x.counts.확인_필요;
  const copy = async () => toast(await copyText(doorListText(stName, p, groups)) ? "문 목록을 복사했습니다. 작업 지시서·메신저에 붙여 넣으세요." : "복사하지 못했습니다. 직접 골라 복사하세요.");
  return (
    <tr className="plist" hidden={!open}><td colSpan={6}>
      {groups.map(g => <div key={g.status} className="dgroup"><span className="dhead"><Pill s={g.status} /> <span className="num">{g.units.length}개</span></span>
        {Object.entries(catalog.sides).map(([sid, label]) => {
          const us = g.units.filter(u => u.side === sid).sort(byDoorNo);  // 1-1, 1-2 … 차량·문 순서(2026-11-30 — 가능성 순이라 뒤섞여 찾기 어려웠다)
          return us.length ? <Fragment key={sid}><span className="dside">{label}</span>{us.map(u =>
            <button key={u.part_id} type="button" className="dchip" title={label + " " + u.no + " · " + pct(u.prob)} {...goBtn({ name: "part", partId: u.part_id })}>{u.no}</button>)}</Fragment> : null;
        })}</div>)}
      <div className="plist-foot"><span className="small muted">{safe ? `나머지 ${safe}개는 낮음 · ` : ""}문 번호를 누르면 그 부품 상세</span><button type="button" className="btn ghost" onClick={copy}>작업 지시용으로 복사</button></div>
    </td></tr>
  );
}

// ---------- 문마다 전체(2026-11-27) — 2026-12-18부터 맨 아래 "더 보기" 안 ----------
// 이 역의 모든 부품(문마다 + 역 공통)을 엑셀처럼 한 줄씩. 선로·종류·상태로 거르고, 머리글을 눌러 정렬, CSV로 받는다.
function AllParts({ parts, sides, stName }) {
  const [xs, setXs] = useState({ sort: "loc", dir: 1, side: "", group: "", status: "" });
  const order = Object.keys(sides);
  const all = [];
  catalog.partTypes.forEach((p, pi) => (parts[p.code] ? parts[p.code].units || [] : []).forEach(u => {
    const [car, pos] = (u.no || "0-0").split("-").map(Number);
    all.push({ p, pi, u, car, pos, no: u.no || "—", group: (p.group || "").replace(/ 장애$/, ""),
      side: u.side ? (sides[u.side] ? sides[u.side].label : u.side) : "역 장비", sideIx: u.side ? order.indexOf(u.side) : 99 });
  }));
  const loc = (a, b) => a.sideIx - b.sideIx || a.car - b.car || a.pos - b.pos;
  const cmp = {
    loc: (a, b) => loc(a, b) || a.pi - b.pi,
    group: (a, b) => a.group.localeCompare(b.group, "ko") || a.pi - b.pi || loc(a, b),
    part: (a, b) => a.pi - b.pi || loc(a, b),
    status: (a, b) => RANK[a.u.status] - RANK[b.u.status] || b.u.prob - a.u.prob,
    prob: (a, b) => b.u.prob - a.u.prob || loc(a, b),
  }[xs.sort];
  const rows = all.filter(r => (!xs.side || r.side === xs.side) && (!xs.group || r.group === xs.group) && (!xs.status || r.u.status === xs.status))
    .sort((a, b) => xs.dir * cmp(a, b));
  const uniq = arr => [...new Set(arr)];
  const sel = (key, label, opts) => <label className="small">{label} <select value={xs[key]} onChange={e => setXs(x => ({ ...x, [key]: e.target.value }))}><option value="">전체</option>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>;
  const th = (k, t) => k ? <th><button type="button" className="xsort" onClick={() => setXs(x => ({ ...x, sort: k, dir: x.sort === k ? -x.dir : 1 }))}>{t}<span aria-hidden="true">{xs.sort === k ? (xs.dir > 0 ? " ▲" : " ▼") : ""}</span></button></th> : <th>{t}</th>;
  const csv = () => downloadCsv([["역", "선로", "출입문", "종류", "부품", "상태", "6개월 고장 가능성(%)"],
    ...rows.map(r => [stName, r.side, r.no === "—" ? "" : r.no, r.group, r.p.name, STATE[r.u.status][0], Math.round(r.u.prob * 1000) / 10])],
    `${stName}_부품전체_${new Date().toISOString().slice(0, 10)}.csv`);
  return <>
    <div className="filters">{sel("side", "선로", uniq(all.map(r => r.side)).map(s => [s, s]))}{sel("group", "종류", uniq(all.map(r => r.group)).map(g => [g, g]))}{sel("status", "상태", ["빨강", "노랑", "초록", "확인_필요"].map(s => [s, STATE[s][0]]))}
      <span className="small muted">{rows.length.toLocaleString()}개 / 전체 {all.length.toLocaleString()}개</span><button type="button" className="linkbtn" onClick={csv}>이 표를 엑셀(CSV)로 받기</button></div>
    <div className="xwrap"><table className="ptable xtable"><thead><tr>{th("loc", "선로")}{th("", "출입문")}{th("group", "종류")}{th("part", "부품")}{th("status", "상태")}{th("prob", "6개월 고장 가능성")}</tr></thead>
      <tbody>{rows.map(r => <tr key={r.u.part_id} className="prow" {...goRow({ name: "part", partId: r.u.part_id })}><td>{r.side}</td><td className="num">{r.no}</td><td>{r.group}</td><td><b>{r.p.name}</b></td><td><Pill s={r.u.status} /></td><td className="num">{pct(r.u.prob)}</td></tr>)}</tbody></table></div>
    {!rows.length && <p className="small muted">거른 조건에 맞는 부품이 없습니다.</p>}
  </>;
}
// ---------- 점검할 부품(2026-12-18) ----------
// 역 화면에서 담당자가 할 일은 "높음·보통인 부품을 어느 문에서 챙기나" 하나다. 전 종류를 다 펼치면 무엇을 할지 안 보여서
// 높음·보통만 보이고, 낮음·기록 부족은 접어 둔다. "6개월 예상 고장" 열은 뺐다(같은 내용은 내년 부품 수량 탭).
const isAct = x => x.status === "빨강" || x.status === "노랑";
function PartSummary({ parts, stName, view }) {
  const [open, setOpen] = useState(() => new Set(view.plist ? [view.plist] : []));
  const [showRest, setShowRest] = useState(false);
  const box = useRef(null);
  // 현황에서 "문 N개"를 눌러 막 들어왔을 때만 목록까지 내려 준다
  useEffect(() => {
    const el = box.current?.querySelector(".plist:not([hidden])");
    if (el && !view.keep) el.previousElementSibling.scrollIntoView({ block: "center" });
  }, []);  // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (e, code) => {
    e.stopPropagation();  // 줄 전체가 부품 상세로 가는 버튼이라 막는다
    const n = new Set(open), was = n.has(code);
    if (was) n.delete(code); else n.add(code);
    setOpen(n);
    // 주소에도 남겨, 문·방향을 바꿔도 펼친 목록이 그대로 있게 한다
    replaceView({ ...view, plist: was ? (view.plist === code ? undefined : view.plist) : code });
  };
  const rows = catalog.partTypes.filter(p => parts[p.code]).map(p => ({ p, x: parts[p.code] })).sort((a, b) => byUrgency(a.x, b.x));
  const act = rows.filter(r => isAct(r.x)), rest = rows.filter(r => !isAct(r.x));
  const row = ({ p, x }) => {
    const listable = p.unit !== "station" && isAct(x);
    const isOpen = listable && open.has(p.code);
    const n = x.counts.빨강 + x.counts.노랑;
    return [
      <tr key={p.code} className="prow" {...goRow({ name: "part", partId: x.part_id })}><td><b>{p.name}</b></td><td><Pill s={x.status} /></td><td className="num"><b>{pct(x.prob)}</b></td>
        <td className="num">{p.unit === "station" ? <span className="muted">역 장비</span> : n ? <>{n} <span className="muted">/ {x.total}개</span></> : <span className="muted">—</span>}</td>
        <td>{listable && <button type="button" className="linkbtn" style={{ padding: 0 }} aria-expanded={isOpen} onClick={e => toggle(e, p.code)}>{isOpen ? "문 목록 닫기" : "문 목록"}</button>}</td></tr>,
      listable && <DoorListRow key={p.code + "-l"} stName={stName} p={p} x={x} open={isOpen} />,
    ];
  };
  return (
    <div className="panel" id="partsum" ref={box}>
      <div className="headrow"><h3>점검할 부품</h3></div>
      <p className="small muted" style={{ margin: "0 0 8px" }}>{act.length
        ? '앞으로 6개월 안 고장 가능성이 높음·보통인 부품 · "문 목록"을 누르면 어느 문인지'
        : "지금 높음·보통인 부품이 없습니다."}</p>
      <div className="scroll"><table className="ptable"><tbody>
        <tr><th>부품</th><th>상태</th><th title="문이 여럿이면 그중 가장 높은 문의 값">6개월 안 고장 가능성</th><th>해당 문</th><th></th></tr>
        {act.map(row)}
        {showRest && rest.map(row)}
      </tbody></table></div>
      {rest.length > 0 && <button type="button" className="linkbtn" style={{ marginTop: 6 }} onClick={() => setShowRest(v => !v)}>
        {showRest ? "낮음·기록 부족 부품 접기" : `낮음·기록 부족 부품 ${rest.length}종 보기`}</button>}
    </div>
  );
}

// 아래 "안전문 N-N" 칸(문 사진 + 부품 표). 문을 고르면 이 칸만 새로 받아 바꾼다(받는 동안엔 앞 문을 그대로)
// 2026-12-18 그림 대신 실물 사진(모든 역 같은 사진 — 동해선 역별 정면 사진은 구하지 못함). 사진 위 부품 자리에 상태 색 표시,
// 누르면 부품 상세. 모터·벨트·DCU 등은 위 기계함 덮개 안이라 사진엔 안 보여 대략의 자리에 둔다.
// 사진: "Platform screen doors, 2011", Tom Page, CC BY-SA 2.0 (위키미디어 공용, 서울 지상역 정면) — 출처 표시는 사진 아래에 꼭 남긴다
const PHOTO = { w: 1920, h: 1440, crop: [0, 110, 1920, 1330] };  // 원본 크기, 보여 줄 부분 [x, y, 너비, 높이](위 천장 철골은 자른다)
const PHOTO_SPOTS = [  // [부품 코드, 이름, 사진 x, 사진 y] — 원본 사진 좌표(기계함 y 120~360, 문짝 x 485~1440, 바닥 y ~1290)
  ["MOTOR", "모터", 240, 280], ["BELT", "벨트", 560, 280], ["ELOCK", "전자정", 962, 185], ["OCSENS", "개폐센서", 1360, 280], ["DCU", "DCU", 1700, 280],
  ["HANGER", "행거", 720, 410],
  ["OBST", "장애물센서", 962, 960], ["DDET", "검지센서", 1455, 700],
  ["GUIDE", "가이드레일", 720, 1262],
];
function DoorPhoto({ d }) {
  const [cx, cy, cw, ch] = PHOTO.crop, pc = (v, a, b) => ((v - a) / b * 100).toFixed(2) + "%";
  return (
    <figure className="doorfig">
      <div className="psdphoto" style={{ aspectRatio: `${cw} / ${ch}` }} role="group" aria-label={`안전문 ${d.door.no} 사진과 부품 상태`}>
        <img src={psdPhoto} alt="" style={{ width: (PHOTO.w / cw * 100) + "%", left: pc(0, cx, cw), top: pc(0, cy, ch) }} />
        {PHOTO_SPOTS.map(([code, label, x, y]) => {
          const u = d.units.find(z => z.part_type_code === code);
          if (!u) return null;
          return <button key={code} type="button" className={"hot c-" + u.status} style={{ left: pc(x, cx, cw), top: pc(y, cy, ch) }}
            title={`${u.part_name} · ${STATE[u.status][0]} · 6개월 안 고장 가능성 ${pct(u.prob)} — 누르면 상세`} onClick={() => go({ name: "part", partId: u.part_id })}>
            <i aria-hidden="true"></i>{label}</button>;
        })}
      </div>
      <figcaption className="small muted">표시를 누르면 그 부품 상세 · 기계함 안 부품은 대략의 자리 · 사진(예시, 동해선 아님): Tom Page, <a href="https://commons.wikimedia.org/wiki/File:Platform_screen_doors,_2011.jpg" target="_blank" rel="noreferrer">CC BY-SA 2.0</a></figcaption>
    </figure>
  );
}
function DoorPanel({ doorId }) {
  const load = useLoad(() => api(`/api/doors/${doorId}`), [doorId]);
  if (load.err) return <div className="panel doorpanel"><p className="small muted">{load.err}</p></div>;
  const d = load.data;
  if (!d) return <div className="panel doorpanel"><p className="muted small">불러오는 중…</p></div>;
  const door = d.door;
  return (
    <div className="panel doorpanel">
      <div className="psdhead"><h2>안전문 {door.no}</h2><span className="muted small">{door.side_label}</span></div>
      <RepeatNote d={d} />
      <div className="doorgrid">
        <DoorPhoto d={d} />
        <div className="doorparts"><div className="scroll"><table className="ptable"><tbody>
          <tr><th>부품</th><th>상태</th><th>6개월 안 고장 가능성</th><th title="지금 나이 / 이 역 평균 수명">나이 / 평균 수명</th></tr>
          {[...d.units].sort(byUrgency).map(x => <tr key={x.part_id} className="prow" {...goRow({ name: "part", partId: x.part_id })}><td><b>{x.part_name}</b> <span className="small muted">{(x.group || "").replace(" 장애", "")}</span></td>
            <td><Pill s={x.status} /></td><td className="num"><b>{pct(x.prob)}</b></td><td className="num muted">{yr(x.age)} / {yr(x.cycle_years)}</td></tr>)}
        </tbody></table></div></div>
      </div>
    </div>
  );
}

// ---------- 역 공통 장비 그림(2026-11-27) ----------
// 문에 달리지 않은 장비(역·선로에 하나씩)를 승강장 모양으로 놓는다. 칸은 대분류 이름으로 정해, 분류표가 바뀌어도 새 소분류가
// 알맞은 칸에 들어가고 맞는 칸이 없으면 "그 밖"에 놓인다. 칩 색 = 상태, 아래 숫자 = 6개월 고장 가능성, 누르면 부품 상세.
const ST_ZONES = [
  { key: "show", label: "현시 — 승강장 위", match: g => g.includes("현시") },
  { key: "door", label: "문 — 승강장 끝·벽", match: g => g.includes("도어") },
  { key: "ctrl", label: "제어반", match: g => g.includes("제어") },
  { key: "power", label: "전원", match: g => g.includes("전원") },
  { key: "track", label: "선로 쪽 센서·통신", match: g => g.includes("센서") || g.includes("통신") },
];
const textW = s => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 12 : 7.2), 0);
function StationEquip({ parts }) {
  const items = catalog.partTypes.filter(p => p.unit === "station" && parts[p.code])
    .map(p => ({ p, x: parts[p.code], label: p.name.replace(/\s*\(.*\)\s*/, "") }));
  if (!items.length) return null;
  const by = {};
  items.forEach(it => { const z = (ST_ZONES.find(z => z.match(it.p.group || "")) || { key: "etc" }).key; (by[z] = by[z] || []).push(it); });
  const W = 720, L = 16, R = 704, PAD = 10, ROW = 46, CAP = 22, GAP = 12;
  const place = (x, w, list) => {  // 칸 안에서 왼쪽부터 놓고 넘치면 다음 줄
    let cx = x + PAD, row = 0;
    const out = (list || []).map(it => {
      const cw = Math.max(52, Math.ceil(textW(it.label)) + 18);
      if (cx + cw > x + w - PAD && cx > x + PAD) { row++; cx = x + PAD; }
      const r = { ...it, cx, row, cw }; cx += cw + 8; return r;
    });
    return { out, rows: out.length ? row + 1 : 0 };
  };
  const chip = (it, y0) => {
    const y = y0 + CAP + it.row * ROW, x0 = it.x, t = `${it.p.name} · ${STATE[x0.status][0]} · 6개월 고장 가능성 ${pct(x0.prob)}`;
    return <g key={it.p.code}><g className={"chip c-" + x0.status} tabIndex={0} role="link" aria-label={t} {...keyClick(() => go({ name: "part", partId: x0.part_id }))}><title>{t}</title>
      <rect x={it.cx} y={y} width={it.cw} height="24" rx="5" /><text x={it.cx + it.cw / 2} y={y + 16} textAnchor="middle">{it.label}</text></g>
      <text className="due" x={it.cx + it.cw / 2} y={y + 37} textAnchor="middle">{x0.status === "확인_필요" ? "기록 부족" : pct(x0.prob)}</text></g>;
  };
  const zone = (k, x, y, w, h, label, placed) => <g key={k}><rect className="zone" x={x} y={y} width={w} height={h} rx="6" /><text className="zcap" x={x + 8} y={y + 15}>{label}</text>{placed.out.map(it => chip(it, y))}</g>;
  const hOf = rows => CAP + Math.max(1, rows) * ROW;
  let y = 8;
  const svg = [];
  if (by.show) { const p = place(L, R - L, by.show), h = hOf(p.rows); svg.push(zone("show", L, y, R - L, h, ST_ZONES[0].label, p)); y += h + GAP; }
  // 가운데 줄: 문·제어반·전원(있는 칸만 나란히) — 승강장 바닥 위
  const mid = ["door", "ctrl", "power"].filter(k => by[k]);
  if (mid.length) {
    const w = (R - L - GAP * (mid.length - 1)) / mid.length;
    const ps = mid.map((k, i) => ({ k, x: L + i * (w + GAP), p: place(L + i * (w + GAP), w, by[k]) }));
    const h = hOf(Math.max(...ps.map(q => q.p.rows)));
    svg.push(<rect key="plat" className="plat" x={L - 8} y={y - 6} width={R - L + 16} height={h + 12} rx="4" />);
    ps.forEach(q => svg.push(zone(q.k, q.x, y, w, h, ST_ZONES.find(z => z.key === q.k).label, q.p)));
    y += h + 6;
    svg.push(<line key="edge" className="edge" x1={L - 8} x2={R + 8} y1={y} y2={y} />);
    y += GAP;
  }
  if (by.track) {
    const p = place(L, R - L, by.track), h = hOf(p.rows);
    svg.push(zone("track", L, y, R - L, h, ST_ZONES[4].label, p));
    y += h + 10;
    const yy = y;
    svg.push(<g key="rails">{Array.from({ length: 24 }, (_, i) => <line key={i} className="tie" x1={L + 8 + i * 29} x2={L + 8 + i * 29} y1={yy - 3} y2={yy + 15} />)}
      <line className="rl" x1={L - 8} x2={R + 8} y1={yy} y2={yy} /><line className="rl" x1={L - 8} x2={R + 8} y1={yy + 12} y2={yy + 12} /></g>);
    y += 22;
  }
  if (by.etc) { const p = place(L, R - L, by.etc), h = hOf(p.rows); svg.push(zone("etc", L, y, R - L, h, "그 밖", p)); y += h + GAP; }
  const worst = items.filter(it => it.x.status === "빨강" || it.x.status === "노랑").length;
  return (
    <div>
      <h4 style={{ margin: "12px 0 4px" }}>역 장비</h4>
      <p className="small muted" style={{ margin: "0 0 6px" }}>문에 달리지 않고 역·선로에 하나씩 있는 장비 {items.length}종{worst ? ` · 높음·보통 ${worst}종` : ""} · 아래 숫자는 6개월 안 고장 가능성 · 누르면 상세 · 자리는 장비 종류로 나눈 그림이라 실제 위치와 다를 수 있습니다.</p>
      <svg className="stsvg" viewBox={`0 0 ${W} ${y + 4}`} role="img" aria-label="역 장비 배치와 상태">{svg}</svg>
    </div>
  );
}

export default function StationView({ view, nonce }) {
  const st = view.st;
  const load = useLoad(() => Promise.all([api(`/api/stations/${st}`), api("/api/stations")]), [nonce]);
  return <Loaded load={load}>{([detail, list]) => {
    const s = detail.station;
    const head = <nav className="crumbs"><button {...goBtn({ name: "route" })}>역 목록</button><span>›</span><span>{s.name}</span></nav>;
    if (!s.in_service) return (
      <section className="view">{head}
        <div className="stlayout"><StationNav stations={list.stations} st={st} /><div className="stmain">
          <Switcher stations={list.stations} st={st} />
          <div className="panel"><h2>{s.name}</h2><p className="muted">{openPlan(s)} · 아직 스크린도어(PSD)가 설치되지 않아 교체주기를 계산할 대상이 없습니다.</p></div>
        </div></div>
      </section>
    );
    const sideKeys = Object.keys(detail.sides);  // 이 역의 선로(상·하 본선 + 기록에 나온 부본선)
    const sid = (view.side && detail.sides[view.side]) ? view.side
      : (view.door && sideKeys.find(k => detail.sides[k].doors.some(d => d.id === view.door))) || sideKeys[0];
    const sideDoors = detail.sides[sid].doors;
    // 문을 고르지 않았으면 이 선로에서 고장 가능성이 가장 높은 문을 펼친다 — 들어오자마자 문 사진이 보이게(2026-12-19 사용자 요청)
    const picked = sideDoors.find(d => d.id === view.door);
    const doorId = picked ? view.door
      : ([...sideDoors].sort((a, b) => RANK[a.worst_status] - RANK[b.worst_status] || b.worst_prob - a.worst_prob)[0] || {}).id ?? null;
    const c = detail.counts;
    // 문·방향 고르기: 받은 데이터로 보이는 것만 바꾸고 주소는 쌓는다(뒤로 가기로 돌아올 수 있게, 스크롤은 그대로)
    const pick = (side, door) => pushView({ ...view, side, door, keep: true });
    // 반복 고장 의심 문은 방향과 상관없이 역 요약에 적고, 누르면 그 문으로 간다
    const repDoors = Object.entries(detail.sides).flatMap(([k, sd]) => sd.doors.filter(d => d.repeat).map(d => ({ ...d, side: k })));
    return (
      <section className="view">{head}
        <div className="stlayout"><StationNav stations={list.stations} st={st} /><div className="stmain">
          <Switcher stations={list.stations} st={st} />
          <div className="panel">
            <h2>{s.name}{s.aliases && s.aliases.length ? <> <span className="small muted">(옛 이름 {s.aliases.join(", ")})</span></> : null}</h2>
            <div className="legend"><span className="small muted">6개월 안에 챙길 부품</span> <Pill s="빨강" /> {c.빨강}개 <Pill s="노랑" /> {c.노랑}개</div>
            {repDoors.length > 0 && <div className="repnote on" style={{ margin: 0 }}><b>↻ 반복 고장 의심 문 {repDoors.length}곳</b> — {repDoors.map((d, i) => <span key={d.id}>{i ? ", " : ""}<button className="linkbtn" style={{ padding: 0, fontWeight: 700 }} onClick={() => pick(d.side, d.id)}>{d.label}</button></span>)}
              <span className="small muted"> · 같은 역 다른 문보다 고장이 유난히 잦습니다. 누르면 그 문으로 갑니다.</span></div>}
            <div className="filters"><span className="small muted">{s.name}역 보고서</span><ReportBox fixedSt={s.id} /></div>
          </div>
          <PartSummary key={nonce} parts={detail.parts} stName={s.name} view={view} />
          <div className="panel">
            <div className="psdhead"><h3>승강장 안전문</h3><div className="dirtabs" role="group" aria-label="선로 선택">{sideKeys.map(k =>
              <button key={k} className="dirtab" aria-pressed={k === sid} onClick={() => pick(k, undefined)}>{detail.sides[k].label}</button>)}</div></div>
            <div className="strip-wrap"><div className="strip">{[1, 2, 3, 4].map(car => <div key={car} className="car"><div className="carlabel">{car}호차</div><div className="cardoors">
              {sideDoors.filter(d => d.car === car).map(d =>
                <button key={d.id} className={`psd c-${d.worst_status} ${d.repeat ? "rep" : ""}`} aria-pressed={d.id === doorId} aria-label={d.no + " · " + STATE[d.worst_status][0] + (d.repeat ? " · 반복 고장 의심" : "")} onClick={() => pick(sid, d.id)}>
                  <span className="psd-head"></span><span className="psd-glass"><i></i><i></i></span>{d.repeat ? <span className="psd-no rep" title="반복 고장 의심">↻ {d.no}</span> : <span className="psd-no">{d.no}</span>}</button>)}
            </div></div>)}</div></div>
            <Legend checkN={c.확인_필요} extra={repDoors.length ? <><span className="repbadge">↻ 반복</span><span className="muted">반복 고장 의심</span></> : null} />
            {!picked && doorId && <p className="small muted" style={{ margin: "6px 0 0" }}>고장 가능성이 가장 높은 문을 먼저 보여 줍니다 · 다른 문을 누르면 바뀝니다.</p>}
          </div>
          {doorId && <DoorPanel doorId={doorId} />}
          <div className="panel">
            <details className="more"><summary><b>더 보기</b> <span className="small muted">문마다 전체 표 · 역 장비 · 역 정보</span></summary>
              <h4 style={{ margin: "12px 0 4px" }}>문마다 전체 ({catalog.partTypes.reduce((n, p) => n + (detail.parts[p.code] ? detail.parts[p.code].total : 0), 0).toLocaleString()}개)</h4>
              <AllParts parts={detail.parts} sides={detail.sides} stName={s.name} />
              <StationEquip parts={detail.parts} />
              <h4 style={{ margin: "12px 0 4px" }}>역 정보</h4>
              <dl className="kv"><dt>개통일</dt><dd>{openLabel(s)}</dd><dt>PSD 설치일</dt><dd>{fmtDateKR(s.psd_install_date)} <span className="small muted">(교체 기록이 없는 부품은 이날부터 셉니다)</span></dd>
                <dt>날씨</dt><dd>가까운 기상 관측소 {s.aws_station}</dd>{s.vendor && <><dt>유지보수</dt><dd>{s.vendor}</dd></>}
                <dt>문 수</dt><dd>선로마다 16개 · 선로 {sideKeys.length}개({sideKeys.map(k => detail.sides[k].label).join(", ")})</dd>
                {STATION_INFO.filter(([k]) => s.info && s.info[k]).map(([k, l]) => <FragKV key={k} t={l}>{String(s.info[k])}</FragKV>)}
                <dt>운행</dt><dd>방향마다 하루 약 {dailyTrips(s.service_interval_min)}회</dd></dl>
              <EnvPanel env={detail.environment} />
            </details>
          </div>
        </div></div>
      </section>
    );
  }}</Loaded>;
}
