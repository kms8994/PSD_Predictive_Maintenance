// 정비기록 탭(2026-12-03 React로 옮김): 정비기록 엑셀(원본)을 연동하거나 올려 DB를 엑셀에 맞추고(psd/sync.py, psd/link.py),
// 프로그램에서 기록을 바로 입력하며(psd/excel_write.py), 업로드 이력과 기록 목록을 본다.
import { useEffect, useRef, useState } from "react";
import { api, apiPost, apiJson, catalog, n0, dotDate, fmtTime, toast, rememberWho } from "../shared.js";
import { go } from "../router.js";
import { useLink, setLink, pollLink, linkEvents, recordsState, takeOpenCompare } from "../link.js";
import { RecTable, ResultPanel, ComparePanel, LinkErrorPanel, UndoButton } from "./parts.jsx";
import LinkPanel from "./LinkPanel.jsx";
import { EntryForm, UploadForm } from "./forms.jsx";

const PER_PAGE = 30;
// 마지막 반영(업로드·연동 반영) 결과. 화면 이동 뒤에도 탭 맨 위에 "무엇이 바뀌었는지"로 남긴다(닫기 전까지)
let lastResult = null;

function recordQuery(v) {
  const qs = new URLSearchParams({ limit: PER_PAGE, offset: ((v.rpage || 1) - 1) * PER_PAGE, order: "replaced" });
  if (v.rst) qs.set("station_id", v.rst);
  if (v.rpart) qs.set("part", v.rpart);
  if (v.rfrom) qs.set("date_from", v.rfrom);
  if (v.rto) qs.set("date_to", v.rto);
  if (v.rreason) qs.set("reason", v.rreason);
  if (v.raction) qs.set("action", v.raction);
  return qs.toString();
}

