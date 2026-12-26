// 匯入／開機排序測試：node tests/import/sort-order.test.js <repo 路徑>
// 12/26：從舊儲存救回的下午 20 趟用「匯入備份」補進來，結果排在今晚 20 趟之後（順序亂）。
//   ① planImport：補進來的日子照開始時間排、同一份再匯入不會重複
//   ② TripStore.init：已經存成亂序的日子，開機時自動排好（只改順序、不增不減），重開後還是對的
const path = require('path'), fs = require('fs'), vm = require('vm');
const H = require('../vault/harness');
const REPO = path.resolve(process.argv[2] || '.');
const { ok, done } = H.runner('匯入／開機排序測試');
const T0 = Date.parse('2026-12-26T05:31:00+08:00'), T1 = Date.parse('2026-12-26T18:25:00+08:00');
const mk = (base, n, step) => Array.from({ length: n }, (_, i) => ({ id: base + i * step, startTime: base + i * step, endTime: base + i * step + 300000, fare: 100 + i, paymentMethod: 'cash', coords: [{ lat: 25, lng: 121.5 }] }));
const afternoon = mk(T0, 20, 1800000), evening = mk(T1, 20, 1200000);
const sorted = a => a.every((t, i) => i === 0 || a[i - 1].startTime <= t.startTime);

(async () => {
  console.log('① planImport');
  {
    const ctx = vm.createContext({ console, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
    ctx.window = ctx;
    vm.runInContext(fs.readFileSync(path.join(REPO, 'js/import-backup.js'), 'utf8'), ctx);
    const B = Object.values(ctx).find(v => v && typeof v.planImport === 'function');
    const bk = { app: 'maptrip', kind: 'backup', schema: 1, days: { '2026-12-26': afternoon } };
    const p = B.planImport(bk, { '2026-12-26': evening.slice() }, 'U', {});
    const day = p.merged['2026-12-26'];
    ok(p.addedCount === 20 && day.length === 40, '補進 20 趟，12/26 共 40 趟');
    ok(sorted(day), '12/26 照開始時間排（下午在今晚之前）');
    ok(day[0].id === afternoon[0].id && day[39].id === evening[19].id, '第一趟 05:31、最後一趟今晚最後一趟');
    const p2 = B.planImport(bk, p.merged, 'U', {});
    ok(p2.addedCount === 0, '同一份再匯入：新增 0 趟');
  }

  console.log('\n② TripStore.init 修正已存成亂序的日子');
  {
    const phone = H.makePhone();
    const w1 = H.newWebView(phone, REPO);
    await w1.TripStore.init('maptrip_v1');
    w1.TripStore.setAll({ '2026-12-26': evening.concat(afternoon), '2026-12-25': mk(T0 - 86400000, 3, 3600000) });
    await w1.TripStore.flush();
    ok(!sorted(w1.TripStore.getAll()['2026-12-26']), '前提：存成亂序（今晚在前）');
    const w2 = H.newWebView(phone, REPO);
    await w2.TripStore.init('maptrip_v1');
    const d2 = w2.TripStore.getAll()['2026-12-26'];
    ok(d2.length === 40 && sorted(d2), '重開 App：12/26 自動排好，一趟都沒少');
    ok(w2.TripStore.getAll()['2026-12-25'].length === 3, '其他天不受影響');
    await w2.TripStore.flush(); await H.sleep(50);
    const w3 = H.newWebView(phone, REPO);
    await w3.TripStore.init('maptrip_v1');
    ok(sorted(w3.TripStore.getAll()['2026-12-26']), '再重開：排好的順序有寫回儲存');
    const S = w3.TripStore._sortDays;
    const tie = { d: [{ id: 2, startTime: 5 }, { id: 1, startTime: 5 }] };
    ok(JSON.stringify(S(tie)) === '["d"]' && tie.d[0].id === 1, '同時間再比 id，結果固定');
    ok(S({ d: afternoon.slice() }).length === 0, '本來就排好的不動');
  }
  done();
})();
