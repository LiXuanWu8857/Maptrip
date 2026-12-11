// ===== 貼上地址帶路（MaptripPasteRoute，v1.1.487）=====
// 使用者需求（2026-12-11）：55688 行程資訊的「下車點」旁有分享鍵 → 拷貝地址 → 回 MapTrip 一鍵帶路。
// MapTrip 讀不到別的 App 畫面（iOS 沙盒），所以靠剪貼簿：
//   - 搜尋選單「📋 貼上地址帶路」：點下去＝使用者手勢 → navigator.clipboard.readText()（iOS 會跳「貼上」確認）
//     讀不到就顯示輸入框讓使用者長按貼上。
//   - 解析文字：Google 地圖連結/座標直接用；否則清掉「下車點：」等標籤，依序試
//     完整地址 → 逗號前（地址）→ 逗號後（地標，例「南港車站」）→ 去掉門牌（到 段/路/街）。
//   - 查到 → 地圖跳過去＋開既有導航選單（Google／Apple／只在 MapTrip 看路線）。
//   - 55688 的分享鍵是直接開 Google 地圖（帶座標）→ 在 Google 地圖按「分享 → 拷貝」得到 maps.app.goo.gl 短網址，
//     用 App 殼的 CapacitorHttp 展開拿座標（瀏覽器版沒有原生 HTTP → 讀不到短網址，只能貼地址/座標）。
(function () {
  'use strict';
  var global = window;

  // ---------- 純函式 ----------
  // 文字裡的座標（Google 地圖連結 q=/ll=/@ 或「25.05,121.61」）
  function coordsIn(text) {
    var s = String(text || '');
    var d3 = s.match(/!3d(-?\d{1,2}\.\d{3,})!4d(-?\d{1,3}\.\d{3,})/);
    if (d3) return { lat: +d3[1], lng: +d3[2] };
    try { s = decodeURIComponent(s); } catch (_) {}
    var m = s.match(/[@=\/](-?\d{1,2}\.\d{3,}),[\s+]*(-?\d{1,3}\.\d{3,})/) ||
            s.match(/(?:^|[^\d.])(2[0-6]\.\d{3,})\s*,\s*(1[12]\d\.\d{3,})/);
    if (!m) return null;
    var lat = +m[1], lng = +m[2];
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat: lat, lng: lng };
  }
  // 從分享文字取出地址那一行（去標籤、去網址）
  function cleanText(text) {
    var lines = String(text || '').split(/[\r\n]+/).map(function (l) {
      return l.replace(/https?:\/\/\S+/g, '').replace(/^\s*[●•・]?\s*(上車點|下車點|目的地|地址|下車地點|上車地點)\s*[:：]?\s*/, '').trim();
    }).filter(Boolean);
    if (!lines.length) return '';
    // 優先：像地址的那一行（含 市/縣/區/鄉/鎮/路/街/段/號）
    for (var i = 0; i < lines.length; i++) if (/[市縣區鄉鎮路街段號]/.test(lines[i])) return lines[i];
    return lines[0];
  }
  // 地理編碼候選（依序試；去重）
  function candidates(text) {
    var t = cleanText(text).replace(/\s+/g, ' ').trim();
    if (!t) return [];
    var out = [];
    function add(s) { s = String(s || '').replace(/^[\s,，、]+|[\s,，、]+$/g, ''); if (s && out.indexOf(s) < 0) out.push(s); }
    var parts = t.split(/[，,、]/).map(function (p) { return p.trim(); }).filter(Boolean);
    var addr = parts[0] || t;
    add(t.replace(/[，,、]\s*/g, ' '));
    add(addr);
    for (var i = 1; i < parts.length; i++) {
      add(parts[i]);
      var city = addr.match(/^(.{2,3}?[市縣])/);
      if (city && parts[i].indexOf(city[1]) < 0) add(city[1] + parts[i]);
    }
    // 去門牌：保留到「段」或「路/街/大道」（含巷弄前）
    var road = addr.replace(/\d+(?:之\d+)?號.*$/, '').replace(/\d+弄$/, '').replace(/\d+巷$/, '').trim();
    if (road && road !== addr && /[段路街道]$/.test(road)) add(road);
    return out;
  }

  // ---------- 流程 ----------
  function _toast(m) { try { if (global.toast) global.toast(m); } catch (_) {} }
  function _log(m) { try { if (typeof global.__mtLog === 'function') global.__mtLog('paste:' + m); } catch (_) {} }
  function _map() { return global.__mtLive && global.__mtLive.map; }

  function _geocodeChain(list) {
    var geo = global.MaptripAddr && MaptripAddr.geocode;
    if (!geo) return Promise.resolve(null);
    var i = 0, netFail = 0;
    function next() {
      if (i >= list.length) return Promise.resolve(netFail === list.length ? { net: true } : null);
      var q = list[i++];
      return geo(q).then(function (arr) {
        if (arr === null) { netFail++; return next(); }
        var r = arr && arr[0];
        if (r && isFinite(+r.lat) && isFinite(+r.lon)) return { lat: +r.lat, lng: +r.lon, q: q, idx: i - 1 };
        return next();
      }, function () { netFail++; return next(); });
    }
    return next();
  }

  // Google 地圖分享短網址（maps.app.goo.gl / goo.gl/maps）→ 展開拿座標。
  // 網頁 fetch 會被 CORS 擋 → 用 App 殼內建的 CapacitorHttp（原生 HTTP、跟隨轉址、回最終網址）。
  function shortLink(text) {
    var m = String(text || '').match(/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\/[A-Za-z0-9_-]+/);
    return m ? m[0] : '';
  }
  function _expand(url) {
    var H = global.Capacitor && Capacitor.Plugins && Capacitor.Plugins.CapacitorHttp;
    if (!H || typeof H.request !== 'function') return Promise.resolve(null);
    return Promise.resolve(H.request({ url: url, method: 'GET', connectTimeout: 8000, readTimeout: 8000 })).then(function (r) {
      var c = coordsIn(r && r.url);
      if (!c && r && typeof r.data === 'string') c = coordsIn(r.data.slice(0, 200000));
      return c;
    }, function () { return null; });
  }

  var _busy = false;
  // 文字 → 查座標 → 開導航選單。回傳 Promise<bool>
  function fromText(text) {
    var raw = String(text || '').trim();
    if (!raw) { _toast('沒有地址可以帶路'); return Promise.resolve(false); }
    if (_busy) return Promise.resolve(false);
    var name = cleanText(raw) || raw.slice(0, 40);
    var c = coordsIn(raw);
    if (c) { _go(name, c.lat, c.lng, ''); _log('coords'); return Promise.resolve(true); }
    var sl = shortLink(raw);
    if (sl) {
      _busy = true; _toast('讀取 Google 地圖連結中…');
      return _expand(sl).then(function (cc) {
        _busy = false;
        var rest = cleanText(raw.replace(sl, ''));
        if (cc) { _log('short ok'); _go(rest && !/^(已放置的圖釘|Dropped pin)/.test(rest) ? rest : '分享的地點', cc.lat, cc.lng, ''); return true; }
        _log('short fail');
        if (rest && /[市縣區鄉鎮路街段號站]/.test(rest)) return fromText(rest);
        _toast('讀不到這個 Google 地圖連結的位置');
        return false;
      });
    }
    var list = candidates(raw);
    if (!list.length) { _toast('看不懂這段地址'); return Promise.resolve(false); }
    _busy = true; _toast('查地址中…');
    return _geocodeChain(list).then(function (r) {
      _busy = false;
      if (!r) { _toast('找不到「' + name + '」，可改用搜尋地址'); _log('notfound ' + list.length); return false; }
      if (r.net) { _toast('地址服務暫時無法連線，稍後再試'); _log('net'); return false; }
      _log('ok #' + r.idx);
      _go(name, r.lat, r.lng, r.idx > 1 ? 'MapTrip 路線用「' + r.q + '」定位；Google/Apple 會用完整地址' : '', name);
      return true;
    });
  }
  function _go(name, lat, lng, note, query) {
    var m = _map();
    if (m) { try { m.setView([lat, lng], 16); } catch (_) {} }
    if (global.MaptripNav) MaptripNav.open(name, lat, lng, note, query);
    else if (global.MaptripRoute) MaptripRoute.start({ lat: lat, lng: lng }, name);
  }

  // ---------- 輸入框（剪貼簿讀不到時的後備）----------
  var CSS =
    '#mt-paste-bd{position:fixed;inset:0;z-index:19994;background:rgba(0,0,0,.25);opacity:0;pointer-events:none;transition:opacity .2s;}' +
    '#mt-paste-bd.on{opacity:1;pointer-events:auto;}' +
    '#mt-paste{position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top) + 54px);z-index:19995;' +
      'transform:translateY(-16px);opacity:0;transition:transform .2s ease,opacity .2s ease;pointer-events:none;}' +
    '#mt-paste.on{transform:none;opacity:1;pointer-events:auto;}' +
    '#mt-paste .in{max-width:520px;margin:0 auto;background:#fff;border-radius:14px;padding:10px;box-shadow:0 6px 24px rgba(0,0,0,.22);}' +
    '#mt-paste .hd{font-size:13px;color:#666;margin:2px 2px 8px;}' +
    '#mt-paste .row{display:flex;gap:8px;align-items:center;}' +
    '#mt-paste input{flex:1;min-width:0;border:1px solid #e2e6ea;border-radius:10px;padding:11px 12px;font:inherit;font-size:16px;' +
      'background:#fff;color:#1a1a1a;outline:none;}' +
    '#mt-paste input:focus{border-color:#1a73e8;}' +
    '#mt-paste .go{border:none;background:#1a73e8;color:#fff;font:inherit;font-size:16px;font-weight:600;padding:11px 16px;' +
      'border-radius:10px;cursor:pointer;flex:none;}' +
    '@media (prefers-color-scheme: dark){#mt-paste .in{background:#1c2024;}#mt-paste .hd{color:#9aa0a6;}' +
      '#mt-paste input{background:#12161a;color:#e8eaed;border-color:#2a2f34;}}';
  var _dom = null;
  function _ensure() {
    if (_dom) return _dom;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    var bd = document.createElement('div'); bd.id = 'mt-paste-bd';
    var box = document.createElement('div'); box.id = 'mt-paste';
    box.innerHTML = '<div class="in"><div class="hd">📋 貼上地址帶路（在 55688 下車點按分享 → 拷貝）</div>' +
      '<div class="row"><input id="mt-paste-i" type="text" placeholder="長按這裡 → 貼上" autocomplete="off">' +
      '<button class="go" id="mt-paste-go">帶路</button></div></div>';
    document.body.appendChild(bd); document.body.appendChild(box);
    _dom = { bd: bd, box: box, input: box.querySelector('#mt-paste-i'), go: box.querySelector('#mt-paste-go') };
    bd.addEventListener('click', close);
    _dom.go.addEventListener('click', submit);
    _dom.input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    return _dom;
  }
  function close() { if (_dom) { _dom.bd.classList.remove('on'); _dom.box.classList.remove('on'); } }
  function submit() {
    var v = (_dom && _dom.input.value || '').trim();
    if (!v) { try { _dom.input.focus(); } catch (_) {} return; }
    close(); fromText(v);
  }
  function _showBox(prefill) {
    var d = _ensure();
    d.input.value = prefill || '';
    d.bd.classList.add('on'); d.box.classList.add('on');
    try { d.input.focus(); } catch (_) {}
  }
  // 選單按下：必須在使用者手勢的同一輪呼叫 readText（中間不能 await 別的東西）
  function open() {
    var cb = navigator.clipboard;
    if (!cb || typeof cb.readText !== 'function') { _showBox(''); return; }
    var p;
    try { p = cb.readText(); } catch (e) { _showBox(''); return; }
    Promise.resolve(p).then(function (t) {
      t = String(t || '').trim();
      if (!t) { _showBox(''); _toast('剪貼簿是空的，請先拷貝下車點'); return; }
      fromText(t).then(function (ok) { if (!ok) _showBox(cleanText(t)); });
    }, function (e) { _log('clip ' + (e && e.name)); _showBox(''); });
  }

  global.MaptripPasteRoute = {
    open: open, close: close, fromText: fromText,
    _coordsIn: coordsIn, _cleanText: cleanText, _candidates: candidates, _shortLink: shortLink
  };
})();
