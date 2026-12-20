/* =============================================================
 * file-backup.js — App 外的自動檔案備份（MaptripFileBackup，v1.1.494）
 * -------------------------------------------------------------
 * 為什麼：12/13 那天行程只存在 App 裡（雲端沒收到），隔天 App 打不開＝資料卡在 App 裡拿不出來。
 * 做法：原生 App（Capacitor）自動把行程寫成 JSON 檔到 App 的「文件」資料夾：
 *   Maptrip備份/maptrip-latest.json        最近 14 天，每次存檔後（20 秒防抖）覆寫
 *   Maptrip備份/maptrip-full-YYYYMMDD.json 全部資料，每天第一次寫，保留最新 3 份
 *   Maptrip備份/maptrip-preswitch-*.json   換帳號清本機前、還有沒上雲的日子時的完整快照（不自動刪）
 * 檔案格式與「⬇️ 匯出備份」相同（kind:'backup'），可直接用網頁版「📥 匯入備份」救回。
 * v1.1.499（12/20 血淚）：本機是空的（換帳號清掉、還沒從雲端抓回）時，以前照樣寫 0 趟的 latest/full/preswitch，
 *   空的 full 每天擠掉一份有資料的，約 3 天就把好備份全刪光。現在：本機 0 趟一律不寫（保留上一份有資料的檔），
 *   輪替刪 maptrip-full 時也永遠留住「最大的那份」（＝資料最多的），就算之後寫進幾份比較小的也不會把它擠掉。
 * Info.plist 開了 UIFileSharingEnabled＋LSSupportsOpeningDocumentsInPlace 後，
 * 這個資料夾會出現在「檔案」App →「我的 iPhone」→ Maptrip，以及 Mac Finder 的 iPhone「檔案」分頁。
 *
 * 需要原生外掛 @capacitor/filesystem（見 iOS-打包說明.md）。網頁版、或 App 殼還沒裝外掛時，
 * 整個模組安靜停用（info().available=false），不影響其他功能。
 * ============================================================= */
