// 地圖「精簡/完整」切換（v1.1.505 方案 4；v1.1.506 開關收進 ⚙️ 設定）：MaptripDeclutter。
//   用法：node tests/map/declutter.test.js <repo 路徑>   （不需要模擬器/瀏覽器）
//   載入真的 js/map-declutter.js 與 js/transit.js，MapLibre GL 與 DOM 用假的。
const fs = require('fs'), vm = require('vm'), path = require('path');
const REPO = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };
const J = JSON.stringify;

// ---------- 假 GL：記錄圖層 minzoom/layout/filter ----------
function fakeGl(layers) {
  const L = {};
  layers.forEach(l => { L[l.id] = JSON.parse(J(l)); L[l.id].layout = L[l.id].layout || {}; });
  return {
    L, images: {},
    getStyle: () => ({ sources: { openmaptiles: { type: 'vector' } }, layers: Object.values(L) }),
    getLayer: id => L[id], addLayer: d => { L[d.id] = JSON.parse(J(d)); L[d.id].layout = L[d.id].layout || {}; },
    hasImage: id => id in this.images, addImage() {}, on() {},
    getLayoutProperty: (id, k) => L[id].layout[k], setLayoutProperty: (id, k, v) => { L[id].layout[k] = v; },
    getFilter: id => L[id].filter, setFilter: (id, f) => { L[id].filter = f; },
    setLayerZoomRange: (id, a, b) => { L[id].minzoom = a; L[id].maxzoom = b; },
  };
}
const POSITRON = [
  { id: 'highway-name-minor', type: 'symbol', minzoom: 15 },
  { id: 'highway-name-path', type: 'symbol', minzoom: 15.5 },
  { id: 'label_other', type: 'symbol', minzoom: 8 },
  { id: 'maptrip-tw-shields', type: 'symbol', minzoom: 6, filter: ['all', ['has', 'ref']], layout: { 'symbol-spacing': 300, 'icon-allow-overlap': false } },
];

