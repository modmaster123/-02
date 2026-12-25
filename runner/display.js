import { create_sync, normalize_room } from "./sync.js";

const app = document.getElementById("display-app");
const header = app.querySelector(".header-area");
const view = document.getElementById("display-view");
const bar = document.getElementById("display-bar");
const btn_smaller = document.getElementById("btn-smaller");
const btn_larger = document.getElementById("btn-larger");
const btn_shift = document.getElementById("btn-shift");
const btn_flip = document.getElementById("btn-flip");
const btn_fullscreen = document.getElementById("btn-fullscreen");
const btn_room = document.getElementById("btn-room");

const SCALE_MIN = 0.6;
const SCALE_MAX = 2.4;
const SCALE_STEP = 0.2;
const SHIFT_STEPS = [0, 15, 30, 45, 60];

let scale = 1.2;
let shift_idx = 0;
let flipped = false;
let current_state = { before: "", waiting: "", after: "" };

function save(key, value) {
  try { localStorage.setItem(key, String(value)); } catch {}
}

function load_num(key, fallback) {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v >= SCALE_MIN && v <= SCALE_MAX ? v : fallback;
  } catch {
    return fallback;
  }
}

scale = load_num("display_scale", 1.2);
try {
  const saved_shift = Number(localStorage.getItem("display_shift"));
  const found = SHIFT_STEPS.indexOf(saved_shift);
  if (found >= 0) shift_idx = found;
} catch {}
try { flipped = localStorage.getItem("display_flip") === "1"; } catch {}

function apply_prefs() {
  app.style.setProperty("--display-scale", scale.toFixed(1));
  const shift_pct = SHIFT_STEPS[shift_idx];
  app.style.setProperty("--display-offset", shift_pct + "%");
  const base_w = header.clientWidth || view.clientWidth || globalThis.innerWidth || 0;
  const shift_px = Math.round(14 + base_w * (shift_pct / 100));
  view.style.paddingLeft = shift_px + "px";
  btn_shift.classList.toggle("on", shift_pct > 0);
  btn_shift.textContent = shift_pct > 0 ? "→ " + shift_pct + "%" : "→";
  const shift_label = shift_pct > 0 ? `文字往右移（目前 ${shift_pct}%）` : "文字往右移";
  btn_shift.title = shift_label;
  btn_shift.setAttribute("aria-label", shift_label);
  app.classList.toggle("flipped", flipped);
  btn_flip.classList.toggle("on", flipped);
}

function update_mark_height() {
  header.style.setProperty("--mark-h", bar.offsetHeight + "px");
}

function span(cls, text) {
  const el = document.createElement("span");
  el.className = cls;
  el.textContent = text;
  return el;
}

function render_state(state = current_state) {
  current_state = state;
  const { before, waiting, after } = state;
  if (!before && !waiting && !after) {
    const msg = sync.get_room()
      ? "等待打字端輸入…"
      : "點右上角輸入與打字端相同的房間碼";
    view.replaceChildren(span("display-placeholder", msg));
    return;
  }
  view.replaceChildren(before, span("pending", waiting), span("caret", ""), after + "\u200b");
  const c = view.querySelector(".caret");
  if (c) {
    const line = c.offsetHeight;
    if (c.offsetTop < view.scrollTop) view.scrollTop = c.offsetTop;
    else if (c.offsetTop + line > view.scrollTop + view.clientHeight) {
      view.scrollTop = c.offsetTop + line - view.clientHeight;
    }
  }
}

function update_url_room(room) {
  const u = new URL(location.href);
  if (room) u.searchParams.set("room", room);
  else u.searchParams.delete("room");
  history.replaceState(null, "", u.toString());
}

// ------------------------------------------------------------ room modal

const modal_backdrop = document.createElement("div");
modal_backdrop.className = "sync-backdrop";
modal_backdrop.hidden = true;
modal_backdrop.innerHTML = `
  <div class="sync-modal" role="dialog" aria-modal="true" aria-labelledby="sync-modal-title">
    <div class="sync-modal-head">
      <strong id="sync-modal-title">純顯示端連線</strong>
      <button type="button" class="sync-close" id="sync-close" aria-label="關閉">✕</button>
    </div>
    <p class="sync-desc">輸入與打字端瀏覽器相同的房間碼，即可即時同步顯示輸入的文字。</p>
    <div class="sync-row">
      <input type="text" id="sync-room-input" inputmode="numeric" maxlength="32" placeholder="輸入打字端的房間碼 (如 8888)" />
    </div>
    <div class="sync-status" id="sync-modal-status"></div>
    <div class="sync-actions">
      <button type="button" class="sync-btn primary" id="sync-connect">連線同步顯示</button>
      <button type="button" class="sync-btn" id="sync-switch-typer">切換本頁為打字端</button>
    </div>
  </div>
`;
document.body.append(modal_backdrop);

const room_input = modal_backdrop.querySelector("#sync-room-input");
const modal_status = modal_backdrop.querySelector("#sync-modal-status");
const btn_connect = modal_backdrop.querySelector("#sync-connect");
const btn_switch_typer = modal_backdrop.querySelector("#sync-switch-typer");
const btn_close = modal_backdrop.querySelector("#sync-close");

function refresh_modal_status({ active, room, connected } = {}) {
  if (!active) modal_status.textContent = "目前未設定房間碼。";
  else if (connected) modal_status.textContent = `已連線至房間 ${room}，同步接收中。`;
  else modal_status.textContent = `正在連線至房間 ${room}…`;
}

