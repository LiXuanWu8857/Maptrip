// booking-cancel.js — 預約「取消」對話框（v1.1.508）
// 預約卡片「✕ 取消」→ 底部彈窗：顯示這筆的時間/客人/上車點，取消原因可不填（快速選項或自己打），
// 「確定取消」→ MaptripBooking.cancel(id, 原因)（走 save()＝本機＋帳號備份＋雲端同一條路）。
// 取消後的預約在清單「✕ 已取消」區，按 ↩ 還原。
(function (global) {
  'use strict';

  var QUICK = ['客人臨時取消', '客人改期', '聯絡不上客人', '已改派他人'];
  var MAX = 200;
  var _id = null;

  function _esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function _pad(n) { return (n < 10 ? '0' : '') + n; }
  function _toast(m) { try { if (global.toast) global.toast(m); } catch (_) {} }

  function _ensureDom() {
    var ov = document.getElementById('bk-cancel');
    if (ov) return ov;
    ov = document.createElement('div');
    ov.id = 'bk-cancel'; ov.className = 'bk-cx-ov'; ov.style.display = 'none';
    ov.innerHTML =
      '<div class="bk-cx-sheet" onclick="event.stopPropagation()">' +
        '<div class="bk-cx-title">取消這筆預約？</div>' +
        '<div class="bk-cx-sum" id="bk-cx-sum"></div>' +
        '<label class="bk-lbl" for="bk-cx-reason">取消原因（可不填）</label>' +
        '<div class="bk-cx-quick" id="bk-cx-quick"></div>' +
        '<textarea id="bk-cx-reason" class="bk-in" rows="2" maxlength="' + MAX + '" placeholder="例：客人改搭高鐵"></textarea>' +
        '<div class="bk-cx-acts">' +
          '<button class="bk-cx-back" onclick="MaptripBookingCancel.close()">先不要</button>' +
          '<button class="bk-cx-ok" onclick="MaptripBookingCancel.confirm()">確定取消</button>' +
        '</div>' +
      '</div>';
    ov.addEventListener('click', function () { close(); });   // 點外面＝先不要
    document.body.appendChild(ov);
    return ov;
  }

  function _summary(b) {
    var t = new Date(b.pickupTime);
    var when = (t.getMonth() + 1) + '/' + t.getDate() + ' ' + _pad(t.getHours()) + ':' + _pad(t.getMinutes());
    var who = b.name || b.lineName || '';
    var where = (b.pickup && b.pickup.text) || '';
    return '<b>' + _esc(when) + '</b>' + (who ? '　' + _esc(who) : '') + (where ? '<br><span>' + _esc(where) + '</span>' : '');
  }

  function open(id) {
    var B = global.MaptripBooking; if (!B) return;
    var b = B.get(id); if (!b) return;
    _id = id;
    var ov = _ensureDom();
    document.getElementById('bk-cx-sum').innerHTML = _summary(b);
    document.getElementById('bk-cx-quick').innerHTML = QUICK.map(function (q, i) {
      return '<button type="button" onclick="MaptripBookingCancel.pick(' + i + ')">' + _esc(q) + '</button>';
    }).join('');
    document.getElementById('bk-cx-reason').value = '';
    ov.style.display = 'flex';
  }

  function pick(i) {
    var el = document.getElementById('bk-cx-reason'); if (!el || QUICK[i] == null) return;
    el.value = QUICK[i];
  }

  function close() {
    var ov = document.getElementById('bk-cancel'); if (ov) ov.style.display = 'none';
    _id = null;
  }

  function confirm() {
    var B = global.MaptripBooking, id = _id;
    if (!B || id == null) { close(); return; }
    var el = document.getElementById('bk-cx-reason');
    var r = B.cancel(id, el ? el.value : '');
    close();
    _toast(r ? '已取消預約（在「已取消」按 ↩ 可還原）' : '這筆無法取消');
  }

  global.MaptripBookingCancel = { open: open, close: close, confirm: confirm, pick: pick, QUICK: QUICK };
})(typeof window !== 'undefined' ? window : globalThis);
