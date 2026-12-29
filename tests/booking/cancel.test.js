// 預約取消＋取消原因（v1.1.508）
//   用法：node tests/booking/cancel.test.js <repo 路徑>   （不需要模擬器）
//   載入真的 booking.js / booking-cancel.js，DOM、雲端用假的。
process.env.TZ = 'Asia/Taipei';   // 時間顯示以台灣時間驗
const fs = require('fs'), vm = require('vm'), path = require('path');
const REPO = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };

// ---------- 假 DOM（只做 booking 用到的部分） ----------
const byId = {};
function mk(tag) {
  const e = {
    tagName: tag, id: '', className: '', style: {}, value: '', _html: '', children: [], _listeners: {},
    set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; },
    appendChild(c) { this.children.push(c); if (c.id) byId[c.id] = c; return c; },
    removeChild() {}, setAttribute() {}, addEventListener(t, f) { (this._listeners[t] = this._listeners[t] || []).push(f); },
    querySelector() { return null; }, querySelectorAll() { return []; }, focus() {}, select() {}, setSelectionRange() {},
  };
  return e;
}
const body = mk('body');
const document = {
  body, createElement: mk, addEventListener() {}, execCommand: () => true,
  getElementById(id) {
    if (byId[id]) return byId[id];
    // 對話框內部元素：innerHTML 寫進去後用 id 取（假 DOM 不解析 HTML，在這裡補實體）
    const host = Object.values(byId).find(x => x._html && x._html.indexOf('id="' + id + '"') >= 0);
    if (host) { const e = mk('x'); e.id = id; byId[id] = e; return e; }
    return null;
  },
};

const mem = {};
const localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
const writes = [], toasts = [];
const MaptripSync = { writeBooking: b => writes.push(JSON.parse(JSON.stringify(b))), deleteBooking() {} };

let now = Date.parse('2026-12-29T23:00:00Z');   // 台灣 12/30 07:00
const RealDate = Date;
class FakeDate extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }

