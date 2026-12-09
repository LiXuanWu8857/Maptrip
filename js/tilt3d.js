/* =============================================================
 * tilt3d.js — 3D 傾斜視角（MaptripTilt，v1.1.476）
 * -------------------------------------------------------------
 * 使用者需求：開車時地圖斜著看（像導航）。開關放在右下角「定位＋指北針」合併鈕：
 *   單擊＝回到我的位置、5 秒內雙擊＝切朝向（原本行為完全不動），**長按 ≈0.55 秒＝切換 3D**。
 * 只有向量地圖（MapLibre，gl-compat）有傾斜；標準地圖（Leaflet）長按只提示。
 * 歷史檢視（單趟預覽／整日預覽／回放）一律平面：進入前 flat() 立刻放平（在 fitBounds 之前，
 * 免得事後放平打斷 fit 動畫）；離開後 sync() 延後一拍依狀態還原。
 * 設定記在 localStorage `maptrip_tilt3d`（'1'＝開），預設關。
 * 依賴注入：init({getMap, isBrowsing, toast})；map 是 gl-compat 的 GlMap（.gl＝maplibregl.Map）。
 * ============================================================= */
(function (global) {
  'use strict';

  var KEY = 'maptrip_tilt3d';
  var PITCH = 50;          // 傾斜角度（度）；MapLibre 預設 maxPitch 60
  var HOLD_MS = 550;       // 長按門檻
  var MOVE_PX = 10;        // 長按中手指移動超過＝取消（當成拖/捲）
  var ctx = { getMap: function () { return null; }, isBrowsing: function () { return false; }, toast: null };
  var enabled = false;
  var suppressClickUntil = 0, lastTouchAt = 0;
  var holdTimer = null, sx = 0, sy = 0;

  try { enabled = localStorage.getItem(KEY) === '1'; } catch (_) {}

  function glMap() {
    try { var m = ctx.getMap(); return (m && m.gl && typeof m.gl.setPitch === 'function') ? m.gl : null; }
    catch (_) { return null; }
  }
  function isGL() { return !!global.MAPTRIP_GL && !!glMap(); }
  function browsing() { try { return !!ctx.isBrowsing(); } catch (_) { return false; } }
  function say(msg) { try { (ctx.toast || global.toast)(msg); } catch (_) {} }

  // 目前該有的傾斜角（純判斷，供測試）
  function desiredPitch(on, gl, browse) { return (on && gl && !browse) ? PITCH : 0; }
  function desired() { return desiredPitch(enabled, isGL(), browsing()); }

  function apply(animate) {
    var g = glMap(); if (!g) return;
    var want = desired(), cur = 0;
    try { cur = g.getPitch(); } catch (_) {}
    if (Math.abs(cur - want) < 0.5) return;
    try {
      if (animate) {
        g.easeTo({ pitch: want, duration: 450 });
        // 跟隨 panTo／朝車頭 setBearing 會中止 easeTo → 傾斜卡在一半；動畫後補正到位
        setTimeout(function () {
          try { var w = desired(); if (Math.abs(g.getPitch() - w) >= 0.5) g.setPitch(w); } catch (_) {}
        }, 700);
      } else {
        g.setPitch(want);
      }
    } catch (_) {}
  }

  // 進歷史檢視前呼叫：立刻放平（在 fitBounds 前，不打斷後續動畫）
  function flat() {
    var g = glMap(); if (!g) return;
    try { if (g.getPitch() > 0.5) g.setPitch(0); } catch (_) {}
  }
  // 離開歷史檢視／狀態可能變化後：延後一拍再依狀態決定（呼叫端同步設好狀態後才判斷）
  function sync() { setTimeout(function () { apply(false); }, 0); }

  function updateBadge() {
    var btn = document.getElementById('locate-btn'); if (!btn) return;
    var b = btn.querySelector('.tilt3d-badge');
    if (!b) {
      b = document.createElement('span');
      b.className = 'tilt3d-badge';
      b.textContent = '3D';
      btn.appendChild(b);
    }
    var on = enabled && !!global.MAPTRIP_GL;
    b.style.display = on ? '' : 'none';
    btn.classList.toggle('tilt3d-on', on);
  }

  function setEnabled(on) {
    enabled = !!on;
    try { localStorage.setItem(KEY, enabled ? '1' : '0'); } catch (_) {}
    updateBadge();
    apply(true);
  }

  function toggle() {
    if (!global.MAPTRIP_GL) { say('3D 視角需使用向量地圖（選單「🧪 新地圖引擎」）'); return; }
    setEnabled(!enabled);
    try { if (navigator.vibrate) navigator.vibrate(30); } catch (_) {}
    if (enabled && browsing()) say('3D 視角 開（看歷史時維持平面）');
    else say(enabled ? '3D 視角 開' : '3D 視角 關');
    try { global.__mtLog && global.__mtLog('tilt3d:' + (enabled ? 'on' : 'off')); } catch (_) {}
  }

  // ---------- 長按偵測（觸控＋滑鼠） ----------
  function clearHold() { clearTimeout(holdTimer); holdTimer = null; }
  function startHold(x, y) {
    clearHold(); sx = x; sy = y;
    holdTimer = setTimeout(function () {
      holdTimer = null;
      suppressClickUntil = Date.now() + 1000;   // 放手後的 click 不能再觸發「回到我的位置」
      toggle();
    }, HOLD_MS);
  }
  function moveHold(x, y) {
    if (holdTimer && (Math.abs(x - sx) > MOVE_PX || Math.abs(y - sy) > MOVE_PX)) clearHold();
  }

  function bindButton() {
    var btn = document.getElementById('locate-btn');
    if (!btn || btn._tiltBound) return;
    btn._tiltBound = true;
    btn.addEventListener('touchstart', function (e) {
      lastTouchAt = Date.now();
      var t = e.touches && e.touches[0]; if (!t) return;
      if (e.touches.length > 1) { clearHold(); return; }
      startHold(t.clientX, t.clientY);
    }, { passive: true });
    btn.addEventListener('touchmove', function (e) {
      var t = e.touches && e.touches[0]; if (t) moveHold(t.clientX, t.clientY);
    }, { passive: true });
    btn.addEventListener('touchend', function () { lastTouchAt = Date.now(); clearHold(); }, { passive: true });
    btn.addEventListener('touchcancel', clearHold, { passive: true });
    // 滑鼠（電腦）：觸控後瀏覽器補發的模擬 mouse 事件要忽略
    btn.addEventListener('mousedown', function (e) {
      if (Date.now() - lastTouchAt < 1000) return;
      startHold(e.clientX, e.clientY);
    });
    btn.addEventListener('mousemove', function (e) { moveHold(e.clientX, e.clientY); });
    btn.addEventListener('mouseup', clearHold);
    btn.addEventListener('mouseleave', clearHold);
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    // 捕獲階段攔下長按放手後的 click（inline onclick 在目標階段，攔在 window 才擋得到）
    global.addEventListener('click', function (e) {
      if (Date.now() >= suppressClickUntil) return;
      if (!btn.contains(e.target)) return;
      suppressClickUntil = 0;
      e.stopPropagation(); e.preventDefault();
    }, true);
  }

  function injectCss() {
    if (document.getElementById('tilt3d-css')) return;
    var st = document.createElement('style');
    st.id = 'tilt3d-css';
    st.textContent =
      '#locate-btn{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}' +
      '#locate-btn .tilt3d-badge{position:absolute;top:2px;right:3px;font:700 9px/1 -apple-system,system-ui,sans-serif;' +
      'color:#1a73e8;letter-spacing:-0.2px;pointer-events:none}' +
      '@media (prefers-color-scheme: dark){#locate-btn .tilt3d-badge{color:#8ab4f8}}';
    document.head.appendChild(st);
  }

  // app.js 頂層呼叫（map 尚未建立也可，getter 呼叫時才讀）
  function init(deps) {
    deps = deps || {};
    if (deps.getMap) ctx.getMap = deps.getMap;
    if (deps.isBrowsing) ctx.isBrowsing = deps.isBrowsing;
    if (deps.toast) ctx.toast = deps.toast;
  }
  // boot 後（地圖已建立）呼叫：綁長按、畫標記、套用上次設定
  function start() {
    try { injectCss(); bindButton(); updateBadge(); apply(false); } catch (_) {}
  }

  global.MaptripTilt = {
    init: init, start: start, toggle: toggle, setEnabled: setEnabled,
    flat: flat, sync: sync, apply: apply,
    isEnabled: function () { return enabled; },
    PITCH: PITCH, HOLD_MS: HOLD_MS,
    _desiredPitch: desiredPitch
  };
})(window);