export default function RecordsView({ view, nonce: renderId }) {
  const [data, setData] = useState(null);       // { stations, rec, hist, ob }
  const [loadErr, setLoadErr] = useState(null);
  const [result, setResult] = useState(lastResult);
  // 비교 결과는 한 번에 하나만: where = "link"(연동 칸 아래) | "upload"(올리기 칸 아래)
  const [cmp, setCmp] = useState(null);
  const [who, setWho] = useState(() => rememberWho("") || "");
  const lkLive = useLink();
  const lkcmpRef = useRef(null), cmpRef = useRef(null), lkboxRef = useRef(null);
  const linkShown = useRef(null), linkShownDel = useRef(null), linkSeq = useRef(0), cmpKey = useRef(0);
  const [retry, setRetry] = useState(0);

  // 화면 이동(go)마다 다시 받는다 — 옛 화면과 같게
  useEffect(() => {
    let alive = true;
    Promise.all([api("/api/stations"), api("/api/replacement-records?" + recordQuery(view)), api("/api/upload-batches?limit=10"),
      api("/api/link").catch(() => null), api("/api/replacement-records/outbox").catch(() => null)])
      .then(([st, rec, hist, lk, ob]) => {
        if (!alive) return;
        if (lk) setLink(lk);
        setData({ stations: st.stations, rec, hist, ob, lkLoaded: lk });
        setLoadErr(null);
      })
      .catch(e => { if (alive) setLoadErr(e.message || String(e)); });
    return () => { alive = false; };
  }, [renderId, retry]);  // eslint-disable-line react-hooks/exhaustive-deps

  const lk = data ? (lkLive || data.lkLoaded) : null;
  const linked = !!(lk && lk.path);
  const whoName = () => rememberWho(who.trim());
  const showCmp = (c, ref) => { cmpKey.current++; setCmp({ ...c, key: cmpKey.current }); if (ref) requestAnimationFrame(() => ref.current && ref.current.scrollIntoView({ behavior: "smooth", block: "start" })); };
  const closeCmp = () => { setCmp(null); linkShown.current = null; };
  const finishApply = res => { lastResult = { kind: "upload", ...res }; setResult(lastResult); setCmp(null); go({ name: "records" }); };

  // ---------- 연동 파일: 지금 내용을 비교해 보여 주고, 사람이 "반영하기"를 누르면 그 내용(hash)만 넣는다 ----------
  // del: null = 서버가 정함(엑셀에서 지운 줄은 같이 지움, 2026-12-19), true/false = 사람이 체크로 고름
  async function openLinkCompare(del = null, note = "") {
    const seq = ++linkSeq.current;
    linkShown.current = null;
    showCmp({ where: "link", loading: true }, lkcmpRef);
    let r;
    try { r = await apiJson("/api/link/compare", "POST", { delete_missing: del }); }
    catch (ex) { if (seq === linkSeq.current) showCmp({ where: "link", fail: ex.message }); return; }
    if (seq !== linkSeq.current) return;
    linkShown.current = r.hash; linkShownDel.current = del;
    const head = <><p className="small" style={{ margin: 0, wordBreak: "break-all" }}><span className="pill s-info">연동 파일</span> {r.path} · 파일 수정 {fmtTime(r.modified)}</p>
      {note && <p className="small err" style={{ margin: 0 }}>{note}</p>}</>;
    pollLink();
    if (r.error) { showCmp({ where: "link", error: r, head }); return; }
    showCmp({
      where: "link", r: r.result, o: {
        head, onClose: closeCmp,
        onRecompare: d => openLinkCompare(d),
        onDismiss: r.state === "pending" ? async () => {
          await apiJson("/api/link/dismiss", "POST", { hash: r.hash });
          closeCmp();
          toast("이번 변경은 반영하지 않습니다. 파일이 또 바뀌면 다시 알립니다.");
          pollLink();
        } : null,
        onApply: async d => {
          let res;
          try { res = await apiJson("/api/link/apply", "POST", { hash: r.hash, delete_missing: d, uploaded_by: whoName() }); }
          catch (ex) { if (ex.status === 409) { openLinkCompare(d, ex.message); return; } throw ex; }
          linkShown.current = null;
          if (!res.batch_id) { toast("바뀐 기록이 없습니다."); setCmp(null); pollLink(); return; }
          finishApply(res);
          pollLink();
        },
      },
    });
  }

  // 연동할(바꿀) 파일을 비교해 보여 주고, 확인하면 연동과 반영을 한 번에 한다(2026-12-19 — 예전엔 연동 → 비교 → 반영 세 번)
  async function previewLink(path) {
    linkShown.current = null;
    const r = await apiJson("/api/link/preview", "POST", { path });
    const cur = lk && lk.path;
    const head = <>
      <p className="small" style={{ margin: 0, wordBreak: "break-all" }}><b>{r.path}</b> · 파일 수정 {fmtTime(r.modified)}{r.excel_open ? " · Excel에서 열려 있음" : ""}</p>
      {cur && cur !== r.path && <p className="small" style={{ margin: 0, wordBreak: "break-all" }}>지금 연동 파일 <span className="muted">{cur}</span> 대신 이 파일을 봅니다.</p>}</>;
    const doSet = apply => async () => {
      const st = await apiJson("/api/link", "POST", { path: r.path, hash: r.hash, set_by: whoName(), apply });
      setLink(await api("/api/link"));
      const res = st.applied;
      if (res && res.batch_id) { finishApply(res); return; }
      setCmp(null);
      toast(apply ? "연동했습니다 — 바뀐 기록은 없습니다" : (cur ? "연동 파일을 바꿨습니다" : "연동 파일을 정했습니다"));
    };
    if (r.error) showCmp({ where: "link", error: r, head, setLabel: cur ? "이 파일로 바꾸기" : "이 파일로 연동하기", onSet: doSet(false) }, lkcmpRef);
    else showCmp({ where: "link", r: r.result, o: { title: cur ? "바꿀 파일" : "연동할 파일", head, applyLabel: cur ? "바꾸고 반영하기" : "연동하고 반영하기",
      busyLabel: "반영하는 중...", alwaysApply: true, noDelete: true, onApply: doSet(true), onClose: closeCmp } }, lkcmpRef);
  }

  // 비교 결과를 보는 사이 연동 파일이 또 바뀌었으면 최신 내용으로 다시 비교한다(반영은 본 내용만 된다 — 서버도 hash로 막는다)
  const seenHash = lkLive && lkLive.seen_hash;
  useEffect(() => {
    if (linkShown.current && seenHash && seenHash !== linkShown.current && cmp && cmp.where === "link")
      openLinkCompare(linkShownDel.current, "연동 파일이 또 바뀌어 최신 내용으로 다시 비교했습니다.");
  }, [seenHash]);  // eslint-disable-line react-hooks/exhaustive-deps

  // 머리 영역 알림의 버튼: 이 탭에 있으면 비교를 열거나 연동 칸으로, 다른 탭에서 왔으면 다 그린 뒤 비교를 연다
  useEffect(() => {
    recordsState.mounted = true;
    const on = e => { if (e.detail) openLinkCompare(); else if (lkboxRef.current) lkboxRef.current.scrollIntoView({ behavior: "smooth", block: "start" }); };
    linkEvents.addEventListener("open", on);
    return () => { recordsState.mounted = false; linkEvents.removeEventListener("open", on); };
  });
  useEffect(() => { if (data && lk && takeOpenCompare()) openLinkCompare(); }, [data]);  // eslint-disable-line react-hooks/exhaustive-deps

  if (loadErr && !data) return (
    <section className="view"><div className="panel"><h2>불러오지 못했습니다</h2><p className="small muted">{loadErr}</p>
      <button className="btn" onClick={() => setRetry(x => x + 1)}>다시 시도</button></div></section>
  );
  if (!data) return <p className="muted loading" style={{ paddingTop: 18 }}>불러오는 중…</p>;

  const { stations, rec, hist, ob } = data;
  const opened = stations.filter(s => s.in_service);
  const undo = async id => {
    const r = await apiPost(`/api/upload-batches/${id}/undo`, {});
    lastResult = null; setResult(null);  // 되돌리기는 결과 화면 없이 알림만
    toast(`${r.file} 업로드를 되돌렸습니다 (지움 ${n0(r.deleted)}건 · 다시 넣음 ${n0(r.restored)}건)`);
    go({ name: "records" });
  };
  const cmpBox = where => {
    if (!cmp || cmp.where !== where) return null;
    if (cmp.loading) return <div className="panel"><p className="muted" style={{ margin: 0 }}>연동 파일을 비교하는 중…</p></div>;
    if (cmp.fail) return <div className="panel"><p className="err" style={{ margin: 0 }}>{cmp.fail}</p></div>;
    if (cmp.error) return <LinkErrorPanel r={cmp.error} head={cmp.head} onClose={closeCmp}
      extra={cmp.onSet && <SetAnyway label={cmp.setLabel} onSet={cmp.onSet} />} />;
    return <ComparePanel key={cmp.key} r={cmp.r} o={cmp.o} />;
  };

  return (
    <section className="view">
      {result && <ResultPanel r={result} onUndo={undo} onClose={() => { lastResult = null; setResult(null); }} />}
      {lk && <>
        <div id="lkbox" ref={lkboxRef}><LinkPanel key={lk.path || ""} lk={lk} onPreview={previewLink} onOpen={() => openLinkCompare()}
          onUnlinked={() => { if (cmp && cmp.where === "link") closeCmp(); }} onCancelEdit={() => { if (cmp && cmp.where === "link") closeCmp(); }} /></div>
        <div id="lkcmp" ref={lkcmpRef}>{cmpBox("link")}</div>
      </>}
      <EntryForm key={"entry" + renderId} stations={opened} linked={linked} ob={ob} whoName={whoName} onSaved={() => go({ ...view, rpage: 1, keep: true })} />
      <UploadForm linked={linked} openDefault={!!result || !lk} who={who} setWho={setWho}
        onCompared={(r, o) => showCmp({ where: "upload", r, o: { ...o, onClose: () => setCmp(null) } }, cmpRef)}
        onPicked={() => { if (cmp && cmp.where === "upload") setCmp(null); }} onApplied={finishApply} />
      <div id="cmp" ref={cmpRef}>{cmpBox("upload")}</div>
      <RecordList view={view} rec={rec} stations={opened} />
      <History batches={hist.batches} onUndo={undo} />
    </section>
  );
}

