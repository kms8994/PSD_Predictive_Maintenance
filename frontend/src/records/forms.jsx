// 정비기록 탭의 입력 칸 두 개: 기록 입력(2026-12-01)과 엑셀 한 번 올리기
import { useState } from "react";
import { apiJson, apiUpload, catalog, toast, rememberWho } from "../shared.js";

const localToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

// 기록 입력: 저장하면 DB에 넣고, 연동 엑셀에도 같은 양식으로 한 줄 쓴다(psd/excel_write.py). 저장 뒤엔 부모가 key로 칸을 비운다
export function EntryForm({ stations, linked, ob, whoName, onSaved }) {
  const today = localToday();
  const [f, setF] = useState({ day: today, st: "", unit: "", side: Object.keys(catalog.sides)[0] || "", car: "1", pos: "1",
    reason: Object.keys(catalog.reasons)[0] || "", action: "", symptom: "", cause: "", detail: "", worker: "" });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = k => e => setF(x => ({ ...x, [k]: e.target.value }));
  const p = catalog.part[f.unit];
  const door = !!(p && p.unit === "door");

  const submit = async e => {
    e.preventDefault();
    setErr(null);
    if (!f.day || !f.st || !p || !f.action) { setErr("발생일·역·부품·조치사항을 고르세요."); return; }
    const body = { day: f.day, station_id: Number(f.st), unit_code: p.code, reason: f.reason, action: f.action,
      symptom: f.symptom || null, cause: f.cause, action_detail: f.detail, worker: f.worker, entered_by: whoName() || null };
    if (door) { body.side = f.side; body.door_no = `${f.car}-${f.pos}`; }
    setBusy(true);
    try {
      const r = await apiJson("/api/replacement-records/entry", "POST", body);
      const x = r.excel;
      toast(!x.linked ? "저장했습니다" : x.written ? `저장했습니다 · 엑셀 ${x.row_no}행에 썼습니다` : x.error ? "저장했습니다 · 엑셀에 못 씀" : "저장했습니다 · Excel이 닫히면 씁니다");
      onSaved();
    } catch (ex) { setErr(ex.message); }
    setBusy(false);
  };
  const opts = obj => Object.entries(obj).map(([k, l]) => <option key={k} value={k}>{l}</option>);
  return (
    <form className="panel form" id="entryform" noValidate onSubmit={submit}>
      <div className="headrow"><h2>기록 입력</h2><span className="small muted">{linked ? "저장하면 연동 엑셀에도 같이 씁니다" : "연동 파일이 없어 프로그램에만 저장됩니다"}</span></div>
      {ob && ob.waiting > 0 && <p className="small" style={{ margin: 0, color: "var(--amber)" }}>엑셀에 아직 못 쓴 기록 {ob.waiting}건 — {ob.error || "Excel이 닫히면 씁니다"}</p>}
      <div className="egrid">
        <label>발생일<input type="date" value={f.day} max={today} required onChange={set("day")} /></label>
        <label>역<select value={f.st} required onChange={set("st")}><option value="">고르기</option>{stations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>부품<select value={f.unit} required onChange={e => setF(x => ({ ...x, unit: e.target.value, symptom: "" }))}><option value="">고르기</option>{catalog.partTypes.map(t => <option key={t.code} value={t.code}>{t.name}</option>)}</select></label>
        <label className="en-door" hidden={!door}>선로<select value={f.side} onChange={set("side")}>{opts(catalog.sides)}</select></label>
        <label className="en-door" hidden={!door}>출입문<span className="eline">
          <select aria-label="호차" value={f.car} onChange={set("car")}>{[1, 2, 3, 4].map(i => <option key={i} value={i}>{i}</option>)}</select>-
          <select aria-label="문" value={f.pos} onChange={set("pos")}>{[1, 2, 3, 4].map(i => <option key={i} value={i}>{i}</option>)}</select></span></label>
        <label>장애인지<select value={f.reason} onChange={set("reason")}>{opts(catalog.reasons)}</select></label>
        <label>조치사항<select value={f.action} required onChange={set("action")}><option value="">고르기</option>{opts(catalog.actions)}</select></label>
        <label>장애내용<select value={f.symptom} disabled={!p} onChange={set("symptom")}><option value="">{p ? "(선택)" : "부품을 먼저 고르세요"}</option>{((p && p.symptoms) || []).map(s => <option key={s}>{s}</option>)}</select></label>
        <label>고장원인<input type="text" maxLength={500} value={f.cause} placeholder="(선택)" onChange={set("cause")} /></label>
        <label>조치 내용<input type="text" maxLength={500} value={f.detail} placeholder="(선택)" onChange={set("detail")} /></label>
        <label>조치자<input type="text" maxLength={50} value={f.worker} placeholder="(선택)" onChange={set("worker")} /></label>
      </div>
      {err && <p className="err">{err}</p>}
      <div className="filters"><button className="btn" type="submit" disabled={busy}>{busy ? "저장하는 중..." : "기록 저장"}</button></div>
    </form>
  );
}

// 연동 없이 파일 한 번 올리기: 누적 파일을 통째로 올리면 비교해 보여 주고, "반영하기"를 눌러야 저장한다.
// 연동 파일을 정해 두면 숨긴다(기록 입력·연동 반영이 "올리는 사람" 이름을 같이 쓰므로 칸은 남겨 둔다)
export function UploadForm({ linked, openDefault, who, setWho, onCompared, onPicked, onApplied }) {
  const [picked, setPicked] = useState(null);
  const [over, setOver] = useState(false);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const pick = file => { setPicked(file); setErr(null); onPicked(); };

  const compare = async del => {
    const r = await apiUpload("/api/replacement-records/compare", picked, { delete_missing: del });
    onCompared(r, {
      onRecompare: compare,
      onApply: async d => {
        const w = rememberWho(who.trim()) || "";  // 다음에 또 적지 않게 이 브라우저에 기억
        const res = await apiUpload("/api/replacement-records/sync", picked, { delete_missing: d, ...(w ? { uploaded_by: w } : {}) });
        if (!res.batch_id) { toast("바뀐 기록이 없습니다."); onPicked(); return; }
        onApplied(res);
      },
    });
  };
  const submit = async e => {
    e.preventDefault();
    if (!picked) { setErr("엑셀 파일을 먼저 고르세요."); return; }
    setErr(null); setBusy(true);
    try { await compare(null); } catch (ex) { setErr(ex.message); onPicked(); }
    setBusy(false);
  };

  const form = (
    <form className="panel form" id="xlsxform" noValidate hidden={linked} onSubmit={submit}>
      <div className="headrow"><h2>정비기록 엑셀 올리기</h2><a className="linkbtn" href="/api/replacement-records/template" download>빈 양식 내려받기 ›</a></div>
      <p className="small muted">누적 파일을 통째로 올리면 비교해 보여 주고, "반영하기"를 눌러야 저장합니다.</p>
      <label className={"drop" + (over ? " over" : "") + (picked ? " has" : "")}
        onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); const file = e.dataTransfer.files[0]; if (file) pick(file); }}>
        <input type="file" accept=".xlsx" className="vh" onChange={e => pick(e.target.files[0] || null)} />
        <b>{picked ? `${picked.name} — "비교하기"를 누르세요` : "엑셀 파일을 여기에 끌어다 놓거나, 눌러서 고르세요"}</b>
        <span className="small muted">.xlsx · 코레일 장애 이력 양식 그대로</span></label>
      <details className="more"><summary>작성 규칙</summary><ul className="small muted" style={{ margin: 0, paddingLeft: 20 }}>
        <li><b>현장에서 쓰는 코레일 "장애 이력 관리 현황" 양식 파일을 그대로 올리면 됩니다.</b> "고장현황 전체" 시트에서 머리글 줄(양식은 12행)을 찾아 그 아래를 읽고, 수식만 깔린 빈 줄과 동해선이 아닌 줄은 건너뜁니다.</li>
        <li>꼭 있어야 하는 칸: 년도·월·일, 역, 장애인지, 장애부위②(소분류), 조치사항. 문마다 있는 소분류(구동부·가이드레일·DCU 등)는 승강장 선로(예: "상본선(#3)")와 출입문(예: "2-1")도 적습니다.</li>
        <li>이미 들어간 줄은 그대로 넘어가고 새로 적은 줄만 들어갑니다. 같은 파일을 다시 올려도 기록이 늘지 않습니다.</li>
        <li>장애인지: <b>사후조치</b> = 신고를 받고 출동해 조치(고장으로 셈) · <b>사전조치</b> = 점검 중 발견하거나 미리 조치.</li>
        <li>조치사항: <b>교체</b>(주요 부품) · <b>단순교체</b>(부속 부품) · <b>수리</b> · <b>조정</b> · <b>리셋</b> · <b>기타</b>. 장애형태(장애/보수/예방보수)는 조치사항으로 정해집니다 — 규칙과 다르게 적혀 있으면 받되 경고로 알려 줍니다.</li>
        <li>교체주기 계산에서는 <b>사후조치</b>를 고장 한 번으로 셉니다. 설치일(새 수명 시작)은 <b>교체</b>일 때만 바뀌고, 단순교체·수리·조정·리셋·기타는 부품이 새것이 되지 않습니다.</li>
        <li>기록에 처음 나온 부본선(상부본선·하부본선)은 그 선로의 문을 자동으로 만듭니다. 본부·PSD설치·설치년도·업체 칸은 역 정보로 저장합니다.</li>
        <li>잘못 적은 기록은 엑셀에서 고치거나 지운 뒤 다시 올립니다. 엑셀에서 지운 줄은 프로그램에서도 지웁니다.</li>
        <li>비교는 파일에 나온 역들의, 파일의 가장 이른 날짜~가장 늦은 날짜 사이 기록하고만 합니다. 누적 파일이면 전체, 한 달 파일이면 그 달만 봅니다.
          한 달 파일에 옛날 기록을 고친 줄을 섞으면 범위가 그 날짜까지 넓어지니, 옛날 기록은 누적 파일에서 고쳐 올리세요.</li>
        <li>틀린 줄은 빼고 나머지를 넣으며, 뺀 줄은 몇 행인지 알려 줍니다.</li></ul></details>
      <label className="small muted">올리는 사람 <input type="text" value={who} onChange={e => setWho(e.target.value)} maxLength={50} placeholder="이름(선택) — 업로드 이력에 남습니다" style={{ minWidth: 240 }} /></label>
      {err && <p className="err">{err}</p>}
      <button className="btn" type="submit" disabled={busy || !picked}>{busy ? "비교하는 중..." : "비교하기"}</button>
    </form>
  );
  // 연동 파일이 아직 없으면(처음 한 번 하는 설정) 엑셀 올리기를 접어 둔다(2026-11-30)
  return linked ? form : <details className="more panel" open={openDefault}><summary><b>연동 없이 파일 한 번 올리기</b></summary>{form}</details>;
}
