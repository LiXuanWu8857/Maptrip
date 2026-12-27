// 地圖不畫停車場藍 P（v1.1.505）：MaptripTransit 只疊捷運/火車/機場/加油站。
//   用法：node tests/map/transit-no-parking.test.js <repo 路徑>   （不需要模擬器/瀏覽器）
//   載入真的 js/transit.js，canvas 與 MapLibre GL 用假的，檢查 install 加了哪些圖層與圖示。
const fs = require('fs'), vm = require('vm'), path = require('path');
const REPO = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };

const ctx2d = new Proxy({}, { get: (t, k) => k === 'getImageData' ? (() => ({ w: 1 })) : (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
const document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) };
const win = {};
vm.runInNewContext(fs.readFileSync(path.join(REPO, 'js/transit.js'), 'utf8'), { window: win, document });
const T = win.MaptripTransit;

const layers = {}, images = {}, clicks = [];
const gl = {
  getStyle: () => ({ sources: { openmaptiles: { type: 'vector' } } }),
  hasImage: id => id in images, addImage: id => { images[id] = 1; },
  getLayer: id => layers[id], addLayer: def => { layers[def.id] = def; },
  on: (ev, layer) => clicks.push(layer),
};
ok(T.install(gl, () => {}) === true, 'install 成功');

const ids = Object.keys(layers);
const isParking = d => JSON.stringify(d.filter || []).includes('"parking"') || /parking/.test(d.id) || /parking/.test(String((d.layout || {})['icon-image']));
ok(!Object.values(layers).some(isParking), '沒有任何停車場圖層（id/filter/圖示都不含 parking）');
ok(!Object.keys(images).some(k => /parking/.test(k)), '沒有註冊停車場圖示');
ok(!('parking' in T.draw), 'draw 表沒有 parking');
ok(!T._specs('x').some(s => s.icon === 'parking'), '_specs 沒有 parking');
['mt-metro', 'mt-train', 'mt-airport', 'mt-airport2', 'mt-fuel'].forEach(id => {
  ok(ids.includes(id + '-icon') && ids.includes(id + '-lbl'), id + ' 圖示＋名稱層都還在');
});
ok(clicks.length === 5, '點擊導航綁在 5 個圖示層');
ok(layers['mt-fuel-icon'].filter[2] === 'fuel', '加油站篩選仍是 class=fuel');

console.log(`\n${pass} 通過，${fail} 失敗`);
process.exit(fail ? 1 : 0);
