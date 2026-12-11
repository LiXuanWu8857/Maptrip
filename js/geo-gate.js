/* geo-gate.js — GPS 品質閘門（源頭擋髒資料）
 * 從 app.js 的 GPS 品質閘門（原內嵌於 onGpsUpdate）原封搬出。
 * 判準（與原本一致）：水平精度 > 40m 不記錄；相對前點瞬移 > 50 m/s（≈180km/h）不記錄。
 * 內含一份與 app.js 相同的 haversine（IIFE 區域變數，不與全域衝突）。
 */
(function (global) {
  'use strict';

  function haversine(a, b) {
    var R = 6371000;
    var dLat = (b.lat - a.lat) * Math.PI / 180;
    var dLng = (b.lng - a.lng) * Math.PI / 180;
    var x = Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.pow(Math.sin(dLng / 2), 2);
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  /**
   * 一個新收到的 GPS 點該不該記錄。
   * @param {{lat,lng,accuracy,t}} pt   新點（t = 毫秒時間戳，通常 Date.now()）
   * @param {{lat,lng,t}|null} prev      上一個「已接受」的點（第一點傳 null）
   * @returns {{accept:boolean, reason:string}}
   */
  function accept(pt, prev) {
    var badAcc = pt && pt.accuracy != null && pt.accuracy > 40;
    var isJump = !!(prev &&
      haversine(prev, pt) / Math.max(1, (pt.t - prev.t) / 1000) > 50);
    if (badAcc) return { accept: false, reason: 'accuracy' };
    if (isJump) return { accept: false, reason: 'teleport' };
    return { accept: true, reason: 'ok' };
  }

  /**
   * v1.1.484 靜止抖動過濾（停紅燈繞圈根治，只管「原始點收不收」，不碰貼路）。
   * 停車時 GPS 每秒仍回報、位置在精度圈內亂飄，逐點連起來就是路口的小圈/鋸齒。
   * 規則：GPS 速度 < STILL_SPEED（2 m/s ≈ 7 km/h）且 離「上一個已記錄點」< 半徑
   *       （半徑 = 精度×1.5，夾在 8~20 m；兩個都在精度圈內的點彼此最遠可差到 2 倍精度）→ 視為原地抖動，不記錄、不畫線。
   * - 速度 ≥ 2 m/s（正常行駛）一律照記，行駛中軌跡完全不變。
   * - 比的是「上一個已記錄點」（錨點）而非上一筆回報：慢慢飄也飄不出圈；真的起步一離開半徑就恢復記錄。
   * - 走路（~1.2 m/s）仍會記，只是每走 8~20 m 才一點（登山軌跡形狀不受影響）。
   * - 遲滯：上一筆已判定為抖動（wasStill=true，代表正在停等）時，半徑直接放大到上限 20 m，
   *   避免錨點本身在圈邊時、另一側的抖動點偶爾溜出去又畫出小鋸齒；真的起步速度會先破 2 m/s。
   * - GPS 沒給速度（null/NaN/負值）時只看距離。
   * @param {{lat,lng,accuracy}} pt  新點
   * @param {{lat,lng}|null} prev     上一個已記錄點
   * @param {number|null} speed       GPS 速度（m/s）
   * @param {boolean} [wasStill]      上一筆回報是否被判為抖動（停等中）
   * @returns {boolean} true = 原地抖動，應丟棄
   */
  var STILL_SPEED = 2, STILL_MIN_R = 8, STILL_MAX_R = 20;
  function isStillJitter(pt, prev, speed, wasStill) {
    if (!pt || !prev) return false;
    if (speed != null && isFinite(speed) && speed >= STILL_SPEED) return false;
    var acc = (pt.accuracy != null && isFinite(pt.accuracy)) ? pt.accuracy : 0;
    var r = wasStill ? STILL_MAX_R : Math.max(STILL_MIN_R, Math.min(acc * 1.5, STILL_MAX_R));
    return haversine(prev, pt) < r;
  }

  global.MaptripGeoGate = { accept: accept, isStillJitter: isStillJitter, haversine: haversine };

})(typeof window !== 'undefined' ? window : globalThis);
