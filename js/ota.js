/* =============================================================
 * ota.js — App 機身副本的背景自我更新（MaptripOTA，v1.1.495，離線冷開 Phase 2）
 * -------------------------------------------------------------
 * 架構：iOS App 改成一律從機身本地載入網頁（capacitor://localhost，見 native/MapTripOTA.swift），
 *   沒網路也開得起來；行程資料永遠在同一個 origin。
 * 這支負責「網頁改版不用重簽 App」：
 *   1. 有網路時（開機 25 秒後、連上網、回到前景；最多每 30 分鐘一次）看 gh-pages 的 version.json。
 *   2. 比目前執行的版本新 → 用 GitHub API 取 gh-pages 那個 commit 的檔案清單（git tree），
 *      沒變的檔從目前副本複製、有變的從 raw.githubusercontent.com/<commit>/ 下載，
 *      每個檔都驗 git blob SHA-1 → 寫到 Library/NoCloud/maptrip-ota/<v版本-commit>.part/ → 全部成功才改名。
 *   3. state.json 記 pending；**下次完全關閉 App 再開**時原生換上（跟以前 Service Worker「關掉再開」一樣）。
 *   4. 換上的新版開機 20 秒仍正常 → 寫 healthy；原生看到新版連續 3 次開機沒 healthy 就自動退回。
 * 只在「原生 App ＋ 本地載入 ＋ 有 Filesystem 外掛」時運作；網頁版／遠端載入一律不動作（setMode 除外）。
 * 檔案清單規則必須與 scripts/build-app-www.js 一致。
 * ============================================================= */