function open_modal() {
  room_input.value = sync.get_room() || "";
  modal_backdrop.hidden = false;
  setTimeout(() => room_input.focus(), 20);
}

function close_modal() {
  modal_backdrop.hidden = true;
}

function apply_room(raw) {
  const room = normalize_room(raw);
  if (!room) {
    room_input.focus();
    return;
  }
  save("sync_room", room);
  update_url_room(room);
  sync.set_room(room);
  render_state(current_state);
  close_modal();
}

btn_connect.addEventListener("click", () => apply_room(room_input.value));
room_input.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    apply_room(room_input.value);
  } else if (e.key === "Escape") {
    e.preventDefault();
    close_modal();
  }
});

btn_switch_typer.addEventListener("click", () => {
  const room = normalize_room(room_input.value) || sync.get_room();
  const u = new URL("./index.html", location.href);
  if (room) u.searchParams.set("room", room);
  const broker = new URLSearchParams(location.search).get("broker");
  if (broker) u.searchParams.set("broker", broker);
  location.href = u.toString();
});

btn_close.addEventListener("click", close_modal);
modal_backdrop.addEventListener("click", (e) => {
  if (e.target === modal_backdrop) close_modal();
});

// ------------------------------------------------------------ sync & controls

const sync = create_sync({
  role: "display",
  on_state: (state) => render_state(state),
  on_status: (status) => {
    const { active, room, connected } = status;
    if (!active) {
      btn_room.textContent = "⇄ 房間碼";
      btn_room.dataset.sync = "off";
    } else if (connected) {
      btn_room.textContent = "● " + room;
      btn_room.dataset.sync = "on";
    } else {
      btn_room.textContent = "… " + room;
      btn_room.dataset.sync = "wait";
    }
    refresh_modal_status(status);
    update_mark_height();
  },
});

btn_smaller.addEventListener("click", () => {
  scale = Math.max(SCALE_MIN, Math.round((scale - SCALE_STEP) * 10) / 10);
  save("display_scale", scale);
  apply_prefs();
  render_state(current_state);
});

btn_larger.addEventListener("click", () => {
  scale = Math.min(SCALE_MAX, Math.round((scale + SCALE_STEP) * 10) / 10);
  save("display_scale", scale);
  apply_prefs();
  render_state(current_state);
});

btn_shift.addEventListener("click", () => {
  shift_idx = (shift_idx + 1) % SHIFT_STEPS.length;
  save("display_shift", SHIFT_STEPS[shift_idx]);
  apply_prefs();
  update_mark_height();
  render_state(current_state);
});

btn_flip.addEventListener("click", () => {
  flipped = !flipped;
  save("display_flip", flipped ? "1" : "0");
  apply_prefs();
});

const ICON_FS_ENTER =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3"/></svg>';
const ICON_FS_EXIT =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 3v3H3M13 6h-3V3M10 13v-3h3M3 10h3v3"/></svg>';

const is_fullscreen = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);

function sync_fullscreen_ui() {
  const active = is_fullscreen();
  btn_fullscreen.classList.toggle("on", active);
  btn_fullscreen.innerHTML = active ? ICON_FS_EXIT : ICON_FS_ENTER;
  const label = active ? "退出全螢幕" : "全螢幕";
  btn_fullscreen.title = label;
  btn_fullscreen.setAttribute("aria-label", label);
  apply_prefs();
  update_mark_height();
}

async function toggle_fullscreen() {
  const el = document.documentElement;
  if (is_fullscreen()) {
    try {
      if (document.exitFullscreen) await document.exitFullscreen();
      else await document.webkitExitFullscreen?.();
    } catch {}
  } else {
    try {
      if (el.requestFullscreen) {
        try {
          await el.requestFullscreen({ navigationUI: "hide" });
        } catch {
          await el.requestFullscreen();
        }
      } else {
        await el.webkitRequestFullscreen?.();
      }
    } catch {}
  }
  sync_fullscreen_ui();
  request_wake_lock();
}

btn_fullscreen.addEventListener("click", toggle_fullscreen);
document.addEventListener("fullscreenchange", sync_fullscreen_ui);
document.addEventListener("webkitfullscreenchange", sync_fullscreen_ui);

btn_room.addEventListener("click", open_modal);

// Keep screen awake on supported mobile browsers while displaying text.
let wake_lock = null;
async function request_wake_lock() {
  if (!navigator.wakeLock?.request || document.visibilityState !== "visible") return;
  try {
    wake_lock = await navigator.wakeLock.request("screen");
    wake_lock.addEventListener?.("release", () => { wake_lock = null; });
  } catch {}
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !wake_lock) request_wake_lock();
});

addEventListener("resize", () => {
  apply_prefs();
  update_mark_height();
  render_state(current_state);
});
document.fonts?.ready.then(() => {
  update_mark_height();
  render_state(current_state);
});

apply_prefs();
sync_fullscreen_ui();
update_mark_height();

const url_room = normalize_room(new URLSearchParams(location.search).get("room"));
let saved_room = "";
try { saved_room = normalize_room(localStorage.getItem("sync_room")); } catch {}

const init_room = url_room || saved_room;
if (init_room) {
  save("sync_room", init_room);
  update_url_room(init_room);
  sync.set_room(init_room);
  render_state(current_state);
} else {
  refresh_modal_status({ active: false, room: "", connected: false });
  render_state(current_state);
  open_modal();
}

request_wake_lock();
