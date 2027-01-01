/* =============================================================
 * cloud-outbox.js — 上傳待辦：每天的行程一定要等雲端確認收到才算數（MaptripOutbox，v1.1.501）
 * -------------------------------------------------------------
 * 為什麼（12/26 血淚）：整天都有網路，雲端卻一趟都沒有。舊的 syncDay 是「存檔時試一次」：
 *   沒登入/還沒就緒＝直接 return（無聲）；失敗＝一天只跳一次 toast，之後再也不重試；
 *   寫入卡住（App 切到背景、連線斷掉）也不知道。結果「沒上雲」沒有任何持續的提示。
 * 做法：
 *   - 每次存檔把那天放進待辦（localStorage mt_outbox，記哪一天、何時開始、試了幾次、最後錯誤）。
 *   - 逐天上傳（sync.js 提供的 upload(day)，用交易「讀雲端→聯集→寫回」，成功＝伺服器確認收到）；
 *     45 秒沒回應＝當作失敗。失敗就退避重試（15 秒→30 秒→1→2→5 分鐘，之後每 5 分鐘），
 *     連上網、回到前景、登入時立刻再試；連續兩次卡住會重開 Firestore 連線。
 *   - 畫面頂列顯示「☁️ 未上傳 N 趟」（存檔 1 分鐘後還沒上去才顯示，避免每趟閃一下）；
 *     超過 30 分鐘變紅。點一下打開同步面板。
 *   - N＝待辦日子裡、雲端還沒有的趟數（雲端有哪些趟 id 由 sync.js 從快照/上傳結果告訴這裡）。
 * 純邏輯（排程/計數）可在 node 測試，不碰 Firebase。
 * ============================================================= */