(function (global) {
  'use strict';

  var DIR = 'Maptrip備份';
  var RECENT_DAYS = 14, KEEP_FULL = 3, DEBOUNCE_MS = 20000;
  var LAST_KEY = 'maptrip_filebackup_at', FULLDAY_KEY = 'maptrip_filebackup_fullday';
  var _timer = null, _busy = false, _lastErr = '', _lastSkip = 0;

  function _fs() {
    try {
      var C = global.Capacitor;
      if (!C || !C.isNativePlatform || !C.isNativePlatform()) return null;
      if (C.isPluginAvailable && !C.isPluginAvailable('Filesystem')) return null;
      return (C.Plugins && C.Plugins.Filesystem) || null;
    } catch (_) { return null; }
  }
  function _isNative() { try { return !!(global.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform()); } catch (_) { return false; } }
  function _p2(n) { return ('0' + n).slice(-2); }
  function _ymd(ts) { var d = new Date(ts); return d.getFullYear() + '-' + _p2(d.getMonth() + 1) + '-' + _p2(d.getDate()); }
  function _stamp(ts) { var d = new Date(ts); return d.getFullYear() + _p2(d.getMonth() + 1) + _p2(d.getDate()) + '-' + _p2(d.getHours()) + _p2(d.getMinutes()); }

  // 純函式：只留 cutoffKey（含）之後的日子
  function _pickRecent(days, cutoffKey) {
    var out = {};
    Object.keys(days || {}).forEach(function (k) { if (k >= cutoffKey) out[k] = days[k]; });
    return out;
  }
  // 純函式：完整備份檔中要刪掉的（依檔名日期，保留最新 keep 份；只碰 maptrip-full- 開頭）。
  //   entries：檔名字串，或 readdir 的 { name, size }。有 size 時，最大的那份（資料最多）永遠不刪。
  function _pruneList(entries, keep) {
    var full = (entries || []).map(function (e) { return typeof e === 'string' ? { name: e, size: -1 } : { name: e && e.name, size: (e && +e.size) || 0 }; })
      .filter(function (e) { return /^maptrip-full-\d{8}\.json$/.test(e.name || ''); })
      .sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
    if (full.length <= keep) return [];
    var biggest = null;
    full.forEach(function (e) { if (e.size > 0 && (!biggest || e.size > biggest.size)) biggest = e; });
    return full.slice(0, full.length - keep)
      .filter(function (e) { return e !== biggest; })
      .map(function (e) { return e.name; });
  }
  // 純函式：資料裡總共幾趟（0 趟＝本機是空的，不寫備份）
  function _tripCount(days) {
    var n = 0; Object.keys(days || {}).forEach(function (d) { n += ((days || {})[d] || []).length; }); return n;
  }

  function _collect() {
    if (global.MaptripBackup && MaptripBackup.collect) return MaptripBackup.collect();
    var days = (global.loadTrips ? global.loadTrips() : {}) || {};
    return { app: 'maptrip', kind: 'backup', schema: 1, version: global.INDEX_VERSION || '', exportedAt: Date.now(), days: days };
  }
  function _withDays(base, days) {
    var o = Object.assign({}, base, { days: days, partial: true });
    var n = 0; Object.keys(days).forEach(function (d) { n += (days[d] || []).length; });
    o.dayCount = Object.keys(days).length; o.tripCount = n;
    return o;
  }

  async function _write(fs, name, obj) {
    await fs.writeFile({ path: DIR + '/' + name, data: JSON.stringify(obj), directory: 'DOCUMENTS', encoding: 'utf8', recursive: true });
  }

  // reason：'auto' | 'start' | 'hide' | 'preswitch-<uid>'。回傳是否寫成功。
  async function writeNow(reason) {
    var fs = _fs();
    var pre = String(reason || '').indexOf('preswitch') === 0;
    if (!fs || (_busy && !pre)) return false;   // 換帳號前那份不能因為別的寫入進行中就跳過
    _busy = true;
    try {
      var now = Date.now();
      var all = _collect();   // 同步取資料（換帳號會緊接著清本機，必須在第一個 await 之前拿到）
      // v1.1.499：本機 0 趟 → 什麼都不寫（不蓋掉 latest、不產生空的 full、不留空的 preswitch）
      if (!_tripCount(all && all.days)) { _lastSkip = now; return false; }
      var cutoff = _ymd(now - RECENT_DAYS * 86400000);
      if (pre) await _write(fs, 'maptrip-preswitch-' + _stamp(now) + '.json', all);
      await _write(fs, 'maptrip-latest.json', _withDays(all, _pickRecent(all.days, cutoff)));
      var today = _ymd(now);
      if (localStorage.getItem(FULLDAY_KEY) !== today) {
        await _write(fs, 'maptrip-full-' + today.replace(/-/g, '') + '.json', all);
        localStorage.setItem(FULLDAY_KEY, today);
        try {
          var ls = await fs.readdir({ path: DIR, directory: 'DOCUMENTS' });
          var del = _pruneList((ls && ls.files) || [], KEEP_FULL);
          for (var i = 0; i < del.length; i++) { try { await fs.deleteFile({ path: DIR + '/' + del[i], directory: 'DOCUMENTS' }); } catch (_) {} }
        } catch (_) {}
      }
      localStorage.setItem(LAST_KEY, String(now));
      _lastErr = '';
      return true;
    } catch (e) {
      _lastErr = (e && (e.message || e.code)) || 'error';
      return false;
    } finally {
      _busy = false;
      try { if (global.renderSyncPanel) global.renderSyncPanel(); } catch (_) {}
    }
  }

  function schedule() {
    if (!_fs()) return;
    if (_timer) clearTimeout(_timer);
    _timer = setTimeout(function () { _timer = null; writeNow('auto'); }, DEBOUNCE_MS);
  }

  function info() {
    var at = 0; try { at = +localStorage.getItem(LAST_KEY) || 0; } catch (_) {}
    return { native: _isNative(), available: !!_fs(), lastAt: at, lastErr: _lastErr, lastSkipEmpty: _lastSkip, folder: DIR };
  }

  // 開機 15 秒後寫一份；切到背景時（例如換去導航 App）也補寫一份最新的
  try {
    setTimeout(function () { writeNow('start'); }, 15000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden' && _timer) { clearTimeout(_timer); _timer = null; writeNow('hide'); }
    });
  } catch (_) {}

  global.MaptripFileBackup = { writeNow: writeNow, schedule: schedule, info: info, _pickRecent: _pickRecent, _pruneList: _pruneList, _tripCount: _tripCount };
})(window);
