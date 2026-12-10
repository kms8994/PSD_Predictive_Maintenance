// 연동 파일 상태(psd/link.py, 2026-11-27). 서버가 파일을 지켜보다 바뀌면 비교만 해 두고, 사람이 보고 반영한다.
// 어느 탭에서나 10초마다 /api/link를 보고, 머리 영역 알림(LinkBar)과 정비기록 탭의 연동 칸이 같은 상태를 쓴다.
import { useSyncExternalStore } from "react";
import { api } from "./shared.js";

let state = null;
const subs = new Set();
const emit = () => subs.forEach(f => f());

export function setLink(st) { state = st; emit(); }
export function useLink() {
  return useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f); }, () => state);
}

let busy = false;
export async function pollLink() {
  if (busy) return;
  busy = true;
  try { setLink(await api("/api/link")); } catch (e) { /* 서버가 잠깐 안 되면 다음에 다시 */ }
  busy = false;
}

let started = false;
export function startLinkPolling() {
  if (started) return;
  started = true;
  pollLink();
  setInterval(() => { if (!document.hidden) pollLink(); }, 10000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollLink(); });
}

// 알림의 버튼: 정비기록 탭이 떠 있으면 이벤트로 알리고(open, detail = 비교를 열지),
// 다른 탭이면 정비기록으로 옮겨 가며 비교를 바로 열게 남겨 둔다(탭이 그려진 뒤 한 번만 꺼내 쓴다)
export const linkEvents = new EventTarget();
export const recordsState = { mounted: false };
let openOnArrive = false;
export const requestOpenCompare = v => { openOnArrive = v; };
export const takeOpenCompare = () => { const v = openOnArrive; openOnArrive = false; return v; };
