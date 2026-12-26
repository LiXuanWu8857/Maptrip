// 測試共用：模擬「一支手機」＝ 一個 Documents 資料夾（重開機/換版都還在）＋ 可以被換掉的 WebView 儲存。
//   newWebView(phone, opts) ＝ 開一次 App：新的 JS 環境，載入真的 store.js / trip-vault.js / cloud-outbox.js / file-backup.js。
//   opts.wipe ＝ WebView 儲存被清空（12/26 重開機的樣子）；opts.locked ＝ 還沒解鎖，Documents 讀寫會失敗。
const fs = require('fs'), vm = require('vm'), path = require('path');

function makePhone() {
  return { docs: {}, locked: false, webStorage: {} };   // docs: path -> { data, mtime }
}

function fakeFS(phone) {
  const P = p => 'DOCUMENTS/' + p;
  const lockErr = () => { const e = new Error('The file couldn’t be opened because you don’t have permission to view it.'); e.code = 'OS-PLUG-FILE-0013'; return e; };
  const missing = () => { const e = new Error('File does not exist.'); e.code = 'OS-PLUG-FILE-0008'; return e; };
  return {
    async readFile({ path: p }) { if (phone.locked) throw lockErr(); const f = phone.docs[P(p)]; if (!f) throw missing(); return { data: f.data }; },
    async writeFile({ path: p, data }) { if (phone.locked) throw lockErr(); phone.docs[P(p)] = { data: String(data), mtime: Date.now() }; },
    async appendFile({ path: p, data }) { if (phone.locked) throw lockErr(); const f = phone.docs[P(p)]; phone.docs[P(p)] = { data: (f ? f.data : '') + data, mtime: Date.now() }; },
    async rename({ from, to }) { if (phone.locked) throw lockErr(); const f = phone.docs[P(from)]; if (!f) throw missing(); delete phone.docs[P(to)]; phone.docs[P(to)] = f; delete phone.docs[P(from)]; },
    async deleteFile({ path: p }) { if (phone.locked) throw lockErr(); if (!phone.docs[P(p)]) throw missing(); delete phone.docs[P(p)]; },
    async stat({ path: p }) { if (phone.locked) throw lockErr(); const f = phone.docs[P(p)]; if (!f) throw missing(); return { size: Buffer.byteLength(f.data), mtime: f.mtime }; },
    async readdir({ path: dir }) {
      if (phone.locked) throw lockErr();
      const pre = P(dir) + '/'; const out = {};
      Object.keys(phone.docs).forEach(k => { if (k.startsWith(pre)) { const rest = k.slice(pre.length); if (!rest.includes('/')) out[rest] = phone.docs[k]; } });
      return { files: Object.keys(out).map(n => ({ name: n, size: Buffer.byteLength(out[n].data), mtime: out[n].mtime, type: 'file' })) };
    },
  };
}

function newWebView(phone, repo, opts) {
  opts = opts || {};
  if (opts.wipe) phone.webStorage = {};
  const mem = phone.webStorage;
  const logs = [];
  const ctx = {
    localStorage: { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } },
    document: { addEventListener() {}, visibilityState: 'visible', getElementById: () => null },
    navigator: { onLine: true },
    Capacitor: { isNativePlatform: () => opts.native !== false, isPluginAvailable: () => true, getPlatform: () => 'ios', Plugins: { Filesystem: fakeFS(phone) } },
    setTimeout, clearTimeout, setInterval: () => 0, Date, JSON, Object, String, Number, Array, Math, Promise, Map, Set, Error, SyntaxError, Buffer, console,
    toast: m => logs.push('toast ' + m),
    __mtLog: m => logs.push(m),
    structuredClone: o => JSON.parse(JSON.stringify(o)),
    __MT_OUTBOX_TIMEOUT: 1500,  // 上傳逾時縮短（正式是 90 秒）
    __MT_SDK_WAIT: 300,         // SDK 沒回應改走 REST 的等待（正式 20 秒）
    fetch: opts.fetch,
    AbortController: global.AbortController,
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.addEventListener = () => {};
  ctx.loadTrips = () => ctx.TripStore.getAll();
  vm.createContext(ctx);
  const files = opts.files || ['js/store.js', 'js/trip-vault.js', 'js/cloud-outbox.js', 'js/file-backup.js'];
  files.forEach(f => vm.runInContext(fs.readFileSync(path.join(repo, f), 'utf8'), ctx, { filename: f }));
  ctx.__logs = logs;
  return ctx;
}

// 一趟假行程
function trip(day, i, extra) {
  const t0 = Date.parse(day + 'T08:00:00+08:00') + i * 1800000;
  return Object.assign({ id: t0, startTime: t0, endTime: t0 + 900000, fare: 200 + i, paymentMethod: 'cash',
    coords: [{ lat: 25 + i / 1000, lng: 121.5 }, { lat: 25.01, lng: 121.51 }], totalDist: 3000 }, extra || {});
}
function dayOf(day, n) { const a = []; for (let i = 0; i < n; i++) a.push(trip(day, i)); return a; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
function count(days) { return Object.values(days || {}).reduce((n, a) => n + (a || []).length, 0); }

function runner(title) {
  let pass = 0, fail = 0;
  const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };
  const done = () => { console.log(`\n${title}：${pass} 過、${fail} 失敗`); if (fail) process.exitCode = 1; };
  return { ok, done };
}

module.exports = { makePhone, newWebView, trip, dayOf, sleep, count, runner, fakeFS };