function SetAnyway({ label, onSet }) {
  const [busy, setBusy] = useState(false);
  return <button className="btn ghost" type="button" disabled={busy} onClick={async () => { setBusy(true); try { await onSet(); } catch (ex) { toast(ex.message); setBusy(false); } }}>그래도 {label}</button>;
}

function History({ batches, onUndo }) {
  return (
    // 2026-12-18: 잘못 올렸을 때만 보는 칸이라 접어 둔다
    <details className="more panel"><summary><b>업로드 이력</b> <span className="small muted">잘못 올린 파일을 되돌릴 때 · 가장 최근 것부터 차례로 되돌립니다</span></summary>
      {batches.length ? <div className="scroll"><table><tbody>
        <tr><th>올린 때</th><th>올린 사람</th><th>파일</th><th>비교 범위</th><th>새 기록</th><th>고침</th><th>지움</th><th></th></tr>
        {batches.map(b => (
          <tr key={b.id} className={b.undone_at ? "muted" : undefined}>
            <td className="num">{fmtTime(b.uploaded_at)}</td><td>{b.uploaded_by || "-"}</td>
            <td>{b.file_name}{b.source === "link" ? <> <span className="pill s-info">연동 파일 감지</span></> : b.source === "entry" ? <> <span className="pill s-info">프로그램 입력</span></> : null}</td>
            <td className="num small">{b.station_count}개 역 · {dotDate(b.scope_from)}~{dotDate(b.scope_to)}</td>
            <td className="num">{n0(b.inserted)}</td><td className="num">{n0(b.updated)}</td><td className="num">{n0(b.deleted)}</td>
            <td>{b.undone_at ? <span className="pill s-check">되돌림</span> : b.can_undo ? <UndoButton id={b.id} onUndo={onUndo} style={{ padding: "4px 10px" }} /> : null}</td>
          </tr>
        ))}
      </tbody></table></div> : <p className="small muted">아직 올린 파일이 없습니다.</p>}
    </details>
  );
}

