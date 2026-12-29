/* =============================================================
 * booking.js — 預約功能 Phase 1（MaptripBooking）
 * -------------------------------------------------------------
 * 地圖常駐鈕開滿版清單/表單，記錄預約時間/地點/客人/多個提醒；
 * 依日期分組可收合（今天鎖定展開）、狀態顏色（待確認琥珀→已確認綠）；
 * 一鍵多站導航（目前位置→出發地→目的地，Google Maps waypoints）、tel 撥號、
 * 截圖/分享確認卡＋手動標記已確認、12h 內紅點；App 開著時輪詢提醒。
 * 本機 localStorage maptrip_bookings ＋雲端 users/{uid}/bookings onSnapshot 同步。
 *
 * Phase 1 不做：背景原生通知（Phase 2）、客戶連結自動回填（Phase 3）。
 * 全部滿版 overlay（position:fixed;inset:0），非底部 sheet。
 * ============================================================= */
(function (global) {
  'use strict';

  var KEY = 'maptrip_bookings';
  var _list = [];
  var _alerted = {};     // 已提醒 key 集合（id:lead），避免重複跳；存 localStorage（App 重開/冷啟動 reload 不再重跳）
  var ALERTED_KEY = 'maptrip_bk_alerted';
  var _tickTimer = null;
  var _resumeWired = false;
  var _onmapShownId = '';   // 黑盒子用：上次記錄的地圖卡狀態（只在變化時記，避免洗版）
  function _blog(m) { try { if (typeof global.__mtLog === 'function') global.__mtLog('booking:' + m); } catch (_) {} }
  var _editId = null;    // 表單目前編輯中的 id（null=新增）
  var _formReminders = [];   // 表單暫存的提醒分鐘陣列
  var _formDests = [''];      // 表單暫存的下車點文字（可多個，最多 4）
  var MAX_DESTS = 4;
  var _flightRes = null;      // 最近一次航班查詢結果
  var ONMAP_WIN = 30 * 60000; // 地圖橫幅：預約時間剩 ≤30 分才出現
  var ONMAP_GRACE = 15 * 60000; // 過時 15 分內仍顯示（司機可能晚到）
  var _onmapSig = '';         // 地圖橫幅內容簽章，內容沒變就不重畫（避免每 30 秒閃）
  var _activeBookingId = null; // 從地圖橫幅按「開始」啟動的那筆預約 id（跑車中卡片沿用其資料）

  // ---------- 純函式（供測試） ----------
  function _pad(n) { return (n < 10 ? '0' : '') + n; }
  function _dayKey(ms) { var d = new Date(ms); return d.getFullYear() + '-' + _pad(d.getMonth() + 1) + '-' + _pad(d.getDate()); }

  // 依日期分組、每組依時間排序、日期升冪（近的在前），標記今天
  function _byDay(list, now) {
    var groups = {};
    (list || []).forEach(function (b) {
      if (!b || !b.pickupTime) return;
      var k = _dayKey(b.pickupTime);
      (groups[k] = groups[k] || []).push(b);
    });
    var todayK = _dayKey(now || Date.now());
    return Object.keys(groups).sort().map(function (k) {
      var items = groups[k].slice().sort(function (a, b) { return a.pickupTime - b.pickupTime; });
      return { day: k, items: items, isToday: k === todayK, count: items.length };
    });
  }

  // hours 內、狀態為 pending/confirmed 的預約筆數（剛好 hours 算、已過期不算）
  function _upcomingCount(list, hours, now) {
    now = now || Date.now();
    var end = now + hours * 3600000, n = 0;
    (list || []).forEach(function (b) {
      if (!b || !b.pickupTime) return;
      if ((b.status === 'pending' || b.status === 'confirmed') && b.pickupTime >= now && b.pickupTime <= end) n++;
    });
    return n;
  }

  // 地圖主頁橫幅要顯示的預約：剩 ≤30 分（含過時 15 分內）、pending/confirmed，依時間升冪
  function _dueOnMap(list, now) {
    now = now || Date.now();
    var out = [];
    (list || []).forEach(function (b) {
      if (!b || !b.pickupTime) return;
      if (b.status === 'done' || b.status === 'cancelled') return;
      var left = b.pickupTime - now;
      if (left <= ONMAP_WIN && left >= -ONMAP_GRACE) out.push(b);
    });
    out.sort(function (a, b) { return a.pickupTime - b.pickupTime; });
    return out;
  }
  // 地圖橫幅倒數文字：過時→「已過 N 分」、1 分內→「即將到達」、否則「還有 …」
  function _onmapCountdown(ms, now) {
    now = now || Date.now();
    var left = ms - now;
    if (left < -60000) return '已過 ' + Math.round(-left / 60000) + ' 分';
    if (left < 60000) return '即將到達';
    var mins = Math.round(left / 60000), h = Math.floor(mins / 60), mm = mins % 60;
    return h > 0 ? ('還有 ' + h + ' 小時' + (mm ? (' ' + mm + ' 分') : '')) : ('還有 ' + mins + ' 分');
  }

  // 該觸發的提醒（跨過提前點、尚在 pickup 前、未提醒過）；done/cancelled 不提醒
  function _dueReminders(list, now, alerted) {
    alerted = alerted || {};
    var out = [];
    (list || []).forEach(function (b) {
      if (!b || !b.pickupTime || !b.reminders || !b.reminders.length) return;
      if (b.status === 'done' || b.status === 'cancelled') return;
      b.reminders.forEach(function (lead) {
        var fire = b.pickupTime - lead * 60000;
        var key = b.id + ':' + lead;
        if (now >= fire && now <= b.pickupTime && !alerted[key]) out.push({ id: b.id, lead: lead, b: b, key: key });
      });
    });
    // 同一筆有好幾個提醒同時到期（例：接近上車才新增，「1天前」「1小時前」都已過）→ 只跳一次
    // （留提前量最小＝最貼近現在的那個），其餘一併標記已提醒（keys）。v1.1.425 使用者回報跳「1440 分後」。
    var best = {};
    out.forEach(function (d) {
      var cur = best[d.id];
      if (!cur) { best[d.id] = d; d.keys = [d.key]; return; }
      cur.keys.push(d.key);
      if (d.lead < cur.lead) { d.keys = cur.keys; best[d.id] = d; }
    });
    return Object.keys(best).map(function (id) { return best[id]; });
  }
  // 提醒文字用「實際剩下的時間」，不是提醒設定的提前量（lead）。
  // 以前寫 d.lead → 「1天前」提醒在上車前 5 分才觸發時顯示「1440 分後有預約」。
  function _alertText(b, now) {
    var t = new Date(b.pickupTime), hhmm = _pad(t.getHours()) + ':' + _pad(t.getMinutes());
    var who = b.name || b.lineName || '';
    var where = (b.pickup && b.pickup.text) || '';
    var mins = Math.max(0, Math.round((b.pickupTime - (now || Date.now())) / 60000));
    var h = Math.floor(mins / 60), mm = mins % 60;
    var lead = mins < 1 ? '即將' : (h > 0 ? (h + ' 小時' + (mm ? ' ' + mm + ' 分' : '') + '後') : (mins + ' 分後'));
    return ('⏰ ' + lead + '有預約：' + hhmm + ' ' + who + ' ' + where).replace(/\s+$/, '');
  }
  function _loadAlerted() { try { _alerted = JSON.parse(localStorage.getItem(ALERTED_KEY) || '{}') || {}; } catch (_) { _alerted = {}; } }
  function _saveAlerted() {
    // 只留還存在的預約（避免無限長大）
    var ids = {}; _list.forEach(function (b) { if (b && b.id != null) ids[String(b.id)] = 1; });
    var keep = {}; Object.keys(_alerted).forEach(function (k) { if (ids[k.split(':')[0]]) keep[k] = 1; });
    _alerted = keep;
    try { localStorage.setItem(ALERTED_KEY, JSON.stringify(keep)); } catch (_) {}
  }

  function _has(pt) { return !!(pt && (pt.text || pt.lat != null)); }
  // 下車點陣列（新 dests；相容舊 dest）
  function _destsOf(b) {
    if (b && b.dests && b.dests.length) return b.dests.filter(_has);
    if (b && _has(b.dest)) return [b.dest];
    return [];
  }
  // 多站 Google 導航 URL：目前位置 → 出發地 → 下車點1..N。最後一站當 destination、其餘當 waypoints。
  // 座標優先、否則地址文字。cur＝目前位置（可省，Google 會自動用目前位置當起點）。
  function _navUrl(b, cur) {
    function enc(pt) {
      if (pt && pt.lat != null && pt.lng != null) return encodeURIComponent(pt.lat + ',' + pt.lng);
      return encodeURIComponent((pt && pt.text) || '');
    }
    var stops = [];
    if (_has(b.pickup)) stops.push(b.pickup);
    _destsOf(b).forEach(function (d) { stops.push(d); });
    var url = 'https://www.google.com/maps/dir/?api=1&travelmode=driving';
    if (cur && cur.lat != null && cur.lng != null) url += '&origin=' + encodeURIComponent(cur.lat + ',' + cur.lng);
    if (!stops.length) return url;
    url += '&destination=' + enc(stops[stops.length - 1]);
    var mids = stops.slice(0, -1);
    if (mids.length) url += '&waypoints=' + mids.map(enc).join('%7C');   // %7C = |
    return url;
  }

  // 提前量分鐘 → 好讀文字
  function _fmtLead(m) {
    m = +m || 0;
    if (m === 0) return '準時';
    if (m < 60) return m + '分前';
    if (m % 1440 === 0) return (m / 1440) + '天前';
    if (m % 60 === 0) return (m / 60) + '小時前';
    return Math.floor(m / 60) + '小時' + (m % 60) + '分前';
  }

  function _statusMeta(s) {
    return ({
      pending:   { label: '待客戶確認', cls: 'pending' },
      confirmed: { label: '客戶已確認', cls: 'confirmed' },
      done:      { label: '已完成',     cls: 'done' },
      cancelled: { label: '已取消',     cls: 'cancelled' }
    })[s] || { label: s || '待客戶確認', cls: 'pending' };
  }

  // ---------- 儲存（本機＋雲端） ----------
  function _persist() { try { localStorage.setItem(KEY, JSON.stringify(_list)); } catch (_) {} }
  function _loadLocal() { try { _list = JSON.parse(localStorage.getItem(KEY) || '[]') || []; } catch (_) { _list = []; } }
  function all() { return _list.slice(); }
  function get(id) { return _list.filter(function (b) { return b.id === id; })[0] || null; }
  function byDay() { return _byDay(_list, Date.now()); }
  function upcomingCount(hours) { return _upcomingCount(_list, hours || 12, Date.now()); }

  // 雲端 onSnapshot 回來 → 用雲端覆蓋本機快取（自己的資料，雲端為準）
  // 預約異動後，重排原生本地通知（未裝外掛/瀏覽器時安全 no-op）
  function _notifySync() { try { if (global.MaptripBookingNotify) MaptripBookingNotify.resync(_list); } catch (_) {} }

  function set(list) {
    _list = (list || []).slice();
    _persist(); _updateBadge();
    try { _updateOnMap(); } catch (_) {}
    _notifySync();
    if (_isListOpen()) _renderList();
  }

  function save(b) {
    b = b || {}; var now = Date.now();
    if (!b.id) { b.id = String(now); b.createdAt = now; }
    if (!b.status) b.status = 'pending';
    b.updatedAt = now;
    var i = -1;
    for (var k = 0; k < _list.length; k++) { if (_list[k].id === b.id) { i = k; break; } }
    if (i >= 0) _list[i] = b; else _list.push(b);
    _persist(); _updateBadge();
    try { _updateOnMap(); } catch (_) {}
    _notifySync();
    try { if (global.MaptripSync && MaptripSync.writeBooking) MaptripSync.writeBooking(b); } catch (_) {}
    return b;
  }
  function remove(id) {
    _list = _list.filter(function (b) { return b.id !== id; });
    _persist(); _updateBadge();
    try { _updateOnMap(); } catch (_) {}
    _notifySync();
    try { if (global.MaptripSync && MaptripSync.deleteBooking) MaptripSync.deleteBooking(id); } catch (_) {}
  }
  function markConfirmed(id) {
    var b = get(id); if (!b) return;
    b.status = 'confirmed'; b.confirmedAt = Date.now();
    save(b);
    if (_isListOpen()) _renderList();
  }
  // 標記完成（縮到清單最下面的小方塊）
  function markDone(id) {
    var b = get(id); if (!b) return;
    b.status = 'done'; b.doneAt = Date.now();
    save(b);
    if (_isListOpen()) _renderList();
  }
  // 取消預約（v1.1.508）：狀態改 cancelled、記取消時間與原因（原因可空）。走 save()＝本機＋帳號備份＋雲端，
  // 跟其他預約異動同一條路。原因一律寫字串（空也寫 ''）：雲端是 merge 寫入，刪欄位不會清掉雲端舊原因。
  var CANCEL_REASON_MAX = 200;
  function cancel(id, reason) {
    var b = get(id); if (!b) return null;
    if (b.status === 'done') return null;                 // 已完成的不取消（先還原再說）
    b.status = 'cancelled'; b.cancelledAt = Date.now();
    b.cancelReason = String(reason == null ? '' : reason).replace(/\s+/g, ' ').trim().slice(0, CANCEL_REASON_MAX);
    save(b);
    if (_isListOpen()) _renderList();
    return b;
  }
  // 還原：把已完成／已取消的拉回未完成（有確認過就回 confirmed，否則 pending）
  function reopen(id) {
    var b = get(id); if (!b) return;
    b.status = b.confirmedAt ? 'confirmed' : 'pending';
    save(b);
    if (_isListOpen()) _renderList();
  }
  function clear() { _list = []; try { localStorage.removeItem(KEY); } catch (_) {} _updateBadge(); try { _updateOnMap(); } catch (_) {} _notifySync(); if (_isListOpen()) _renderList(); }

  // ---------- 動作 ----------
  function navigate(id) {
    var b = get(id); if (!b) return;
    var cur = (global.__mtLive && __mtLive.pos) ? { lat: __mtLive.pos.lat, lng: __mtLive.pos.lng } : null;
    try { global.open(_navUrl(b, cur), '_blank'); } catch (_) {}
    try { _startRoute(b); } catch (_) {}
  }
  // v1.1.486：MapTrip 內同時畫路線（MaptripRoute）。站點有座標就用；只有地址文字＝先 Nominatim 查座標。
  function _startRoute(b) {
    if (!global.MaptripRoute) return;
    var stops = [];
    if (_has(b.pickup)) stops.push(b.pickup);
    _destsOf(b).forEach(function (d) { stops.push(d); });
    if (!stops.length) return;
    var last = stops[stops.length - 1];
    var name = (last && last.text) || '預約目的地';
    var geo = global.MaptripAddr && MaptripAddr.geocode;
    Promise.all(stops.map(function (pt) {
      if (pt.lat != null && pt.lng != null) return Promise.resolve({ lat: +pt.lat, lng: +pt.lng });
      if (!geo || !pt.text) return Promise.resolve(null);
      return geo(pt.text).then(function (arr) {
        var r = arr && arr[0]; return r ? { lat: +r.lat, lng: +r.lon } : null;
      }, function () { return null; });
    })).then(function (pts) {
      // 已上車（行程中）的預約：上車點不用再去
      var onboard = false; try { onboard = _activeIdNow() === b.id; } catch (_) {}
      if (onboard && _has(b.pickup)) pts = pts.slice(1);
      pts = pts.filter(Boolean);
      if (pts.length) MaptripRoute.start(pts, name);
    });
  }
  function call(id) {
    var b = get(id); if (!b || !b.phone) { _toast('沒有電話號碼'); return; }
    try { global.open('tel:' + b.phone, '_blank'); } catch (_) { try { location.href = 'tel:' + b.phone; } catch (__) {} }
  }
  function _toast(m) { try { if (global.toast) global.toast(m); } catch (_) {} }

  // ---------- App 內提醒輪詢（Phase 1；背景通知是 Phase 2） ----------
  function _tickReminders() {
    var due = _dueReminders(_list, Date.now(), _alerted);
    var now = Date.now();
    due.forEach(function (d) {
      (d.keys || [d.key]).forEach(function (k) { _alerted[k] = 1; });
      _toast(_alertText(d.b, now));
    });
    if (due.length) _saveAlerted();
    try { _updateOnMap(); } catch (_) {}
  }

  // ---------- 12h 紅點 ----------
  function _updateBadge() {
    var btn = document.getElementById('booking-btn');
    if (!btn) return;
    var badge = btn.querySelector('.bk-badge');
    var n = _upcomingCount(_list, 12, Date.now());
    if (!badge) { badge = document.createElement('span'); badge.className = 'bk-badge'; btn.appendChild(badge); }
    if (n > 0) { badge.textContent = n > 99 ? '99+' : String(n); badge.style.display = 'block'; }
    else { badge.style.display = 'none'; }
  }

  // ---------- 地圖主頁「即將開始」提醒橫幅（貼底、原本計時器的位置） ----------
  function _ensureOnMapDom() {
    var el = document.getElementById('bk-onmap');
    if (!el) { el = document.createElement('div'); el.id = 'bk-onmap'; el.style.display = 'none'; document.body.appendChild(el); }
    return el;
  }
  function _elShown(id) { var e = document.getElementById(id); return !!e && e.style.display !== 'none'; }
  // 跑車判定用「開始鈕的 recording class」（rec-banner 會被我們藏起來，不能拿它當訊號）
  function _isRecording() {
    if (typeof document === 'undefined') return false;
    var b = document.getElementById('start-btn'); return !!b && b.classList.contains('recording');
  }
  // 目前正在錄製的行程起始時間（供 ±20 分後備配對；存在 recorder 的 maptrip_active）
  function _runningStart() {
    try { var s = JSON.parse(localStorage.getItem('maptrip_active') || 'null'); return s && s.startTime ? s.startTime : null; }
    catch (_) { return null; }
  }
  // 純函式：判斷目前哪一筆預約算「跑車中」。精準綁定（boundId）優先；否則用行程起始時間
  // ±20 分配對最接近的未完成預約（後備：從地圖底部開始、或 App 重載後綁定遺失時）。
  function _pickActiveId(list, recording, boundId, runningStart, now) {
    if (!recording) return null;
    if (boundId) return boundId;
    var start = runningStart || now;
    var WIN = 20 * 60000, best = null, bestDiff = WIN + 1;
    (list || []).forEach(function (b) {
      if (!b || (b.status !== 'pending' && b.status !== 'confirmed')) return;
      var d = Math.abs(b.pickupTime - start);
      if (d <= WIN && d < bestDiff) { bestDiff = d; best = b.id; }
    });
    return best;
  }
  function _activeIdNow() { return _pickActiveId(_list, _isRecording(), _activeBookingId, _runningStart(), Date.now()); }
  // 設定/清除「這台正在跑哪一筆」並鏡射到 localStorage（App 重載後可還原精準綁定）
  function _setActiveBk(id) {
    _activeBookingId = id || null;
    try { if (_activeBookingId) localStorage.setItem('maptrip_active_booking', _activeBookingId); else localStorage.removeItem('maptrip_active_booking'); } catch (_) {}
  }
  // 主頁以外（清單/表單開著、單趟或全日預覽、熱區面板、底部 sheet）不顯示
  function _onMapBlocked() {
    return _elShown('bk-list') || _elShown('bk-form') || _elShown('solo-bar') ||
           _elShown('day-preview-bar') || _elShown('hs-panel') || _elShown('sheet-overlay');
  }
  function _onmapWhen(b) { return '⏰ ' + _onmapCountdown(b.pickupTime, Date.now()) + ' · ' + _fmtTime(b.pickupTime); }
  // 地圖卡的地址列：出發 📍 →（中途 🔴 每一站）→ 目的 🏁。中途下車點也要顯示。
  function _stopsLines(b) {
    var out = '';
    if (b.pickup && b.pickup.text) out += '<div class="bkm-line"><span class="ic">📍</span><span class="tx">' + _esc(b.pickup.text) + '</span></div>';
    var dests = _destsOf(b);
    dests.forEach(function (d, i) {
      if (!d || !d.text) return;
      var last = i === dests.length - 1;
      out += '<div class="bkm-line"><span class="ic">' + (last ? '🏁' : '🔴') + '</span><span class="tx">' + _esc(d.text) + '</span></div>';
    });
    return out;
  }
  function _mapCardHtml(b) {
    var name = b.name || b.lineName || '預約';
    var note = b.note ? '<div class="bkm-note">📝 ' + _esc(b.note) + '</div>' : '';
    // v1.1.424 使用者：開始前改成跟開始後同一套排版＝底部一列「撥號／導航／開始」（原本右上角小圖示＋整列開始行程）
    var acts = '<div class="bkm-recacts">' +
      (b.phone ? '<button class="bkm-rbtn" onclick="event.stopPropagation();MaptripBooking.call(\'' + b.id + '\')">📞 撥號</button>' : '') +
      '<button class="bkm-rbtn" onclick="event.stopPropagation();MaptripBooking.navigate(\'' + b.id + '\')">🧭 導航</button>' +
      '<button class="bkm-end bkm-go" onclick="event.stopPropagation();MaptripBooking.startFromMap(\'' + b.id + '\')">▶ 開始</button>' +
      '</div>';
    return '<div class="bkm-card" onclick="MaptripBooking.openFromMap(\'' + b.id + '\')">' +
      '<div class="bkm-r1"><span class="bkm-when">' + _onmapWhen(b) + '</span>' +
      '<span class="bkm-name">' + _esc(name) + '</span></div>' +
      _stopsLines(b) + note + acts + '</div>';
  }
  // 跑車中（從此預約開始）：整卡改藍色，保留預約資料，加上即時時間/距離＋已抵達
  function _recCardHtml(b) {
    var name = b.name || b.lineName || '預約';
    var note = b.note ? '<div class="bkm-note">📝 ' + _esc(b.note) + '</div>' : '';
    return '<div class="bkm-card rec">' +
      '<div class="bkm-r1">' +
        '<span class="bkm-recinfo"><span class="bkm-rdot"></span>' +
        '<b class="bkm-rt">00:00</b><span class="bkm-rd">0 m</span></span>' +
        '<span class="bkm-name">' + _esc(name) + '</span></div>' +
      _stopsLines(b) + note +
      // v1.1.424 使用者：開始後拿掉撥號，只留導航＋已抵達（1:3，見 CSS .bkm-card.rec .bkm-end）
      '<div class="bkm-recacts">' +
        '<button class="bkm-rbtn" onclick="MaptripBooking.navigate(\'' + b.id + '\')">🧭 導航</button>' +
        '<button class="bkm-end" onclick="MaptripBooking.endFromMap()">已抵達 ✓</button>' +
      '</div></div>';
  }
  // 每秒由 refreshRecBanner 呼叫：把計時器的時間/距離鏡射進跑車卡
  function _syncRecInfo() {
    var wrap = document.getElementById('bk-onmap'); if (!wrap) return;
    var rt = wrap.querySelector('.bkm-rt'), rd = wrap.querySelector('.bkm-rd');
    if (!rt && !rd) return;
    var t = document.getElementById('rec-time'), d = document.getElementById('rec-dist');
    if (rt && t) rt.textContent = t.textContent;
    if (rd && d) rd.textContent = d.textContent;
  }
  // 從地圖橫幅按「開始」→ 記住這筆、啟動 App 的 startTrip（沿用 GPS 品質閘門等既有流程）
  function startFromMap(id) {
    if (_isRecording()) { _toast('行程記錄中，請先結束'); return; }
    _setActiveBk(id);
    try { if (global.startTrip) global.startTrip(); } catch (_) {}
    try { _updateOnMap(); } catch (_) {}
  }
  // 從預約清單卡「開始」：直接開始計時紀錄，並關掉清單讓司機看到跑車中的地圖
  function startFromList(id) {
    if (_isRecording()) { _toast('行程記錄中，請先結束'); return; }
    startFromMap(id);
    try { close(); } catch (_) {}
  }
  // 從預約清單卡「完成」：結束這筆的行程並標記完成，關清單→走主頁結束流程（跳車資輸入）。
  // 不倚賴 _activeBookingId（±20 分後備配對時它可能是空的），直接對 id 結案。
  // 「繼續行程」撤回用（v1.1.500）：結束行程前記下「正在跑哪一筆」和被標完成那筆的原狀態
  var _lastEnd = null;
  function _rememberEnd(doneId) {
    var b = doneId ? get(doneId) : null;
    _lastEnd = { at: Date.now(), activeId: _activeBookingId,
                 doneId: b ? b.id : null, prevStatus: b ? b.status : null, prevDoneAt: b ? b.doneAt : null };
  }
  // recorder.endTrip 每次結束都會叫；預約自己的「完成」剛記過（3 秒內）就不覆蓋
  function noteTripEnd() {
    if (_lastEnd && Date.now() - _lastEnd.at < 3000) return;
    _rememberEnd(null);
  }
  function undoTripEnd() {
    var e = _lastEnd; _lastEnd = null;
    if (!e || Date.now() - e.at > 6 * 3600 * 1000) return false;
    if (e.doneId) {
      var b = get(e.doneId);
      if (b && b.status === 'done') {
        b.status = e.prevStatus || 'pending';
        if (e.prevDoneAt) b.doneAt = e.prevDoneAt; else delete b.doneAt;
        save(b);
      }
    }
    if (e.activeId) _setActiveBk(e.activeId);
    return true;
  }
  function finishFromList(id) {
    _rememberEnd(id);
    var b = get(id);
    if (b && b.status !== 'cancelled') { b.status = 'done'; b.doneAt = Date.now(); save(b); }
    _setActiveBk(null);
    try { close(); } catch (_) {}
    try { if (global.endTrip) global.endTrip(); } catch (_) {}   // endTrip → showFareDialog（跟主頁地圖同一條路）
  }
  function endFromMap() {
    // 從預約開始的行程結束 → 該筆自動標記完成（縮到清單最下面）
    _rememberEnd(_activeBookingId);
    if (_activeBookingId) { var b = get(_activeBookingId); if (b && b.status !== 'cancelled') { b.status = 'done'; b.doneAt = Date.now(); save(b); } }
    _setActiveBk(null);
    try { if (global.endTrip) global.endTrip(); } catch (_) {}
  }
  // 跑車中：縮成一小條紅字（掛在藍色計時器上方）
  function _stripHtml(b, total) {
    var name = b.name || b.lineName || '預約';
    var where = (b.pickup && b.pickup.text) ? (' · ' + _esc(b.pickup.text)) : '';
    var more = total > 1 ? ' <span class="bkm-smore">＋' + (total - 1) + '</span>' : '';
    return '<div class="bkm-strip" onclick="MaptripBooking.openFromMap(\'' + b.id + '\')">' +
      '<span class="bkm-sdot"></span>' +
      '<span class="bkm-stext">下一筆 <b>' + _fmtTime(b.pickupTime) + '</b> ' + _esc(name) + where + '　' + _onmapCountdown(b.pickupTime, Date.now()) + more + '</span>' +
      (b.phone ? '<button class="bkm-sbtn" onclick="event.stopPropagation();MaptripBooking.call(\'' + b.id + '\')">📞</button>' : '') +
      '<button class="bkm-sbtn" onclick="event.stopPropagation();MaptripBooking.navigate(\'' + b.id + '\')">🧭</button>' +
      '</div>';
  }
  function openFromMap(id) { open(); }

  // v1.1.438 使用者：「預約即將到來時，地圖頁下方的預約方塊不見了」。開著遮蓋面板（預約清單/表單、今日行程、
  // 歷史、收支、單趟/整日預覽、找客熱區）時地圖卡會藏起來，但**關掉面板後沒人叫它回來**，要等下一次 15 秒定時檢查
  // （iOS 計時器還可能更晚）→ 這段時間地圖頁就是沒有預約卡。→ 自家面板關閉時直接重畫；別人的面板用
  // MutationObserver 只盯那幾個元素的 style（不盯整棵 DOM，避免地圖動畫狂觸發），一關就立刻重畫。
  var _blockerObs = null, _blockerSeen = {};
  var EXT_BLOCKERS = ['solo-bar', 'day-preview-bar', 'hs-panel', 'sheet-overlay'];
  function _watchBlockers() {
    if (_blockerObs || typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.body) return;
    var kick = function () { try { _updateOnMap(); } catch (_) {} };
    _blockerObs = new MutationObserver(kick);
    var attach = function () {
      EXT_BLOCKERS.forEach(function (id) {
        var e = document.getElementById(id);
        if (e && !_blockerSeen[id]) { _blockerSeen[id] = 1; _blockerObs.observe(e, { attributes: true, attributeFilter: ['style'] }); }
      });
    };
    attach();
    // hs-panel 是用到才建立的 → 盯 body 的直接子節點（不含子樹），出現就掛上
    new MutationObserver(function () { if (EXT_BLOCKERS.some(function (id) { return !_blockerSeen[id]; })) attach(); })
      .observe(document.body, { childList: true });
  }
  // 黑盒子：地圖卡狀態有變才記（show:<ids> / blocked / hide），真機不跳時可用數據判讀
  function _onmapState(st) { if (st !== _onmapShownId) { _onmapShownId = st; _blog('onmap ' + (st || 'hide')); } }
  function _updateOnMap() {
    var el = _ensureOnMapDom();
    if (_onMapBlocked()) { el.style.display = 'none'; _onmapSig = ''; if (_dueOnMap(_list, Date.now()).length) _onmapState('blocked'); return; }
    var now = Date.now();
    var rec = _isRecording();
    var rb = document.getElementById('rec-banner');
    if (!rec) _setActiveBk(null);   // 沒在跑車就清掉「開始的那筆」

    // (A) 跑車中，且行程是從某筆預約按「開始」啟動的 → 整卡改藍、併入時間/距離、藏掉原藍條
    if (rec && _activeBookingId) {
      var active = get(_activeBookingId);
      if (active && active.status !== 'done' && active.status !== 'cancelled') {
        var sigA = 'REC|' + active.id + '#' + (active.updatedAt || 0);   // 時間/距離另由 _syncRecInfo 每秒更新，不進簽章
        if (sigA !== _onmapSig) { el.innerHTML = _recCardHtml(active); _onmapSig = sigA; }
        if (rb) rb.style.display = 'none';
        el.style.bottom = 'calc(env(safe-area-inset-bottom, 0px) + 64px)';
        _syncRecInfo();
        if (el.style.display !== 'block') el.style.display = 'block';
        return;
      }
      _setActiveBk(null);   // 那筆不見了/被取消 → 退回一般行為
    }

    var due = _dueOnMap(_list, now);
    if (!due.length) { if (el.style.display !== 'none') el.style.display = 'none'; el.innerHTML = ''; _onmapSig = ''; _onmapState(''); return; }

    // (B) 跑車中但不是從預約開始 → 原藍條照顯示、預約縮成小條掛上方
    if (rec) {
      if (rb) rb.style.display = 'flex';
      var sigB = 'STRIP|' + due[0].id + '@' + Math.round((due[0].pickupTime - now) / 60000) + '/' + due.length;
      if (sigB !== _onmapSig) { el.innerHTML = _stripHtml(due[0], due.length); _onmapSig = sigB; }
      el.style.bottom = 'calc(env(safe-area-inset-bottom, 0px) + ' + (64 + (rb ? rb.offsetHeight : 48) + 8) + 'px)';
      if (el.style.display !== 'block') el.style.display = 'block';
      return;
    }

    // (C) 閒置 → 完整紅卡（最多 2 張＋「還有 N 筆」）
    // 簽章含 updatedAt：編輯預約（電話/地址）後地圖卡立刻重畫，不用等倒數跳分鐘
    var sigC = 'IDLE|' + due.map(function (b) { return b.id + '#' + (b.updatedAt || 0) + '@' + Math.round((b.pickupTime - now) / 60000); }).join(',');
    if (sigC !== _onmapSig) {
      el.innerHTML = due.slice(0, 2).map(_mapCardHtml).join('') +
        (due.length > 2 ? '<div class="bkm-more">＋ 還有 ' + (due.length - 2) + ' 筆在 30 分內</div>' : '');
      _onmapSig = sigC;
    }
    el.style.bottom = 'calc(env(safe-area-inset-bottom, 0px) + 64px)';
    if (el.style.display !== 'block') el.style.display = 'block';
    _onmapState('show:' + due.map(function (b) { return b.id; }).join(','));
  }

  // ---------- UI：滿版清單 ----------
  function _esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function _isListOpen() { var el = document.getElementById('bk-list'); return !!el && el.style.display !== 'none'; }
  function _fmtDayLabel(k, isToday) {
    var p = k.split('-'); var d = new Date(+p[0], +p[1] - 1, +p[2]);
    var wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return (isToday ? '📌 今天　' : '') + (+p[1]) + '/' + (+p[2]) + '（' + wd + '）';
  }
  function _fmtTime(ms) { var d = new Date(ms); return _pad(d.getHours()) + ':' + _pad(d.getMinutes()); }

  var _collapsed = {};   // 非今天日期組的收合狀態（true=收起）

  function _ensureListDom() {
    if (document.getElementById('bk-list')) return;
    var ov = document.createElement('div');
    ov.id = 'bk-list'; ov.className = 'bk-overlay'; ov.style.display = 'none';
    ov.innerHTML =
      '<div class="bk-head"><span class="bk-title">📋 預約</span>' +
      '<button class="bk-x" onclick="MaptripBooking.close()">✕</button></div>' +
      '<div class="bk-body" id="bk-list-body"></div>' +
      '<button class="bk-fab-add" onclick="MaptripBooking.openForm()">＋ 新增預約</button>';
    document.body.appendChild(ov);
  }
  function open() { _ensureListDom(); _renderList(); document.getElementById('bk-list').style.display = 'flex'; }
  function close() { var el = document.getElementById('bk-list'); if (el) el.style.display = 'none'; try { _updateOnMap(); } catch (_) {} }   // 關清單立刻補回地圖卡

  function toggleDay(k) { _collapsed[k] = !_collapsed[k]; _renderList(); }

  // 卡片時間帶用：日期標籤（今天/明天/日期 · 週X）
  function _dayLabelShort(ms, now) {
    var d = new Date(ms); now = now || Date.now();
    var wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    var dk = _dayKey(ms), tk = _dayKey(now), tmr = _dayKey(now + 86400000);
    var rel = dk === tk ? '今天' : (dk === tmr ? '明天' : ((d.getMonth() + 1) + '/' + d.getDate()));
    return rel + ' · 週' + wd;
  }
  // 倒數副標：24 小時內才顯示「還有 N 小時 M 分」
  function _relSub(ms, now) {
    now = now || Date.now();
    var diff = ms - now;
    if (diff < 0) return '已過時間';
    if (diff > 86400000) return '';
    var mins = Math.round(diff / 60000), h = Math.floor(mins / 60), m = mins % 60;
    return h > 0 ? ('還有 ' + h + ' 小時' + (m ? ' ' + m + ' 分' : '')) : ('還有 ' + m + ' 分');
  }

  function _cardHtml(b, activeId) {
    var sm = _statusMeta(b.status);
    var who = [b.name, b.lineName ? ('LINE:' + b.lineName) : ''].filter(Boolean).join('　');
    // 路線：出發 →（下車點 1..N），每站一列＋圓點
    var stops = [];
    if (b.pickup && b.pickup.text) stops.push({ lead: '出發', cls: 'a', text: b.pickup.text });
    _destsOf(b).forEach(function (d, i) { stops.push({ lead: (i === _destsOf(b).length - 1 ? '目的' : '中途'), cls: 'b', text: d.text }); });
    var route = stops.length ? '<div class="bk-route">' + stops.map(function (s) {
      return '<div class="bk-stop"><span class="bk-dot ' + s.cls + '"></span><span class="bk-slead">' + s.lead + '</span><span class="bk-saddr">' + _esc(s.text) + '</span></div>';
    }).join('') + '</div>' : '';
    var noteBox = b.note ? '<div class="bk-note">📝 ' + _esc(b.note) + '</div>' : '';
    var reminders = (b.reminders && b.reminders.length) ? '<div class="bk-chips">' + b.reminders.map(function (m) { return '<span class="bk-chip rem">🔔' + _fmtLead(m) + '</span>'; }).join('') + '</div>' : '';
    var confirmLine = (b.status === 'confirmed' && b.confirmedAt)
      ? '<div class="bk-confirmed">✓ 客戶已確認 ' + _fmtTime(b.confirmedAt) + '</div>' : '';
    // 導航按鈕：只顯示「導航」，放在地址（路線）的右邊
    var navBtn = '<button class="bk-nav" onclick="MaptripBooking.navigate(\'' + b.id + '\')">🧭 導航</button>';
    var routeRow = (route || navBtn)
      ? '<div class="bk-routewrap">' + route + '<div class="bk-navcol">' + navBtn + '</div></div>'
      : '';
    // 編輯移到標題右上角（見 header）。動作分兩列：
    //   主要列＝單顆全幅：未跑這筆→「開始」（藍，開始計時紀錄）；跑這筆中→「完成」（綠，
    //     結束行程並跳車資輸入，跟主頁地圖同一條路）。
    //   次要列＝撥號/傳確認/標記已確認 + 直接完成（不跑車結案的小鈕，跑這筆中時隱藏）。
    var canAct = (b.status === 'pending' || b.status === 'confirmed');
    var isRunningThis = !!activeId && activeId === b.id;
    var mainRow = '';
    if (isRunningThis) {
      mainRow = '<div class="bk-acts bk-main">' +
        '<button class="bk-finish-btn" onclick="MaptripBooking.finishFromList(\'' + b.id + '\')">🏁 完成</button></div>';
    } else if (canAct) {
      mainRow = '<div class="bk-acts bk-main">' +
        '<button class="bk-start-btn" onclick="MaptripBooking.startFromList(\'' + b.id + '\')">▶ 開始</button></div>';
    }
    var secBtns =
      (b.phone ? '<button onclick="MaptripBooking.call(\'' + b.id + '\')">📞 撥號</button>' : '') +
      (b.status === 'pending' ? '<button onclick="MaptripBooking.shareConfirm(\'' + b.id + '\')">📤 傳確認</button>' : '') +
      (canAct ? '<button class="bk-copy" onclick="MaptripBooking.copyReminder(\'' + b.id + '\')">📋 複製訊息</button>' : '') +
      (b.status === 'pending' ? '<button class="bk-ok" onclick="MaptripBooking.markConfirmed(\'' + b.id + '\')">✓ 標記已確認</button>' : '') +
      ((canAct && !isRunningThis) ? '<button onclick="MaptripBooking.markDone(\'' + b.id + '\')">✓ 直接完成</button>' : '') +
      ((canAct && !isRunningThis) ? '<button class="bk-cancel" onclick="MaptripBooking.askCancel(\'' + b.id + '\')">✕ 取消</button>' : '');
    var secRow = secBtns ? '<div class="bk-acts bk-sec">' + secBtns + '</div>' : '';
    var btns = secRow + mainRow;
    var now = Date.now();
    var soon = (b.status === 'pending' && b.pickupTime > now && b.pickupTime - now <= 12 * 3600000);
    var sub = _relSub(b.pickupTime, now);
    return '<div class="bk-card ' + sm.cls + (soon ? ' soon' : '') + '">' +
      '<div class="bk-dt">' +
        '<span class="bk-time">' + _fmtTime(b.pickupTime) + '</span>' +
        '<div class="bk-dtmid"><span class="bk-day">' + _dayLabelShort(b.pickupTime, now) + '</span>' +
        (sub ? '<span class="bk-sub">' + sub + '</span>' : '') + '</div>' +
        '<button class="bk-edit-corner" onclick="MaptripBooking.openForm(\'' + b.id + '\')">✏️ 編輯</button>' +
        '<span class="bk-pill ' + sm.cls + '">' + sm.label + '</span>' +
      '</div>' +
      '<div class="bk-body2">' +
      (who ? '<div class="bk-who">' + _esc(who) + '</div>' : '') +
      routeRow + noteBox + reminders + confirmLine + btns +
      '</div></div>';
  }

  // 已完成的小方塊（一行、淡化）：排在清單最下面
  function _doneMiniHtml(b) {
    var t = new Date(b.pickupTime);
    var md = (t.getMonth() + 1) + '/' + t.getDate();
    var name = b.name || b.lineName || '';
    var where = (b.pickup && b.pickup.text) ? b.pickup.text : '';
    var who = [name, where].filter(Boolean).join(' · ');
    return '<div class="bk-mini" onclick="MaptripBooking.openForm(\'' + b.id + '\')">' +
      '<span class="bk-mini-tick">🏁</span>' +
      '<span class="bk-mini-dt">' + md + ' ' + _fmtTime(b.pickupTime) + '</span>' +
      '<span class="bk-mini-who">' + _esc(who) + '</span>' +
      '<button class="bk-mini-x" onclick="event.stopPropagation();MaptripBooking.reopen(\'' + b.id + '\')" title="還原">↩</button>' +
      '</div>';
  }

  // 已取消的小方塊：時間＋客人＋取消原因（沒填就寫「未填原因」），↩ 還原
  function _cancelMiniHtml(b) {
    var t = new Date(b.pickupTime);
    var md = (t.getMonth() + 1) + '/' + t.getDate();
    var name = b.name || b.lineName || '';
    var where = (b.pickup && b.pickup.text) ? b.pickup.text : '';
    var who = [name, where].filter(Boolean).join(' · ');
    var why = b.cancelReason ? _esc(b.cancelReason) : '<span class="bk-mini-nowhy">未填原因</span>';
    return '<div class="bk-mini bk-mini-cancel" onclick="MaptripBooking.openForm(\'' + b.id + '\')">' +
      '<span class="bk-mini-tick">✕</span>' +
      '<span class="bk-mini-main"><span class="bk-mini-row"><span class="bk-mini-dt">' + md + ' ' + _fmtTime(b.pickupTime) + '</span>' +
      '<span class="bk-mini-who">' + _esc(who) + '</span></span>' +
      '<span class="bk-mini-why">取消原因：' + why + '</span></span>' +
      '<button class="bk-mini-x" onclick="event.stopPropagation();MaptripBooking.reopen(\'' + b.id + '\')" title="還原">↩</button>' +
      '</div>';
  }

  function _renderList() {
    _ensureListDom();
    var body = document.getElementById('bk-list-body');
    // 未完成走日期分組、由近至遠；已取消、已完成各自縮成小方塊排在下面（取消＝新到舊、完成＝舊到新）
    var active = _list.filter(function (b) { return b && b.status !== 'done' && b.status !== 'cancelled'; });
    var cancelled = _list.filter(function (b) { return b && b.status === 'cancelled'; })
                         .sort(function (a, b) { return b.pickupTime - a.pickupTime; });
    var done = _list.filter(function (b) { return b && b.status === 'done'; })
                    .sort(function (a, b) { return a.pickupTime - b.pickupTime; });
    var groups = _byDay(active, Date.now());
    if (!groups.length && !done.length && !cancelled.length) { body.innerHTML = '<div class="bk-empty">目前沒有預約<br>點右下角「＋ 新增預約」開始</div>'; return; }
    var activeId = _activeIdNow();   // 目前跑車中且綁定的預約 id（精準或 ±20 分後備）
    var html = groups.map(function (g) {
      var collapsed = !g.isToday && _collapsed[g.day];
      var arrow = g.isToday ? '' : '<span class="bk-arrow">' + (collapsed ? '▸' : '▾') + '</span>';
      var head = '<div class="bk-dhead"' + (g.isToday ? '' : ' onclick="MaptripBooking.toggleDay(\'' + g.day + '\')"') + '>' +
        '<span>' + _fmtDayLabel(g.day, g.isToday) + '　' + g.count + ' 筆</span>' + arrow + '</div>';
      var cards = collapsed ? '' : g.items.map(function (b) { return _cardHtml(b, activeId); }).join('');
      return '<div class="bk-group">' + head + cards + '</div>';
    }).join('');
    if (cancelled.length) {
      html += '<div class="bk-done-sec bk-cancel-sec"><div class="bk-done-head">✕ 已取消（' + cancelled.length + '）</div>' +
        cancelled.map(_cancelMiniHtml).join('') + '</div>';
    }
    if (done.length) {
      html += '<div class="bk-done-sec"><div class="bk-done-head">🏁 已完成（' + done.length + '）</div>' +
        done.map(_doneMiniHtml).join('') + '</div>';
    }
    body.innerHTML = html;
  }

  // ---------- UI：滿版表單 ----------
  function _ensureFormDom() {
    if (document.getElementById('bk-form')) return;
    var ov = document.createElement('div');
    ov.id = 'bk-form'; ov.className = 'bk-overlay'; ov.style.display = 'none';
    ov.innerHTML =
      '<div class="bk-head"><span class="bk-title" id="bk-form-title">新增預約</span>' +
      '<button class="bk-x" onclick="MaptripBooking.closeForm()">✕</button></div>' +
      '<div class="bk-body" id="bk-form-body"></div>';
    document.body.appendChild(ov);
  }
  // 新增預約的預設提醒：1 小時前＋1 天前（分鐘，由小到大，與 _addReminder 排序一致）
  var DEFAULT_REMINDERS = [60, 1440];
  function openForm(id) {
    _ensureFormDom();
    _editId = id || null;
    var b = id ? get(id) : null;
    _formReminders = b && b.reminders ? b.reminders.slice() : DEFAULT_REMINDERS.slice();
    var ds = b ? _destsOf(b).map(function (d) { return d.text || ''; }) : [];
    _formDests = ds.length ? ds : [''];
    document.getElementById('bk-form-title').textContent = id ? '編輯預約' : '新增預約';
    _renderForm(b);
    document.getElementById('bk-form').style.display = 'flex';
  }
  function closeForm() { var el = document.getElementById('bk-form'); if (el) el.style.display = 'none'; _editId = null; try { _updateOnMap(); } catch (_) {} }

  function _dtStr(d) {
    return d.getFullYear() + '-' + _pad(d.getMonth() + 1) + '-' + _pad(d.getDate()) + 'T' + _pad(d.getHours()) + ':' + _pad(d.getMinutes());
  }
  // 表單預設值：新的取「下一個 5 分整」；編輯取原值
  function _dtLocalValue(ms) {
    return _dtStr(ms ? new Date(ms) : new Date(Math.ceil(Date.now() / 300000) * 300000));
  }
  // datetime-local 的 min＝現在（不得早於現在）
  function _dtLocalMin() { return _dtStr(new Date(Date.now() - 60000)); }   // 留 1 分鐘寬容
  function _renderForm(b) {
    b = b || {};
    var body = document.getElementById('bk-form-body');
    body.innerHTML =
      '<label class="bk-lbl">預約時間 <span class="bk-req">＊</span></label>' +
      '<input id="bk-f-time" class="bk-in bk-in-dt" type="datetime-local" step="300"' +
      ' min="' + _dtLocalMin() + '" value="' + _dtLocalValue(b.pickupTime) + '">' +
      '<label class="bk-lbl">出發地（上車） <span class="bk-req">＊</span></label>' +
      '<input id="bk-f-pickup" class="bk-in" type="text" placeholder="上車地點" value="' + _esc(b.pickup && b.pickup.text) + '">' +
      '<label class="bk-lbl">下車點</label><div id="bk-f-dests"></div>' +
      '<label class="bk-lbl">✈ 航班查詢（桃園機場）</label>' +
      '<div class="bk-flight">' +
        '<div class="bk-flight-row">' +
          '<input id="bk-f-flight" class="bk-in" type="text" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="航班編號 例 BR225">' +
          '<select id="bk-f-flightdir" class="bk-in bk-flight-dir"><option value="departure">送機</option><option value="arrival">接機</option></select>' +
          '<button type="button" class="bk-flight-go" onclick="MaptripBooking._flightLookup()">查詢</button>' +
        '</div>' +
        '<div id="bk-flight-result" class="bk-flight-result"></div>' +
      '</div>' +
      '<label class="bk-lbl">客人稱呼</label>' +
      '<input id="bk-f-name" class="bk-in" type="text" placeholder="例：林小姐" value="' + _esc(b.name) + '">' +
      '<label class="bk-lbl">電話</label>' +
      '<input id="bk-f-phone" class="bk-in" type="tel" inputmode="tel" placeholder="可撥號" value="' + _esc(b.phone) + '">' +
      '<label class="bk-lbl">LINE 名稱</label>' +
      '<input id="bk-f-line" class="bk-in" type="text" value="' + _esc(b.lineName) + '">' +
      '<label class="bk-lbl">備註</label>' +
      '<textarea id="bk-f-note" class="bk-in" rows="2" placeholder="例：大件行李兩件、需協助搬運">' + _esc(b.note) + '</textarea>' +
      '<label class="bk-lbl">提醒（可多個）</label><div id="bk-f-reminders" class="bk-rem"></div>' +
      '<div class="bk-form-acts">' +
      '<button class="bk-save" onclick="MaptripBooking._saveForm()">儲存</button>' +
      (b.id ? '<button class="bk-del" onclick="MaptripBooking._deleteForm(\'' + b.id + '\')">刪除這筆</button>' : '') +
      '</div>';
    _renderDests();
    _renderReminderChips();
  }
  // 下車點動態列（最多 MAX_DESTS，可＋可✕）
  function _readDestInputs() {
    var arr = [];
    for (var i = 0; i < _formDests.length; i++) {
      var el = document.getElementById('bk-f-dest-' + i);
      arr.push(el ? el.value : _formDests[i]);
    }
    _formDests = arr;
  }
  function _renderDests() {
    var el = document.getElementById('bk-f-dests'); if (!el) return;
    if (!_formDests.length) _formDests = [''];
    var rows = _formDests.map(function (t, i) {
      var ph = (i === 0 ? '下車地點（可留空）' : '下車點 ' + (i + 1));
      var n = _formDests.length;
      var rm = n > 1 ? '<button class="bk-dest-x" onclick="MaptripBooking._rmDest(' + i + ')">✕</button>' : '';
      // 兩個以上才顯示拖曳把手（三條線），按住上下滑動調整順序
      var mv = n > 1 ? '<span class="bk-dest-grip" data-i="' + i + '" aria-label="拖曳調整順序"><i></i><i></i><i></i></span>' : '';
      return '<div class="bk-dest-row"><input id="bk-f-dest-' + i + '" class="bk-in" type="text" placeholder="' + ph + '" value="' + _esc(t) + '">' + mv + rm + '</div>';
    }).join('');
    var addBtn = _formDests.length < MAX_DESTS
      ? '<button class="bk-adddest" onclick="MaptripBooking._addDest()">＋ 新增下車點</button>' : '';
    el.innerHTML = rows + addBtn;
    _bindDestDrag(el);
  }
  function _addDest() { _readDestInputs(); if (_formDests.length < MAX_DESTS) _formDests.push(''); _renderDests(); }
  // 下車點換位：把 from 搬到 to（先讀回輸入框目前的字，避免打到一半的字不見）
  function _reorderDest(from, to) {
    _readDestInputs();
    var n = _formDests.length;
    if (from < 0 || from >= n || to < 0 || to >= n || from === to) { _renderDests(); return; }
    var item = _formDests.splice(from, 1)[0];
    _formDests.splice(to, 0, item);
    _renderDests();
  }
  function _moveDest(i, dir) { _reorderDest(i, i + dir); }

  // 拖曳排序：按住三條線上下滑。觸控裝置用 touch 事件且 touchmove {passive:false}＋preventDefault
  // （iOS WKWebView 被動監聽會把拖曳當捲頁、之後收不到 touchmove——見 sheet-drag v283 血淚），
  // 滑鼠用 pointer 事件。拖曳中只做 transform 視覺位移，放手才真的重排並重畫。
  var DEST_IS_TOUCH = (typeof window !== 'undefined') && (('ontouchstart' in window) || (navigator.maxTouchPoints > 0));
  function _bindDestDrag(el) {
    var grips = el.querySelectorAll('.bk-dest-grip');
    Array.prototype.forEach.call(grips, function (g) {
      g.style.touchAction = 'none';
      if (DEST_IS_TOUCH) {
        g.addEventListener('touchstart', function (e) {
          if (!e.touches || !e.touches[0]) return;
          e.preventDefault();
          _destDragStart(el, +g.getAttribute('data-i'), e.touches[0].clientY, 'touch');
        }, { passive: false });
      } else {
        g.addEventListener('pointerdown', function (e) {
          e.preventDefault();
          _destDragStart(el, +g.getAttribute('data-i'), e.clientY, 'pointer');
        });
      }
    });
  }
  function _destDragStart(el, i, y0, kind) {
    var rows = Array.prototype.slice.call(el.querySelectorAll('.bk-dest-row'));
    var n = rows.length; if (n < 2 || !rows[i]) return;
    try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (_) {}
    var pitch = rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top || 52;
    var row = rows[i], target = i;
    row.classList.add('dragging');
    rows.forEach(function (r) { if (r !== row) r.style.transition = 'transform .15s'; });
    function move(y) {
      var dy = Math.max(-i * pitch, Math.min((n - 1 - i) * pitch, y - y0));
      row.style.transform = 'translateY(' + dy + 'px)';
      target = Math.max(0, Math.min(n - 1, Math.round(i + dy / pitch)));
      rows.forEach(function (r, k) {
        if (r === row) return;
        var sh = (k > i && k <= target) ? -pitch : ((k < i && k >= target) ? pitch : 0);
        r.style.transform = sh ? 'translateY(' + sh + 'px)' : '';
      });
    }
    function done() {
      if (kind === 'touch') {
        document.removeEventListener('touchmove', onTM, { passive: false });
        document.removeEventListener('touchend', done); document.removeEventListener('touchcancel', done);
      } else {
        document.removeEventListener('pointermove', onPM);
        document.removeEventListener('pointerup', done); document.removeEventListener('pointercancel', done);
      }
      _reorderDest(i, target);
    }
    function onTM(e) { if (e.cancelable) e.preventDefault(); if (e.touches && e.touches[0]) move(e.touches[0].clientY); }
    function onPM(e) { move(e.clientY); }
    if (kind === 'touch') {
      document.addEventListener('touchmove', onTM, { passive: false });
      document.addEventListener('touchend', done); document.addEventListener('touchcancel', done);
    } else {
      document.addEventListener('pointermove', onPM);
      document.addEventListener('pointerup', done); document.addEventListener('pointercancel', done);
    }
  }
  function _rmDest(i) { _readDestInputs(); _formDests.splice(i, 1); if (!_formDests.length) _formDests = ['']; _renderDests(); }

  // ---------- 航班查詢（桃園）----------
  function _flightLookup() {
    var no = ((document.getElementById('bk-f-flight') || {}).value || '').trim();
    var dir = (document.getElementById('bk-f-flightdir') || {}).value || 'departure';
    var box = document.getElementById('bk-flight-result'); if (!box) return;
    if (!no) { _toast('請輸入航班編號'); return; }
    if (!global.MaptripFlight) { box.innerHTML = '<div class="bk-flight-msg">航班模組未載入</div>'; return; }
    box.innerHTML = '<div class="bk-flight-msg">查詢中…</div>';
    MaptripFlight.lookup(no, dir).then(function (f) {
      if (!f) { box.innerHTML = '<div class="bk-flight-msg">查無此航班。航班資訊通常只有近 1–2 天；若一直查不到，可能是共用代理尚未放行航空資料。</div>'; _flightRes = null; return; }
      _flightRes = f;
      var acts = (f.actual && f.actual !== f.sched) ? '（實際 ' + _esc(f.actual) + '）' : '';
      var extra = [f.status ? _esc(f.status) : '', f.gate ? '登機門 ' + _esc(f.gate) : ''].filter(Boolean).join('　');
      box.innerHTML = '<div class="bk-flight-card">' +
        '<div class="bk-flight-l1">' + _esc(f.airline) + ' ' + _esc(f.flight) + '　<b>' + _esc(f.terminalText) + '</b></div>' +
        '<div class="bk-flight-l2">' + (dir === 'arrival' ? '抵達' : '起飛') + ' ' + _esc(f.sched || '—') + acts + (extra ? '　' + extra : '') + '</div>' +
        '<button type="button" class="bk-flight-apply" onclick="MaptripBooking._flightApply()">帶入' + (dir === 'arrival' ? '出發地' : '目的地') + '</button>' +
        '</div>';
    }).catch(function (e) {
      _flightRes = null;
      box.innerHTML = '<div class="bk-flight-msg">查詢失敗（' + _esc(String((e && e.message) || e)) + '）</div>';
    });
  }
  function _flightApply() {
    var f = _flightRes; if (!f) return;
    var term = f.terminalText;
    if (f.dir === 'arrival') {
      var p = document.getElementById('bk-f-pickup'); if (p) p.value = term;
    } else {
      _readDestInputs();
      var i = _formDests.length - 1;
      if (_formDests[i] && _formDests[i].trim() && _formDests.length < MAX_DESTS) _formDests.push(term);
      else _formDests[i] = term;
      _renderDests();
    }
    _toast('已帶入 ' + term + (f.sched ? '（航班 ' + f.sched + '）' : ''));
  }
  function _renderReminderChips() {
    var el = document.getElementById('bk-f-reminders'); if (!el) return;
    var chips = _formReminders.map(function (m, i) {
      return '<span class="bk-chip on">🔔' + _fmtLead(m) +
        '<button onclick="MaptripBooking._rmReminder(' + i + ')">✕</button></span>';
    }).join('');
    el.innerHTML = chips +
      '<select id="bk-f-addrem" class="bk-addrem" onchange="MaptripBooking._addReminder(this.value); this.value=\'\';">' +
      '<option value="">＋ 新增提醒</option>' +
      '<option value="0">準時</option><option value="15">15 分前</option>' +
      '<option value="30">30 分前</option><option value="60">1 小時前</option>' +
      '<option value="360">6 小時前</option><option value="720">12 小時前</option>' +
      '<option value="1440">1 天前</option><option value="custom">自定義…</option></select>';
  }
  function _addReminder(v) {
    var m;
    if (v === 'custom') {
      var ans = null; try { ans = prompt('自定義提醒：提前幾分鐘？（例：90＝1.5小時、180＝3小時）'); } catch (_) {}
      if (ans == null) return;
      m = parseInt(ans, 10);
      if (isNaN(m) || m < 0) { _toast('請輸入 0 以上的分鐘數'); return; }
    } else {
      m = parseInt(v, 10);
      if (isNaN(m)) return;
    }
    if (_formReminders.indexOf(m) < 0) { _formReminders.push(m); _formReminders.sort(function (a, b) { return a - b; }); }
    _renderReminderChips();
  }
  function _rmReminder(i) { _formReminders.splice(i, 1); _renderReminderChips(); }

  function _saveForm() {
    var timeV = (document.getElementById('bk-f-time') || {}).value;
    var pickup = ((document.getElementById('bk-f-pickup') || {}).value || '').trim();
    if (!timeV) { _toast('請填預約時間'); return; }
    if (!pickup) { _toast('請填出發地'); return; }
    var ms = new Date(timeV).getTime();
    if (isNaN(ms)) { _toast('時間格式有誤'); return; }
    ms = Math.round(ms / 300000) * 300000;                 // 分鐘 5 進位
    if (ms < Date.now() - 60000) { _toast('預約時間不能早於現在'); return; }
    var b = _editId ? (get(_editId) || {}) : {};
    var oldDests = _destsOf(b);                             // 保留原有座標（依序對應）
    b.id = _editId || undefined;
    b.pickupTime = ms;
    b.pickup = { text: pickup, lat: (b.pickup && b.pickup.lat), lng: (b.pickup && b.pickup.lng) };
    _readDestInputs();
    b.dests = _formDests.map(function (t) { return (t || '').trim(); }).filter(Boolean)
      .map(function (t) { var o = oldDests.filter(function (d) { return d && d.text === t; })[0]; return { text: t, lat: (o ? o.lat : undefined), lng: (o ? o.lng : undefined) }; });   // 依文字對應座標（換位後仍保留）
    delete b.dest;                                         // 改用 dests 陣列
    b.name = ((document.getElementById('bk-f-name') || {}).value || '').trim();
    b.phone = ((document.getElementById('bk-f-phone') || {}).value || '').trim();
    b.lineName = ((document.getElementById('bk-f-line') || {}).value || '').trim();
    b.note = ((document.getElementById('bk-f-note') || {}).value || '').trim();
    b.reminders = _formReminders.slice();
    save(b);
    closeForm();
    if (_isListOpen()) _renderList(); else open();
    _toast('預約已儲存');
  }
  function _deleteForm(id) {
    var ok = true; try { ok = confirm('刪除這筆預約？'); } catch (_) {}
    if (!ok) return;
    remove(id); closeForm(); _renderList();
    _toast('已刪除');
  }

  // ---------- 傳確認（截圖分享，簡版：分享文字卡） ----------
  function shareConfirm(id) {
    var b = get(id); if (!b) return;
    var t = new Date(b.pickupTime);
    var txt = '【預約確認】\n' +
      '時間：' + (t.getMonth() + 1) + '/' + t.getDate() + ' ' + _fmtTime(b.pickupTime) + '\n' +
      '上車：' + ((b.pickup && b.pickup.text) || '') + '\n' +
      _destsOf(b).map(function (d, i) { return '下車' + (_destsOf(b).length > 1 ? (i + 1) : '') + '：' + d.text + '\n'; }).join('') +
      (b.name ? '稱呼：' + b.name + '\n' : '') +
      (b.note ? '備註：' + b.note + '\n' : '') +
      '請回覆確認，謝謝！';
    try {
      if (navigator.share) { navigator.share({ text: txt, title: '預約確認' }).catch(function () {}); }
      else if (navigator.clipboard) { navigator.clipboard.writeText(txt); _toast('已複製確認訊息，貼給客戶'); }
      else { _toast('此裝置不支援分享'); }
    } catch (_) { _toast('分享失敗'); }
  }

  // ---------- 複製訊息（預約前一天提醒客人用；與「傳確認」分開） ----------
  // 傳確認＝請客人確認預約內容是否正確（走分享選單）；
  // 複製訊息＝前一天提醒客人明天的預約（直接複製到剪貼簿，自己貼到 LINE）。
  function _reminderText(b, now) {
    now = now || Date.now();
    var t = new Date(b.pickupTime);
    var wd = ['日', '一', '二', '三', '四', '五', '六'][t.getDay()];
    var dk = _dayKey(b.pickupTime);
    var rel = dk === _dayKey(now) ? '今天' : (dk === _dayKey(now + 86400000) ? '明天' : '');
    var when = (t.getMonth() + 1) + '/' + t.getDate() + '（週' + wd + '）' + _fmtTime(b.pickupTime);
    var ds = _destsOf(b);
    // 最後一個＝下車（目的地）；中間的＝中途停靠點（多個才編號）
    var mids = ds.slice(0, -1), last = ds[ds.length - 1];
    return '🚖【預約提醒】\n' +
      (b.name ? b.name + ' 您好 😊 ' : '您好 😊 ') + '提醒您' + (rel || '') + '的預約：\n' +
      '🕐 時間：' + when + '\n' +
      '📍 上車：' + ((b.pickup && b.pickup.text) || '') + '\n' +
      mids.map(function (d, i) { return '🔸 中途停靠點' + (mids.length > 1 ? (i + 1) : '') + '：' + d.text + '\n'; }).join('') +
      (last ? '🏁 下車：' + last.text + '\n' : '') +
      (b.note ? '📝 備註：' + b.note + '\n' : '') +
      '🚗 我會提前到達，抵達時會傳訊息給您。\n' +
      '🙏 如有變動請再告訴我，謝謝！';
  }
  function _copyText(txt) {
    // WKWebView 上 navigator.clipboard 可能不存在/被拒 → 退回 textarea + execCommand
    function legacy() {
      try {
        var ta = document.createElement('textarea');
        ta.value = txt; ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
        document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, txt.length);
        var ok = document.execCommand('copy'); document.body.removeChild(ta); return ok;
      } catch (_) { return false; }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(txt).then(function () { return true; }, function () { return legacy(); });
    }
    return Promise.resolve(legacy());
  }
  function copyReminder(id) {
    var b = get(id); if (!b) return;
    _copyText(_reminderText(b)).then(function (ok) {
      _toast(ok ? '已複製提醒訊息，貼給客人' : '複製失敗');
    });
  }

  // ---------- init ----------
  function init(ctx) {
    ctx = ctx || {};
    if (ctx.testMode) KEY = 'maptrip_bookings_test';
    _loadLocal();
    _loadAlerted();
    try { _activeBookingId = localStorage.getItem('maptrip_active_booking') || null; } catch (_) {}   // 還原精準綁定（App 重載後）
    _updateBadge();
    if (_tickTimer) clearInterval(_tickTimer);
    _tickReminders();   // 內含 _updateOnMap()
    _tickTimer = setInterval(_tickReminders, 15000);   // v1.1.435：30s→15s（成本極低，簽章沒變不動 DOM）
    // v1.1.435 使用者：「App 開著、不重新整理預約卡不會自己跳出來」。iOS 在 App 進背景（螢幕鎖定、切去 LINE/導航）
    // 會暫停 JS 計時器，回到前景後要等那個被暫停的計時器才重算 → 卡片遲遲不出現。→ 回前景／取得焦點就立刻重算一次。
    _watchBlockers();
    if (!_resumeWired && typeof document !== 'undefined') {
      _resumeWired = true;
      var onResume = function () { if (document.visibilityState !== 'hidden') { _blog('resume'); try { _tickReminders(); } catch (_) {} } };
      document.addEventListener('visibilitychange', onResume);
      global.addEventListener('focus', onResume);
      global.addEventListener('pageshow', onResume);
    }
    // 原生本地通知：加點通知監聽、要權限、依現況排程（未裝外掛/瀏覽器時安全 no-op）
    try {
      if (global.MaptripBookingNotify) {
        MaptripBookingNotify.init();
        MaptripBookingNotify.ensurePermission().then(function () { _notifySync(); });
      }
    } catch (_) {}
  }

  global.MaptripBooking = {
    init: init, open: open, close: close, openForm: openForm, closeForm: closeForm,
    save: save, remove: remove, markConfirmed: markConfirmed, markDone: markDone, reopen: reopen, clear: clear, set: set,
    cancel: cancel, askCancel: function (id) { if (global.MaptripBookingCancel) MaptripBookingCancel.open(id); else cancel(id, ''); },
    all: all, get: get, byDay: byDay, upcomingCount: upcomingCount,
    navigate: navigate, call: call, shareConfirm: shareConfirm, copyReminder: copyReminder, toggleDay: toggleDay,
    openFromMap: openFromMap, startFromMap: startFromMap, startFromList: startFromList,
    finishFromList: finishFromList, endFromMap: endFromMap, noteTripEnd: noteTripEnd, undoTripEnd: undoTripEnd,
    _saveForm: _saveForm, _deleteForm: _deleteForm, _addReminder: _addReminder, _rmReminder: _rmReminder,
    _addDest: _addDest, _rmDest: _rmDest, _moveDest: _moveDest, _reorderDest: _reorderDest, _flightLookup: _flightLookup, _flightApply: _flightApply,
    _tickReminders: _tickReminders, _updateBadge: _updateBadge, _updateOnMap: _updateOnMap, _syncRecInfo: _syncRecInfo,
    // 純函式（測試）
    _byDay: _byDay, _upcomingCount: _upcomingCount, _dueReminders: _dueReminders, _alertText: _alertText,
    _dueOnMap: _dueOnMap, _onmapCountdown: _onmapCountdown,
    _navUrl: _navUrl, _statusMeta: _statusMeta, _dayKey: _dayKey, _fmtLead: _fmtLead, _destsOf: _destsOf,
    _cardHtml: _cardHtml, _cancelMiniHtml: _cancelMiniHtml, _renderList: _renderList, _pickActiveId: _pickActiveId, _reminderText: _reminderText, DEFAULT_REMINDERS: DEFAULT_REMINDERS, _stopsLines: _stopsLines
  };

})(typeof window !== 'undefined' ? window : globalThis);
