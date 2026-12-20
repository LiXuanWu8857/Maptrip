// js/file-backup.js：本機空時不寫備份、輪替永遠留住最大的完整備份（v1.1.499）。
//   用法：node tests/sync/file-backup.test.js <repo 路徑>   （不需要模擬器）
const fs = require('fs'), vm = require('vm'), path = require('path');
const REPO = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 假 Capacitor Filesystem（記憶體）
const files = {};
const FS = {
  writeFile: async ({ path: p, data }) => { files[p] = { data, size: Buffer.byteLength(data) }; },
  readdir: async ({ path: dir }) => ({ files: Object.keys(files).filter(k => k.startsWith(dir + '/')).map(k => ({ name: k.slice(dir.length + 1), size: files[k].size })) }),
  deleteFile: async ({ path: p }) => { delete files[p]; },
};
const mem = {};
const ctx = {
  localStorage: { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } },
  document: { addEventListener() {}, visibilityState: 'visible' },
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, Plugins: { Filesystem: FS } },
  setTimeout: () => 0, clearTimeout() {}, Date, JSON, Object, String, Buffer,
};
ctx.window = ctx;
let days = {};
ctx.loadTrips = () => JSON.parse(JSON.stringify(days));
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(REPO, 'js/file-backup.js'), 'utf8'), ctx);
const B = ctx.MaptripFileBackup;
const D = 'Maptrip備份/';
const full = () => Object.keys(files).filter(k => /maptrip-full-/.test(k)).sort();
const tripsIn = k => { const o = JSON.parse(files[k].data); return Object.values(o.days).reduce((n, a) => n + a.length, 0); };
const mkDays = n => { const o = {}; for (let i = 0; i < n; i++) { const d = '2026-11-' + String(i + 1).padStart(2, '0'); o[d] = [{ id: i, startTime: Date.parse(d), fare: 100, coords: new Array(50).fill({ lat: 25, lng: 121 }) }]; } return o; };
(async () => {
  console.log('純函式');
  ok(B._tripCount({}) === 0 && B._tripCount({ a: [1, 2], b: [3] }) === 3, '_tripCount');
  ok(JSON.stringify(B._pruneList(['maptrip-full-20261201.json', 'maptrip-full-20261202.json', 'maptrip-full-20261203.json', 'maptrip-full-20261204.json', 'maptrip-latest.json'], 3)) === '["maptrip-full-20261201.json"]', '只用檔名時照舊刪最舊的');
  const ent = [{ name: 'maptrip-full-20261219.json', size: 2800000 }, { name: 'maptrip-full-20261220.json', size: 2800000 + 1 }, { name: 'maptrip-full-20261221.json', size: 192 }, { name: 'maptrip-full-20261222.json', size: 192 }, { name: 'maptrip-full-20261223.json', size: 192 }];
  ok(JSON.stringify(B._pruneList(ent, 3)) === '["maptrip-full-20261219.json"]', '三份小的之後，最大的那份（12/20）不會被擠掉');
  ok(B._pruneList(ent.slice(0, 3), 3).length === 0, '不到 3 份不刪');

  console.log('寫入流程（假檔案系統）');
  days = mkDays(30);
  const RealDate = Date; let now = RealDate.parse('2026-12-19T04:00:00Z');
  ctx.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } };
  ok(await B.writeNow('start') === true, '有資料：寫成功');
  ok(files[D + 'maptrip-latest.json'] && full().length === 1, '寫出 latest 和當天 full');
  const goodLatest = files[D + 'maptrip-latest.json'].data;
  // 換帳號後本機空
  days = {};
  ok(await B.writeNow('preswitch-abc') === false, '本機空：preswitch 不寫');
  ok(!Object.keys(files).some(k => /preswitch/.test(k)), '沒有產生 0 趟的 preswitch 檔');
  ok(files[D + 'maptrip-latest.json'].data === goodLatest, 'latest 沒被空資料蓋掉');
  ok(B.info().lastSkipEmpty > 0, '面板可顯示「本機沒有行程，沒有覆蓋舊備份」');
  // 之後 4 天本機都是空的：每天都不寫 full，好的那份還在
  for (let d = 1; d <= 4; d++) { now += 864e5; await B.writeNow('start'); }
  ok(full().length === 1 && tripsIn(full()[0]) === 30, '空了 4 天後，有資料的 full 還在（' + full().join(',') + '）');
  // 本機只剩 1 趟（部分抓回）連 4 天：每天寫一份小的 full，最大的那份留著
  days = mkDays(1);
  for (let d = 1; d <= 4; d++) { now += 864e5; await B.writeNow('start'); }
  const big = full().filter(k => tripsIn(k) === 30);
  ok(big.length === 1, '連 4 天小備份後，30 趟那份仍保留（共 ' + full().length + ' 份）');
  ok(full().length === 4, '保留最新 3 份＋最大 1 份');
  console.log(`\n${pass} 通過、${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