const ctx = {
  console, JSON, Math, Object, Array, Set, Map, Promise, String, Number, Date: FakeDate, RegExp,
  setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {}, MutationObserver: function () { this.observe = () => {}; },
  localStorage, navigator: {}, document, MaptripSync, toast: m => toasts.push(m),
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
['js/booking.js', 'js/booking-cancel.js'].forEach(f => vm.runInContext(fs.readFileSync(path.join(REPO, f), 'utf8'), ctx, { filename: f }));
const B = ctx.MaptripBooking, C = ctx.MaptripBookingCancel;

console.log('① 卡片有「✕ 取消」鈕（未跑這筆時）');
const T = Date.parse('2026-12-30T00:00:00Z');   // 台灣 08:00
const b1 = B.save({ id: 'b1', pickupTime: T, name: '陳小姐', phone: '0912', status: 'confirmed', confirmedAt: now - 60000,
  pickup: { text: '蘆洲光榮路120巷8弄65號' }, dests: [{ text: '重慶南路一段10號' }] });
const html = B._cardHtml(b1, null);
ok(/MaptripBooking\.askCancel\('b1'\)/.test(html) && /✕ 取消/.test(html), '卡片有取消鈕');
ok(!/askCancel/.test(B._cardHtml(b1, 'b1')), '跑這筆中不顯示取消（跟直接完成一樣）');
ok(!/askCancel/.test(B._cardHtml(Object.assign({}, b1, { status: 'done' }), null)), '已完成的卡片沒有取消鈕');

console.log('② 按取消 → 對話框，原因可不填');
writes.length = 0;
B.askCancel('b1');
const ov = byId['bk-cancel'];
ok(ov && ov.style.display === 'flex', '對話框打開');
ok(/取消原因（可不填）/.test(ov.innerHTML), '標示可不填');
ok(/陳小姐/.test(byId['bk-cx-sum'].innerHTML) && /08:00/.test(byId['bk-cx-sum'].innerHTML), '顯示這筆的時間與客人');
ok(B.get('b1').status === 'confirmed', '打開對話框不改狀態');
C.close();
ok(ov.style.display === 'none' && B.get('b1').status === 'confirmed' && writes.length === 0, '「先不要」不取消、不寫雲端');

B.askCancel('b1');
byId['bk-cx-reason'].value = '';
C.confirm();
let x = B.get('b1');
ok(x.status === 'cancelled' && x.cancelReason === '' && x.cancelledAt === now, '空白原因也能取消（cancelReason=\'\'）');
ok(writes.length === 1 && writes[0].status === 'cancelled' && writes[0].cancelReason === '', '走 save() 寫雲端（含空原因，蓋掉雲端舊值）');
ok(JSON.parse(mem['maptrip_bookings']).find(b => b.id === 'b1').status === 'cancelled', '本機也存了');
ok(toasts.some(t => /已取消預約/.test(t)), '提示可還原');

console.log('③ 清單：已取消另外一區，顯示原因、可還原');
B.reopen('b1');
B.askCancel('b1'); C.pick(1); ok(byId['bk-cx-reason'].value === '客人改期', '快速選項填入原因');
byId['bk-cx-reason'].value = '  客人改搭\n高鐵  '; C.confirm();
x = B.get('b1');
ok(x.cancelReason === '客人改搭 高鐵', '原因去頭尾空白、換行變空格');
B.save({ id: 'b2', pickupTime: T + 3600000, name: '林先生', status: 'pending', pickup: { text: 'A' } });
B.save({ id: 'b3', pickupTime: T - 86400000 * 3, name: '王小姐', status: 'done', doneAt: now, pickup: { text: 'B' } });
B.save({ id: 'b4', pickupTime: T + 7200000, name: '<b>X</b>', status: 'pending', pickup: { text: 'C' } });
B.cancel('b4', '');
B.open();
const list = byId['bk-list-body'].innerHTML;
const activePart = list.split('bk-cancel-sec')[0];
ok(/林先生/.test(activePart) && !/陳小姐/.test(activePart), '已取消的不在上面的日期分組');
ok(/✕ 已取消（2）/.test(list), '已取消區標題含筆數');
ok(/取消原因：客人改搭 高鐵/.test(list), '顯示取消原因');
ok(/未填原因/.test(list), '沒填原因顯示「未填原因」');
ok(/&lt;b&gt;X&lt;\/b&gt;/.test(list) && !/<b>X<\/b>/.test(list), '客人名稱有跳脫（防 XSS）');
ok(list.indexOf('bk-cancel-sec') < list.indexOf('🏁 已完成（1）'), '已取消區在已完成上面');
ok(list.indexOf('<b>X') < 0 && list.indexOf('&lt;b&gt;X') < list.indexOf('陳小姐'), '已取消依時間新到舊');
ok(/MaptripBooking\.reopen\('b1'\)/.test(list), '有 ↩ 還原鈕');

B.cancel('b1', 'x'.repeat(500));
ok(B.get('b1').cancelReason.length === 200, '原因最長 200 字');
ok(B.cancel('b3', 'no') === null && B.get('b3').status === 'done', '已完成的不能取消');

console.log('④ 還原、提醒/地圖不再算已取消');
B.reopen('b1');
ok(B.get('b1').status === 'confirmed', '還原回「客戶已確認」（有確認過）');
B.reopen('b4');
ok(B.get('b4').status === 'pending', '沒確認過的還原回「待客戶確認」');
B.cancel('b2', '');
ok(B._dueOnMap([B.get('b2')], T + 3600000 - 60000).length === 0, '已取消的不出現在地圖橫幅');
ok(B._upcomingCount([B.get('b2')], 12, now) === 0, '已取消的不算進即將到來的筆數');
ok(B._dueReminders([Object.assign({ reminders: [60] }, B.get('b2'))], T + 3600000 - 30 * 60000, {}).length === 0, '已取消的不跳提醒');

console.log(`\n${pass} 項通過，${fail} 項失敗`);
process.exit(fail ? 1 : 0);
