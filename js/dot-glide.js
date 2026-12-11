/* dot-glide.js — 藍點平滑移動（v1.1.485，MaptripDotGlide）
 * 只管「畫面顯示」：GPS 每秒一筆，原本藍點每筆直接瞬移、地圖另跑 0.5 秒 panTo 動畫，
 * 兩者節奏不同步＋朝車頭旋轉的 setBearing（GL jumpTo）會中斷 easeTo → 一頓一頓。
 * 改成單一 rAF 迴圈：藍點在兩筆 GPS 之間線性滑過去（時長＝實際定位間隔，夾 400~1500ms），
 * 跟隨中地圖中心每幀同步貼著藍點（panTo animate:false），不再有另一套 easeTo 打架。
 *
 * 不碰紀錄：行程座標/currentPos 仍是真實定位（app.js onGpsUpdate），這裡只移動 marker 與地圖。
 * 省電護欄（發燙血淚）：①位移 <0.5m 不動畫 ②目標距跟隨錨點 <3m 不移動地圖（紅燈怠速地圖完全靜止，同 v239 門檻）
 *   ③幀率上限 ~30fps ④背景/跳太遠（>300m，如背景回來）直接定位不動畫。
 */
(function (global) {
  'use strict';

  var MIN_MS = 400, MAX_MS = 1500, DEF_MS = 1000;
  var FRAME_MS = 32;        // ≈30fps 上限
  var JUMP_M = 300;         // 超過就直接跳（背景回來、隧道出口）
  var STILL_M = 0.5;        // 小於就不動畫
  var FOLLOW_M = 3;         // 跟隨門檻（與原本 _lastPanPos 3m 相同）

  var ctx = null;
  var disp = null;          // 目前畫面上藍點位置 {lat,lng}
  var seg = null;           // { from, to, t0, dur, follow }
  var raf = null, lastFrame = 0, lastFixT = 0, panAnchor = null;

  function haversine(a, b) {
    var R = 6371000;
    var dLat = (b.lat - a.lat) * Math.PI / 180;
    var dLng = (b.lng - a.lng) * Math.PI / 180;
    var x = Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.pow(Math.sin(dLng / 2), 2);
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }
  function lerp(a, b, f) { return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f }; }
  // 動畫時長＝上一筆到這一筆的實際間隔（GPS 1Hz → 1 秒），夾在 400~1500ms
  function durationFor(intervalMs) {
    if (!(intervalMs > 0) || !isFinite(intervalMs)) return DEF_MS;
    return Math.max(MIN_MS, Math.min(MAX_MS, intervalMs));
  }
  function now() { return (global.performance && performance.now) ? performance.now() : Date.now(); }
  function hidden() { return typeof document !== 'undefined' && document.hidden; }

  function place(p, follow) {
    disp = p;
    var mk = ctx.getMarker && ctx.getMarker();
    if (mk) mk.setLatLng([p.lat, p.lng]);
    if (follow && ctx.shouldFollow()) {
      var m = ctx.getMap();
      if (m) m.panTo([p.lat, p.lng], { animate: false });
    }
    if (ctx.onFrame) { try { ctx.onFrame(p); } catch (_) {} }
  }

  function step() {
    raf = null;
    if (!seg) return;
    var t = now();
    if (t - lastFrame < FRAME_MS - 2) { raf = requestAnimationFrame(step); return; }
    lastFrame = t;
    var f = Math.min(1, (t - seg.t0) / seg.dur);
    place(f >= 1 ? seg.to : lerp(seg.from, seg.to, f), seg.follow);
    if (f >= 1) { seg = null; return; }
    raf = requestAnimationFrame(step);
  }

  function stop() { if (raf != null && global.cancelAnimationFrame) cancelAnimationFrame(raf); raf = null; seg = null; }

  /** 每筆 GPS 呼叫：藍點滑向新位置；跟隨中地圖同步 */
  function to(lat, lng) {
    if (!ctx) return;
    var target = { lat: lat, lng: lng };
    var t = now();
    var interval = lastFixT ? t - lastFixT : 0;
    lastFixT = t;
    var follow = !!ctx.shouldFollow() && (!panAnchor || haversine(panAnchor, target) >= FOLLOW_M);
    if (follow) panAnchor = target;
    if (!disp || hidden() || haversine(disp, target) > JUMP_M) { stop(); place(target, follow); return; }
    if (haversine(disp, target) < STILL_M && !follow) { return; }
    seg = { from: disp, to: target, t0: t, dur: durationFor(interval), follow: follow };
    if (raf == null) raf = requestAnimationFrame(step);
  }

  /** 直接定位（不動畫） */
  function jump(lat, lng) { if (!ctx) return; stop(); place({ lat: lat, lng: lng }, false); }

  /** 跟隨錨點重設（例：按定位鈕重新跟隨，下一筆一定移動地圖） */
  function resetFollow() { panAnchor = null; }

  function init(c) { ctx = c; }

  global.MaptripDotGlide = {
    init: init, to: to, jump: jump, stop: stop, resetFollow: resetFollow,
    current: function () { return disp; },
    _durationFor: durationFor, _lerp: lerp, _haversine: haversine,
    _const: { MIN_MS: MIN_MS, MAX_MS: MAX_MS, JUMP_M: JUMP_M, FOLLOW_M: FOLLOW_M, FRAME_MS: FRAME_MS }
  };
})(typeof window !== 'undefined' ? window : globalThis);
