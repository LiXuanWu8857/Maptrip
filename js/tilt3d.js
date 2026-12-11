/* =============================================================
 * tilt3d.js — 3D 傾斜視角（MaptripTilt，v1.1.476）
 * -------------------------------------------------------------
 * 使用者需求：開車時地圖斜著看（像導航）。開關放在右下角「定位＋指北針」合併鈕：
 *   單擊＝回到我的位置、5 秒內雙擊＝切朝向（原本行為完全不動），**長按 ≈0.55 秒＝切換 3D**。
 * 只有向量地圖（MapLibre，gl-compat）有傾斜；標準地圖（Leaflet）長按只提示。
 * 歷史檢視（單趟預覽／整日預覽／回放）一律平面：進入前 flat() 立刻放平（在 fitBounds 之前，
 * 免得事後放平打斷 fit 動畫）；離開後 sync() 延後一拍依狀態還原。
 * 設定記在 localStorage `maptrip_tilt3d`（'1'＝開），預設關。
 * v1.1.483：3D 開著時「雙指同時上下滑」調整傾斜角（像 Google 地圖）＝MapLibre 內建 touchPitch，
 *   只在 3D 開＋非歷史檢視時啟用（平面模式維持原本雙指縮放/旋轉，不會誤傾斜）。
 *   touchPitch 啟動時 MapLibre 會擋住同時的平移；縮放/旋轉手勢（雙指拉開/轉動）不會被判成傾斜。
 *   使用者調好的角度存 `maptrip_tilt3d_pitch`，之後開 3D／離開歷史檢視都回到這個角度。
 * 依賴注入：init({getMap, isBrowsing, toast})；map 是 gl-compat 的 GlMap（.gl＝maplibregl.Map）。
 * ============================================================= */
(function (global) {
  'use strict';

  var KEY = 'maptrip_tilt3d';
  var PITCH = 50;          // 預設傾斜角度（度）；MapLibre 預設 maxPitch 60
  var PITCH_KEY = 'maptrip_tilt3d_pitch';
  var MIN_KEEP = 10;       // 存下的角度小於此（幾乎放平）→ 下次開 3D 改回預設，免得「開了卻看不出 3D」
  var MAX_PITCH = 60;
  var HOLD_MS = 550;       // 長按門檻
  var MOVE_PX = 10;        // 長按中手指移動超過＝取消（當成拖/捲）
  var ctx = { getMap: function () { return null; }, isBrowsing: function () { return false; }, toast: null };
  var enabled = false;
  var suppressClickUntil = 0, lastTouchAt = 0;
  var holdTimer = null, sx = 0, sy = 0;

  var userPitch = PITCH;    // 使用者用雙指調過的角度

  try { enabled = localStorage.getItem(KEY) === '1'; } catch (_) {}
  try {
    var sp = parseFloat(localStorage.getItem(PITCH_KEY));
    if (isFinite(sp)) userPitch = clampPitch(sp);
  } catch (_) {}

  function clampPitch(p) { return Math.max(0, Math.min(MAX_PITCH, Math.round(p))); }

  function glMap() {
    try { var m = ctx.getMap(); return (m && m.gl && typeof m.gl.setPitch === 'function') ? m.gl : null; }
    catch (_) { return null; }
  }
  function isGL() { return !!global.MAPTRIP_GL && !!glMap(); }
  function browsing() { try { return !!ctx.isBrowsing(); } catch (_) { return false; } }
  function say(msg) { try { (ctx.toast || global.toast)(msg); } catch (_) {} }

  // 目前該有的傾斜角（純判斷，供測試）
  function desiredPitch(on, gl, browse, p) { return (on && gl && !browse) ? (p == null ? PITCH : p) : 0; }
  function desired() {
    // v1.1.489 導航模式暫時指定角度（靠近路口放平＝0）；歷史檢視仍一律平面
    if (navPitch != null && isGL() && !browsing()) return navPitch;
    return desiredPitch(enabled, isGL(), browsing(), userPitch);
  }
  var navPitch = null;
  // 導航用：p＝角度（0＝平面）或 null（回到使用者設定）。只改畫面，不存設定。
  function setNavPitch(p) {
    var v = (p == null) ? null : clampPitch(p);
    if (v === navPitch) return;
    navPitch = v;
    apply(true);
  }
  // 雙指上下滑傾斜手勢：只在 3D 開＋非歷史檢視時啟用
  function gestureWanted(on, gl, browse) { return !!(on && gl && !browse); }

  function updateGesture(forceOff) {
    var g = glMap(); if (!g || !g.touchPitch) return;
    var want = !forceOff && gestureWanted(enabled, isGL(), browsing());
    try {
      if (want && !g.touchPitch.isEnabled()) g.touchPitch.enable();
      else if (!want && g.touchPitch.isEnabled()) g.touchPitch.disable();
    } catch (_) {}
  }

  // 使用者手勢結束（有 originalEvent＝手指造成，不是程式的 easeTo/setPitch）→ 記住角度
  function bindPitchEnd() {
    var g = glMap(); if (!g || g._mtPitchBound) return;   // 綁在地圖實例上（換引擎重建地圖會重綁）
    g._mtPitchBound = true;
    g.on('pitchend', function (e) {
      if (!e || !e.originalEvent) return;
      if (!enabled || browsing()) return;
      try {
        userPitch = clampPitch(g.getPitch());
        localStorage.setItem(PITCH_KEY, String(userPitch));
        global.__mtLog && global.__mtLog('tilt3d:pitch ' + userPitch);
      } catch (_) {}
    });
  }

  function apply(animate) {
    var g = glMap(); if (!g) return;
    bindPitchEnd();
    updateGesture();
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
    updateGesture(true);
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
    if (enabled && userPitch < MIN_KEEP) userPitch = PITCH;   // 上次幾乎放平 → 重開時回預設角度
    try { localStorage.setItem(KEY, enabled ? '1' : '0'); } catch (_) {}
    updateBadge();
    apply(true);
  }

  function toggle() {
    if (!global.MAPTRIP_GL) { say('3D 視角需使用向量地圖（選單「🧪 新地圖引擎」）'); return; }
    setEnabled(!enabled);
    try { if (navigator.vibrate) navigator.vibrate(30); } catch (_) {}
    if (enabled && browsing()) say('3D 視角 開（看歷史時維持平面）');
    else say(enabled ? '3D 視角 開（雙指同時上下滑可調角度）' : '3D 視角 關');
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
    setNavPitch: setNavPitch,
    getNavPitch: function () { return navPitch; },
    getPitch: function () { return userPitch; },
    PITCH: PITCH, HOLD_MS: HOLD_MS,
    _desiredPitch: desiredPitch, _gestureWanted: gestureWanted, _clampPitch: clampPitch
  };
})(window);