function RecordList({ view, rec, stations }) {
  const page = view.rpage || 1, pages = Math.max(1, Math.ceil(rec.total / PER_PAGE));
  const filtered = !!(view.rst || view.rpart || view.rfrom || view.rto || view.rreason || view.raction);
  // 거르기(기간·사유 포함, 2026-11-02 — 41쪽짜리 목록에서 "지난달 고장만" 같은 걸 찾으려고)
  const set = (k, v) => go({ ...view, [k]: v || undefined, rpage: 1, keep: true });
  return (
    <div className="panel">
      <div className="headrow"><h3>정비 기록</h3><a className="linkbtn" href="/api/replacement-records/export" download>전체 기록 엑셀로 받기 ›</a></div>
      <div className="filters">
        <select aria-label="역으로 거르기" value={view.rst || ""} onChange={e => set("rst", Number(e.target.value))}><option value="">모든 역</option>{stations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <select aria-label="부품으로 거르기" value={view.rpart || ""} onChange={e => set("rpart", e.target.value)}><option value="">모든 부품</option>{catalog.partTypes.map(t => <option key={t.code} value={t.code}>{t.name}</option>)}</select>
        <select aria-label="장애인지로 거르기" value={view.rreason || ""} onChange={e => set("rreason", e.target.value)}><option value="">사후·사전조치 모두</option>{Object.entries(catalog.reasons).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select aria-label="조치사항으로 거르기" value={view.raction || ""} onChange={e => set("raction", e.target.value)}><option value="">모든 조치사항</option>{Object.entries(catalog.actions).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <label className="small muted">발생일 <input type="date" value={view.rfrom || ""} aria-label="발생일 시작" onChange={e => set("rfrom", e.target.value)} /> ~ <input type="date" value={view.rto || ""} aria-label="발생일 끝" onChange={e => set("rto", e.target.value)} /></label>
        {filtered && <button type="button" className="linkbtn" onClick={() => go({ name: "records", keep: true })}>조건 지우기</button>}
        <span className="small muted">{n0(rec.total)}건 · 발생일 최신순</span>
      </div>
      {rec.records.length ? <>
        <RecTable records={rec.records} />
        {pages > 1 && <div className="filters" style={{ justifyContent: "center" }}>
          <button className="btn ghost" disabled={page <= 1} onClick={() => go({ ...view, rpage: page - 1, keep: true })}>‹ 이전</button>
          <span className="small num">{page} / {pages}쪽</span>
          <button className="btn ghost" disabled={page >= pages} onClick={() => go({ ...view, rpage: page + 1, keep: true })}>다음 ›</button></div>}
      </> : <p className="muted">{filtered ? "조건에 맞는 기록이 없습니다." : "입력된 정비 기록이 없습니다."}</p>}
    </div>
  );
}
