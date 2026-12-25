// 「繼續行程」（v1.1.500）：行程完成頁誤按結束 → 撤回、接回計程，時間/里程/軌跡接著累積。
//   用法：node tests/resume/resume-trip.test.js <repo 路徑>   （不需要模擬器）
//   載入真的 storage.js / fare-dialog.js / recorder.js / util.js / booking.js，DOM、地圖、雲端用假的。
const fs = require('fs'), vm = require('vm'), path = require('path');
const REPO = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };

// ---------- 假 DOM ----------
function el(id) {
  const cls = new Set();
  const e = {
    id, style: {}, textContent: '', value: '', onclick: null, disabled: false, _children: {},
    classList: { add: c => cls.add(c), remove: c => cls.delete(c), toggle: (c, on) => { (on === undefined ? !cls.has(c) : on) ? cls.add(c) : cls.delete(c); }, contains: c => cls.has(c) },
    querySelector(sel) { return this._children[sel] || (this._children[sel] = el(sel)); },
    addEventListener() {}, focus() {}, blur() {},
  };
  return e;
}
const els = {};
['start-btn', 'rec-banner', 'trip-sheet', 'fare-overlay', 'fare-dialog', 'fare-header', 'fare-resume',
 'fs-start', 'fs-end', 'fs-dur', 'fs-dist', 'fare-input', 'fare-commission', 'fare-commission-wrap',
 'fare-dispatch-toggle', 'fare-tip', 'fare-tip-method', 'fare-cash', 'fare-card', 'fare-skip'].forEach(id => { els[id] = el(id); });
els['fare-resume'].style.display = 'none';
els['trip-sheet'].style.display = 'none';

// ---------- 假雲端 / 本機儲存 ----------
const mem = {};
const localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
let store = {};
const clone = o => JSON.parse(JSON.stringify(o));
const TripStore = {
  getAll: () => clone(store), peekAll: () => store, getDay: d => clone(store[d] || []),
  setDays(changed, del) { Object.keys(changed).forEach(d => { store[d] = clone(changed[d]); }); (del || []).forEach(d => { delete store[d]; }); },
};
const calls = { syncDays: [], delCloud: [], pushDeleted: 0, trash: 0, live: [], float: [], finalize: [], toasts: [] };
const MaptripSync = {
  syncDays: k => calls.syncDays.push(k),
  deleteTripFromCloud: (day, id) => calls.delCloud.push([day, id]),
  pushDeleted: () => { calls.pushDeleted++; },
};
const MaptripTrash = { push: () => { calls.trash++; } };

// ---------- 假地圖 ----------
const layers = [];
const map = { removeLayer(l) { l._removed = true; }, panTo() {} };
const L = { polyline: (ll) => ({ ll, addTo() { return this; }, setLatLngs(x) { this.ll = x; } }) };

let now = Date.parse('2026-12-25T00:59:00Z');   // 台灣 08:59
const RealDate = Date;
class FakeDate extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }

