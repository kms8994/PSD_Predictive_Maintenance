import { useEffect, useState } from "react";
import ThemeSwitch from "./ThemeSwitch.jsx";
import LinkBar from "./LinkBar.jsx";
import Drawer from "./Drawer.jsx";
import Tip from "./Tip.jsx";
import { catalog, dotDate, loadCatalog } from "./shared.js";
import { useRoute, go, goBack, atHome, startRouter } from "./router.js";
import { startLinkPolling } from "./link.js";
import { ErrorPanel, Loading } from "./ui.jsx";
import RouteView from "./views/RouteView.jsx";
import StationView from "./views/StationView.jsx";
import PlanView from "./views/PlanView.jsx";
import AnalysisView from "./views/AnalysisView.jsx";
import ModelView from "./views/ModelView.jsx";
import RecordsView from "./records/RecordsView.jsx";

// 머리 영역(탭·뒤로·밝기·연동 알림)과 화면 틀. 화면은 주소(router.js)를 따라 고른다
// 첫 화면은 역별 현황(2026-12-11 이번 달 점검 탭 뺌 — 정비기록 기간·노선 상태·점검표는 역별 현황 위로)
// 2026-12-18 탭 이름을 "그 탭에서 무엇을 하는지"로(처음 보는 담당자가 이름만 보고 고를 수 있게). [id, 이름, 주소, 마우스 올림 설명]
const TABS = [
  ["route", "점검", { name: "route" }, "역마다 6개월 안에 고장 날 가능성이 높은 부품과 점검표"],
  ["plan", "부품수량", { name: "plan" }, "내년에 교체할 부품이 몇 개인지 — 예산·자재 계획용"],
  ["analysis", "고장분석", { name: "analysis" }, "어느 역·계절·날씨에 고장이 평소보다 많은지"],
  ["records", "정비기록", { name: "records" }, "정비기록 엑셀을 올리거나 직접 입력하고, 올린 기록을 보기"],
];
const TAB_OF = { route: "route", station: "route", part: "route", plan: "plan", records: "records", analysis: "analysis", model: "ai" };
const VIEWS = { route: RouteView, station: StationView, plan: PlanView, analysis: AnalysisView, model: ModelView, records: RecordsView };

export default function App() {
  const { view, nonce, ready } = useRoute();
  const [err, setErr] = useState(null);
  const [tries, setTries] = useState(0);
  // 분류표(부품 이름·사유·조치)를 먼저 받아야 주소를 읽을 수 있다(정비기록 거르기 값 확인)
  useEffect(() => {
    setErr(null);
    loadCatalog().then(startRouter).catch(e => setErr(e.message || String(e)));
  }, [tries]);
  useEffect(() => { startLinkPolling(); }, []);  // 연동 파일 알림: 10초마다, 탭으로 돌아올 때도(link.js)
  const tab = TAB_OF[view.name];
  const View = VIEWS[view.name] || RouteView;
  // 역은 역마다 새로 그린다(다른 역의 펼친 목록·거르기가 남지 않게)
  const key = view.name === "station" ? "station-" + view.st : view.name;
  return (
    <>
      <header className="top">
        <div className="top-inner">
          {/* 날짜 옆의 ‹ ›가 날짜를 바꾸는 버튼처럼 보여(2026-11-30) 왼쪽 끝 "← 뒤로" 하나로. 앞으로 가기는 브라우저 버튼으로 */}
          {/* 2026-12-19: 첫 화면에선 갈 곳이 없어 숨기고, 주소로 바로 들어왔으면 첫 화면으로 */}
          <button className="navbtn backbtn" aria-label="이전 화면으로" title="이전 화면으로" onClick={goBack} style={ready && atHome() ? { visibility: "hidden" } : undefined}>← 뒤로</button>
          <span className="badge" aria-hidden="true">동해</span><h1>스크린도어 교체 관리</h1>
          <span className="asof" title={catalog.taxonomy === "sample" ? "코레일 장애 분류표 파일이 없어 예시 부품으로 보여 줍니다" : undefined}>{catalog.today ? dotDate(catalog.today) + " 기준" + (catalog.taxonomy === "sample" ? " · 예시 부품" : "") : ""}</span>
          <nav className="tabs" role="tablist">
            {TABS.map(([id, label, v, desc]) => <button key={id} className="tab" role="tab" aria-selected={ready && tab === id} title={desc} onClick={() => go(v)}>{label}</button>)}
            <button className="tab" role="tab" aria-selected={ready && tab === "ai"} title="높음·보통을 나누는 기준과 부품 수명 바꾸기 (처음엔 바꿀 필요 없음)" onClick={() => go({ name: "model" })}>⚙ 기준</button>
          </nav>
          <ThemeSwitch />
        </div>
        <LinkBar />
      </header>
      <main className="wrap" id="app">
        {err ? <ErrorPanel msg={err} retry={() => setTries(x => x + 1)} /> : !ready ? <Loading /> : <View key={key} view={view} nonce={nonce} />}
      </main>
      <div className="toast" id="toast" hidden></div>
      <Tip key={nonce} />
      {ready && <Drawer view={view} />}
    </>
  );
}
