/* =============================================================
 * util.js — 通用工具函式（距離 / 格式化 / 費用標籤 / 休息時間）
 * -------------------------------------------------------------
 * 從 app.js v1.1.252 的 3443–3524 逐字抽出（body 與原版完全相同）。
 * 全為純函式，except getRestMin/setRestMin 碰 localStorage。
 * 掛 window.MaptripUtil；app.js 用同名薄包裝轉呼叫，呼叫端零改動。
 * REST_KEY 依 test 模式，用 init({testMode}) 對齊 app.js 的 TEST_MODE_ON。
 * ============================================================= */
(function (global) {
  'use strict';

  var REST_KEY = 'maptrip_rest';   // init() 依 test 模式覆寫

  // ---- 距離 ----
  function haversine(a, b) {
    const R = 6371000;
    const dLat = (b.lat - a.lat) * Math.PI / 180;
    const dLng = (b.lng - a.lng) * Math.PI / 180;
    const x = Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }
  function calcTotalDist(coords) {
    let d = 0;
    for (let i = 1; i < coords.length; i++) d += haversine(coords[i - 1], coords[i]);
    return d;
  }

  // ---- 格式化 ----
  function fmtDist(m) { return !m ? '0 m' : m >= 1000 ? `${(m/1000).toFixed(1)} km` : `${Math.round(m)} m`; }
  function fmtDur(ms) {
    const s = Math.floor(ms/1000), m = Math.floor(s/60), h = Math.floor(m/60);
    if (h > 0) return `${h}h ${m%60}m`;
    return `${String(m).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;
  }
  function fmtWork(ms) {
    const totalMin = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(totalMin / 60), m = totalMin % 60;
    return h > 0 ? `${h}小時${m}分` : `${m}分`;
  }
  function fmtTime(ts) { return new Date(ts).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }); }

  // ---- 費用標籤 / 統計 ----
  function _payTag(pm) {
    if (pm === 'cash') return '<span class="pay-tag pay-cash">現金</span>';
    if (pm === 'card') return '<span class="pay-tag pay-card">刷卡</span>';
    if (pm === 'voucher') return '<span class="pay-tag pay-voucher">簽單</span>';
    return '';
  }
  function _otherTag(t) {
    if (t.paymentMethod === 'other') return `<span class="pay-tag pay-other">${t.label || '其他'}</span>`;
    return '';
  }
  function _extraTag(t) {
    let s = '';
    if (t.tip)        s += `　<span class="extra-tag">小費 ${t.tip}${(t.tipMethod === 'card') ? '刷' : '現'}</span>`;
    if (t.commission) s += `　<span class="extra-tag">扣% ${t.commission}</span>`;
    if (t.dispatch)   s += `　<span class="extra-tag">叫車 ${t.dispatch}</span>`;
    return s;
  }
  function _fareStats(trips) {
    let card = 0, cash = 0, voucher = 0, total = 0;
    trips.forEach(t => {
      // 代收取消費（v1.1.455）：幫公司代收、客人給現金但公司從刷卡扣回 → 現金+a、刷卡−a、總計不變（淨 0）
      if (t.cancelCollect) { const a = t.fare || 0; cash += a; card -= a; return; }
      const f = t.fare || 0; total += f;
      if (t.paymentMethod === 'card') card += f;
      else if (t.paymentMethod === 'cash') cash += f;
      else if (t.paymentMethod === 'voucher') {
        // 紙本簽單：填了扣%（>0）＝已結清 → 車資扣掉扣% 算進現金（v1.1.480）；未填仍算進刷卡（v1.1.443），voucher＝其中未結簽單多少
        const vc = t.commission || 0;
        if (vc > 0) cash += f - vc; else { card += f; voucher += f; }
      }
      // 小費/加收：計入總計，並依「小費付款方式」分流到刷卡/現金
      const tip = t.tip || 0;
      if (tip) { total += tip; if ((t.tipMethod || 'cash') === 'card') card += tip; else cash += tip; }
    });
    return { card, cash, voucher, total };
  }
  // 傳入 workMsVal（實際工作時長 ms）且 > 0 時，在總計旁加上每小時金額 $X/hr（v1.1.254）。
  function _fareLineHtml(trips, workMsVal) {
    const { card, cash, total } = _fareStats(trips);
    if (!total) return '';
    // 紙本簽單已算進「刷卡」（v1.1.443），不另列；簽單趟在清單用紅框標示
    let html = `<span class="fl-card">刷卡：${card.toLocaleString()}</span>` +
           `<span class="fl-cash">現金：${cash.toLocaleString()}</span>` +
           `<span class="fl-total">總計：${total.toLocaleString()}</span>`;
    if (workMsVal && workMsVal > 0) {
      const rate = Math.round(total / (workMsVal / 3600000));
      html += `<span class="fl-rate">$${rate.toLocaleString()}/hr</span>`;
    }
    return html;
  }

  // ---- 休息時間（碰 localStorage）----
  function getRestMin(dayKey) {
    try { return JSON.parse(localStorage.getItem(REST_KEY) || '{}')[dayKey] || 0; }
    catch (_) { return 0; }
  }
  function setRestMin(dayKey, min) {
    let r = {};
    try { r = JSON.parse(localStorage.getItem(REST_KEY) || '{}'); } catch (_) {}
    if (min > 0) r[dayKey] = min; else delete r[dayKey];
    localStorage.setItem(REST_KEY, JSON.stringify(r));
  }
  // 趟與趟之間空檔 ≥ 此門檻（分）＝自動判定為休息、整段從工時扣掉（v1.1.436，使用者選 90 分）。
  // 短空檔（等客/排班）仍算工時；長空檔（吃飯/回家/午休）自動扣，免手動填休息。
  var GAP_REST_MIN = 90;
  function workMs(trips, restMin) {
    if (!trips || !trips.length) return 0;
    // 工時＝當日最早開始 → 最晚結束，再扣掉「過長的趟間空檔」與手動休息。
    // 排除「其他」付款（自用/非載客）與完全無 startTime 的趟；手動補登趟缺 endTime 用 startTime 補。
    // 先蒐集合格趟的 [start,end] 再依 start 排序，才能正確算連續趟之間的空檔（陣列順序不保證）。
    const segs = [];
    for (let i = 0; i < trips.length; i++) {
      const x = trips[i];
      if (!x || x.paymentMethod === 'other' || x.cancelCollect || !x.startTime) continue;   // 代收取消費非載客，不算工時
      segs.push({ s: x.startTime, e: x.endTime || x.startTime });
    }
    if (!segs.length) return 0;
    segs.sort((a, b) => a.s - b.s);
    const minStart = segs[0].s;
    let maxEnd = -Infinity, runEnd = -Infinity, autoRest = 0;
    const gapMs = GAP_REST_MIN * 60000;
    for (let i = 0; i < segs.length; i++) {
      const g = segs[i];
      // 與「目前已覆蓋到的最晚結束」比空檔（處理重疊趟）；空檔 ≥ 門檻就整段扣掉
      if (runEnd > -Infinity) {
        const gap = g.s - runEnd;
        if (gap >= gapMs) autoRest += gap;
      }
      if (g.e > runEnd) runEnd = g.e;
      if (g.e > maxEnd) maxEnd = g.e;
    }
    return Math.max(0, (maxEnd - minStart) - autoRest - (restMin || 0) * 60000);
  }

  // 兩趟之間的空檔是否達「休息」門檻（≥ GAP_REST_MIN 分）＝路線顯示時不連線、改放 ☕。
  // 與 workMs 的自動扣休息同一門檻，地圖呈現與工時計算一致。缺時間資訊＝不算休息（照舊連線）。
  function isRestGap(a, b) {
    if (!a || !b || !a.endTime || !b.startTime) return false;
    return (b.startTime - a.endTime) >= GAP_REST_MIN * 60000;
  }

  // 初始化：對齊 app.js 的 TEST_MODE_ON，決定 REST_KEY
  function init(opts) {
    opts = opts || {};
    REST_KEY = opts.testMode ? 'maptrip_rest_test' : 'maptrip_rest';
  }

  global.MaptripUtil = {
    init: init,
    haversine: haversine, calcTotalDist: calcTotalDist,
    fmtDist: fmtDist, fmtDur: fmtDur, fmtWork: fmtWork, fmtTime: fmtTime,
    _payTag: _payTag, _otherTag: _otherTag, _extraTag: _extraTag,
    _fareStats: _fareStats, _fareLineHtml: _fareLineHtml,
    getRestMin: getRestMin, setRestMin: setRestMin, workMs: workMs,
    GAP_REST_MIN: GAP_REST_MIN, isRestGap: isRestGap
  };

})(typeof window !== 'undefined' ? window : globalThis);
