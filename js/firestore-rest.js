/* =============================================================
 * firestore-rest.js — 不經過 Firebase SDK 的備用上傳路線（MaptripRest，v1.1.503）
 * -------------------------------------------------------------
 * 為什麼（12/26 21:29）：v1.1.502 上，Firestore SDK 出現「INTERNAL ASSERTION FAILED: Unexpected state」，
 *   之後 SDK 的每個讀寫都失敗，今天 11 趟上不去，只有完全關掉 App 重開才會好。行程雖然都在保險箱，
 *   但「上傳」這件事不能只靠一個會整個壞掉的元件。
 * 做法：直接用 Firestore REST API（https://firestore.googleapis.com/v1/…）＋登入權杖讀寫同一份
 *   users/{uid}/days/{日} 文件，規則（firestore.rules）完全一樣在把關：
 *   GET 現有文件 → 跟本機聯集 → PATCH 寫回，帶「文件沒被別人改過」的前提（updateTime / exists=false），
 *   被搶先改過就重讀重來（等同交易）。內容跟雲端一樣就不寫。
 * 只在 SDK 上傳失敗（內部錯誤、卡住、連不上）時由 sync.js 改走這條；平常不用。
 * 純函式 enc/dec 可在 node 測試。
 * ============================================================= */
(function (global) {
  'use strict';

  var BASE = 'https://firestore.googleapis.com/v1/projects/';
  var TIMEOUT_MS = 30000;

  // ---------- JS 值 ⇄ Firestore REST Value ----------
  function enc(v) {
    if (v === null || v === undefined) return { nullValue: null };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') {
      if (!isFinite(v)) return { nullValue: null };
      return (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) ? { integerValue: String(v) } : { doubleValue: v };
    }
    if (typeof v === 'string') return { stringValue: v };
    if (Array.isArray(v)) return { arrayValue: v.length ? { values: v.map(enc) } : {} };
    if (typeof v === 'object') {
      var f = {}; Object.keys(v).forEach(function (k) { if (v[k] !== undefined) f[k] = enc(v[k]); });
      return { mapValue: Object.keys(f).length ? { fields: f } : {} };
    }
    return { nullValue: null };
  }
  function dec(x) {
    if (!x || typeof x !== 'object') return null;
    if ('nullValue' in x) return null;
    if ('booleanValue' in x) return !!x.booleanValue;
    if ('integerValue' in x) return Number(x.integerValue);
    if ('doubleValue' in x) return Number(x.doubleValue);
    if ('stringValue' in x) return x.stringValue;
    if ('timestampValue' in x) return x.timestampValue;
    if ('arrayValue' in x) return ((x.arrayValue && x.arrayValue.values) || []).map(dec);
    if ('mapValue' in x) {
      var o = {}, f = (x.mapValue && x.mapValue.fields) || {};
      Object.keys(f).forEach(function (k) { o[k] = dec(f[k]); });
      return o;
    }
    return null;
  }

  function _req(url, opt) {
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var t = setTimeout(function () { try { ctl && ctl.abort(); } catch (_) {} }, TIMEOUT_MS);
    var f = global.fetch;
    if (!f) { clearTimeout(t); return Promise.reject(Object.assign(new Error('no fetch'), { code: 'rest-nofetch' })); }
    return f(url, Object.assign({}, opt, ctl ? { signal: ctl.signal } : {})).then(function (r) { clearTimeout(t); return r; },
      function (e) { clearTimeout(t); throw Object.assign(new Error('network'), { code: 'rest-network', cause: e }); });
  }

  // 上傳一天。opts：{ projectId, uid, token, day, build(cloudTrips) → { trips, skip } }
  //   build 由 sync.js 給：拿雲端現有的趟跟本機聯集、瘦身，回要寫的內容（跟雲端一樣就 skip）。
  //   回傳寫上去（或雲端現有）的 trips。
  async function uploadDay(opts) {
    var url = BASE + encodeURIComponent(opts.projectId) + '/databases/(default)/documents/users/' +
      encodeURIComponent(opts.uid) + '/days/' + encodeURIComponent(opts.day);
    var hdr = { Authorization: 'Bearer ' + opts.token, 'Content-Type': 'application/json' };
    for (var attempt = 0; attempt < 3; attempt++) {
      var r = await _req(url, { method: 'GET', headers: hdr, cache: 'no-store' });
      var cloud = [], pre;
      if (r.status === 404) pre = 'currentDocument.exists=false';
      else if (r.ok) {
        var doc = await r.json();
        cloud = dec((doc.fields || {}).trips) || [];
        pre = 'currentDocument.updateTime=' + encodeURIComponent(doc.updateTime);
      } else throw Object.assign(new Error('GET ' + r.status), { code: 'rest-' + r.status });
      var out = opts.build(cloud);
      if (!out || out.skip) return (out && out.trips) || cloud;
      var body = JSON.stringify({ fields: { trips: enc(out.trips), updatedAt: enc(Date.now()) } });
      var w = await _req(url + '?' + pre, { method: 'PATCH', headers: hdr, body: body });
      if (w.ok) return out.trips;
      if (w.status === 400 || w.status === 409 || w.status === 412) {
        // 前提不成立＝讀完到寫之前雲端被改過 → 重讀重來
        var txt = ''; try { txt = await w.text(); } catch (_) {}
        if (/FAILED_PRECONDITION|ABORTED|ALREADY_EXISTS|NOT_FOUND/.test(txt) || w.status !== 400) continue;
      }
      throw Object.assign(new Error('PATCH ' + w.status), { code: 'rest-' + w.status });
    }
    throw Object.assign(new Error('conflict'), { code: 'rest-conflict' });
  }

  // 列出一個集合的文件（支出用）：回 [{ id, ...fields }]
  async function listDocs(opts) {
    var url = BASE + encodeURIComponent(opts.projectId) + '/databases/(default)/documents/' + opts.path + '?pageSize=300';
    var hdr = { Authorization: 'Bearer ' + opts.token };
    var out = [], token = '';
    for (var page = 0; page < 20; page++) {
      var r = await _req(url + (token ? '&pageToken=' + encodeURIComponent(token) : ''), { method: 'GET', headers: hdr, cache: 'no-store' });
      if (!r.ok) throw Object.assign(new Error('LIST ' + r.status), { code: 'rest-' + r.status });
      var j = await r.json();
      (j.documents || []).forEach(function (d) { var o = dec({ mapValue: { fields: d.fields || {} } }) || {}; o.id = String(d.name || '').split('/').pop(); out.push(o); });
      token = j.nextPageToken || ''; if (!token) break;
    }
    return out;
  }

  function _docUrl(opts) {
    return BASE + encodeURIComponent(opts.projectId) + '/databases/(default)/documents/' +
      String(opts.path).split('/').map(encodeURIComponent).join('/');
  }
  // 寫一份文件。merge=true ＝只更新給的欄位（等同 SDK set(..., {merge:true})）
  async function patchDoc(opts) {
    var qs = '';
    if (opts.merge) qs = '?' + Object.keys(opts.data || {}).map(function (k) { return 'updateMask.fieldPaths=' + encodeURIComponent(k); }).join('&');
    var r = await _req(_docUrl(opts) + qs, { method: 'PATCH', headers: { Authorization: 'Bearer ' + opts.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: enc(opts.data || {}).mapValue.fields || {} }) });
    if (!r.ok) throw Object.assign(new Error('PATCH ' + r.status), { code: 'rest-' + r.status });
    return true;
  }
  async function deleteDoc(opts) {
    var r = await _req(_docUrl(opts), { method: 'DELETE', headers: { Authorization: 'Bearer ' + opts.token } });
    if (!r.ok && r.status !== 404) throw Object.assign(new Error('DELETE ' + r.status), { code: 'rest-' + r.status });
    return true;
  }

  global.MaptripRest = { uploadDay: uploadDay, listDocs: listDocs, patchDoc: patchDoc, deleteDoc: deleteDoc, enc: enc, dec: dec };
})(typeof window !== 'undefined' ? window : globalThis);
