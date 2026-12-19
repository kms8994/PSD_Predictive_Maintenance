// 여러 화면이 같이 쓰는 것: API 호출, 서버에서 받은 고정 목록(catalog), 알림, 숫자·날짜 글자.

// ---------- API ----------
export async function api(path) {
  const r = await fetch(path);
  if (!r.ok) {
    // 서버 오류는 {"detail": "..."}로 온다 — 그 JSON을 그대로 보여 주지 않고 문구만 꺼낸다
    const text = await r.text();
    let d; try { d = JSON.parse(text).detail; } catch (e) { d = null; }
    throw new Error(typeof d === "string" ? d : (r.status >= 500 ? "서버 오류가 났습니다. 잠시 뒤 다시 시도하세요." : (path + " 실패")));
  }
  return r.json();
}
export async function apiPost(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(Array.isArray(data.detail) ? data.detail.map(d => d.msg).join(", ") : (data.detail || (path + " 실패")));
  return data;
}
export async function apiUpload(path, file, fields = {}) {
  const fd = new FormData(); fd.append("file", file);
  Object.entries(fields).forEach(([k, v]) => { if (v != null) fd.append(k, v); });  // null = 서버가 정함(지우기 등)
  const r = await fetch(path, { method: "POST", body: fd });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const d = data.detail;
    const msg = d && typeof d === "object" && d.errors ? `${d.message}: ${d.errors.slice(0, 8).join(" / ")}${d.errors.length > 8 ? " ..." : ""}` : (typeof d === "string" ? d : (path + " 실패"));
    throw new Error(msg);
  }
  return data;
}
// 상태 코드가 필요한 호출(연동 반영의 409 = 그새 파일이 또 바뀜)
export async function apiJson(path, method, body) {
  const r = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const d = data.detail;
    const e = new Error(typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join(", ") : (r.status >= 500 ? "서버 오류가 났습니다. 잠시 뒤 다시 시도하세요." : path + " 실패"));
    e.status = r.status;
    throw e;
  }
  return data;
}

// ---------- 서버에서 한 번 받는 고정 목록 ----------
// partTypes: 예측 단위(장애부위 소분류, 2026-11-24 v3), part: 코드 → 소분류, reasons·actions·sides: 장애인지·조치사항·선로 이름(psd/catalog.py)
export const catalog = { partTypes: [], part: {}, reasons: {}, actions: {}, sides: {}, statusDefault: { high_prob: 0.25, mid_prob: 0.10 }, taxonomy: "", today: "" };
export async function loadCatalog() {
  if (catalog.partTypes.length) return;
  const [pt, { today }] = await Promise.all([api("/api/part-types"), api("/api/today")]);
  Object.assign(catalog, {
    partTypes: pt.part_types, part: Object.fromEntries(pt.part_types.map(p => [p.code, p])),
    reasons: pt.reasons, actions: pt.actions, sides: pt.sides, taxonomy: pt.taxonomy, today,
    statusDefault: pt.status_default || catalog.statusDefault, dummy: !!pt.dummy,
  });
}
// 상태 기준(모든 부품 기본)을 바꾼 뒤 범례의 숫자를 새로 받는다
export async function reloadStatusDefault() {
  const pt = await api("/api/part-types");
  if (pt.status_default) catalog.statusDefault = pt.status_default;
}

// ---------- 알림 ----------
let toastTimer = null;
export function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2400);
}

// ---------- 글자 ----------
export const n0 = x => x.toLocaleString();
export const dotDate = s => s.replaceAll("-", ".");
export const fmtTime = s => s ? dotDate(s.slice(0, 10)) + " " + s.slice(11, 16) : "";
export const yr = x => x.toFixed(1) + "년";
// 가능성(0~1) → "34%". 내림: 24.6%를 "25%"로 올리면 높음 기준(25%)과 같은 숫자가 '보통'으로 보여 헷갈린다
export const pct = x => x == null ? "-" : x < 0.01 ? "1% 미만" : Math.floor(x * 100 + 1e-9) + "%";
// 주기 차이(년)를 "1년 2개월"처럼. 부호는 버리고 부르는 쪽에서 "짧아짐/길어짐"을 붙인다
export function monthsText(dy) {
  const m = Math.round(Math.abs(dy) * 12);
  return m >= 12 ? Math.floor(m / 12) + "년" + (m % 12 ? " " + (m % 12) + "개월" : "") : m + "개월";
}
// 상태 = 앞으로 6개월 안 고장 가능성(psd/status.py). 코드는 API와 같게 두고 글자만 바꾼다
export const STATE = { 빨강: ["높음", "s-red"], 노랑: ["보통", "s-amber"], 초록: ["낮음", "s-green"], 확인_필요: ["기록 부족", "s-check"] };
export const STATUS_KEYS = ["빨강", "노랑", "확인_필요", "초록"];
export const RANK = { 빨강: 0, 노랑: 1, 초록: 2, 확인_필요: 3 };
export const byUrgency = (a, b) => RANK[a.status] - RANK[b.status] || b.prob - a.prob;
export function fmtDateKR(s) { const [y, m, d] = s.split("-").map(Number); return `${y}년 ${m}월 ${d}일`; }
// 북울산(24)의 open_date는 임시값(psd/cycle.py _D4)이라 날짜로 보여 주지 않는다 — 임시값이 지나면 "9월 개통 예정"이 틀린 말이 됐다
export const openLabel = s => s.id === 24 ? "미정" : fmtDateKR(s.open_date);
export const openPlan = s => s.id === 24 ? "개통일 미정" : fmtDateKR(s.open_date) + " 개통 예정";
// 엑셀에서 한글이 안 깨지게 BOM을 붙인 CSV로 내려받는다
export function downloadCsv(rows, name) {
  const q = x => /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x);
  const text = "﻿" + rows.map(r => r.map(q).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* http 등 clipboard가 막힌 곳 → 아래 방법 */ }
  const ta = document.createElement("textarea");
  ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.append(ta); ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  return ok;
}
// 날씨 공식 기준선은 10년과 거의 같으면(날씨 무관 부품) 겹쳐 읽히지 않게 하나로 합친다
export function cycleRefs(formulaYears) {
  return Math.abs(formulaYears - 10) < 0.6 ? [[10, "날씨 공식·권장 10년"]] : [[formulaYears, "날씨 공식 " + yr(formulaYears)], [10, "권장 10년"]];
}
// 반영·연동한 사람: 업로드 칸의 "올리는 사람"과 같이 쓴다(이 브라우저에 기억)
export function rememberWho(v) {
  try { if (v) localStorage.setItem("psd-uploader", v); else v = localStorage.getItem("psd-uploader") || ""; } catch (e) { /* 기억 못 해도 그만 */ }
  return v || null;
}
