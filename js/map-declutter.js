// ===== 地圖「精簡/完整」切換（MaptripDeclutter，v1.1.505）=====
// 12/27 使用者嫌行程中地圖太亂，選了「方案 4」：衛星、單行道旁加一顆鈕自己切。
//   精簡＝① 捷運/火車圖示不互相重疊、站名與加油站名要放大才出現
//         ② 路牌只留國道/快速/省道等級（motorway/trunk/primary）且間距加大
//         ③ 小路名、地區名（label_other）、步道名要更放大才出現
//   完整＝原本的樣子（v1.1.505 起本來就沒有停車場 P）。
// 只在向量（MapLibre GL）引擎有效；標準地圖（Google 圖磚）鈕會藏起來。
// 記在 localStorage 'maptrip_declutter'（'0'＝完整，其他＝精簡，預設精簡）。
// 換樣式後 gl-compat 會重新呼叫 install(gl)，原值重新記一次。
(function () {
  'use strict';

  var KEY = 'maptrip_declutter';
  var SHIELDS = 'maptrip-tw-shields';
  // [圖層 id, 精簡時從哪個 GL zoom 才顯示]
  var ZOOM_FROM = [
    ['mt-metro-lbl', 16.3], ['mt-train-lbl', 16.3], ['mt-fuel-lbl', 16.8],
    ['highway-name-minor', 16.6], ['label_other', 16.6], ['highway-name-path', 17.5]
  ];
  var NO_OVERLAP = ['mt-metro-icon', 'mt-train-icon'];
  var SHIELD_CLASSES = ['motorway', 'trunk', 'primary'];
  var SHIELD_SPACING = 600;

  var _gl = null, _orig = null;

  function isOn() {
    try { return localStorage.getItem(KEY) !== '0'; } catch (e) { return true; }
  }
  function _save(on) { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {} }

  function _has(gl, id) { try { return !!(gl.getLayer && gl.getLayer(id)); } catch (e) { return false; } }

  // 記下會動到的圖層原值（每份樣式一次）
  function _capture(gl) {
    var o = { zoom: {}, overlap: {}, shield: null };
    ZOOM_FROM.forEach(function (z) {
      var id = z[0];
      if (!_has(gl, id)) return;
      var ly = gl.getLayer(id);
      o.zoom[id] = [ly.minzoom || 0, ly.maxzoom == null ? 24 : ly.maxzoom];
    });
    NO_OVERLAP.forEach(function (id) {
      if (_has(gl, id)) o.overlap[id] = gl.getLayoutProperty(id, 'icon-allow-overlap');
    });
    if (_has(gl, SHIELDS)) {
      o.shield = { filter: gl.getFilter(SHIELDS), spacing: gl.getLayoutProperty(SHIELDS, 'symbol-spacing') };
    }
    return o;
  }

  // 套用到 GL 地圖：on=true 精簡、false 還原原值
  function apply(gl, on) {
    gl = gl || _gl;
    if (!gl || !_orig) return false;
    var o = _orig;
    Object.keys(o.zoom).forEach(function (id) {
      if (!_has(gl, id)) return;
      var want = ZOOM_FROM.filter(function (z) { return z[0] === id; })[0][1];
      var min = on ? Math.max(want, o.zoom[id][0]) : o.zoom[id][0];
      try { gl.setLayerZoomRange(id, min, o.zoom[id][1]); } catch (e) {}
    });
    Object.keys(o.overlap).forEach(function (id) {
      if (!_has(gl, id)) return;
      try { gl.setLayoutProperty(id, 'icon-allow-overlap', on ? false : o.overlap[id]); } catch (e) {}
    });
    if (o.shield && _has(gl, SHIELDS)) {
      var cls = ['match', ['get', 'class'], SHIELD_CLASSES, true, false];
      try {
        gl.setFilter(SHIELDS, on ? (o.shield.filter ? ['all', o.shield.filter, cls] : cls) : o.shield.filter);
        gl.setLayoutProperty(SHIELDS, 'symbol-spacing', on ? SHIELD_SPACING : o.shield.spacing);
      } catch (e) {}
    }
    return true;
  }

  // gl-compat 在樣式載入、盾牌與站點圖層裝好之後呼叫
  function install(gl) {
    if (!gl) return false;
    _gl = gl;
    _orig = _capture(gl);
    apply(gl, isOn());
    syncButton();
    return true;
  }

  function syncButton() {
    var b = document.getElementById('declutter-toggle');
    if (!b) return;
    if (!window.MAPTRIP_GL) { b.style.display = 'none'; return; }
    b.style.display = '';
    var on = isOn();
    b.classList.toggle('active', on);
    b.textContent = on ? '🧹 精簡' : '🗺 完整';
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    // 緊接單行道鈕右邊（各鈕寬度隨字型不同，用實際位置算）
    var ow = document.getElementById('oneway-toggle');
    if (ow && ow.getBoundingClientRect) {
      var r = ow.getBoundingClientRect();
      if (r && r.width) b.style.left = Math.round(r.right + 8) + 'px';
    }
  }

  function toggle() {
    var on = !isOn();
    _save(on);
    apply(_gl, on);
    syncButton();
    return on;
  }

  function init() {
    var b = document.getElementById('declutter-toggle');
    if (b && !b._mtBound) {
      b._mtBound = true;
      b.addEventListener('click', function () {
        var on = toggle();
        try { if (typeof window.toast === 'function') window.toast(on ? '地圖：精簡' : '地圖：完整'); } catch (e) {}
      });
    }
    syncButton();
    try { window.addEventListener('resize', syncButton); } catch (e) {}
  }

  window.MaptripDeclutter = {
    isOn: isOn, install: install, apply: apply, toggle: toggle, init: init, syncButton: syncButton,
    _cfg: { KEY: KEY, ZOOM_FROM: ZOOM_FROM, NO_OVERLAP: NO_OVERLAP, SHIELD_CLASSES: SHIELD_CLASSES }   // 供測試
  };
})();
