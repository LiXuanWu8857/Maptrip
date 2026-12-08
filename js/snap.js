/* snap.js — OSRM 貼路（Map Matching /match + /route 後備）
 * 從 app.js 原封搬出 _sampleTrack / _snapSane / snapToRoads（邏輯逐字不變）。
 * 相依：MaptripGeoClean.cleanTrace（飄移群不進貼路）；內含與 app.js 相同的 haversine / calcTotalDist。
 * 診斷：沿用 window._snapErr（診斷模式顯示真正失敗原因；app.js retrySnapBacklog 讀取）。
 *
 * 心法（勿改，血淚）：OSRM 公開 /match 點數上限會變 → 自適應降階取樣 95→60→40→25；
 * 連 25 點也被拒 → 後備 /route 以途經點近似；貼路繞太遠（比原始長太多）＝飄點造成的假路線 → 棄用、保留原始軌跡。
 */
(function (global) {
  'use strict';

  function haversine(a, b) {
    var R = 6371000;
    var dLat = (b.lat - a.lat) * Math.PI / 180;
    var dLng = (b.lng - a.lng) * Math.PI / 180;
    var x = Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.pow(Math.sin(dLng / 2), 2);
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }
  function calcTotalDist(coords) {
    var d = 0;
    for (var i = 1; i < coords.length; i++) d += haversine(coords[i - 1], coords[i]);
    return d;
  }

  // 均勻取樣至最多 maxPts 點（step 用 ceil 才保證取樣後 ≤ maxPts；結尾補回真正的終點）
  function sampleTrack(coords, maxPts) {
    var pts = coords;
    if (pts.length > maxPts) {
      var step = Math.ceil(pts.length / maxPts);
      pts = coords.filter(function (_, i) { return i % step === 0; });
      if (pts.length >= maxPts) pts = pts.slice(0, maxPts - 1);
      if (pts[pts.length - 1] !== coords[coords.length - 1])
        pts.push(coords[coords.length - 1]);
    }
    return pts;
  }

  // 貼路結果健全性檢查：貼出來比原始軌跡長太多 → 必是飄點繞遠，棄用。
  function snapSane(result, coords, ratio, slack) {
    try {
      var raw = calcTotalDist(coords);
      return calcTotalDist(result) <= raw * (ratio || 1.4) + (slack || 500);
    } catch (_) { return true; }
  }

  // 點 p 到線段 a-b 的垂直距離（公尺，區域平面近似，短距離足夠準）
  function perpToSeg(p, a, b) {
    var kx = 111000 * Math.cos(a.lat * Math.PI / 180), ky = 111000;
    var ax = a.lng * kx, ay = a.lat * ky, bx = b.lng * kx, by = b.lat * ky, px = p.lng * kx, py = p.lat * ky;
    var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    var t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    var cx = ax + t * dx, cy = ay + t * dy;
    return Math.hypot(px - cx, py - cy);
  }

  // 貼路結果需「貼合原始軌跡」：任一貼路點離原始軌跡折線超過 maxDev（公尺）
  // ＝被貼到別條路／繞了街廓（例：走高架橋卻被貼到橋下平面繞一圈）→ 判為不可信、棄用。
  // 長度檢查（snapSane）抓不到「只繞一個街廓」的小繞路（總長沒超過 1.4×），故補這道偏離檢查。
  // 失效安全：棄用只是保留原始 GPS 軌跡（橋上/開闊路 ±3m 其實很準），絕不會憑空生出假路線。
  // 門檻 55m（原 90m）：90m 太鬆，市區「走直角卻被貼成小街廓繞一圈」的小繞路（bulge 常 40~80m）
  // 會漏網。收到 55m 後這類小繞路被判可疑、退回原始直角軌跡；寬馬路上道路中心線與 GPS 的正常
  // 偏移仍在容忍內（開闊路 GPS ±3~5m）。
  function snapNear(result, coords, maxDev) {
    try {
      maxDev = maxDev || 55;
      if (!result || result.length < 2 || !coords || coords.length < 2) return true;
      for (var i = 0; i < result.length; i++) {
        var best = Infinity, p = result[i];
        for (var k = 1; k < coords.length; k++) {
          var d = perpToSeg(p, coords[k - 1], coords[k]);
          if (d < best) { best = d; if (best <= maxDev) break; }   // 已夠近就不必掃完
        }
        if (best > maxDev) return false;
      }
      return true;
    } catch (_) { return true; }
  }

  // 慢速趟＝走路／登山（v1.1.472，使用者實例：12/3 瑞岩溪步道 4.9km/約 3 小時被貼到旁邊車道）。
  // OSRM 公開伺服器只有 driving（汽車）模式、不認得步道 → 慢速趟一律不貼路，保留清理過的原始軌跡。
  // 判準＝平均速度（總長／頭尾時間）< SLOW_KMH，且至少 MIN_SLOW_MS 長（太短的趟時間不準、不判）。
  // 計程車塞車平均也很少低於 6 km/h；就算誤判，後果只是顯示原始 GPS 軌跡（不會生出假路線）。
  var SLOW_KMH = 6, MIN_SLOW_MS = 5 * 60000;
  // meta＝{startTime,endTime}（可省略）：非今日的趟存檔時每點時間戳被丟掉，改用行程頭尾時間。
  function isSlowTrip(coords, meta) {
    function ok(x) { return typeof x === 'number' && isFinite(x); }
    try {
      if (!coords || coords.length < 2) return false;
      var a = coords[0].t, b = coords[coords.length - 1].t;
      if (!ok(a) || !ok(b)) { a = meta && meta.startTime; b = meta && meta.endTime; }
      if (!ok(a) || !ok(b)) return false;
      var ms = b - a;
      if (ms < MIN_SLOW_MS) return false;
      var kmh = (calcTotalDist(coords) / 1000) / (ms / 3600000);
      return kmh < SLOW_KMH;
    } catch (_) { return false; }
  }

  // 貼路結果「太短」＝只貼到一部分（/match 把貼不上的點丟掉、只回貼得上的那段；
  // 例：步道與車道只有一段靠近）→ 棄用。原本只擋「太長」。
  // 門檻保守：短於原始 50% 且少了 500m 以上才擋（原始 GPS 有抖動，貼路後略短是正常的）。
  function snapCovers(result, coords) {
    try {
      var raw = calcTotalDist(coords), got = calcTotalDist(result);
      return !(got < raw * 0.5 && raw - got > 500);
    } catch (_) { return true; }
  }

  function snapOk(out, coords, ratio, slack) {
    if (!snapSane(out, coords, ratio, slack)) { global._snapErr = '貼路繞遠(棄用)'; return false; }
    if (!snapNear(out, coords)) { global._snapErr = '貼路偏離軌跡(棄用)'; return false; }
    if (!snapCovers(out, coords)) { global._snapErr = '貼路太短(棄用)'; return false; }
    global._snapErr = null; return true;
  }

  async function snapToRoads(coords, meta) {
    if (coords.length < 2) return null;
    if (isSlowTrip(coords, meta)) { global._snapErr = '慢速(步行)不貼路'; return null; }
    coords = global.MaptripGeoClean.cleanTrace(coords);   // 飄移群不進貼路（否則被當必經點繞路、產生假路線）

    // OSRM 公開伺服器點數上限「會變」→ 被嫌太大就自動縮小取樣數再試。
    for (var mi = 0; mi < 4; mi++) {
      var maxPts = [95, 60, 40, 25][mi];
      var pts = sampleTrack(coords, maxPts);
      var coordStr = pts.map(function (c) { return c.lng + ',' + c.lat; }).join(';');
      var hasT = pts.every(function (c) { return typeof c.t === 'number' && isFinite(c.t); });
      var tsStr = hasT ? pts.map(function (c) { return Math.floor(c.t / 1000); }).join(';') : null;

      var attempts = [
        { r: 50, ts: !!tsStr },
        { r: 50, ts: false },
        { r: 30, ts: false }
      ];
      var tooBig = false;
      for (var ai = 0; ai < attempts.length; ai++) {
        var a = attempts[ai];
        var radii = pts.map(function () { return String(a.r); }).join(';');
        var tsParam = (a.ts && tsStr) ? ('&timestamps=' + tsStr) : '';
        var url = 'https://router.project-osrm.org/match/v1/driving/' + coordStr +
          '?radiuses=' + radii + tsParam + '&geometries=geojson&overview=full&annotations=false';
        try {
          var res = await fetch(url, { signal: AbortSignal.timeout(10000) });
          if (!res.ok) {
            var detail = '';
            try { var body = await res.json(); detail = body.code || body.message || ''; } catch (_) {}
            global._snapErr = 'HTTP' + res.status + (detail ? ':' + detail : '');
            if (/toobig/i.test(detail)) { tooBig = true; break; }
            continue;
          }
          var data = await res.json();
          if (data.code === 'Ok' && data.matchings && data.matchings.length) {
            var out = data.matchings.reduce(function (acc, m) {
              return acc.concat(m.geometry.coordinates.map(function (p) { return { lat: p[1], lng: p[0] }; }));
            }, []);
            if (snapOk(out, coords)) return out;
            continue;
          }
          global._snapErr = data.code || 'NoMatch';
        } catch (e) {
          global._snapErr = (e && e.name === 'TimeoutError') ? '逾時' : '網路錯誤';
          return null;
        }
      }
      if (!tooBig) return null;
    }
    // /match 連最小取樣都被拒 → 後備 /route（取樣點當途經點）
    try {
      var pts2 = sampleTrack(coords, 25);
      var coordStr2 = pts2.map(function (c) { return c.lng + ',' + c.lat; }).join(';');
      var url2 = 'https://router.project-osrm.org/route/v1/driving/' + coordStr2 +
        '?overview=full&geometries=geojson&steps=false&annotations=false';
      var res2 = await fetch(url2, { signal: AbortSignal.timeout(10000) });
      if (res2.ok) {
        var data2 = await res2.json();
        if (data2.code === 'Ok' && data2.routes && data2.routes.length) {
          var out2 = data2.routes[0].geometry.coordinates.map(function (p) { return { lat: p[1], lng: p[0] }; });
          if (snapOk(out2, coords, 1.2, 200)) return out2;
        }
      }
    } catch (_) {}
    return null;
  }

  global.MaptripSnap = {
    snapToRoads: snapToRoads,
    sampleTrack: sampleTrack,
    snapSane: snapSane,
    snapNear: snapNear,
    snapCovers: snapCovers,
    isSlowTrip: isSlowTrip,
    calcTotalDist: calcTotalDist
  };

})(typeof window !== 'undefined' ? window : globalThis);
