// 연동 파일 알림(머리 영역, 2026-11-27): 어느 탭에서나 보인다
import { useLink, requestOpenCompare, linkEvents, recordsState } from "./link.js";
import { currentView, go } from "./router.js";
import { n0 } from "./shared.js";

export const linkCounts = (c, s = {}) => [`새 ${n0(c.new)}`, `고친 ${n0(c.changed)}`, `지운 ${n0(c.missing)}`, s.bad_count ? `틀린 줄 ${n0(s.bad_count)}` : ""].filter(Boolean).join(" · ");

function parts(st) {
  const s = st.summary || {}, c = s.counts;
  switch (st.alert) {
    case "pending": return [<><b>연동 파일이 바뀌었습니다</b> — {c ? linkCounts(c, s) : ""}</>, "확인하고 반영"];
    case "error": return [<><b>연동 파일을 읽지 못해 반영할 수 없습니다</b>{s.error_count ? ` — 틀린 줄 ${n0(s.error_count)}건` : ""}</>, "이유 보기"];
    case "missing": return [<><b>연동 파일을 찾을 수 없습니다</b> — {st.file_name}</>, "연동 상태 보기"];
    case "failed": return [<><b>연동 파일을 확인하지 못했습니다</b> — {st.issue_message || ""}</>, "연동 상태 보기"];
    case "locked": return [<><b>연동 파일이 잠겨 읽지 못하고 있습니다</b> — {st.file_name}</>, "연동 상태 보기"];
  }
  return null;
}

export default function LinkBar() {
  const st = useLink();
  const p = st && parts(st);
  const wantsCompare = !!st && (st.alert === "pending" || st.alert === "error");
  const click = () => {
    if (currentView().name === "records" && recordsState.mounted) linkEvents.dispatchEvent(new CustomEvent("open", { detail: wantsCompare }));
    else { requestOpenCompare(wantsCompare); go({ name: "records" }); }
  };
  return (
    <div className={"linkbar" + (p && st.alert !== "pending" ? " bad" : "")} id="linkbar" role="status" aria-live="polite" hidden={!p}>
      {p && <div className="linkbar-inner"><span>{p[0]}</span><button className="lb-btn" type="button" onClick={click}>{p[1]}</button></div>}
    </div>
  );
}
