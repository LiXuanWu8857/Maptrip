// ===== App 內路線預覽（MaptripRoute，v1.1.486）=====
// 使用者需求（2026-12-11）：導航交給 Google，但想在 MapTrip 裡也「看得到導航」：
//   地圖上畫出到目的地的路線＋上方橫幅顯示「下一個轉彎／剩餘公里／剩餘分鐘／預計到達」。
// 做法：
//   - 路線來源＝OSRM 公開伺服器 /route（貼路已在用；免費免金鑰）。沒有即時路況 → 時間以 Google 為準。
//   - 進度：每 2 秒讀 __mtLive.pos（不碰 app.js 的 GPS 熱路徑），投影到路線上算剩餘距離/時間/下一步。
//   - 偏離路線（離路線 >60m 連續 3 次）→ 重算（最少隔 20 秒）。到達 60m 內 → 收掉。
//   - App 在背景時 iOS 暫停 JS ＝不更新；回前景立刻更新一次。
//   - 存 localStorage（3 小時內有效），WKWebView 被系統砍掉重開後接回。
// 入口：MaptripNav（地圖點位／搜尋地址／附近）與 MaptripBooking.navigate（預約卡）在跳 Google 時順便呼叫 start()。
(function () {
  'use strict';
  var global = window;

  var OSRM = 'https://router.project-osrm.org/route/v1/driving/';
  var KEY = 'mt_route_guide';
  var TTL_MS = 3 * 3600 * 1000;
  var TICK_MS = 2000;
  var OFF_M = 60, OFF_N = 3, REROUTE_GAP_MS = 20000, ARRIVE_M = 60;

  // ---------- 純函式 ----------
  var R = 6371000;
  function dist(a, b) {
    var p1 = a.lat * Math.PI / 180, p2 = b.lat * Math.PI / 180;
    var dp = p2 - p1, dl = (b.lng - a.lng) * Math.PI / 180;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  // 點 p 投影到線段 a-b（區域平面近似）→ { t:0..1, d:公尺 }
  function projSeg(p, a, b) {
    var k = Math.cos(p.lat * Math.PI / 180);
    var ax = a.lng * k, ay = a.lat, bx = b.lng * k, by = b.lat, px = p.lng * k, py = p.lat;
    var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    var t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    var q = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    return { t: t, d: dist(p, q) };
  }

  function fmtDist(m) {
    m = Math.max(0, m || 0);
    if (m < 1000) return (m < 100 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50) + ' 公尺';
    return (m < 10000 ? (Math.round(m / 100) / 10).toFixed(1) : Math.round(m / 1000)) + ' 公里';
  }
  function fmtMin(s) {
    var m = Math.max(1, Math.round((s || 0) / 60));
    if (m < 60) return m + ' 分';
    return Math.floor(m / 60) + ' 小時 ' + (m % 60) + ' 分';
  }
  function fmtClock(ms) {
    var d = new Date(ms);
    var h = d.getHours(), mi = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi;
  }

  var MOD = {
    'uturn': '迴轉', 'sharp right': '向右急轉', 'right': '右轉', 'slight right': '靠右',
    'straight': '直行', 'slight left': '靠左', 'left': '左轉', 'sharp left': '向左急轉'
  };
  function _road(step) {
    var n = (step && step.name) || '', r = (step && step.ref) || '';
    if (n && r && n.indexOf(r) < 0) return n + '（' + r + '）';
    return n || r || '';
  }
  // OSRM step → 中文指示（短句）
  function instruction(step) {
    if (!step || !step.maneuver) return '';
    var m = step.maneuver, type = m.type || '', mod = MOD[m.modifier] || '';
    var road = _road(step), to = road ? ' ' + road : '';
    var dest = step.destinations ? String(step.destinations).split(',')[0].trim() : '';
    switch (type) {
      case 'depart': return road ? '沿' + to + ' 出發' : '出發';
      case 'arrive': return '抵達目的地';
      case 'merge': return '匯入' + (to || ' 主線');
      case 'on ramp': return (m.modifier && /left/.test(m.modifier) ? '靠左' : m.modifier && /right/.test(m.modifier) ? '靠右' : '') +
                              '上匝道' + (dest ? ' 往' + dest : to);
      case 'off ramp': return (m.modifier && /left/.test(m.modifier) ? '靠左' : '靠右') + '下匝道' + (dest ? ' 往' + dest : to);
      case 'fork': return '岔路' + (m.modifier && /left/.test(m.modifier) ? '靠左' : '靠右') + (dest ? ' 往' + dest : to);
      case 'roundabout': case 'rotary':
        return '進入圓環' + (m.exit ? '，第 ' + m.exit + ' 個出口' : '') + (road ? ' 往' + road : '');
      case 'exit roundabout': case 'exit rotary': return '駛出圓環' + to;
      case 'continue': case 'new name':
        if (!mod || mod === '直行') return '繼續直行' + to;
        return mod + to;
      default: // turn, end of road, notification, roundabout turn
        return (mod || '繼續') + to;
    }
  }
  function arrow(step) {
    var m = step && step.maneuver; if (!m) return '⬆';
    if (m.type === 'arrive') return '🏁';
    if (m.type === 'roundabout' || m.type === 'rotary') return '⟳';
    var mod = m.modifier || '';
    if (mod === 'uturn') return '↩';
    if (/left/.test(mod)) return mod === 'slight left' ? '↖' : '←';
    if (/right/.test(mod)) return mod === 'slight right' ? '↗' : '→';
    return '⬆';
  }

  // OSRM 回應 → 內部路線模型 { pts:[{lat,lng}], cum:[m], dur:[s 累計], total, totalDur, steps:[{i,text,arrow,at}] }
  function parseRoute(json) {
    var rt = json && json.routes && json.routes[0];
    if (!rt || !rt.geometry || !rt.geometry.coordinates || rt.geometry.coordinates.length < 2) return null;
    var pts = rt.geometry.coordinates.map(function (c) { return { lat: c[1], lng: c[0] }; });
    var cum = [0];
    for (var i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
    var total = cum[cum.length - 1];
    var totalDur = +rt.duration || 0;
    // 每點累計時間：用 annotation.duration（有就用），否則按距離比例
    var durA = [];
    var ann = [];
    (rt.legs || []).forEach(function (lg) { if (lg.annotation && lg.annotation.duration) ann = ann.concat(lg.annotation.duration); });
    if (ann.length === pts.length - 1) {
      durA.push(0); for (var j = 0; j < ann.length; j++) durA.push(durA[j] + (+ann[j] || 0));
      if (!totalDur) totalDur = durA[durA.length - 1];
    } else {
      for (var k = 0; k < pts.length; k++) durA.push(total > 0 ? totalDur * cum[k] / total : 0);
    }
    // 轉彎點：找每個 maneuver.location 在路線上的最近點（往前搜尋、單調遞增）
    var steps = [], from = 0;
    (rt.legs || []).forEach(function (lg) {
      (lg.steps || []).forEach(function (st) {
        if (!st.maneuver || !st.maneuver.location) return;
        var loc = { lat: st.maneuver.location[1], lng: st.maneuver.location[0] };
        var best = from, bd = Infinity;
        for (var q = from; q < pts.length; q++) {
          var d = dist(loc, pts[q]);
          if (d < bd) { bd = d; best = q; }
          if (bd < 1 && q > from + 2) break;
        }
        from = best;
        if (st.maneuver.type === 'depart') return;
        // 途經點的 arrive（非最後一段）改成「抵達途經點」
        steps.push({ i: best, at: cum[best], text: instruction(st), arrow: arrow(st), type: st.maneuver.type });
      });
    });
    // 中途 arrive 換字
    for (var s = 0; s < steps.length - 1; s++) if (steps[s].type === 'arrive') { steps[s].text = '抵達途經點'; steps[s].arrow = '📍'; }
    return { pts: pts, cum: cum, dur: durA, total: total, totalDur: totalDur, steps: steps };
  }

  // 目前位置在路線上的進度。hint＝上次的段索引（只在附近搜尋＋全段後備，避免來回路線跳錯段）
  function progress(route, pos, hint) {
    if (!route || !pos) return null;
    var n = route.pts.length, best = -1, bd = Infinity, bt = 0;
    function scan(a, b) {
      for (var i = Math.max(0, a); i < Math.min(n - 1, b); i++) {
        var r = projSeg(pos, route.pts[i], route.pts[i + 1]);
        if (r.d < bd) { bd = r.d; best = i; bt = r.t; }
      }
    }
    if (hint != null && hint >= 0) scan(hint - 3, hint + 60);
    if (best < 0 || bd > OFF_M) scan(0, n - 1);
    if (best < 0) return null;
    var segLen = route.cum[best + 1] - route.cum[best];
    var along = route.cum[best] + segLen * bt;
    var segDur = route.dur[best + 1] - route.dur[best];
    var doneDur = route.dur[best] + segDur * bt;
    var next = null, nextIdx = -1;
    for (var s = 0; s < route.steps.length; s++) if (route.steps[s].at > along + 5) { next = route.steps[s]; nextIdx = s; break; }
    var a = route.pts[best], b = route.pts[best + 1];
    return {
      seg: best, off: bd, at: { lat: a.lat + (b.lat - a.lat) * bt, lng: a.lng + (b.lng - a.lng) * bt },
      remain: Math.max(0, route.total - along),
      remainDur: Math.max(0, route.totalDur - doneDur),
      next: next, nextIdx: nextIdx, along: along, nextIn: next ? Math.max(0, next.at - along) : 0
    };
  }

  function buildUrl(from, stops) {
    var cs = [from].concat(stops).map(function (p) { return (+p.lng).toFixed(6) + ',' + (+p.lat).toFixed(6); }).join(';');
    return OSRM + cs + '?overview=full&geometries=geojson&steps=true&annotations=duration';
  }

  // ---------- 狀態 ----------
  var _st = null;      // { stops:[{lat,lng}], name, route, t0, seg, offN, lastReroute }
  var _timer = null, _busy = false, _dom = null, _line = null, _lineBg = null, _destMk = null, _seq = 0;

  function _log(m) { try { if (typeof global.__mtLog === 'function') global.__mtLog('route:' + m); } catch (_) {} }
  function _toast(m) { try { if (global.toast) global.toast(m); } catch (_) {} }
  function _map() { return global.__mtLive && global.__mtLive.map; }
  function _pos() { var p = global.__mtLive && global.__mtLive.pos; return (p && p.lat != null) ? { lat: p.lat, lng: p.lng } : null; }

  function _save() {
    try {
      if (!_st) { localStorage.removeItem(KEY); return; }
      localStorage.setItem(KEY, JSON.stringify({ stops: _st.stops, name: _st.name, t0: _st.t0 }));
    } catch (_) {}
  }

  function _fetch(from) {
    var url = buildUrl(from, _st.stops);
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 15000);
    var opt = {}; if (ctrl) opt.signal = ctrl.signal;
    return fetch(url, opt).then(function (r) {
      clearTimeout(timer); if (!r || !r.ok) throw new Error('http' + (r && r.status)); return r.json();
    }, function (e) { clearTimeout(timer); throw e; });
  }

  function _route(reason) {
    if (!_st || _busy) return Promise.resolve(false);
    var from = _pos();
    if (!from) { _render(); return Promise.resolve(false); }
    _busy = true; _st.lastReroute = Date.now();
    var seq = ++_seq;
    return _fetch(from).then(function (json) {
      _busy = false;
      if (!_st || seq !== _seq) return false;
      var rt = parseRoute(json);
      if (!rt) { _log('noroute ' + (json && json.code)); _st.err = '找不到路線'; _render(); return false; }
      _st.route = rt; _st.seg = 0; _st.offN = 0; _st.err = '';
      _log((reason || 'ok') + ' ' + Math.round(rt.total) + 'm');
      _draw(); _tick();
      return true;
    }).catch(function (e) {
      _busy = false;
      if (!_st || seq !== _seq) return false;
      _log('fail ' + String(e && e.message || e).slice(0, 40));
      _st.err = '路線服務暫時連不上'; _render();
      return false;
    });
  }

  function _removeLayers() {
    var m = _map();
    [_line, _lineBg, _destMk].forEach(function (l) { if (l && m) { try { m.removeLayer(l); } catch (_) {} } });
    _line = _lineBg = _destMk = null;
  }
  function _draw() {
    var m = _map(); if (!m || !global.L || !_st || !_st.route) return;
    var lls = _st.route.pts.map(function (p) { return [p.lat, p.lng]; });
    if (_line) { try { _lineBg.setLatLngs(lls); _line.setLatLngs(lls); } catch (_) {} }
    else {
      try {
        _lineBg = L.polyline(lls, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(m);
        _line = L.polyline(lls, { color: '#1a73e8', weight: 6, opacity: 0.9, interactive: false }).addTo(m);
      } catch (_) {}
    }
    if (!_destMk) {
      var d = _st.stops[_st.stops.length - 1];
      try {
        var icon = L.divIcon({ className: 'mt-rg-destwrap', html: '<div class="mt-rg-dest">🏁</div>', iconSize: [28, 28], iconAnchor: [14, 26] });
        _destMk = L.marker([d.lat, d.lng], { icon: icon }).addTo(m);
      } catch (_) {}
    }
  }

  var CSS =
    '#mt-rg{position:fixed;left:10px;right:10px;top:calc(env(safe-area-inset-top,0px) + 90px);z-index:17;' +
      'max-width:520px;margin:0 auto;display:none;border-radius:14px;overflow:hidden;' +
      'box-shadow:0 4px 16px rgba(0,0,0,.22);font-family:inherit;}' +
    '#mt-rg.on{display:block;}' +
    '#mt-rg .nx{display:flex;align-items:center;gap:10px;background:#1a73e8;color:#fff;padding:9px 40px 9px 12px;position:relative;}' +
    '#mt-rg .ar{font-size:28px;line-height:1;min-width:30px;text-align:center;}' +
    '#mt-rg .nd{font-size:19px;font-weight:700;line-height:1.15;}' +
    '#mt-rg .nt{font-size:14px;line-height:1.25;opacity:.95;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
    '#mt-rg .tx{flex:1;min-width:0;}' +
    '#mt-rg .nx.peek{background:#5f6368;}' +
    '#mt-rg .dots{position:absolute;left:0;right:0;bottom:3px;text-align:center;font-size:0;line-height:0;pointer-events:none;}' +
    '#mt-rg .dots i{display:inline-block;width:5px;height:5px;border-radius:50%;background:rgba(255,255,255,.45);margin:0 2px;}' +
    '#mt-rg .dots i.on{background:#fff;}' +
    '#mt-rg .x{position:absolute;right:4px;top:50%;transform:translateY(-50%);background:none;border:none;color:#fff;' +
      'font-size:20px;width:34px;height:34px;cursor:pointer;opacity:.9;}' +
    '#mt-rg .sm{display:flex;gap:10px;align-items:baseline;background:rgba(255,255,255,.96);color:#1a1a1a;padding:6px 12px;font-size:13.5px;}' +
    '#mt-rg .sm b{font-size:15px;}#mt-rg .sm .eta{color:#188038;font-weight:700;}' +
    '#mt-rg .sm .nm{margin-left:auto;color:#666;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:45%;}' +
    '#mt-rg .fin{display:none;width:100%;border:none;background:#d93025;color:#fff;font-size:16px;font-weight:700;' +
      'padding:10px 12px;cursor:pointer;font-family:inherit;}' +
    '#mt-rg.rec .fin{display:block;}' +
    '.mt-rg-destwrap{background:none;border:none;}.mt-rg-dest{font-size:22px;line-height:28px;text-align:center;' +
      'filter:drop-shadow(0 1px 2px rgba(0,0,0,.4));}' +
    '@media (prefers-color-scheme: dark){#mt-rg .sm{background:rgba(28,32,36,.96);color:#e8eaed;}' +
      '#mt-rg .sm .nm{color:#9aa0a6;}#mt-rg .sm .eta{color:#81c995;}}';

  function _ensureDom() {
    if (_dom) return _dom;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    var el = document.createElement('div'); el.id = 'mt-rg';
    el.innerHTML =
      '<div class="nx"><div class="ar" id="mt-rg-ar">⬆</div><div class="tx">' +
        '<div class="nd" id="mt-rg-nd"></div><div class="nt" id="mt-rg-nt"></div></div>' +
        '<button class="x" id="mt-rg-x" aria-label="結束路線">✕</button><div class="dots" id="mt-rg-dots"></div></div>' +
      '<div class="sm"><span><b id="mt-rg-rd"></b></span><span id="mt-rg-rt"></span>' +
        '<span class="eta" id="mt-rg-eta"></span><span class="nm" id="mt-rg-nm"></span></div>' +
      '<button class="fin" id="mt-rg-fin">✓ 完成行程</button>';
    document.body.appendChild(el);
    var d = {
      el: el, ar: el.querySelector('#mt-rg-ar'), nd: el.querySelector('#mt-rg-nd'), nt: el.querySelector('#mt-rg-nt'),
      rd: el.querySelector('#mt-rg-rd'), rt: el.querySelector('#mt-rg-rt'), eta: el.querySelector('#mt-rg-eta'),
      nm: el.querySelector('#mt-rg-nm'), x: el.querySelector('#mt-rg-x'), nx: el.querySelector('.nx'),
      dots: el.querySelector('#mt-rg-dots'), fin: el.querySelector('#mt-rg-fin')
    };
    d.fin.addEventListener('click', function (e) { e.stopPropagation(); finishTrip(); });
    d.x.addEventListener('click', function (e) { e.stopPropagation(); stop(); });
    // v1.1.488 左右滑看後面的轉彎（像 Google 地圖）：左滑＝下一個、右滑＝回來；點一下＝看整條路線。
    var sx = null, sy = 0, swiped = false;
    function down(x, y) { sx = x; sy = y; swiped = false; }
    function up(x, y) {
      if (sx == null) return;
      var dx = x - sx, dy = y - sy; sx = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.3) { swiped = true; peek(dx < 0 ? 1 : -1); }
    }
    d.nx.style.touchAction = 'pan-y';
    d.nx.addEventListener('touchstart', function (e) { var t = e.touches[0]; down(t.clientX, t.clientY); }, { passive: true });
    d.nx.addEventListener('touchend', function (e) { var t = e.changedTouches[0]; up(t.clientX, t.clientY); });
    d.nx.addEventListener('mousedown', function (e) { down(e.clientX, e.clientY); });
    d.nx.addEventListener('mouseup', function (e) { up(e.clientX, e.clientY); });
    el.addEventListener('click', function () { if (swiped) { swiped = false; return; } overview(); });
    _dom = d;
    return d;
  }

  function _render(pr) {
    if (!_st) return;
    var d = _ensureDom();
    d.el.classList.add('on');
    d.el.classList.toggle('rec', _recording());
    d.nm.textContent = _st.name || '';
    if (!_st.route) {
      d.ar.textContent = _st.err ? '⚠' : '⏳';
      d.nd.textContent = _st.err || '規劃路線中…';
      d.nt.textContent = _st.err ? '會自動再試；導航以 Google 為準' : (_pos() ? '' : '等待 GPS 定位');
      d.rd.textContent = ''; d.rt.textContent = ''; d.eta.textContent = '';
      return;
    }
    if (!pr) return;
    _st._lastPr = pr;
    var steps = _st.route.steps, k = _st.peek || 0;
    var shownIdx = pr.nextIdx >= 0 ? Math.min(pr.nextIdx + k, steps.length - 1) : -1;
    if (pr.nextIdx >= 0 && k > shownIdx - pr.nextIdx) k = _st.peek = shownIdx - pr.nextIdx;
    d.nx.classList.toggle('peek', k > 0);
    // 圓點：目前看的是第幾個轉彎（最多畫 8 點）
    var left = pr.nextIdx >= 0 ? steps.length - pr.nextIdx : 0, nDots = Math.min(left, 8);
    d.dots.innerHTML = nDots > 1 ? new Array(nDots + 1).join('<i></i>') : '';
    if (nDots > 1) { var on = d.dots.children[Math.min(k, nDots - 1)]; if (on) on.className = 'on'; }
    if (k > 0 && shownIdx >= 0) {
      var st = steps[shownIdx];
      d.ar.textContent = st.arrow;
      d.nd.textContent = fmtDist(Math.max(0, st.at - pr.along));
      d.nt.textContent = st.text;
    } else if (pr.next) {
      d.ar.textContent = pr.next.arrow;
      d.nd.textContent = fmtDist(pr.nextIn);
      d.nt.textContent = pr.next.text;
    } else {
      d.ar.textContent = '🏁'; d.nd.textContent = fmtDist(pr.remain); d.nt.textContent = '抵達目的地';
    }
    if ((_st.offN >= OFF_N || _busy) && !k) { d.nt.textContent = '已偏離路線，重新規劃中…'; }
    d.rd.textContent = '剩 ' + fmtDist(pr.remain);
    d.rt.textContent = '約 ' + fmtMin(pr.remainDur);
    d.eta.textContent = fmtClock(Date.now() + pr.remainDur * 1000) + ' 到';
  }

  function _tick() {
    if (!_st) return;
    _hideSaved();
    if (Date.now() - _st.t0 > TTL_MS) { stop(); return; }
    var pos = _pos();
    if (!_st.route) {
      _render();
      if (pos && !_busy && Date.now() - (_st.lastReroute || 0) > REROUTE_GAP_MS) _route('retry');
      return;
    }
    if (!pos) { _render(progress(_st.route, _st.route.pts[0], 0)); return; }
    var dest = _st.stops[_st.stops.length - 1];
    if (dist(pos, dest) < ARRIVE_M) { _toast('🏁 已到達：' + (_st.name || '目的地')); _log('arrive'); stop(); return; }
    var pr = progress(_st.route, pos, _st.seg);
    if (!pr) return;
    _st.seg = pr.seg;
    // 已經過的途經點 → 從 stops 拿掉（重算時不要繞回去）
    while (_st.stops.length > 1 && dist(pos, _st.stops[0]) < ARRIVE_M) _st.stops.shift(), _save();
    if (pr.off > OFF_M) _st.offN++; else _st.offN = 0;
    if (_st.offN >= OFF_N && !_busy && Date.now() - (_st.lastReroute || 0) > REROUTE_GAP_MS) _route('reroute');
    _trim(pr);
    _render(pr);
    _turnLook(pr);
  }

  // v1.1.489 靠近路口放平看路口、直線路段 3D（使用者：「先跟 Google 一樣，後續再調」）。
  // 下一個轉彎 ≤ NEAR_M 放平；過了路口（或下一個轉彎拉遠到 > FAR_M）回 3D。遲滯避免來回切。
  var NEAR_M = 150, FAR_M = 250;
  function turnFlat(prevFlat, nextIn, hasNext) {
    if (!hasNext) return false;
    if (nextIn <= NEAR_M) return true;
    if (nextIn > FAR_M) return false;
    return !!prevFlat;
  }
  function _turnLook(pr) {
    var T = global.MaptripTilt;
    if (!T || !T.setNavPitch || !global.MAPTRIP_GL || !_st) return;
    if (_st.peekView) return;   // 正在看後面的路口：維持平面，不跟著切
    var turning = !!(pr && pr.next && pr.next.type !== 'arrive');
    var flatNow = turnFlat(_st._flat, pr ? pr.nextIn : 1e9, turning);
    if (flatNow !== _st._flat) { _st._flat = flatNow; _log(flatNow ? 'flat' : 'tilt'); }
    try { T.setNavPitch(flatNow ? 0 : null); } catch (_) {}
  }

  // 走過的路線不再畫：線從目前位置（投影點）開始。只在偏離時保留整條（等重算）。
  function _trim(pr) {
    if (!_line || !_st || !_st.route || pr.off > OFF_M) return;
    var key = pr.seg + ':' + Math.round(pr.remain / 10);
    if (key === _st._trimKey) return;
    _st._trimKey = key;
    var lls = [[pr.at.lat, pr.at.lng]];
    for (var i = pr.seg + 1; i < _st.route.pts.length; i++) lls.push([_st.route.pts[i].lat, _st.route.pts[i].lng]);
    try { _lineBg.setLatLngs(lls); _line.setLatLngs(lls); } catch (_) {}
  }

  function _startTimer() {
    if (_timer) return;
    _timer = setInterval(function () { if (!document.hidden) _tick(); }, TICK_MS);
  }

  // 看後面第幾個轉彎（delta +1 下一個、-1 回來）；12 秒沒動作自動回到「下一個轉彎」
  var _peekTimer = null;
  function peek(delta) {
    if (!_st || !_st.route) return;
    _st.peek = Math.max(0, (_st.peek || 0) + delta);
    if (_peekTimer) clearTimeout(_peekTimer);
    if (_st.peek) _peekTimer = setTimeout(function () { if (_st) { _st.peek = 0; _render(_st._lastPr); _peekView(); } }, 12000);
    _render(_st._lastPr);
    _peekView();
  }

  // v1.1.489 左滑看後面的轉彎時，地圖同時移到那個路口（平面）；回到下一個轉彎＝恢復跟隨目前位置。
  var PEEK_ZOOM = 17;
  function _getFollow() { try { return typeof autoFollow !== 'undefined' && !!autoFollow; } catch (_) { return false; } }
  function _setFollow(on) { try { if (typeof setAutoFollow === 'function') setAutoFollow(on); } catch (_) {} }
  function _peekView() {
    var m = _map(); if (!m || !_st || !_st.route) return;
    var pr = _st._lastPr, steps = _st.route.steps, k = _st.peek || 0;
    var T = global.MaptripTilt;
    if (k > 0 && pr && pr.nextIdx >= 0) {
      var st = steps[Math.min(pr.nextIdx + k, steps.length - 1)];
      var pt = st && _st.route.pts[st.i]; if (!pt) return;
      if (!_st.peekView) { _st.peekView = { follow: _getFollow() }; _log('peek'); }
      _setFollow(false);
      if (T && T.setNavPitch && global.MAPTRIP_GL) { try { T.setNavPitch(0); } catch (_) {} }
      var z = PEEK_ZOOM; try { z = Math.max(m.getZoom(), PEEK_ZOOM); } catch (_) {}
      try { m.setView([pt.lat, pt.lng], z, { animate: true }); } catch (_) {}
      return;
    }
    if (!_st.peekView) return;
    var was = _st.peekView.follow; _st.peekView = null;
    _turnLook(pr);
    var pos = _pos();
    if (was) {
      _setFollow(true);
      if (pos) { try { m.panTo([pos.lat, pos.lng], { animate: true, duration: 0.6 }); } catch (_) {} }
    }
  }

  // v1.1.488 導航時隱藏地圖上已存的今日路線（app.js showTodayLayers；歷史檢視中不碰，交給它自己還原）
  function _browsing() { try { return typeof inBrowsingMode === 'function' && !!inBrowsingMode(); } catch (_) { return false; } }
  function _todayMode_() { try { return typeof _todayMode !== 'undefined' ? _todayMode : null; } catch (_) { return null; } }
  function _hideSaved() {
    if (_browsing() || typeof global.showTodayLayers !== 'function') return;
    if (_todayMode_() === 'normal') { try { global.showTodayLayers(false); } catch (_) {} }
  }
  function _showSaved() {
    if (_browsing() || typeof global.showTodayLayers !== 'function') return;
    if (_todayMode_() === 'hidden') { try { global.showTodayLayers(true); } catch (_) {} }
  }

  // v1.1.488 導航模式外觀（使用者：「像 Google 導航時改變地圖顯示型態」）：向量地圖自動 3D 傾斜，結束還原。
  // 原本就開 3D 的人不動；原本沒開的，結束時關回去（狀態記在 mt_route_tilt，WKWebView 被砍重開也能還原）。
  var TILT_KEY = 'mt_route_tilt';
  function _navLookOn() {
    var T = global.MaptripTilt;
    if (!T || !global.MAPTRIP_GL || T.isEnabled()) return;
    try { localStorage.setItem(TILT_KEY, '1'); } catch (_) {}
    try { T.setEnabled(true); } catch (_) {}
  }
  function _navLookOff() {
    var T = global.MaptripTilt, mine = false;
    try { mine = localStorage.getItem(TILT_KEY) === '1'; localStorage.removeItem(TILT_KEY); } catch (_) {}
    if (T && T.setNavPitch) { try { T.setNavPitch(null); } catch (_) {} }
    if (mine && T) { try { T.setEnabled(false); } catch (_) {} }
  }

  // v1.1.489 導航中「完成行程」：走原本結束流程（車資對話框）；車資存好 → 結束導航、離開導航模式。
  function _recording() {
    try { return typeof activeTrip !== 'undefined' && !!activeTrip; } catch (_) { return false; }
  }
  function finishTrip() {
    if (!_st) return false;
    if (!_recording()) { stop(); return false; }
    _st.finPending = true;
    _log('finish');
    try { (global.MaptripRecorder && MaptripRecorder.endTrip ? MaptripRecorder.endTrip : global.endTrip)(); } catch (e) { _log('finish fail'); }
    if (_dom) _dom.el.classList.remove('rec');
    return true;
  }
  // v1.1.500 行程完成頁按「繼續行程」：撤回「完成行程」，導航照跑、不要等車資存好就結束導航
  function onTripResumed() {
    if (!_st) return;
    _st.finPending = false;
    if (_dom) _dom.el.classList.toggle('rec', _recording());
  }
  // recorder.finalizeSavedTrip 存好車資後呼叫
  function onTripSaved() {
    if (_st && _st.finPending) { _log('finish done'); stop(); }
  }

  // ---------- 對外 ----------
  // stops：[{lat,lng}]（最後一個是目的地，其餘是途經點）或單一 {lat,lng}
  function start(stops, name) {
    if (!stops) return false;
    if (!Array.isArray(stops)) stops = [stops];
    stops = stops.filter(function (p) { return p && isFinite(+p.lat) && isFinite(+p.lng); })
                 .map(function (p) { return { lat: +p.lat, lng: +p.lng }; });
    if (!stops.length) return false;
    _removeLayers(); _seq++; _busy = false;
    _st = { stops: stops, name: name || '', route: null, t0: Date.now(), seg: 0, offN: 0, lastReroute: 0, err: '' };
    _save(); _render(); _startTimer(); _hideSaved(); _navLookOn();
    _log('start ' + stops.length);
    _route('start');
    return true;
  }
  function stop() {
    _seq++; _busy = false;
    var was = !!_st;
    if (_st && _st.peekView && _st.peekView.follow) _setFollow(true);
    _st = null; _save(); _removeLayers();
    if (was) { _showSaved(); _navLookOff(); }
    if (_peekTimer) { clearTimeout(_peekTimer); _peekTimer = null; }
    if (_timer) { clearInterval(_timer); _timer = null; }
    if (_dom) _dom.el.classList.remove('on');
  }
  function overview() {
    var m = _map(); if (!m || !_st || !_st.route || !global.L) return;
    var lls = _st.route.pts.map(function (p) { return [p.lat, p.lng]; });
    var pos = _pos(); if (pos) lls.push([pos.lat, pos.lng]);
    try { m.fitBounds(L.latLngBounds(lls), { paddingTopLeft: [40, 260], paddingBottomRight: [70, 150] }); } catch (_) {}
  }
  function restore() {
    try {
      var s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!s || !s.stops || !s.stops.length || Date.now() - (s.t0 || 0) > TTL_MS) { localStorage.removeItem(KEY); return false; }
      start(s.stops, s.name);
      if (_st) { _st.t0 = s.t0; _save(); }
      return true;
    } catch (_) { return false; }
  }

  document.addEventListener('visibilitychange', function () { if (!document.hidden && _st) setTimeout(_tick, 300); });
  // 開機後（地圖/定位就緒）接回上次的路線
  function _boot() {
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      if (_map() || tries > 30) { clearInterval(iv); if (_map()) restore(); }
    }, 1000);
  }
  if (document.readyState === 'complete') _boot(); else global.addEventListener('load', _boot);

  global.MaptripRoute = {
    start: start, stop: stop, overview: overview, restore: restore, peek: peek,
    finishTrip: finishTrip, onTripSaved: onTripSaved, onTripResumed: onTripResumed, turnFlat: turnFlat,
    active: function () { return !!_st; },
    _state: function () { return _st; },
    _tick: _tick,
    // 純函式（測試用）
    parseRoute: parseRoute, progress: progress, instruction: instruction, fmtDist: fmtDist,
    fmtMin: fmtMin, buildUrl: buildUrl, dist: dist
  };
})();