(function (global) {
  'use strict';

  var KEY = 'mt_outbox';
  var BACKOFF = [15000, 30000, 60000, 120000, 300000];
  var TIMEOUT_MS = 90000, SHOW_AFTER = 60000, RED_AFTER = 30 * 60000;

  var _q = _load();               // { day: { since, tries, err, next } }
  var _cloudIds = {};             // day -> { id:1 }（雲端已確認有的趟）
  var _cfg = null, _busy = false, _timer = null, _stuck = 0, _lastOk = 0, _lastTry = 0;

  function _load() { try { var o = JSON.parse(localStorage.getItem(KEY) || '{}'); return (o && typeof o === 'object') ? o : {}; } catch (_) { return {}; } }
  function _save() { try { localStorage.setItem(KEY, JSON.stringify(_q)); } catch (_) {} }
  function _now() { return Date.now(); }

  // ---------- 純函式 ----------
  function _backoff(tries) { return BACKOFF[Math.min(Math.max(tries - 1, 0), BACKOFF.length - 1)]; }
  // 待辦日子裡，雲端還沒確認的「活」趟數
  function _countPending(q, localDays, cloudIds, dead) {
    var n = 0;
    Object.keys(q || {}).forEach(function (day) {
      var have = (cloudIds || {})[day] || {};
      ((localDays || {})[day] || []).forEach(function (t) {
        if (t && t.id != null && !have[String(t.id)] && !(dead || {})[String(t.id)]) n++;
      });
    });
    return n;
  }

  function init(cfg) { _cfg = cfg || {}; render(); if (Object.keys(_q).length) schedule(3000); }

  var _okAt = {};                 // day -> 上次確認上傳成功的時間
  function enqueue(days, reason) {
    var t = _now(), added = false;
    (days || []).forEach(function (d) {
      if (!d) return;
      // v1.1.502 保險：剛上傳成功 30 秒內、因為雲端快照回來又被排進來（merge），而本機每一趟雲端都已確認有 → 不再排（防無限重傳）
      if (reason === 'merge' && _okAt[d] && t - _okAt[d] < 30000 && _allInCloud(d)) return;
      if (!_q[d]) { _q[d] = { since: t, dirty: t, tries: 0, err: '', next: 0 }; added = true; }
      else { _q[d].next = 0; _q[d].dirty = t; }
    });
    _save();
    if (added || reason) render();
    schedule(reason === 'save' ? 800 : 2000);
  }

  // sync.js 收到雲端快照/上傳成功時告訴這裡：某天雲端有哪些趟
  function markCloud(day, ids) {
    var m = {}; (ids || []).forEach(function (i) { m[String(i)] = 1; });
    _cloudIds[day] = m;
    // 本機這天所有活趟雲端都有了 → 待辦可以拿掉
    if (_q[day] && _cfg && _cfg.localDay) {
      var dead = _dead();
      var miss = (_cfg.localDay(day) || []).some(function (t) { return t && t.id != null && !m[String(t.id)] && !dead[String(t.id)]; });
      if (!miss) { delete _q[day]; _save(); }
    }
    render();
  }

  function _allInCloud(day) {
    var have = _cloudIds[day]; if (!have || !_cfg || !_cfg.localDay) return false;
    var dead = _dead();
    return !(_cfg.localDay(day) || []).some(function (t) { return t && t.id != null && !have[String(t.id)] && !dead[String(t.id)]; });
  }
  function _dead() {
    var d = {};
    try { (JSON.parse(localStorage.getItem('maptrip_deleted') || '[]') || []).forEach(function (x) { if (x && x.id != null) d[String(x.id)] = 1; }); } catch (_) {}
    return d;
  }

  function schedule(ms) {
    if (_timer) clearTimeout(_timer);
    if (!Object.keys(_q).length) { _timer = null; render(); return; }
    _timer = setTimeout(function () { _timer = null; flush('timer'); }, Math.max(0, ms || 0));
  }

  function _withTimeout(p, ms) {
    return new Promise(function (res, rej) {
      var done = false, t = setTimeout(function () { if (!done) { done = true; var e = new Error('timeout'); e.code = 'timeout'; rej(e); } }, ms);
      Promise.resolve(p).then(function (v) { if (!done) { done = true; clearTimeout(t); res(v); } },
                              function (e) { if (!done) { done = true; clearTimeout(t); rej(e); } });
    });
  }

  async function flush(reason) {
    if (_busy || !_cfg || !_cfg.upload) return;
    var days = Object.keys(_q).sort();
    if (!days.length) { render(); return; }
    if (_cfg.canUpload && !_cfg.canUpload()) { render(); schedule(60000); return; }   // 沒登入/沒就緒：等登入時 kick
    if (global.navigator && navigator.onLine === false) { render(); schedule(60000); return; }
    _busy = true; _lastTry = _now();
    var t = _now() + 1, minNext = Infinity;   // +1：與開始上傳同一毫秒的存檔也算「上傳途中」
    try {
      for (var i = 0; i < days.length; i++) {
        var d = days[i], it = _q[d];
        if (!it) continue;
        if (it.next && it.next > t && reason === 'timer') { minNext = Math.min(minNext, it.next - t); continue; }
        try {
          var ids = await _withTimeout(_cfg.upload(d), _cfg.timeoutMs || global.__MT_OUTBOX_TIMEOUT || TIMEOUT_MS);
          _stuck = 0; _lastOk = _now();
          if (Array.isArray(ids)) _cloudIds[d] = ids.reduce(function (m, x) { m[String(x)] = 1; return m; }, {});
          _okAt[d] = _now();
          // 上傳期間又存了一次（since 比這次開始晚）→ 留著再傳一次
          if (_q[d] && (_q[d].dirty || 0) >= t) { _q[d].tries = 0; _q[d].next = 0; minNext = Math.min(minNext, 500); }
          else delete _q[d];
        } catch (e) {
          var code = (e && (e.code || e.message)) || 'error';
          it.tries = (it.tries || 0) + 1; it.err = String(code).slice(0, 60);
          var wait = _backoff(it.tries); it.next = _now() + wait; minNext = Math.min(minNext, wait);
          try { if (global.__mtLog) global.__mtLog('outbox fail ' + d + ' ' + it.err + ' try=' + it.tries); } catch (_) {}
          if (code === 'timeout' && ++_stuck >= 2 && _cfg.kickNetwork) { _stuck = 0; try { _cfg.kickNetwork(); } catch (_) {} }
          if (code === 'timeout') break;     // 卡住時別一天一天排隊等 45 秒
        }
      }
    } finally {
      _busy = false; _save(); render();
    }
    if (Object.keys(_q).length) schedule(minNext === Infinity ? 15000 : minNext);
  }

  function kick(reason) {
    Object.keys(_q).forEach(function (d) { _q[d].next = 0; });
    schedule(reason === 'login' ? 1500 : 500);
  }

  // 首個伺服器快照後：本機有、雲端沒有的趟所在日子 → 全部放進待辦（交給 sync.js 決定能不能推）
  var _reconT = null;
  function reconcileSoon() {
    if (_reconT) return;
    _reconT = setTimeout(function () { _reconT = null; try { if (_cfg && _cfg.reconcile) _cfg.reconcile(); } catch (_) {} }, 5000);
  }

  function pendingTrips() {
    if (!_cfg || !_cfg.localDays) return 0;
    return _countPending(_q, _cfg.localDays(), _cloudIds, _dead());
  }
  function oldest() { var o = Infinity; Object.keys(_q).forEach(function (d) { o = Math.min(o, _q[d].since || Infinity); }); return o === Infinity ? 0 : o; }
  function info() {
    var signed = !!(_cfg && _cfg.canUpload && _cfg.canUpload());
    var errs = Object.keys(_q).map(function (d) { return _q[d].err; }).filter(Boolean);
    return { days: Object.keys(_q).sort(), trips: pendingTrips(), oldest: oldest(), signedIn: signed,
      lastErr: errs[errs.length - 1] || '', lastOk: _lastOk, lastTry: _lastTry, busy: _busy };
  }

  // ---------- 畫面 ----------
  function render() {
    try {
      if (typeof document === 'undefined' || !document.getElementById) return;
      var host = document.getElementById('top-left'); if (!host) return;
      var el = document.getElementById('upload-badge');
      var i = info(), age = i.oldest ? _now() - i.oldest : 0;
      var show = i.trips > 0 && (age > SHOW_AFTER || !i.signedIn);
      if (!show) { if (el) el.style.display = 'none'; return; }
      if (!el) {
        el = document.createElement('button');
        el.id = 'upload-badge'; el.type = 'button';
        el.style.cssText = 'margin-left:6px;border:0;border-radius:10px;padding:2px 8px;font-size:12px;font-weight:600;color:#fff;line-height:18px;';
        el.onclick = function (e) { e.stopPropagation(); try { if (global.openSyncDialog) openSyncDialog(); } catch (_) {} };
        host.appendChild(el);
      }
      el.style.display = 'inline-block';
      var authBad = !!(_cfg && _cfg.authErr && _cfg.authErr());
      el.style.background = (!i.signedIn || authBad || age > RED_AFTER) ? '#d93025' : '#e8710a';
      el.textContent = (!i.signedIn ? '⚠ 未登入 ' : authBad ? '⚠ 登入失效 ' : '☁️ 未上傳 ') + i.trips + ' 趟';
    } catch (_) {}
  }
  function panelHtml() {
    var i = info();
    if (!i.days.length) return '<br><span class="sync-hint">☁️ 所有行程都已確認上傳到雲端</span>';
    if (!i.trips) return '<br><span class="sync-hint">☁️ 所有行程都在雲端，正在同步 ' + i.days.length + ' 天的路線細節</span>';
    var s = '<span style="color:#d93025">☁️ 還有 ' + i.trips + ' 趟沒上傳（' + i.days.join('、') + '）</span>';
    var authBad = _cfg && _cfg.authErr && _cfg.authErr();
    s += !i.signedIn ? '，登入後自動上傳' : authBad ? '。<b>登入已失效（' + String(authBad).replace(/[&<>"']/g, '') + '），請登出再登入一次</b>' : '，會一直自動重試';
    if (i.lastErr) s += '<br>最近錯誤：' + String(i.lastErr).replace(/[&<>"']/g, '');
    // v1.1.509：「立即重試」改成按鈕，按下後按鈕本身變進度條（MaptripMotion 看 data-mt-progress="upload"）
    return '<br><span class="sync-hint">' + s + '</span>' +
      '<button type="button" class="sync-out" data-mt-progress="upload" data-mt-busy="上傳中…" onclick="MaptripOutbox.kick(\'manual\')">☁️ 立即上傳</button>';
  }

  try {
    global.addEventListener && global.addEventListener('online', function () { kick('online'); });
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') kick('fg'); });
    }
    setInterval(render, 30000);
  } catch (_) {}

  global.MaptripOutbox = {
    init: init, enqueue: enqueue, markCloud: markCloud, flush: flush, kick: kick, schedule: schedule,
    reconcileSoon: reconcileSoon, pendingTrips: pendingTrips, info: info, render: render, panelHtml: panelHtml,
    _countPending: _countPending, _backoff: _backoff, _q: function () { return _q; }, _reset: function () { _q = {}; _cloudIds = {}; _save(); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
