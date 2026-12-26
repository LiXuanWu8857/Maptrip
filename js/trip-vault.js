/* =============================================================
 * trip-vault.js — 行程保險箱：每趟另存一份在 App 的「文件」資料夾（MaptripVault，v1.1.501）
 * -------------------------------------------------------------
 * 為什麼（12/13、12/20、12/26 三次血淚）：
 *   行程本來只存在 WebView 的儲存（IndexedDB＋localStorage），雲端是唯一的另一份。
 *   12/26 手機重開機後，WebView 儲存整個是空的（行程、登入狀態、設定全沒了），
 *   當天的趟又沒上雲 → 一次全丟。App 外檔案備份（file-backup.js）又在 16:29 被空資料蓋掉。
 *   而「文件」資料夾（Documents）裡 12/24、12/25 的備份檔都還在 → 證明 Documents 撐過了重開機，
 *   WebView 儲存撐不過。
 * 做法：
 *   1. 每次本機存檔（TripStore.setDays/setAll，包含存車資、編輯、雲端合併）都把那天寫進
 *      Documents/Maptrip備份/vault/<帳號>/days/<日期>.json。**只增不減**：同一天以趟 id 聯集，
 *      沒出現在新資料裡的舊趟一律保留；刪除只記在 deleted.json（墓碑），絕不從檔案移除。
 *   2. 開機（在畫面載入行程之前）比對保險箱索引與本機：本機缺的趟（不是刪掉的）自動補回。
 *      所以 WebView 儲存被清空／換位置，下次開 App 行程就自己回來，不必等雲端。
 *   3. 記錄中的行程每 20 秒也存一份 active.json，重開機後本機沒有「記錄中」時接回來。
 *   4. 開機黑盒子同時寫進 vault/log.txt（WebView 儲存被清掉時黑盒子也不會跟著不見）。
 *   5. 依帳號分資料夾（u_<uid>）；owner.json 記「最後擁有本機資料的帳號」——
 *      WebView 被清空後仍知道這些行程是誰的，登入同帳號才會回推雲端，換帳號不會互相污染。
 *   6. 讀不到 Documents（例如重開機後還沒解鎖）＝ state 'locked'：每 15 秒重試；
 *      還沒確認過保險箱之前，file-backup.js 不會寫任何備份（避免用空資料蓋掉好備份）。
 * 需要 @capacitor/filesystem（App 外殼已裝，12/19 起）。網頁版／沒外掛＝整個模組安靜停用。
 * ============================================================= */
