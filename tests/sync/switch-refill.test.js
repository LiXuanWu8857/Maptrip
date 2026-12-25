// 換帳號後「沒從雲端抓回本機」回歸測試（v1.1.499）。真的 js/store.js + js/sync.js、真的 Firebase SDK、Auth＋Firestore 模擬器。
//   用法（見 tests/sync/README.md）：node tests/sync/switch-refill.test.js <repo 路徑>
//   情境：A 有 30 天行程、B 是空帳號，A→B→A→B→A→B→A 切 6 次；再注入兩種故障：
//     F1 切回 A 時 days 監聽立刻報 permission-denied（舊版：監聽永久停止、本機一直空）
//     F2 切回 A 時 days 監聽一直沒送資料（舊版：本機一直空）
//   通過條件：每次切回 A 本機都回到 30 天；補回過程不對雲端 days 寫入任何一筆。
require('fake-indexeddb/auto');
const fs = require('fs'), vm = require('vm'), path = require('path');
const REPO = path.resolve(process.argv[2] || '.');
const mem = {}; globalThis.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
const listeners = {}; globalThis.document = { addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); }, visibilityState: 'visible' };
globalThis.location = { search: '' };
const logs = []; globalThis.dbg = s => { logs.push(s); if (process.env.V) console.log('   ', s); };
globalThis.toast = s => { logs.push('toast ' + s); if (process.env.V) console.log('    toast', s); };
globalThis.refreshAfterSync = () => {};
const firebase = require('firebase/compat/app').default; require('firebase/compat/auth'); require('firebase/compat/firestore');
globalThis.firebase = firebase;
let fault = null, daysWrites = 0;
const _i = firebase.initializeApp; firebase.initializeApp = function () {
  const a = _i.apply(this, arguments);
  const w = globalThis.window; delete globalThis.window;               // compat auth 在 Node 看到 window 會選瀏覽器持久化而失敗
  const au = firebase.auth(); globalThis.window = w;
  au.useEmulator('http://127.0.0.1:9099', { disableWarnings: true }); au.setPersistence = () => Promise.resolve();
  const db = firebase.firestore(); db.useEmulator('127.0.0.1', 8085);
  // 故障注入：包 days 集合的 onSnapshot；計數 days 文件的寫入
  const col = db.collection.bind(db);
  const C = Object.getPrototypeOf(col('x'));
  const origSnap = C.onSnapshot;
  C.onSnapshot = function () {
    const isDays = /\/days$/.test(this.path);
    if (isDays && fault === 'error') { fault = null; const errCb = [...arguments].reverse().find(f => typeof f === 'function'); setTimeout(() => errCb({ code: 'permission-denied' }), 50); return () => {}; }
    if (isDays && fault === 'hang') { fault = null; return () => {}; }
    return origSnap.apply(this, arguments);
  };
  const D = Object.getPrototypeOf(col('x').doc('y'));
  const origSet = D.set;
  D.set = function () { if (/\/days\//.test(this.path)) daysWrites++; return origSet.apply(this, arguments); };
  return a;
};
globalThis.window = globalThis;
globalThis.FIREBASE_CONFIG = { apiKey: 'fake-api-key-1234567890', authDomain: 'localhost', projectId: 'maptrip-test', appId: '1:1:web:1' };
const load = f => vm.runInThisContext(fs.readFileSync(path.join(REPO, f), 'utf8'), { filename: f });
load('js/store.js'); load('js/sync.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };
const localDays = () => Object.keys(TripStore.peekAll()).length;
(async () => {
  await TripStore.init('maptrip_v1');
  MaptripSync.init();
  const until = async (fn, ms = 20000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await sleep(50); } };
  const stamp = Date.now(), A = 'a' + stamp + '@test.com', B = 'b' + stamp + '@test.com', PW = 'secret123';
  MaptripSync.signIn(A, PW); await until(() => MaptripSync.status().email === A);
  const db = firebase.firestore(), uid = firebase.auth().currentUser.uid;
  for (let i = 1; i <= 30; i++) {
    const day = '2026-11-' + String(i).padStart(2, '0'), t0 = Date.parse(day + 'T02:00:00Z');
    await db.collection('users').doc(uid).collection('days').doc(day).set({ trips: [{ id: t0, startTime: t0, endTime: t0 + 6e5, fare: 200 }], updatedAt: Date.now() });
  }
  await until(() => localDays() === 30);
  const sw = async (who) => { await MaptripSync.switchTo(who, PW); await until(() => MaptripSync.status().email === who); };
  console.log('一般切換 6 次');
  for (const who of [B, A, B, A, B, A]) {
    await sw(who);
    if (who === A) { let got = true; try { await until(() => localDays() === 30, 10000); } catch (_) { got = false; } ok(got, '切回 A：本機 ' + localDays() + ' 天（要 30）'); }
    else { await sleep(1500); ok(localDays() === 0, '切到 B：本機清空（' + localDays() + ' 天）'); }
  }
  console.log('F1 切回 A 時下載監聽報 permission-denied');
  await sw(B); await sleep(1000);
  fault = 'error'; daysWrites = 0;
  await sw(A);
  let got = true; try { await until(() => localDays() === 30, 15000); } catch (_) { got = false; }
  ok(got, '自動重試後本機回到 30 天（' + localDays() + '）');
  ok(!MaptripSync.status().cloudErr, '面板不再顯示讀取失敗');
  console.log('F2 切回 A 時下載監聽一直沒送資料');
  await sw(B); await sleep(1000);
  fault = 'hang'; daysWrites = 0;
  await sw(A);
  await sleep(1000);
  ok(localDays() === 0 && MaptripSync.status().cloud === null, '面板顯示「讀取中」而不是上一個帳號的舊數字');
  got = true; try { await until(() => localDays() === 30, 25000); } catch (_) { got = false; }
  ok(got, '登入後自檢補回本機 30 天（' + localDays() + '）');
  ok(daysWrites === 0, '補回過程沒寫雲端 days（寫入 ' + daysWrites + ' 次）');
  console.log('純函式');
  const S = MaptripSync;
  ok(JSON.stringify(S._missingDays({ d1: [{ id: 1 }], d2: [{ id: 2 }] }, { d1: [{ id: 1 }] }, new Set())) === '["d2"]', '_missingDays 找出本機缺的日子');
  ok(S._missingDays({ d1: [{ id: 1 }] }, {}, new Set([1])).length === 0, '_missingDays 墓碑裡的趟不算缺');
  ok(S._missingDays({ d1: [{ id: '5' }] }, { d1: [{ id: 5 }] }, new Set()).length === 0, '_missingDays id 字串/數字視為同一趟');
  ok(S._needHealRead(null, 30, '') === true, '_needHealRead 監聽沒送到資料 → 要讀');
  ok(S._needHealRead({ days: 30 }, 30, '') === false, '_needHealRead 本機天數夠 → 不讀');
  ok(S._needHealRead({ days: 30 }, 0, '') === true, '_needHealRead 本機比雲端少 → 要讀');
  ok(S._needHealRead({ days: 30 }, 30, 'unavailable') === true, '_needHealRead 監聽出錯 → 要讀');
  console.log(`\n${pass} 通過、${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
