// addr-search.js — 「搜尋地址」：輸入地址 → OpenStreetMap Nominatim 地理編碼 →
// 地圖跳到該處並放一個紅色標記（點標記可用 Google／Apple 開車導航）。
// 免費免金鑰（限台灣、繁中優先），與 finance.js 的反向地理編碼同源。
// 依賴：window.__mtLive.map、window.L、window.MaptripNav.open、window.toast。
(function () {
  'use strict';

  var GEO = 'https://nominatim.openstreetmap.org/search';
  function gmap() { return window.__mtLive && window.__mtLive.map; }
  function say(m) { if (window.toast) window.toast(m); }

  // display_name 太長 → 取前兩段當簡稱
  function _short(name) {
    var segs = String(name == null ? '' : name).split(',').slice(0, 2)
      .map(function (s) { return s.trim(); }).filter(Boolean);
    return segs.join('，') || '搜尋位置';
  }
  // ---------- v1.1.490 搜尋強化（使用者：「連捷運站都找不到」「打字時下面跳建議讓我選」）----------
  // 實測 Nominatim：「景美站」查無、「景美」才有（OSM 站名不含「站」）；門牌號碼台灣幾乎都查無、路段才有；
  // 「台/臺」寫法不同也會漏。→ ①內建台灣車站表（js/stations-data.js）打字即時建議；②按搜尋才連網，
  // 依序試多種寫法（原文→台臺互換→去站名尾巴→去門牌留路段），③附近店家用 Overpass 名稱搜尋，
  // ④永遠附「交給 Google」一列（Google 認得門牌）。Nominatim 規範禁止打字自動完成，所以打字時只查本機資料。
  function _norm(t) { return String(t == null ? '' : t).replace(/臺/g, '台').replace(/\s+/g, '').toLowerCase(); }
  var KIND_HINT = [
    [/高鐵/, ['高鐵']], [/機捷|機場捷運/, ['機捷']], [/輕軌/, ['高雄輕軌']],
    [/捷運|mrt/i, ['北捷', '機捷', '新北捷運', '高捷', '中捷']], [/火車|台鐵|臺鐵/, ['火車']]
  ];
  // 去掉「捷運／高鐵／火車／車站／站」等字，剩站名核心
  function _core(q) {
    var t = _norm(q);
    t = t.replace(/^(台北|台中|高雄|桃園|新北)?(捷運|機場捷運|機捷|高鐵|台鐵|火車|輕軌)/, '');
    t = t.replace(/(捷運站|高鐵站|火車站|車站|站|捷運|高鐵)$/, '');
    return t;
  }
  function _kindsOf(q) {
    for (var i = 0; i < KIND_HINT.length; i++) if (KIND_HINT[i][0].test(q)) return KIND_HINT[i][1];
    return null;
  }
  function _hav(a, b) {
    var R = 6371000, dLa = (b.lat - a.lat) * Math.PI / 180, dLn = (b.lng - a.lng) * Math.PI / 180;
    var x = Math.sin(dLa / 2) * Math.sin(dLa / 2) + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLn / 2) * Math.sin(dLn / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function _fmtKm(m) { return m == null ? '' : m < 1000 ? Math.round(m) + ' 公尺' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' 公里'; }
  var KIND_Q = { '北捷': '捷運{n}站', '機捷': '機場捷運{n}站', '新北捷運': '捷運{n}站', '高捷': '高雄捷運{n}站',
                 '中捷': '台中捷運{n}站', '高雄輕軌': '輕軌{n}站', '高鐵': '高鐵{n}站', '火車': '{n}火車站' };
  var SUBNAME = { '北捷': '台北捷運', '機捷': '機場捷運', '新北捷運': '新北捷運', '高捷': '高雄捷運', '中捷': '台中捷運', '高雄輕軌': '高雄輕軌', '高鐵': '高鐵', '火車': '台鐵' };
  // 本機車站建議：純函式（stations＝[[種類,站名,lat,lng]]）
  function stationMatches(q, me, stations, limit) {
    var core = _core(q); if (!core) return [];
    var kinds = _kindsOf(q), out = [];
    (stations || []).forEach(function (s) {
      if (kinds && kinds.indexOf(s[0]) < 0) return;
      if (/[-－]/.test(s[1])) return;                       // 台鐵表裡的「臺北-環島」這類非實體站
      var n = _core(s[1]), sc = n === core ? 3 : n.indexOf(core) === 0 ? 2 : (core.length >= 2 && n.indexOf(core) > 0) ? 1 : 0;
      if (!sc) return;
      var base = s[1].replace(/站$/, '');
      var r = { kind: 'station', name: base + '站', sub: SUBNAME[s[0]] || s[0], lat: s[2], lng: s[3], score: sc,
                q: (KIND_Q[s[0]] || '{n}站').replace('{n}', base) };
      if (me) r.d = _hav(me, r);
      out.push(r);
    });
    out.sort(function (a, b) { return (b.score - a.score) || ((a.d || 0) - (b.d || 0)); });
    return out.slice(0, limit || 6);
  }
  // 連網查詢要試的寫法（依序；前一個查無才試下一個）
  function _variants(q) {
    var v = [], t = String(q || '').trim();
    function add(x, approx) { x = (x || '').trim(); if (x && !v.some(function (o) { return o.q === x; })) v.push({ q: x, approx: !!approx }); }
    add(t);
    add(/臺/.test(t) ? t.replace(/臺/g, '台') : t.replace(/台/g, '臺'));
    var core = _core(t); if (core && core !== _norm(t)) add(core);
    var road = t.replace(/[0-9０-９]+(之[0-9０-９]+)?號.*$/, '').replace(/[0-9０-９]+弄$/, '').replace(/[0-9０-９]+巷$/, '');
    if (road !== t) { add(road, true); add(/臺/.test(road) ? road.replace(/臺/g, '台') : road.replace(/台/g, '臺'), true); }
    return v.slice(0, 4);
  }
  function _me() { var p = window.__mtLive && window.__mtLive.pos; return (p && p.lat != null) ? { lat: p.lat, lng: p.lng } : null; }
  function _stations() { return window.MaptripStationsData || []; }

  function _nomi(q, limit) {
    var url = GEO + '?format=jsonv2&limit=' + (limit || 1) + '&countrycodes=tw&accept-language=zh-TW&q=' + encodeURIComponent(q);
    var me = _me();
    if (me) url += '&viewbox=' + [me.lng - 0.4, me.lat + 0.4, me.lng + 0.4, me.lat - 0.4].map(function (x) { return x.toFixed(3); }).join(',');
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timedOut = false;
    var timer = setTimeout(function () { timedOut = true; if (ctrl) ctrl.abort(); }, 15000);
    var opt = {}; if (ctrl) opt.signal = ctrl.signal;
    return fetch(url, opt).then(function (r) {
      clearTimeout(timer); if (!r || !r.ok) throw new Error('http' + (r && r.status)); return r.json();
    }).catch(function (e) {
      clearTimeout(timer);
      var m = String(e && e.message || '');
      var why = timedOut ? 'timeout' : /^http/.test(m) ? m : 'net';
      try { if (typeof window.__mtLog === 'function') window.__mtLog('addr:fail ' + why); } catch (_) {}
      return null;                                     // null＝連線失敗；[]＝真的查無結果（兩者要分開提示）
    });
  }
  function _wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // 依序試各種寫法（Nominatim 規範每秒 ≤1 次）；回 {list, approx, fail}
  function _nomiSmart(q, limit) {
    var vs = _variants(q), i = 0, anyOk = false;
    function next() {
      if (i >= vs.length) return Promise.resolve({ list: [], approx: false, fail: !anyOk });
      var v = vs[i++];
      return (i > 1 ? _wait(1100) : Promise.resolve()).then(function () { return _nomi(v.q, limit); }).then(function (arr) {
        if (arr) anyOk = true;
        if (arr && arr.length) return { list: arr, approx: v.approx, fail: false };
        if (!arr && i === 1) return { list: [], approx: false, fail: true };   // 第一個就連不上＝不用再試
        return next();
      });
    }
    return next();
  }
  // 對外（預約導航也用）：先看是不是車站，再 Nominatim 多寫法；回 Nominatim 格式陣列，null＝連線失敗
  function geocode(q) {
    var st = stationMatches(q, _me(), _stations(), 1);
    if (st.length && st[0].score >= 3) return Promise.resolve([{ lat: st[0].lat, lon: st[0].lng, display_name: st[0].name }]);
    return _nomiSmart(q, 1).then(function (r) { return r.fail ? null : r.list; });
  }

  // 附近店家／地標：Overpass 名稱搜尋（目前位置 20 公里內）
  var OVP = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
             'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  function _reEsc(t) { return t.replace(/[\\^$.*+?()[\]{}|"]/g, ''); }
  function _ovpBody(q, me) {
    var t = _reEsc(String(q).trim()); if (t.length < 2 || !me) return null;
    return '[out:json][timeout:8];nwr["name"~"' + t + '"](around:20000,' + me.lat.toFixed(5) + ',' + me.lng.toFixed(5) + ');out center 30;';
  }
  function _ovpParse(json, me) {
    var out = [];
    ((json && json.elements) || []).forEach(function (e) {
      var tg = e.tags || {}, lat = e.lat != null ? e.lat : e.center && e.center.lat, lng = e.lon != null ? e.lon : e.center && e.center.lon;
      if (!tg.name || lat == null || lng == null) return;
      if (tg.highway && !/bus_stop/.test(tg.highway)) return;              // 路名交給 Nominatim
      var sub = [tg['addr:city'], tg['addr:district'], tg['addr:street'], tg['addr:housenumber'] && tg['addr:housenumber'] + '號']
        .filter(Boolean).join('');
      var r = { kind: 'poi', name: tg.name, sub: sub, lat: +lat, lng: +lng };
      if (me) r.d = _hav(me, r);
      out.push(r);
    });
    out.sort(function (a, b) { return (a.d || 0) - (b.d || 0); });
    return out;
  }
  function _overpass(q, me) {
    var body = _ovpBody(q, me); if (!body) return Promise.resolve([]);
    return new Promise(function (resolve) {
      var left = OVP.length, done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve([]); } }, 9000);
      OVP.forEach(function (u) {
        fetch(u, { method: 'POST', body: 'data=' + encodeURIComponent(body), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
          .then(function (r) { if (!r.ok) throw 0; return r.json(); })
          .then(function (j) { if (!done) { done = true; clearTimeout(timer); resolve(_ovpParse(j, me)); } })
          .catch(function () { if (--left <= 0 && !done) { done = true; clearTimeout(timer); resolve([]); } });
      });
    });
  }

  // 最近搜尋（本機）
  var HIST = 'mt_addr_hist';
  function _hist() { try { return JSON.parse(localStorage.getItem(HIST) || '[]') || []; } catch (_) { return []; } }
  function _remember(r) {
    try {
      var h = _hist().filter(function (o) { return o.name !== r.name; });
      h.unshift({ name: r.name, sub: r.sub || '', lat: r.lat, lng: r.lng, q: r.q || r.name });
      localStorage.setItem(HIST, JSON.stringify(h.slice(0, 8)));
    } catch (_) {}
  }
  // 打字時的建議（只用本機：最近搜尋＋車站）
  function suggest(q) {
    var me = _me(), t = _norm(q), out = [];
    _hist().forEach(function (h) {
      if (!t || _norm(h.name).indexOf(t) >= 0 || _norm(h.q).indexOf(t) >= 0) {
        var r = { kind: 'hist', name: h.name, sub: h.sub, lat: h.lat, lng: h.lng, q: h.q };
        if (me) r.d = _hav(me, r); out.push(r);
      }
    });
    out = out.slice(0, t ? 3 : 6);
    if (t) stationMatches(q, me, _stations(), 6).forEach(function (s) {
      if (!out.some(function (o) { return o.name === s.name && _hav(o, s) < 300; })) out.push(s);
    });
    return out;
  }
  function _dedupe(list) {
    var out = [];
    list.forEach(function (r) {
      if (!out.some(function (o) { return _hav(o, r) < 80 && (o.name === r.name || _norm(o.name).indexOf(_norm(r.name)) >= 0); })) out.push(r);
    });
    return out;
  }

  var CSS =
    '#mt-addr-bd{position:fixed;inset:0;z-index:19994;background:rgba(0,0,0,.25);opacity:0;pointer-events:none;transition:opacity .2s;}' +
    '#mt-addr-bd.on{opacity:1;pointer-events:auto;}' +
    '#mt-addr{position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top) + 54px);z-index:19995;' +
      'transform:translateY(-16px);opacity:0;transition:transform .2s ease,opacity .2s ease;pointer-events:none;}' +
    '#mt-addr.on{transform:none;opacity:1;pointer-events:auto;}' +
    '#mt-addr .in{max-width:520px;margin:0 auto;background:#fff;border-radius:14px;padding:10px;' +
      'box-shadow:0 6px 24px rgba(0,0,0,.22);display:flex;gap:8px;align-items:center;}' +
    '#mt-addr input{flex:1;min-width:0;border:1px solid #e2e6ea;border-radius:10px;padding:11px 12px;' +
      'font:inherit;font-size:16px;background:#fff;color:#1a1a1a;outline:none;}' +
    '#mt-addr input:focus{border-color:#1a73e8;}' +
    '#mt-addr .go{border:none;background:#1a73e8;color:#fff;font:inherit;font-size:16px;font-weight:600;' +
      'padding:11px 16px;border-radius:10px;cursor:pointer;flex:none;}' +
    '#mt-addr .sg{max-width:540px;margin:6px auto 0;background:#fff;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.22);' +
      'overflow:auto;max-height:calc(100dvh - env(safe-area-inset-top) - 200px);display:none;}' +
    '#mt-addr .sg.on{display:block;}' +
    '#mt-addr .sg .it{display:flex;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid #eef0f2;cursor:pointer;}' +
    '#mt-addr .sg .it:last-child{border-bottom:none;}' +
    '#mt-addr .sg .ic{font-size:20px;width:26px;text-align:center;flex:none;}' +
    '#mt-addr .sg .tx{flex:1;min-width:0;}' +
    '#mt-addr .sg .nm{font-size:16px;color:#1a1a1a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
    '#mt-addr .sg .sb{font-size:12.5px;color:#70757a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
    '#mt-addr .sg .dk{font-size:12.5px;color:#70757a;flex:none;}' +
    '#mt-addr .sg .msg{padding:12px 14px;color:#70757a;font-size:14px;}' +
    '#mt-addr .sg .it.gg .nm{color:#1a73e8;}' +
    '.mt-addr-pin{width:22px;height:22px;border-radius:50%;background:#d93025;border:3px solid #fff;' +
      'box-shadow:0 1px 5px rgba(0,0,0,.45);}' +
    '@media (prefers-color-scheme: dark){#mt-addr .in{background:#1c2024;}' +
      '#mt-addr input{background:#12161a;color:#e8eaed;border-color:#2a2f34;}' +
      '#mt-addr .sg{background:#1c2024;}#mt-addr .sg .it{border-color:#2a2f34;}#mt-addr .sg .nm{color:#e8eaed;}' +
      '#mt-addr .sg .it.gg .nm{color:#8ab4f8;}}';

  var _dom = null, _marker = null, _busy = false;
  function _ensure() {
    if (_dom) return _dom;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    var bd = document.createElement('div'); bd.id = 'mt-addr-bd';
    var box = document.createElement('div'); box.id = 'mt-addr';
    box.innerHTML = '<div class="in"><input id="mt-addr-i" type="search" enterkeyhint="search" ' +
                    'placeholder="輸入地址或地點名稱…" autocomplete="off"><button class="go" id="mt-addr-go">搜尋</button></div>' +
                    '<div class="sg" id="mt-addr-sg"></div>';
    document.body.appendChild(bd); document.body.appendChild(box);
    _dom = { bd: bd, box: box, input: box.querySelector('#mt-addr-i'), go: box.querySelector('#mt-addr-go'),
             sg: box.querySelector('#mt-addr-sg') };
    _dom.input.addEventListener('input', function () { _showList(suggest(_dom.input.value), _dom.input.value, false); });
    _dom.sg.addEventListener('click', function (e) {
      var it = e.target.closest && e.target.closest('.it'); if (!it) return;
      var r = _rows[+it.getAttribute('data-i')]; if (r) pick(r);
    });
    bd.addEventListener('click', close);
    _dom.go.addEventListener('click', submit);
    _dom.input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    return _dom;
  }

  // opts.nav＝查到後直接開導航選單（「開始」後選單的「搜尋地址並導航」，v1.1.488）
  var _navMode = false;
  function open(opts) {
    _navMode = !!(opts && opts.nav);
    var d = _ensure();
    d.input.placeholder = _navMode ? '要導航去哪？輸入地址或地點' : '輸入地址或地點名稱…';
    d.go.textContent = _navMode ? '導航' : '搜尋';
    d.bd.classList.add('on'); d.box.classList.add('on');
    _showList(suggest(d.input.value), d.input.value, false);
    try { d.input.focus(); } catch (_) {}
  }
  function close() { _seqN++; _busy = false; if (_dom) { _dom.bd.classList.remove('on'); _dom.box.classList.remove('on'); _dom.sg.classList.remove('on'); } }

  function dropMarker(lat, lng, name) {
    var m = gmap(); if (!m || !window.L) return;
    if (_marker) { try { m.removeLayer(_marker); } catch (_) {} _marker = null; }
    var icon = L.divIcon({ className: 'mt-addr-pinwrap', html: '<div class="mt-addr-pin"></div>', iconSize: [26, 26], iconAnchor: [13, 13] });
    _marker = L.marker([lat, lng], { icon: icon });
    _marker.addTo(m);
    function nav() { if (window.MaptripNav) MaptripNav.open(name, lat, lng); }
    if (typeof _marker.on === 'function') { _marker.on('click', nav); }
    else if (_marker.getElement) { var el = _marker.getElement(); if (el) el.addEventListener('click', nav); }
  }

  // 建議／結果清單
  var _rows = [];
  var ICON = { station: '🚉', hist: '🕘', poi: '📍', addr: '📍', google: '🔎' };
  function _esc(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function _showList(rows, q, final, msg, googleFirst) {
    if (!_dom) return;
    rows = (rows || []).slice();
    q = String(q || '').trim();
    if (final && q) rows[googleFirst ? 'unshift' : 'push']({ kind: 'google', name: (_navMode ? '交給 Google 地圖導航「' : '用 Google 地圖找「') + q + '」', sub: 'Google 認得門牌號碼', q: q });
    _rows = rows;
    var h = '';
    if (msg) h += '<div class="msg">' + _esc(msg) + '</div>';
    rows.forEach(function (r, i) {
      var sub = r.kind === 'station' ? r.sub : r.sub || '';
      h += '<div class="it' + (r.kind === 'google' ? ' gg' : '') + '" data-i="' + i + '"><div class="ic">' + (ICON[r.kind] || '📍') + '</div>' +
        '<div class="tx"><div class="nm">' + _esc(r.name) + '</div>' + (sub ? '<div class="sb">' + _esc(sub) + '</div>' : '') + '</div>' +
        (r.d != null ? '<div class="dk">' + _fmtKm(r.d) + '</div>' : '') + '</div>';
    });
    _dom.sg.innerHTML = h;
    _dom.sg.classList.toggle('on', !!h);
  }

  function pick(r) {
    if (r.kind === 'google') {
      var u = _navMode ? 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(r.q) + '&travelmode=driving'
                       : 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(r.q);
      try { window.open(u, '_blank'); } catch (_) {}
      try { if (typeof window.__mtLog === 'function') window.__mtLog('addr:google'); } catch (_) {}
      close(); return;
    }
    var lat = +r.lat, lng = +r.lng; if (!isFinite(lat) || !isFinite(lng)) return;
    _remember(r);
    close();
    var m = gmap();
    if (m) { try { m.setView([lat, lng], 16); } catch (_) { try { m.panTo([lat, lng]); } catch (e) {} } }
    var q = r.q || r.name;
    if (_navMode && window.MaptripNav) { MaptripNav.open(r.name, lat, lng, r.approx ? '找不到門牌，MapTrip 路線先帶到路段；Google 用完整地址導航' : '', q); return; }
    dropMarker(lat, lng, r.name);
    say('已跳到：' + r.name + '（點紅色標記可導航）');
  }

  function submit() {
    if (_busy) return;
    var q = (_dom && _dom.input.value || '').trim();
    if (!q) { try { _dom.input.focus(); } catch (_) {} return; }
    _busy = true;
    var me = _me(), local = stationMatches(q, me, _stations(), 6);
    _showList(local, q, false, '搜尋中…');
    var seq = ++_seqN;
    var isAddr = /[0-9０-９]+(之[0-9０-９]+)?號/.test(q);                // 有門牌：店家搜尋沒意義、Google 最準
    Promise.all([_nomiSmart(q, 5), isAddr ? Promise.resolve([]) : _overpass(q, me)]).then(function (res) {
      _busy = false;
      if (seq !== _seqN || !_dom) return;
      var nm = res[0], ov = res[1];
      var nlist = (nm.list || []).map(function (x) {
        var r = { kind: 'addr', name: _short(x.display_name), sub: String(x.display_name || '').split(',').slice(2, 5).join(' ').trim(),
                  lat: +x.lat, lng: +x.lon, approx: nm.approx, q: nm.approx ? q : _short(x.display_name) };
        if (nm.approx) r.sub = '約略位置（路段）' + (r.sub ? '・' + r.sub : '');
        if (me) r.d = _hav(me, r); return r;
      });
      var rows = _dedupe(local.filter(function (s) { return s.score >= 2; }).concat(ov.slice(0, 8), nlist, local.filter(function (s) { return s.score < 2; })));
      try { if (typeof window.__mtLog === 'function') window.__mtLog('addr:search st' + local.length + ' ov' + ov.length + ' nm' + nlist.length + (nm.fail ? ' fail' : '')); } catch (_) {}
      var msg = rows.length ? '' : nm.fail ? '地址服務暫時無法連線，可以直接交給 Google' : '找不到「' + q + '」，可以換個關鍵字，或直接交給 Google';
      _showList(rows, q, true, msg, isAddr);
    }).catch(function () { _busy = false; _showList(local, q, true, '搜尋失敗，稍後再試'); });
  }
  var _seqN = 0;

  window.MaptripAddr = { open: open, close: close, submit: submit, geocode: geocode, _short: _short,
    suggest: suggest, pick: pick, stationMatches: stationMatches, _variants: _variants, _core: _core,
    _ovpParse: _ovpParse, _ovpBody: _ovpBody };
})();