(function (global) {
  'use strict';

  var ROOT = 'Maptrip備份/vault', DIRK = 'DOCUMENTS';
  var DATAUID_KEY = 'maptrip_data_uid', DELETED_KEY = 'maptrip_deleted', ACTIVE_KEY = 'maptrip_active';
  var FLUSH_MS = 300, ACTIVE_EVERY = 20000, RETRY_LOCKED_MS = 15000, ACTIVE_MAX_AGE = 12 * 3600000;
  var LOG_MAX = 400 * 1024;

  var _state = 'init';           // init | off | locked | ready
  var _owner = '';               // owner.json 的 uid（WebView 被清空也還在）
  var _pend = {};                // ownerKey -> { day: trips[] } 待寫
  var _flushT = null, _chain = Promise.resolve(), _restoring = false;
  var _lastActiveAt = 0, _activeT = null, _activePend = null;
  var _lockedT = null, _lastRestore = null, _lastErr = '', _writes = 0, _logBuf = [], _logT = null;
  var _idxCache = {};            // ownerKey -> index 物件（記憶體副本）
  var _readyWaiters = [];

  // ---------- 純函式（測試用） ----------
  function _ownerKey(uid) { var s = String(uid || '').replace(/[^A-Za-z0-9_-]/g, ''); return s ? 'u_' + s : 'local'; }
  // 同一天兩份行程聯集（以 id）：新版欄位蓋舊版，新版沒有的欄位（例如被瘦身拿掉的 roadCoords）保留舊的；
  // 只在舊的有、新的沒有的趟，原封不動留下 ＝ 只增不減。
  function _mergeDay(oldTrips, newTrips) {
    var map = new Map();
    (oldTrips || []).forEach(function (t) { if (t && t.id != null) map.set(String(t.id), t); });
    (newTrips || []).forEach(function (t) {
      if (!t || t.id == null) return;
      var k = String(t.id), ex = map.get(k);
      map.set(k, ex ? Object.assign({}, ex, t) : t);
    });
    return Array.from(map.values()).sort(function (a, b) { return (a.startTime || 0) - (b.startTime || 0); });
  }
  function _ids(trips) { return (trips || []).filter(function (t) { return t && t.id != null; }).map(function (t) { return String(t.id); }); }
  // 索引聯集
  function _mergeIndex(idx, day, ids) {
    var have = {}; ((idx.days || {})[day] || []).forEach(function (i) { have[i] = 1; });
    ids.forEach(function (i) { have[i] = 1; });
    idx.days = idx.days || {}; idx.days[day] = Object.keys(have);
    return idx;
  }
  // 本機缺、保險箱有、又不是刪掉的趟：回 { day: [ids] }
  //   「本機有」看全部日子（換日整理/分桶會把同一趟從前一天搬到隔天，保險箱兩天都留著，不能補成兩份）；
  //   同一趟在保險箱好幾天都有時，只補最後一天那份。
  function _missing(idxDays, local, dead) {
    var have = {};
    Object.keys(local || {}).forEach(function (d) { (local[d] || []).forEach(function (t) { if (t && t.id != null) have[String(t.id)] = 1; }); });
    var where = {};
    Object.keys(idxDays || {}).sort().forEach(function (day) {
      (idxDays[day] || []).forEach(function (id) { if (!have[id] && !dead[id]) where[id] = day; });
    });
    var out = {};
    Object.keys(where).forEach(function (id) { (out[where[id]] = out[where[id]] || []).push(id); });
    return out;
  }
  // 本機有、保險箱索引沒有的日子（要補寫進保險箱）
  function _unvaulted(idxDays, local) {
    var out = [];
    Object.keys(local || {}).forEach(function (day) {
      var have = {}; ((idxDays || {})[day] || []).forEach(function (i) { have[i] = 1; });
      if ((local[day] || []).some(function (t) { return t && t.id != null && !have[String(t.id)]; })) out.push(day);
    });
    return out;
  }
  function _liveCount(idxDays, dead) {
    var n = 0; Object.keys(idxDays || {}).forEach(function (d) { (idxDays[d] || []).forEach(function (id) { if (!dead[id]) n++; }); }); return n;
  }

  // ---------- 環境 ----------
  function _fs() {
    try {
      var C = global.Capacitor;
      if (!C || !C.isNativePlatform || !C.isNativePlatform()) return null;
      if (C.isPluginAvailable && !C.isPluginAvailable('Filesystem')) return null;
      return (C.Plugins && C.Plugins.Filesystem) || null;
    } catch (_) { return null; }
  }
  function _ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, String(v)); } catch (_) {} return null; }
  function _isMissingErr(e) { var m = String((e && (e.message || e.code || e)) || ''); return /exist|not ?found|no such|ENOENT|0008/i.test(m); }
  function _store() { return global.TripStore || null; }
  function _localAll() { var S = _store(); try { return (S && S.peekAll) ? S.peekAll() : (global.loadTrips ? loadTrips() : {}); } catch (_) { return {}; } }
  function _localDead() {
    var dead = {};
    try { (JSON.parse(_ls(DELETED_KEY) || '[]') || []).forEach(function (d) { if (d && d.id != null) dead[String(d.id)] = 1; }); } catch (_) {}
    return dead;
  }
  function _curUid() { return _ls(DATAUID_KEY) || _owner || ''; }
  function _curKey() { return _ownerKey(_curUid()); }
  function _p(key, rel) { return ROOT + '/' + key + '/' + rel; }

  async function _readJson(fs, path) {
    try {
      var r = await fs.readFile({ path: path, directory: DIRK, encoding: 'utf8' });
      return JSON.parse(r.data);
    } catch (e) {
      if (_isMissingErr(e)) return null;
      if (e instanceof SyntaxError) return undefined;     // 檔案壞掉（寫到一半）
      throw e;                                          // 讀不到（多半是還沒解鎖）→ 交給呼叫端
    }
  }
  // 寫到 .tmp 再改名（避免寫到一半當掉留下半個檔）；讀的時候主檔壞掉會退回 .tmp
  async function _writeJson(fs, path, obj) {
    var data = JSON.stringify(obj);
    await fs.writeFile({ path: path + '.tmp', directory: DIRK, encoding: 'utf8', recursive: true, data: data });
    try { await fs.rename({ from: path + '.tmp', to: path, directory: DIRK, toDirectory: DIRK }); }
    catch (_) {
      try { await fs.deleteFile({ path: path, directory: DIRK }); } catch (__) {}
      await fs.rename({ from: path + '.tmp', to: path, directory: DIRK, toDirectory: DIRK });
    }
    _writes++;
  }
  async function _readJsonSafe(fs, path) {
    var o = await _readJson(fs, path);
    if (o === null || o === undefined) { var t = await _readJson(fs, path + '.tmp'); if (t) return t; }
    return o === undefined ? null : o;
  }

  async function _loadIndex(fs, key) {
    if (_idxCache[key]) return _idxCache[key];
    var idx = await _readJsonSafe(fs, _p(key, 'index.json'));
    idx = (idx && typeof idx === 'object') ? idx : { v: 1, days: {}, updatedAt: 0, _new: true };
    idx.days = idx.days || {};
    _idxCache[key] = idx;
    return idx;
  }
  async function _loadDeadVault(fs, key) {
    var o = await _readJsonSafe(fs, _p(key, 'deleted.json'));
    return (o && o.ids) || {};
  }

  // ---------- 寫入 ----------
  // TripStore 每次落盤都呼叫（只帶有變動的那幾天）。只排隊，不阻塞存檔。
  function noteDays(days) {
    if (_restoring || _state === 'off' || !days) return;
    if (_state === 'init' && !_fs()) { _state = 'off'; return; }
    var key = _curKey();
    var q = _pend[key] = _pend[key] || {};
    Object.keys(days).forEach(function (d) { if (Array.isArray(days[d]) && days[d].length) q[d] = _mergeDay(q[d], days[d]); });
    if (_flushT) clearTimeout(_flushT);
    _flushT = setTimeout(function () { _flushT = null; flush(); }, FLUSH_MS);
  }

  function flush() {
    _chain = _chain.then(_flushNow, _flushNow);
    return _chain;
  }
  async function _flushNow() {
    var fs = _fs();
    if (!fs) return;
    var keys = Object.keys(_pend);
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k], q = _pend[key];
      if (!q) continue;
      delete _pend[key];
      try {
        var idx = await _loadIndex(fs, key);
        var days = Object.keys(q);
        for (var i = 0; i < days.length; i++) {
          var day = days[i], path = _p(key, 'days/' + day + '.json');
          var old = await _readJsonSafe(fs, path);
          var merged = _mergeDay(old && old.trips, q[day]);
          await _writeJson(fs, path, { v: 1, day: day, owner: key, trips: merged, updatedAt: Date.now() });
          _mergeIndex(idx, day, _ids(merged));
        }
        idx.updatedAt = Date.now(); delete idx._new;
        await _writeJson(fs, _p(key, 'index.json'), idx);
        _lastErr = '';
      } catch (e) {
        // 寫不進去（多半是還沒解鎖）：放回佇列，稍後再試，絕不丟
        var back = _pend[key] = _pend[key] || {};
        Object.keys(q).forEach(function (d) { back[d] = _mergeDay(q[d], back[d]); });
        _lastErr = String((e && (e.message || e.code)) || e);
        if (!_flushT) _flushT = setTimeout(function () { _flushT = null; flush(); }, RETRY_LOCKED_MS);
      }
    }
  }

  // 刪除：只記墓碑（保險箱檔案裡的那趟仍保留，誤刪也找得回來）
  function markDeleted(id) { _editDead(function (ids) { ids[String(id)] = Date.now(); }); }
  function undelete(id) { _editDead(function (ids) { delete ids[String(id)]; }); }
  function _editDead(fn) {
    var fs = _fs(); if (!fs) return Promise.resolve();
    var key = _curKey();
    _chain = _chain.then(async function () {
      try {
        var path = _p(key, 'deleted.json');
        var o = (await _readJsonSafe(fs, path)) || { ids: {} };
        o.ids = o.ids || {}; fn(o.ids); o.updatedAt = Date.now();
        await _writeJson(fs, path, o);
      } catch (e) { _lastErr = String((e && e.message) || e); }
    });
    return _chain;
  }

  // 記錄中的行程（每 20 秒一次；結束時標記 cleared，不刪檔）
  function saveActive(obj) {
    if (!obj || !_fs()) return;
    _activePend = { id: obj.id, startTime: obj.startTime, coords: obj.coords, savedAt: Date.now() };
    var wait = Math.max(0, ACTIVE_EVERY - (Date.now() - _lastActiveAt));
    if (_activeT) return;
    _activeT = setTimeout(function () {
      _activeT = null; _lastActiveAt = Date.now();
      var a = _activePend; _activePend = null; if (!a) return;
      _writeActive(a);
    }, wait);
  }
  function clearActive() {
    if (!_fs()) return;
    if (_activeT) { clearTimeout(_activeT); _activeT = null; }
    _activePend = null;
    _writeActive({ cleared: true, savedAt: Date.now() });
  }
  function _writeActive(o) {
    var fs = _fs(), key = _curKey();
    _chain = _chain.then(function () { return _writeJson(fs, _p(key, 'active.json'), o); }).catch(function () {});
  }

  // ---------- 支出（v1.1.503，12/26 22:47 支出全部不見）----------
  // 支出以雲端為主、localStorage 只是快取；WebView 被清空＋雲端連線壞掉時就整個看不到。
  // 保險箱另存一份 expenses.json：只增不減（刪除只記 deleted）；開機時本機快取是空的就補回，
  // 並放進「待上傳」讓雲端沒有的自動補送（雲端已有的會被 finance 的合併邏輯直接略過）。
  var _expPend = null, _expDel = {}, _expT = null;
  function _mergeExp(oldItems, list, deleted) {
    var out = Object.assign({}, oldItems || {});
    (list || []).forEach(function (e) { if (e && e.id != null && !(deleted || {})[String(e.id)]) out[String(e.id)] = Object.assign({}, out[String(e.id)] || {}, e); });
    Object.keys(deleted || {}).forEach(function (id) { delete out[id]; });
    return out;
  }
  function noteExpenses(list) {
    if (_state === 'off' || !_fs() || !Array.isArray(list) || !list.length) return;
    _expPend = (_expPend || []).concat(list);
    _scheduleExp();
  }
  function markExpenseDeleted(id) { if (!_fs() || id == null) return; _expDel[String(id)] = Date.now(); _scheduleExp(); }
  function _scheduleExp() {
    if (_expT) clearTimeout(_expT);
    _expT = setTimeout(function () { _expT = null; _flushExp(); }, 500);
  }
  function _flushExp() {
    var fs = _fs(), key = _curKey(), add = _expPend || [], del = _expDel;
    _expPend = null; _expDel = {};
    _chain = _chain.then(async function () {
      try {
        var path = _p(key, 'expenses.json');
        var o = (await _readJsonSafe(fs, path)) || { items: {}, deleted: {} };
        o.deleted = Object.assign({}, o.deleted || {}, del);
        o.items = _mergeExp(o.items, add, o.deleted);
        o.updatedAt = Date.now();
        await _writeJson(fs, path, o);
      } catch (e) {
        _expPend = add.concat(_expPend || []); Object.assign(_expDel, del);
        if (!_expT) _expT = setTimeout(function () { _expT = null; _flushExp(); }, RETRY_LOCKED_MS);
      }
    });
    return _chain;
  }
  async function _restoreExpenses(fs, key) {
    try {
      var cacheKey = 'maptrip_expenses', cur = [];
      try { cur = JSON.parse(_ls(cacheKey) || '[]') || []; } catch (_) {}
      var o = await _readJsonSafe(fs, _p(key, 'expenses.json'));
      if (!o || !o.items) return 0;
      var have = {}; cur.forEach(function (e) { if (e && e.id != null) have[String(e.id)] = 1; });
      var add = Object.keys(o.items).filter(function (id) { return !have[id] && !(o.deleted || {})[id]; }).map(function (id) { return o.items[id]; });
      if (!add.length) return 0;
      _ls(cacheKey, JSON.stringify(cur.concat(add)));
      // 放進待上傳：雲端沒有的會補送、雲端已有的會被略過（finance _mergePending）
      var uid = _curUid(), pk = 'maptrip_exp_pending_' + (uid || 'local');
      var pend = []; try { pend = JSON.parse(_ls(pk) || '[]') || []; } catch (_) {}
      var pids = {}; pend.forEach(function (e) { if (e && e.id != null) pids[String(e.id)] = 1; });
      _ls(pk, JSON.stringify(pend.concat(add.filter(function (e) { return !pids[String(e.id)]; }))));
      log('vault expenses restored n=' + add.length);
      return add.length;
    } catch (_) { return 0; }
  }

  // 帳號：登入/換帳號後呼叫（sync.js onAuth）。adoptLocal＝之前沒有任何擁有者（全新/被清空）→ 把 local 資料夾併進來
  function onOwner(uid, opts) {
    var fs = _fs(); if (!fs || !uid) return Promise.resolve();
    var prev = _owner;
    _owner = uid;
    _chain = _chain.then(function () { return _writeJson(fs, ROOT + '/owner.json', { uid: uid, at: Date.now() }); }).catch(function () {});
    return _chain.then(function () {
      if (opts && opts.adoptLocal) return _adopt(fs, 'local', _ownerKey(uid));
    }).then(function () {
      if (prev !== uid || (opts && opts.restore)) return restore('owner');
    });
  }
  async function _adopt(fs, fromKey, toKey) {
    try {
      var idx = await _readJsonSafe(fs, _p(fromKey, 'index.json'));
      if (!idx || !idx.days) return;
      var q = _pend[toKey] = _pend[toKey] || {};
      for (var day in idx.days) {
        var o = await _readJsonSafe(fs, _p(fromKey, 'days/' + day + '.json'));
        if (o && o.trips && o.trips.length) q[day] = _mergeDay(q[day], o.trips);
      }
      await _flushNow();
    } catch (_) {}
  }

  // ---------- 開機/換帳號：把本機缺的補回來 ----------
  // 回 { restored, days, state }。讀不到檔案（未解鎖）→ state 'locked'，背景每 15 秒重試。
  async function restore(reason) {
    var fs = _fs();
    if (!fs) { _state = 'off'; _resolveReady(); return { restored: 0, state: 'off' }; }
    try {
      var ow = await _readJsonSafe(fs, ROOT + '/owner.json');
      _owner = (ow && ow.uid) || _owner || '';
      // WebView 被清空（data_uid 也沒了）但保險箱記得擁有者 → 補回，帳號隔離/回推雲端才判斷得對
      if (!_ls(DATAUID_KEY) && _owner) _ls(DATAUID_KEY, _owner);
      var key = _curKey();
      delete _idxCache[key];
      var idx = await _loadIndex(fs, key);
      var vdead = await _loadDeadVault(fs, key);
      // 保險箱的墓碑併回本機墓碑（WebView 被清空時本機墓碑也沒了，否則刪掉的會被補回）
      var ldead = _localDead(), dead = Object.assign({}, ldead);
      var addDead = [];
      Object.keys(vdead).forEach(function (id) { dead[id] = 1; if (!ldead[id]) addDead.push({ id: _numId(id), at: vdead[id] || Date.now() }); });
      if (addDead.length) { try { var arr = JSON.parse(_ls(DELETED_KEY) || '[]') || []; _ls(DELETED_KEY, JSON.stringify(arr.concat(addDead))); } catch (_) {} }

      // 索引之後才寫的日子（寫完日檔、還沒寫索引就當掉）也要看
      try {
        var ls = await fs.readdir({ path: _p(key, 'days'), directory: DIRK });
        var files = (ls && ls.files) || [];
        for (var f = 0; f < files.length; f++) {
          var fe = files[f], name = typeof fe === 'string' ? fe : fe.name, mt = (fe && +fe.mtime) || 0;
          var m = /^(\d{4}-\d{2}-\d{2})\.json(\.tmp)?$/.exec(name || ''); if (!m) continue;
          if (!idx.days[m[1]] || mt > (idx.updatedAt || 0) - 5000) {
            var od = await _readJsonSafe(fs, _p(key, 'days/' + m[1] + '.json'));
            if (od && od.trips) _mergeIndex(idx, m[1], _ids(od.trips));
          }
        }
      } catch (_) {}

      var local = _localAll();
      var miss = _missing(idx.days, local, dead);
      var restored = 0, changed = {};
      for (var day in miss) {
        var o = await _readJsonSafe(fs, _p(key, 'days/' + day + '.json'));
        if (!o || !o.trips) continue;
        var want = {}; miss[day].forEach(function (id) { want[id] = 1; });
        var add = o.trips.filter(function (t) { return t && t.id != null && want[String(t.id)]; });
        if (!add.length) continue;
        var S = _store();
        var cur = (S && S.getDay) ? S.getDay(day) : ((local[day] || []).slice());
        changed[day] = _mergeDay(add, cur);      // 本機現有的版本優先
        restored += add.length;
      }
      if (restored) {
        _restoring = true;
        try { var S2 = _store(); if (S2 && S2.setDays) S2.setDays(changed, []); } finally { _restoring = false; }
      }
      _restoreActive(fs, key, local, dead);
      await _restoreActiveNow;
      var expRestored = await _restoreExpenses(fs, key);
      // 本機有、保險箱還沒有的 → 補寫（第一次啟用保險箱＝整個歷史寫一次）
      var unv = _unvaulted(idx.days, _localAll());
      if (unv.length) { var all = _localAll(), sub = {}; unv.forEach(function (d) { sub[d] = all[d]; }); noteDays(sub); }

      _state = 'ready'; _lastErr = '';
      if (_lockedT) { clearTimeout(_lockedT); _lockedT = null; }
      var localTrips = 0; Object.keys(local).forEach(function (d) { localTrips += (local[d] || []).length; });
      _lastRestore = { at: Date.now(), reason: reason || '', restored: restored, expenses: expRestored, days: Object.keys(changed).length,
        vaultTrips: _liveCount(idx.days, dead), localTripsBefore: localTrips };
      log('vault ' + (reason || '') + ' ok restored=' + restored + ' days=' + Object.keys(changed).length +
        ' vault=' + _lastRestore.vaultTrips + ' localBefore=' + localTrips);
      _resolveReady();
      if (restored) _afterRestore(restored);
      else if (expRestored) { try { if (global.__mtBooted && global.toast) toast('已從 App 內的保險箱補回 ' + expRestored + ' 筆支出'); } catch (_) {} }
      return { restored: restored, days: Object.keys(changed), state: 'ready' };
    } catch (e) {
      _state = 'locked';
      _lastErr = String((e && (e.message || e.code)) || e);
      try { if (global.__mtLog) global.__mtLog('vault locked ' + _lastErr.slice(0, 80)); } catch (_) {}
      if (!_lockedT) _lockedT = setTimeout(function () { _lockedT = null; restore('retry'); }, RETRY_LOCKED_MS);
      return { restored: 0, state: 'locked', error: _lastErr };
    }
  }
  function _numId(id) { var n = Number(id); return (String(n) === id) ? n : id; }

  var _restoreActiveNow = Promise.resolve();
  function _restoreActive(fs, key, local, dead) {
    _restoreActiveNow = (async function () {
      try {
        if (_ls(ACTIVE_KEY)) return;                       // 本機已有記錄中的行程 → 不動
        var a = await _readJsonSafe(fs, _p(key, 'active.json'));
        if (!a || a.cleared || !Array.isArray(a.coords) || !a.coords.length) return;
        if (Date.now() - (a.savedAt || 0) > ACTIVE_MAX_AGE) return;
        var id = String(a.id), saved = false;
        Object.keys(local || {}).forEach(function (d) { (local[d] || []).forEach(function (t) { if (t && String(t.id) === id) saved = true; }); });
        if (saved || dead[id]) return;
        _ls(ACTIVE_KEY, JSON.stringify({ id: a.id, startTime: a.startTime, coords: a.coords, savedAt: a.savedAt }));
        log('vault active restored id=' + id);
        if (global.__mtBooted && global.MaptripRecorder && MaptripRecorder.restoreActiveTripIfAny) {
          try { MaptripRecorder.restoreActiveTripIfAny(); } catch (_) {}
        }
      } catch (_) {}
    })();
  }

  function _afterRestore(n) {
    try {
      if (global.__mtBooted) {
        if (global.refreshAfterSync) refreshAfterSync();
        if (global.toast) toast('已從 App 內的行程保險箱補回 ' + n + ' 趟');
      } else { global._vaultRestored = n; }
      if (global.MaptripOutbox && MaptripOutbox.reconcileSoon) MaptripOutbox.reconcileSoon();
    } catch (_) {}
  }

  // 開機用：最多等 ms 毫秒（等不到就先開機，補回後再重畫）
  function restoreAtBoot(ms) {
    if (!_fs()) { _state = 'off'; _resolveReady(); return Promise.resolve({ state: 'off' }); }
    var p = restore('boot');
    return Promise.race([p, new Promise(function (r) { setTimeout(function () { r({ state: 'timeout' }); }, ms || 4000); })]);
  }

  function ready() { return _state === 'ready' || _state === 'off'; }
  function whenReady() { return ready() ? Promise.resolve() : new Promise(function (r) { _readyWaiters.push(r); }); }
  function _resolveReady() { var w = _readyWaiters; _readyWaiters = []; w.forEach(function (f) { try { f(); } catch (_) {} }); }

  // 保險箱裡（扣掉墓碑）共幾趟：file-backup 用來判斷「本機是不是被清空」
  function liveTrips() {
    var idx = _idxCache[_curKey()]; if (!idx) return 0;
    var dead = _localDead(); return _liveCount(idx.days, dead);
  }

  // ---------- 黑盒子（寫進文件資料夾，WebView 被清空也還在） ----------
  function log(line) {
    try { if (global.__mtLog && line.indexOf('vault') === 0) global.__mtLog(line); } catch (_) {}
    _queueLog(line);
  }
  function _queueLog(line) {
    if (!_fs()) return;
    _logBuf.push(new Date().toISOString() + ' ' + line);
    if (_logT) return;
    _logT = setTimeout(_flushLog, 3000);
  }
  async function _flushLog() {
    _logT = null;
    var fs = _fs(); if (!fs || !_logBuf.length) return;
    var text = _logBuf.join('\n') + '\n'; _logBuf = [];
    var path = ROOT + '/log.txt';
    try {
      try {
        var st = await fs.stat({ path: path, directory: DIRK });
        if (st && st.size > LOG_MAX) {
          var r = await fs.readFile({ path: path, directory: DIRK, encoding: 'utf8' });
          await fs.writeFile({ path: path, directory: DIRK, encoding: 'utf8', data: String(r.data).slice(-Math.floor(LOG_MAX / 2)) });
        }
      } catch (_) {}
      if (fs.appendFile) await fs.appendFile({ path: path, directory: DIRK, encoding: 'utf8', data: text, recursive: true });
      else await fs.writeFile({ path: path, directory: DIRK, encoding: 'utf8', data: text, recursive: true });
    } catch (_) { _logBuf.unshift(text.trim()); if (_logBuf.length > 500) _logBuf = _logBuf.slice(-500); }
  }
  // 黑盒子 __mtLog 也抄一份進文件資料夾
  try {
    var _orig = global.__mtLog;
    if (typeof _orig === 'function' && !_orig.__vault) {
      var wrapped = function (ev) { try { _orig(ev); } catch (_) {} try { if (String(ev).indexOf('vault') !== 0) _queueLog(String(ev)); } catch (_) {} };
      wrapped.__vault = true;
      global.__mtLog = wrapped;
    }
  } catch (_) {}

  function info() {
    return { state: _state, owner: _owner, key: _curKey(), lastRestore: _lastRestore, lastErr: _lastErr, writes: _writes,
      liveTrips: liveTrips(), available: !!_fs(), folder: ROOT };
  }

  // 同步面板一行字
  function panelHtml() {
    var i = info();
    if (!i.available) return '';
    var esc = function (t) { return String(t).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
    var s;
    if (i.state === 'ready') s = '🔒 行程保險箱：' + i.liveTrips + ' 趟（每趟另存在 App 的「文件」資料夾）';
    else if (i.state === 'locked') s = '<span style="color:#d93025">🔒 行程保險箱暫時讀不到檔案，自動重試中</span>';
    else s = '🔒 行程保險箱：準備中…';
    if (i.lastRestore && i.lastRestore.restored) s += '<br>上次自動補回 ' + i.lastRestore.restored + ' 趟';
    if (i.lastRestore && i.lastRestore.expenses) s += '<br>上次自動補回 ' + i.lastRestore.expenses + ' 筆支出';
    return '<br><span class="sync-hint">' + s + (i.lastErr && i.state === 'ready' ? ' <span style="color:#e8710a">（' + esc(i.lastErr.slice(0, 40)) + '）</span>' : '') + '</span>';
  }

  global.MaptripVault = {
    noteDays: noteDays, flush: flush, markDeleted: markDeleted, undelete: undelete,
    saveActive: saveActive, clearActive: clearActive, onOwner: onOwner,
    noteExpenses: noteExpenses, markExpenseDeleted: markExpenseDeleted, _mergeExp: _mergeExp,
    restore: restore, restoreAtBoot: restoreAtBoot, ready: ready, whenReady: whenReady,
    liveTrips: liveTrips, info: info, panelHtml: panelHtml, log: log,
    _mergeDay: _mergeDay, _missing: _missing, _unvaulted: _unvaulted, _ownerKey: _ownerKey, _liveCount: _liveCount,
    _flushLog: _flushLog, _chain: function () { return _chain; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