(function (global) {
  'use strict';

  var OWNER = 'LiXuanWu8857', REPO = 'Maptrip', BRANCH = 'gh-pages';
  var PAGES = 'https://lixuanwu8857.github.io/Maptrip/';
  var API = 'https://api.github.com/repos/' + OWNER + '/' + REPO;
  var RAW = 'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/';
  var BASE = 'NoCloud/maptrip-ota', DIRK = 'LIBRARY';
  var CHECK_EVERY = 30 * 60000, HEALTHY_AFTER = 20000, CONCURRENCY = 4;
  var ROOT_FILES = ['index.html', 'version.json', 'manifest.json'];
  var DIRS = ['css', 'js', 'vendor', 'icons'];
  var LS_CHECK = 'mt_ota_checked', LS_READY = 'mt_ota_ready', LS_ERR = 'mt_ota_err';

  var _busy = false, _progress = '', _stateQ = Promise.resolve();

  // ---------- 純函式（測試用） ----------
  function _include(rel) {
    if (ROOT_FILES.indexOf(rel) >= 0) return true;
    var top = String(rel).split('/')[0];
    if (DIRS.indexOf(top) < 0) return false;
    return !/\.md$/i.test(rel) && !/(^|\/)\./.test(rel);
  }
  function _cmp(a, b) {   // 版本比大小：a>b → 1
    var pa = String(a || '0').split('.'), pb = String(b || '0').split('.');
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }
  function _dirName(ver, sha) { return 'v' + ver + '-' + String(sha).slice(0, 7); }
  function _verOfDir(name) { var m = /^v(\d+(?:\.\d+)*)-/.exec(name || ''); return m ? m[1] : ''; }
  function _encPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }
  function _b64(buf) {
    var bytes = new Uint8Array(buf), s = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  }
  async function _blobSha(buf) {   // git blob SHA-1；沒有 crypto.subtle 回 null（只驗大小）
    try {
      if (!(global.crypto && crypto.subtle && crypto.subtle.digest)) return null;
      var head = new TextEncoder().encode('blob ' + buf.byteLength + '\0');
      var all = new Uint8Array(head.length + buf.byteLength);
      all.set(head, 0); all.set(new Uint8Array(buf), head.length);
      var h = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
      return Array.prototype.map.call(h, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    } catch (_) { return null; }
  }

  // ---------- 環境 ----------
  function _native() { try { return !!(global.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform()); } catch (_) { return false; } }
  function _isLocal() { return location.protocol === 'capacitor:'; }
  function _fs() {
    try {
      if (!_native() || !Capacitor.getPlatform || Capacitor.getPlatform() !== 'ios') return null;
      if (Capacitor.isPluginAvailable && !Capacitor.isPluginAvailable('Filesystem')) return null;
      return (Capacitor.Plugins && Capacitor.Plugins.Filesystem) || null;
    } catch (_) { return null; }
  }
  function _ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, String(v)); } catch (_) {} return null; }

  // ---------- state.json（與原生共用；寫入一律排隊避免互蓋） ----------
  async function _readState(fs) {
    try {
      var r = await fs.readFile({ path: BASE + '/state.json', directory: DIRK, encoding: 'utf8' });
      var o = JSON.parse(r.data);
      return (o && typeof o === 'object') ? o : {};
    } catch (_) { return {}; }
  }
  function _updateState(fs, fn) {
    _stateQ = _stateQ.then(async function () {
      var s = await _readState(fs);
      var out = fn(s) || s;
      await fs.writeFile({ path: BASE + '/state.json', directory: DIRK, encoding: 'utf8', recursive: true, data: JSON.stringify(out) });
      return out;
    }).catch(function () {});
    return _stateQ;
  }

  // ---------- 網路 ----------
  async function _json(url, opt) {
    var r = await fetch(url, opt || { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url.split('?')[0].replace(/^https:\/\//, ''));
    return r.json();
  }
  async function _buf(url) {
    var r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.arrayBuffer();
  }

  // ---------- 下載一整版 ----------
  async function _download(fs, targetVer) {
    var commit = await _json(API + '/commits/' + BRANCH, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
    var sha = commit && commit.sha;
    if (!/^[0-9a-f]{40}$/.test(sha || '')) throw new Error('commit?');
    var tree = await _json(API + '/git/trees/' + sha + '?recursive=1', { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
    if (!tree || tree.truncated || !Array.isArray(tree.tree)) throw new Error('tree?');
    var entries = tree.tree.filter(function (e) { return e.type === 'blob' && _include(e.path); });
    if (!entries.some(function (e) { return e.path === 'index.html'; })) throw new Error('no index.html');
    // 新版自己也要有更新器，否則換上後就再也收不到更新（也無法回報正常 → 會被原生退回、反覆重下載）
    if (!entries.some(function (e) { return e.path === 'js/ota.js'; })) throw new Error('新版缺少更新器，不套用');

    var local = {};
    try { local = (await _json('/ota-manifest.json')).files || {}; } catch (_) {}

    var dir = _dirName(targetVer, sha), tmp = BASE + '/' + dir + '.part';
    try { await fs.rmdir({ path: tmp, directory: DIRK, recursive: true }); } catch (_) {}

    var files = {}, done = 0, idx = 0, newVer = '';
    async function one(e) {
      var buf = null;
      if (local[e.path] && local[e.path].sha === e.sha) {
        try {
          buf = await _buf('/' + _encPath(e.path));
          var h0 = await _blobSha(buf);
          if ((h0 !== null && h0 !== e.sha) || (typeof e.size === 'number' && buf.byteLength !== e.size)) buf = null;
        } catch (_) { buf = null; }
      }
      if (!buf) {
        buf = await _buf(RAW + sha + '/' + _encPath(e.path));
        var h = await _blobSha(buf);
        if (h !== null && h !== e.sha) throw new Error('驗證失敗 ' + e.path);
        if (typeof e.size === 'number' && buf.byteLength !== e.size) throw new Error('大小不符 ' + e.path);
      }
      if (e.path === 'version.json') { try { newVer = JSON.parse(new TextDecoder().decode(buf)).version || ''; } catch (_) {} }
      if (e.path === 'index.html' && new TextDecoder().decode(buf).indexOf('js/ota.js') < 0) throw new Error('新版缺少更新器，不套用');
      await fs.writeFile({ path: tmp + '/' + e.path, directory: DIRK, recursive: true, data: _b64(buf) });
      files[e.path] = { sha: e.sha, size: buf.byteLength };
      done++; _progress = done + '/' + entries.length;
    }
    // 任何一個檔失敗 → 其他 worker 停手，全部收工後才清掉 .part（避免失敗後還有人在寫）
    var failErr = null;
    async function worker() {
      while (!failErr && idx < entries.length) {
        var e = entries[idx++];
        try { await one(e); } catch (err) { failErr = failErr || err; }
      }
    }
    var ws = []; for (var i = 0; i < CONCURRENCY; i++) ws.push(worker());
    await Promise.all(ws);
    if (failErr) {
      try { await fs.rmdir({ path: tmp, directory: DIRK, recursive: true }); } catch (_) {}
      throw failErr;
    }

    if (!newVer || _cmp(newVer, global.INDEX_VERSION) <= 0) {
      try { await fs.rmdir({ path: tmp, directory: DIRK, recursive: true }); } catch (_) {}
      throw new Error('版本不符 ' + newVer);
    }
    if (newVer !== targetVer) dir = _dirName(newVer, sha);
    await fs.writeFile({ path: tmp + '/ota-manifest.json', directory: DIRK, recursive: true, encoding: 'utf8',
      data: JSON.stringify({ version: newVer, commit: sha, builtAt: new Date().toISOString(), files: files }) });
    try { await fs.rmdir({ path: BASE + '/' + dir, directory: DIRK, recursive: true }); } catch (_) {}
    await fs.rename({ from: tmp, to: BASE + '/' + dir, directory: DIRK, toDirectory: DIRK });
    await _updateState(fs, function (s) { s.pending = dir; return s; });
    _ls(LS_READY, newVer);
    return dir;
  }

  // 刪掉不再需要的版本資料夾（保留 active / previous / pending）
  async function _cleanup(fs) {
    try {
      var s = await _readState(fs);
      var keep = [s.active, s.previous, s.pending].filter(Boolean);
      var ls = await fs.readdir({ path: BASE, directory: DIRK });
      var items = (ls && ls.files) || [];
      for (var i = 0; i < items.length; i++) {
        var n = typeof items[i] === 'string' ? items[i] : items[i].name;
        if (n === 'state.json' || keep.indexOf(n) >= 0) continue;
        try { await fs.rmdir({ path: BASE + '/' + n, directory: DIRK, recursive: true }); } catch (_) {}
      }
    } catch (_) {}
  }

  // ---------- 對外 ----------
  async function check(force) {
    var fs = _fs();
    if (!fs || !_isLocal() || _busy) return false;
    if (global.navigator && navigator.onLine === false) return false;
    var last = +_ls(LS_CHECK) || 0;
    if (!force && Date.now() - last < CHECK_EVERY) return false;
    _busy = true; _progress = '';
    try {
      _ls(LS_CHECK, Date.now());
      var remote = (await _json(PAGES + 'version.json?t=' + Date.now())).version;
      var ready = _ls(LS_READY) || '';
      if (_cmp(remote, global.INDEX_VERSION) <= 0) { _ls(LS_ERR, null); return false; }   // 已是最新
      if (ready && _cmp(ready, remote) >= 0) {
        var st = await _readState(fs);
        if (st.pending && _verOfDir(st.pending) === ready) return false;                     // 已下載好，等重開
      }
      await _download(fs, remote);
      _ls(LS_ERR, null);
      await _cleanup(fs);
      try { if (global.toast) toast('Maptrip 新版 v' + remote + ' 已下載，完全關閉 App 再開就會換上'); } catch (_) {}
      return true;
    } catch (e) {
      _ls(LS_ERR, (e && e.message) || 'error');
      return false;
    } finally {
      _busy = false; _progress = '';
      try { if (global.renderSyncPanel) global.renderSyncPanel(); } catch (_) {}
    }
  }

  // 開機正常 → 告訴原生「這版可以用」，避免被當成壞掉而退回
  function markHealthy() {
    var fs = _fs();
    if (!fs || !_isLocal()) return Promise.resolve();
    return _updateState(fs, function (s) {
      var a = s.active;
      if (a && _verOfDir(a) === global.INDEX_VERSION) {
        s.healthy = (s.healthy || []).filter(function (x) { return x !== a; }).concat([a]);
        if (s.launches) delete s.launches[a];
      }
      // 已在用的版本 ≥ 下載好的 → 清掉「待換上」提示
      if (_cmp(global.INDEX_VERSION, _ls(LS_READY) || '0') >= 0) _ls(LS_READY, null);
      return s;
    });
  }

  // 'remote'＝改回遠端載入 GitHub Pages；'local'＝機身副本。下次完全關閉 App 再開生效。
  function setMode(mode) {
    var fs = _fs();
    if (!fs || (mode !== 'remote' && mode !== 'local')) return Promise.resolve(false);
    return _updateState(fs, function (s) { s.mode = mode; return s; }).then(function () { return true; });
  }

  function info() {
    return {
      native: _native(), local: _isLocal(), available: !!_fs(),
      version: global.INDEX_VERSION || '', ready: _ls(LS_READY) || '',
      lastCheck: +_ls(LS_CHECK) || 0, lastErr: _ls(LS_ERR) || '', busy: _busy, progress: _progress
    };
  }

  // 同步面板用的一段 HTML（只有原生 App 才有內容）
  function panelHtml() {
    var i = info();
    if (!i.native || !i.available) return '';
    var esc = function (t) { return String(t).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
    if (!i.local) {
      return '<br><span class="sync-hint">📦 App 目前從網路載入。' +
        ' <a href="#" onclick="MaptripOTA.confirmMode(\'local\');return false">改用機身副本（沒網路也能開）</a></span>';
    }
    var line = '📦 App 內容 v' + esc(i.version) + '（機身副本，沒網路也能開）';
    if (i.busy) line += '<br>正在下載新版… ' + esc(i.progress);
    else if (i.ready && _cmp(i.ready, i.version) > 0) line += '<br><b>新版 v' + esc(i.ready) + ' 已下載，完全關閉 App 再開就會換上</b>';
    else if (i.lastErr) line += '<br><span style="color:#d93025">上次檢查新版失敗，會自動再試</span>';
    line += '<br><a href="#" onclick="MaptripOTA.check(true);return false">立即檢查新版</a>　' +
      '<a href="#" onclick="MaptripOTA.confirmMode(\'remote\');return false">改回從網路載入</a>';
    return '<br><span class="sync-hint">' + line + '</span>';
  }

  function confirmMode(mode) {
    var msg = mode === 'remote'
      ? '改回「從網路載入」？\n下次完全關閉 App 再開生效。沒網路時會開不起來。\n⚠ 兩種模式的本機資料互相看不到：沒上雲的行程請先確認已備份到雲端。'
      : '改用「機身副本」？\n下次完全關閉 App 再開生效，之後沒網路也能開。\n⚠ 兩種模式的本機資料互相看不到：沒上雲的行程請先確認已備份到雲端，切過去後登入同一帳號會從雲端拉回。';
    if (!global.confirm || global.confirm(msg)) {
      setMode(mode).then(function (ok) { try { if (global.toast) toast(ok ? '已設定，完全關閉 App 再開生效' : '設定失敗（App 外殼缺檔案外掛）'); } catch (_) {} });
    }
  }

  // ---------- 自動觸發 ----------
  try {
    if (_isLocal()) {
      setTimeout(markHealthy, HEALTHY_AFTER);
      setTimeout(function () { check(false); }, 25000);
      global.addEventListener('online', function () { setTimeout(function () { check(false); }, 3000); });
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') setTimeout(function () { check(false); }, 5000);
      });
    }
  } catch (_) {}

  global.MaptripOTA = {
    check: check, markHealthy: markHealthy, setMode: setMode, confirmMode: confirmMode,
    info: info, panelHtml: panelHtml,
    _include: _include, _cmp: _cmp, _dirName: _dirName, _verOfDir: _verOfDir, _blobSha: _blobSha, _b64: _b64
  };
})(window);
