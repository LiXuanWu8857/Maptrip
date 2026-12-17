/* =============================================================
 * safe-data.js — 雲端「別人寫的資料」進本機前先消毒（MaptripSafe，資安修補 v1.1.498）
 * -------------------------------------------------------------
 * 為什麼：記帳者可以寫司機的 commissions / manualTrips / expenses，司機也寫自己的 days 給記帳者看，
 * 還有邀請碼上的名字（claimedName / driverName / groupName）。這些值最後都會被 innerHTML 組進畫面，
 * 只要有一處沒逸出，對方就能塞 `"><img src=x onerror=...>` 在你的 App 裡執行程式（儲存型 XSS）。
 * 更糟的是 applyCommission 會把 fareOverride / payOverride 寫進司機自己的 days 永久保存。
 *
 * 做法：在「雲端讀進來」的入口統一消毒，而不是去追 100 多處 innerHTML：
 *   · 數字欄位 → 一定是有限數字（否則 0 / 忽略）
 *   · 付款方式 → 只認 cash/card/other/voucher
 *   · 文字欄位 → 去掉 < > " ' ` 與控制字元、限制長度（中文備註不受影響）
 *   · 文件 id → 只留英數與 _ - . :
 * Firestore 規則也同步加了型別檢查（新寫入擋在伺服器），這裡負責「已經存在的舊髒資料」。
 * 純函式、無相依；必須在 manual-trips.js / sync.js 之前載入。
 * ============================================================= */
(function (global) {
  'use strict';
  var PAYS = ['cash', 'card', 'other', 'voucher'];

  function text(v, max) {
    if (v == null) return '';
    var s = String(v).replace(/[<>"'`\u0000-\u001f\u007f]/g, '');
    return s.length > (max || 200) ? s.slice(0, max || 200) : s;
  }
  function num(v) { var n = Number(v); return (typeof v === 'number' || typeof v === 'string') && isFinite(n) ? n : 0; }
  // 覆蓋值：null＝清除覆蓋（保留 null）、合法數字＝數字、其他（字串/物件/NaN）＝undefined（當作沒有）
  function numOrNull(v) {
    if (v === null) return null;
    if (typeof v === 'number' && isFinite(v)) return v;
    return undefined;
  }
  function pay(v) { return PAYS.indexOf(v) >= 0 ? v : ''; }
  function payOrNull(v) { if (v === null || v === '') return v; return PAYS.indexOf(v) >= 0 ? v : undefined; }
  function docId(v) { return String(v == null ? '' : v).replace(/[^A-Za-z0-9_\-.:]/g, ''); }
  function day(v) { return (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : ''; }

  // commissions/{tripId}：applyCommission 會把 fareOverride/payOverride 寫進 days，所以最要緊
  function commission(c) {
    c = c || {};
    var o = { commission: num(c.commission), dispatch: num(c.dispatch) };
    var fo = numOrNull(c.fareOverride), po = payOrNull(c.payOverride);
    if (fo !== undefined) o.fareOverride = fo;
    if (po !== undefined) o.payOverride = po;
    if (c.updatedAt != null) o.updatedAt = num(c.updatedAt);
    if (c.by != null) o.by = docId(c.by);
    return o;
  }
  // manualTrips/{id}（記帳者補登）
  function manualTrip(m) {
    m = m || {};
    var o = { id: docId(m.id), fare: num(m.fare), paymentMethod: pay(m.paymentMethod) || 'cash',
      startTime: num(m.startTime), day: day(m.day), label: text(m.label, 200), by: docId(m.by) };
    if (m.manual) o.manual = true;
    if (m.commission != null) o.commission = num(m.commission);
    if (m.dispatch != null) o.dispatch = num(m.dispatch);
    return o;
  }
  // expenses/{id}
  function expense(e) {
    e = e || {};
    return { id: docId(e.id), cat: docId(e.cat).slice(0, 20) || 'other', amount: num(e.amount),
      note: text(e.note, 300), day: day(e.day), ts: num(e.ts), by: docId(e.by) };
  }
  // 司機的一趟（記帳者端讀取用）：字串欄位全部消毒、已知數字欄位強制數字，其餘結構保留
  var TRIP_NUMS = ['fare', 'startTime', 'endTime', 'totalDist', 'commission', 'dispatch', 'restMs', 'workMs'];
  function trip(t) {
    if (!t || typeof t !== 'object') return t;
    var o = {};
    for (var k in t) {
      if (!Object.prototype.hasOwnProperty.call(t, k)) continue;
      var v = t[k];
      if (k === 'id') o.id = (typeof v === 'number' && isFinite(v)) ? v : docId(v);
      else if (k === 'paymentMethod') o.paymentMethod = pay(v);
      else if (TRIP_NUMS.indexOf(k) >= 0) o[k] = num(v);
      else if (typeof v === 'string') o[k] = text(v, 300);
      else o[k] = v;
    }
    return o;
  }

  global.MaptripSafe = {
    PAYS: PAYS, text: text, num: num, numOrNull: numOrNull, pay: pay, payOrNull: payOrNull,
    docId: docId, day: day, commission: commission, manualTrip: manualTrip, expense: expense, trip: trip
  };
})(typeof window !== 'undefined' ? window : globalThis);
