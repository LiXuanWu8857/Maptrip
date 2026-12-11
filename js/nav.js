// ===== 一鍵導航選單（MaptripNav）=====
// 點地圖上的站點/加油站/停車場 → 跳出「用 Google / Apple 導航」選單。
// 為什麼用通用網址（https）而非 App scheme：
//   - Google：maps/dir/?api=1 —— 有裝 Google Maps App 就開 App、沒裝就開網頁，永遠成立。
//   - Apple：maps.apple.com —— iOS 一律開 Apple 地圖。
//   兩者都不需要改 Info.plist 的 LSApplicationQueriesSchemes，也不必偵測有沒有裝。
// 開啟方式用 window.open(url,'_blank')：Capacitor WKWebView 對 _blank 會交給系統處理、
//   啟動對應地圖 App（若日後遇到 WKWebView 攔截，再於 native 委派放行；web 端邏輯不變）。
(function () {
  'use strict';

  // ---- 純函式：組導航網址（供測試）----
  // query（選填）＝使用者輸入的地址文字：有就讓 Google/Apple 自己查（台灣門牌比免費地理編碼準，v1.1.488）
  function googleUrl(lat, lng, query) {
    return 'https://www.google.com/maps/dir/?api=1&destination=' +
           encodeURIComponent(query || (lat + ',' + lng)) + '&travelmode=driving';
  }
  function appleUrl(lat, lng, query) {
    return 'https://maps.apple.com/?daddr=' + encodeURIComponent(query || (lat + ',' + lng)) + '&dirflg=d';
  }

  var CSS =
    '#mt-nav-bd{position:fixed;inset:0;background:rgba(0,0,0,.25);z-index:19998;opacity:0;' +
      'pointer-events:none;transition:opacity .2s;}' +
    '#mt-nav-bd.on{opacity:1;pointer-events:auto;}' +
    '#mt-nav{position:fixed;left:0;right:0;bottom:0;z-index:19999;transform:translateY(110%);' +
      'transition:transform .22s ease;}' +
    '#mt-nav.on{transform:translateY(0);}' +
    '#mt-nav .in{max-width:520px;margin:0 auto;background:#fff;border-radius:16px 16px 0 0;' +
      'padding:14px 16px calc(6px + env(safe-area-inset-bottom));box-shadow:0 -6px 24px rgba(0,0,0,.18);}' +
    '#mt-nav h3{font-size:15px;margin:0 0 3px;color:#1a1a1a;}' +
    '#mt-nav .note{font-size:12.5px;margin:0 0 8px;color:#188038;font-weight:600;}' +
    '#mt-nav .sub{font-size:12.5px;color:#666;margin:0 0 12px;}' +
    '#mt-nav button.nb{display:flex;align-items:center;gap:10px;width:100%;font:inherit;font-size:15px;' +
      'padding:13px 14px;border:1px solid #e2e6ea;background:#fff;color:#1a1a1a;border-radius:12px;' +
      'cursor:pointer;margin-bottom:9px;}' +
    '#mt-nav button.nb .ico{font-size:19px;}' +
    '#mt-nav button.cx{text-align:center;color:#666;background:none;border:none;font:inherit;font-size:14px;' +
      'width:100%;padding:6px 8px 2px;margin-top:2px;cursor:pointer;}' +
    '@media (prefers-color-scheme: dark){' +
      '#mt-nav .in{background:#1c2024;}#mt-nav h3{color:#e8eaed;}#mt-nav .sub{color:#9aa0a6;}' +
      '#mt-nav button.nb{background:#1c2024;color:#e8eaed;border-color:#2a2f34;}' +
      '#mt-nav button.cx{color:#9aa0a6;}}';

  var _dom = null;   // { bd, sheet, name, gBtn, aBtn }
  var _cur = null;   // { lat, lng, name }

  function _ensureDom() {
    if (_dom) return _dom;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

    var bd = document.createElement('div'); bd.id = 'mt-nav-bd';
    var sheet = document.createElement('div'); sheet.id = 'mt-nav';
    sheet.innerHTML =
      '<div class="in">' +
        '<h3 id="mt-nav-name">導航</h3>' +
        '<p class="note" id="mt-nav-note" style="display:none"></p>' +
        '<p class="sub">要用哪個 App 導航到這裡？</p>' +
        '<button class="nb" id="mt-nav-g"><span class="ico">🟢</span><b>Google 地圖</b></button>' +
        '<button class="nb" id="mt-nav-a"><span class="ico">🍎</span><b>Apple 地圖</b></button>' +
        '<button class="nb" id="mt-nav-m"><span class="ico">🗺️</span><b>只在 MapTrip 看路線</b></button>' +
        '<button class="cx" id="mt-nav-x">取消</button>' +
      '</div>';
    document.body.appendChild(bd);
    document.body.appendChild(sheet);

    var d = {
      bd: bd, sheet: sheet,
      name: sheet.querySelector('#mt-nav-name'),
      note: sheet.querySelector('#mt-nav-note'),
      gBtn: sheet.querySelector('#mt-nav-g'),
      aBtn: sheet.querySelector('#mt-nav-a'),
      mBtn: sheet.querySelector('#mt-nav-m'),
      xBtn: sheet.querySelector('#mt-nav-x')
    };
    bd.addEventListener('click', close);
    d.xBtn.addEventListener('click', close);
    d.gBtn.addEventListener('click', function () { _go(googleUrl); });
    d.aBtn.addEventListener('click', function () { _go(appleUrl); });
    d.mBtn.addEventListener('click', function () { _go(null); });
    _dom = d;
    return d;
  }

  // v1.1.486：跳外部導航時，MapTrip 同時畫路線＋剩餘距離/ETA（MaptripRoute）。builder=null＝只在 MapTrip 看
  function _go(builder) {
    if (!_cur) return;
    var c = _cur;
    if (builder) { try { window.open(builder(c.lat, c.lng, c.query), '_blank'); } catch (e) {} }
    try { if (window.MaptripRoute) MaptripRoute.start({ lat: c.lat, lng: c.lng }, c.name); } catch (e) {}
    close();
  }

  // 開啟導航選單：name 目的地名稱、lat/lng 座標、note 選填備註（距離／廁所…）
  function open(name, lat, lng, note, query) {
    if (lat == null || lng == null) return;
    var d = _ensureDom();
    _cur = { lat: lat, lng: lng, name: name || '', query: query || '' };
    d.name.textContent = '導航到：' + (name || '這個地點');
    if (note) { d.note.textContent = note; d.note.style.display = 'block'; }
    else { d.note.textContent = ''; d.note.style.display = 'none'; }
    d.bd.classList.add('on'); d.sheet.classList.add('on');
  }
  function close() {
    if (!_dom) return;
    _dom.bd.classList.remove('on'); _dom.sheet.classList.remove('on');
    _cur = null;
  }

  window.MaptripNav = {
    open: open, close: close,
    googleUrl: googleUrl, appleUrl: appleUrl
  };
})();