// ---------- 假 DOM / 環境 ----------
function env(stored) {
  const mem = stored == null ? {} : { maptrip_declutter: stored };
  const btn = { style: {}, textContent: '', _attr: {}, _cls: new Set(), _click: null,
    classList: { toggle(c, on) { on ? btn._cls.add(c) : btn._cls.delete(c); }, contains: c => btn._cls.has(c) },
    setAttribute(k, v) { btn._attr[k] = v; }, addEventListener(t, fn) { btn._click = fn; } };
  const ow = { getBoundingClientRect: () => ({ right: 168, width: 77 }) };
  const toasts = [];
  const win = { MAPTRIP_GL: true, addEventListener() {}, toast: m => toasts.push(m) };
  const ctx2d = new Proxy({}, { get: (t, k) => k === 'getImageData' ? (() => ({})) : (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  const document = { getElementById: id => id === 'declutter-menu-btn' ? btn : id === 'oneway-toggle' ? ow : null,
    createElement: () => ({ getContext: () => ctx2d }) };
  const localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
  const ctx = { window: win, document, localStorage };
  vm.runInNewContext(fs.readFileSync(path.join(REPO, 'js/transit.js'), 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync(path.join(REPO, 'js/map-declutter.js'), 'utf8'), ctx);
  return { win, btn, mem, toasts };
}

console.log('① 預設＝精簡');
{
  const e = env(null), gl = fakeGl(POSITRON);
  e.win.MaptripTransit.install(gl, null);
  e.win.MaptripDeclutter.init();
  ok(e.win.MaptripDeclutter.install(gl) === true, 'install 成功');
  ok(e.win.MaptripDeclutter.isOn() === true, '沒存過＝精簡');
  ok(gl.L['mt-metro-icon'].layout['icon-allow-overlap'] === false && gl.L['mt-train-icon'].layout['icon-allow-overlap'] === false, '捷運/火車圖示不再重疊');
  ok(gl.L['mt-metro-lbl'].minzoom === 16.3 && gl.L['mt-fuel-lbl'].minzoom === 16.8, '站名 16.3、加油站名 16.8 才出現');
  ok(gl.L['highway-name-minor'].minzoom === 16.6 && gl.L['label_other'].minzoom === 16.6 && gl.L['highway-name-path'].minzoom === 17.5, '小路名/地區名/步道名延後出現');
  const f = gl.L['maptrip-tw-shields'].filter;
  ok(J(f).includes('"motorway","trunk","primary"') && J(f).includes('["has","ref"]'), '路牌只留國道/快速/省道等級，原篩選保留');
  ok(gl.L['maptrip-tw-shields'].layout['symbol-spacing'] === 600, '路牌間距 600');
  ok(gl.L['mt-airport-icon'].minzoom === 8, '機場不受影響');
  ok(e.btn.style.display === '' && e.btn.textContent === '🧹 地圖精簡：開', '設定裡顯示「地圖精簡：開」');

  console.log('② 設定裡點一下＝完整（全部還原）');
  e.win.MaptripDeclutter.toggle();
  ok(e.mem.maptrip_declutter === '0', '記住「完整」');
  ok(gl.L['mt-metro-icon'].layout['icon-allow-overlap'] === true, '捷運圖示還原可重疊');
  ok(gl.L['mt-metro-lbl'].minzoom === 12.5 && gl.L['mt-fuel-lbl'].minzoom === 15, '站名/加油站名還原原本縮放');
  ok(gl.L['highway-name-minor'].minzoom === 15 && gl.L['label_other'].minzoom === 8 && gl.L['highway-name-path'].minzoom === 15.5, 'Positron 標籤還原');
  ok(J(gl.L['maptrip-tw-shields'].filter) === J(['all', ['has', 'ref']]) && gl.L['maptrip-tw-shields'].layout['symbol-spacing'] === 300, '路牌篩選與間距還原');
  ok(e.btn.textContent === '🧹 地圖精簡：關', '設定裡顯示「地圖精簡：關」');
  ok(e.toasts[0] === '地圖精簡：關（完整）', '提示「地圖精簡：關（完整）」');

  console.log('③ 再點＝精簡');
  e.win.MaptripDeclutter.toggle();
  ok(gl.L['mt-train-lbl'].minzoom === 16.3 && gl.L['maptrip-tw-shields'].layout['symbol-spacing'] === 600, '再次精簡');
}

console.log('④ 存過「完整」：換樣式重裝也照記憶');
{
  const e = env('0'), gl = fakeGl(POSITRON);
  e.win.MaptripTransit.install(gl, null);
  e.win.MaptripDeclutter.install(gl);
  ok(gl.L['highway-name-minor'].minzoom === 15 && gl.L['mt-metro-icon'].layout['icon-allow-overlap'] === true, '開機就是完整');
  const gl2 = fakeGl(POSITRON); e.win.MaptripTransit.install(gl2, null);
  e.mem.maptrip_declutter = '1'; e.win.MaptripDeclutter.install(gl2);
  ok(gl2.L['label_other'].minzoom === 16.6, '新樣式重新記原值並套精簡');
  e.win.MaptripDeclutter.toggle();
  ok(gl2.L['label_other'].minzoom === 8, '新樣式切回完整用的是新樣式的原值');
}

console.log('⑤ 標準地圖（非向量）：設定裡的選項藏起來、不出錯');
{
  const e = env(null); e.win.MAPTRIP_GL = false;
  e.win.MaptripDeclutter.init();
  ok(e.btn.style.display === 'none', '選項不顯示');
  let threw = false; try { e.win.MaptripDeclutter.toggle(); } catch (_) { threw = true; }
  ok(!threw, '沒有地圖時切換不出錯');
}

console.log('⑥ 接線');
{
  const idx = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const glc = fs.readFileSync(path.join(REPO, 'js/gl-compat.js'), 'utf8');
  const app = fs.readFileSync(path.join(REPO, 'js/app.js'), 'utf8');
  const grp = idx.slice(idx.indexOf('id="menu-settings-group"'), idx.indexOf('</div>', idx.indexOf('id="menu-settings-group"')));
  ok(/data-menu="declutter" id="declutter-menu-btn"/.test(grp), '選項在 ⚙️ 設定群組裡');
  ok(!/declutter-toggle/.test(idx) && !/declutter-toggle/.test(fs.readFileSync(path.join(REPO, 'css/style.css'), 'utf8')), '地圖上的浮動鈕已拿掉（HTML/CSS 都沒有）');
  ok(idx.indexOf('js/map-declutter.js') > idx.indexOf('js/transit.js'), 'map-declutter.js 在 transit.js 之後載入');
  ok((glc.match(/MaptripDeclutter\.install\(self\.gl\)/g) || []).length === 2, 'gl-compat 兩個就緒路徑都會 install');
  ok(/MaptripDeclutter\.init\(\)/.test(app), 'app.js 開機 init');
  ok(/action === 'declutter'\) \{ closeTopMenu\(\); if \(window\.MaptripDeclutter\) MaptripDeclutter\.toggle\(\)/.test(app), '選單派發 declutter → toggle 並關選單');
}

console.log(`\n${pass} 通過，${fail} 失敗`);
process.exit(fail ? 1 : 0);