const ctx = {
  console, JSON, Math, Object, Array, Set, Map, Promise, String, Number, Uint8Array, Date: FakeDate,
  setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
  localStorage, navigator: {}, TripStore, MaptripSync, MaptripTrash, L,
  document: { getElementById: id => els[id] || null, addEventListener() {} },
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
const load = f => vm.runInContext(fs.readFileSync(path.join(REPO, f), 'utf8'), ctx, { filename: f });
load('js/util.js'); load('js/storage.js'); load('js/fare-dialog.js'); load('js/recorder.js');

// app.js 裡的全域（同名薄包裝＋地圖繪製），照 app.js 行為最小重現
let todayTrips = [], activeTrip = null, activePolyline = null;
Object.assign(ctx, {
  toast: m => calls.toasts.push(m), dbg() {}, goHome() {}, setAutoFollow() {}, refreshRecBanner() {},
  updateTopBar() {}, renderTripSheet() {}, setGpsBadge() {},
  fmtTime: t => new RealDate(t).toISOString().slice(11, 16), fmtDur: ms => Math.round(ms / 1000) + 's', fmtDist: m => Math.round(m) + 'm',
  calcTotalDist: c => ctx.MaptripUtil.calcTotalDist(c),
  loadTrips: () => clone(store), saveTrips: o => { store = clone(o); },
  serializeTrip: t => ctx.MaptripStorage.serializeTrip(t),
  saveTodayToStorage: () => ctx.MaptripStorage.saveTodayToStorage(),
  removeTripFromStorage: (id, opts) => ctx.MaptripStorage.removeTripFromStorage(id, opts),
  showFareDialog: t => ctx.MaptripFareDialog.showFareDialog(t),
  finalizeSavedTrip: (...a) => calls.finalize.push(a),
  liveAct: () => ({ startTrip: () => { calls.live.push(['start']); return Promise.resolve(); }, updateTrip: o => { calls.live.push(['update', o]); return Promise.resolve(); }, endTrip: () => calls.live.push(['end']) }),
  floatWin: () => null,
  saveTripFinal(trip) {   // app.js saveTripFinal：畫線＋入今日清單＋落盤
    const ls = [{ t: 'line' }, { t: 'start' }, { t: 'end' }];
    layers.push(...ls); trip._layers = ls;
    todayTrips.push(trip); ctx.saveTodayToStorage();
  },
});
ctx.MaptripStorage.init({ testMode: false, getTodayTrips: () => todayTrips });
ctx.MaptripRecorder.init({
  testMode: false, getMap: () => map,
  getActive: () => activeTrip, setActive: v => { activeTrip = v; },
  getActivePolyline: () => activePolyline, setActivePolyline: v => { activePolyline = v; },
  getCurrentPos: () => ({ lat: 25.04, lng: 121.56 }), getWakeLock: () => null, setWakeLock() {},
  setPendingWidgetStart() {}, setActiveSnapPending() {},
  getTodayTrips: () => todayTrips, getAllMapLayers: () => layers,
});
const R = ctx.MaptripRecorder;
const pts = (n, t0, lat0 = 25.04) => Array.from({ length: n }, (_, i) => ({ lat: lat0 + i * 0.001, lng: 121.56, t: t0 + i * 42000 }));
const allIds = () => Object.values(store).flat().map(t => t.id);

(async () => {
  console.log('情境：08:52 開始、08:59 誤按結束');
  // 今天稍早已有一趟（不能被動到）
  const earlier = { id: 1, startTime: now - 3600e3, endTime: now - 3000e3, coords: pts(3, now - 3600e3, 25.0), totalDist: 220, fare: 150, paymentMethod: 'cash' };
  todayTrips.push(earlier); ctx.saveTodayToStorage();
  const start = now - 7 * 60e3;
  activeTrip = { id: start, startTime: start, coords: pts(11, start) };
  activePolyline = L.polyline([]);
  mem.maptrip_active = '{"id":1}';
  R.endTrip();
  const ended = todayTrips[todayTrips.length - 1];
  ok(activeTrip === null && ended.id === start, '結束後沒有進行中行程、今日清單多了這趟');
  ok(allIds().includes(start), '結束當下就落盤（本機有這趟）');
  ok(els['fare-dialog'].classList.contains('show'), '跳出行程完成頁');
  ok(els['fare-resume'].style.display === '', '行程完成頁顯示「繼續行程」按鈕');
  const distBefore = ended.totalDist;

  console.log('按「繼續行程」（09:00）');
  now += 60e3;
  calls.live = []; calls.syncDays = [];
  els['fare-resume'].onclick();
  await new Promise(r => setImmediate(r));
  ok(!els['fare-dialog'].classList.contains('show') && els['fare-overlay'].style.display === 'none', '行程完成頁關掉');
  ok(els['fare-resume'].style.display === 'none', '按鈕藏起來');
  ok(activeTrip && activeTrip.startTime === start, '回到計程中，開始時間沿用 08:52');
  ok(activeTrip.id !== start, '接回的行程換新 id（舊 id 已立墓碑）');
  ok(activeTrip.coords.length === 11 && activeTrip.coords[10].t === ended.coords[10].t, '軌跡完整接回（含每點時間）');
  ok(!todayTrips.some(t => t.id === start) && todayTrips.some(t => t.id === 1), '今日清單撤掉這趟，稍早那趟還在');
  ok(!allIds().includes(start) && allIds().includes(1), '本機撤掉這趟，稍早那趟還在');
  ok(JSON.parse(mem.maptrip_deleted).some(d => d.id === start), '舊 id 立墓碑（同步不會加回來）');
  ok(calls.delCloud.some(([d, id]) => id === start) && calls.pushDeleted > 0, '雲端刪掉這趟＋推墓碑（記帳者端跟著消失）');
  ok(calls.trash === 0, '不進回收桶（避免之後復原變重複）');
  ok(ended._layers.every(l => l._removed) && !layers.some(l => ended._layers.includes(l)), '地圖上這趟的線和標記移除');
  ok(els['start-btn'].classList.contains('recording') && els['start-btn'].querySelector('.ctrl-label').textContent === '結束', '主按鈕變回「結束」');
  ok(els['rec-banner'].style.display === 'flex', '計時橫幅出現');
  ok(calls.live[0] && calls.live[0][0] === 'start' && calls.live[1] && calls.live[1][0] === 'update' && calls.live[1][1].elapsed === 480, '動態島切回記錄中，時間接著顯示 8 分鐘（' + JSON.stringify(calls.live[1] && calls.live[1][1]) + '）');
  ok(JSON.parse(mem.maptrip_active).id === activeTrip.id, '復原暫存已存新行程（App 被殺也接得回）');
  ok(R.resumeTrip(ended) === false, '已在記錄中時再按不會重複接回');

  console.log('繼續跑到 09:10 再結束');
  now += 10 * 60e3;
  activeTrip.coords.push(...pts(5, now - 5 * 42000, 25.052));
  const newId = activeTrip.id;
  R.endTrip();
  const final = todayTrips[todayTrips.length - 1];
  ok(final.id === newId && final.startTime === start && final.endTime === now, '最後一趟：開始 08:52、結束 09:10');
  ok(final.totalDist > distBefore + 600, '里程接著累積（' + Math.round(distBefore) + 'm → ' + Math.round(final.totalDist) + 'm）');
  ok(allIds().filter(id => id === newId).length === 1 && !allIds().includes(start), '本機只有一趟（新 id），沒被墓碑濾掉、沒有重複');
  ok(todayTrips.length === 2, '今日共 2 趟（稍早那趟＋這趟）');
  els['fare-card'].onclick();
  ok(calls.finalize.length === 1 && calls.finalize[0][0].id === newId && calls.finalize[0][2] === 'card', '按刷卡照常存車資');
  ok(els['fare-resume'].style.display === 'none', '存好車資後按鈕藏起來');

  console.log('預約（booking.js）');
  const bels = {};
  const bctx = { console, JSON, Math, Object, Array, Date: FakeDate, String, Number, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0,
    localStorage, navigator: {}, document: { getElementById: id => bels[id] || null, addEventListener() {}, createElement: () => el('x'), body: { appendChild() {} } } };
  bctx.window = bctx;
  let ended2 = 0; bctx.endTrip = () => { ended2++; bctx.MaptripBooking.noteTripEnd(); };
  vm.createContext(bctx);
  vm.runInContext(fs.readFileSync(path.join(REPO, 'js/booking.js'), 'utf8'), bctx);
  const B = bctx.MaptripBooking;
  B.save({ id: 'b1', status: 'confirmed', pickupTime: now });
  mem.maptrip_active_booking = 'b1';
  B.finishFromList('b1');
  ok(ended2 === 1 && B.get('b1').status === 'done', '從預約按完成：結束行程並標記完成');
  ok(B.undoTripEnd() === true && B.get('b1').status === 'confirmed' && !B.get('b1').doneAt, '繼續行程：預約還原成已確認');
  ok(B.undoTripEnd() === false, '只撤回一次');
  B.noteTripEnd();
  ok(B.undoTripEnd() === true && B.get('b1').status === 'confirmed', '一般結束（沒動預約）撤回不改預約狀態');

  console.log(`\n${pass} 過 / ${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
