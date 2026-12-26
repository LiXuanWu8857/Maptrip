// 行程保險箱（trip-vault.js）＋ 檔案備份守門（file-backup.js）情境測試，免模擬器：
//   node tests/vault/vault.test.js <repo 路徑>
// 情境：重開機 WebView 被清空、OTA 換版（另一份空儲存）、還沒解鎖讀不到檔案、寫到一半當掉、
//       換帳號不互相污染、刪掉的不復活、記錄中的行程接回、備份檔只增不減。
const path = require('path');
const H = require('./harness');
const REPO = path.resolve(process.argv[2] || '.');
const { ok, done } = H.runner('保險箱情境測試');
const UID = 'gmailUid123', BK = 'bookkeeperUid9';

async function openApp(phone, opts) {
  const w = H.newWebView(phone, REPO, opts);
  await w.TripStore.init('maptrip_v1');
  const r = await w.MaptripVault.restoreAtBoot(3000);
  return { w, r };
}
async function settle(w) { await H.sleep(400); await w.MaptripVault.flush(); await w.MaptripVault._chain(); }
function saveDay(w, day, trips) { w.TripStore.setDays({ [day]: trips }, []); }

(async () => {
  console.log('純函式');
  {
    const w = H.newWebView(H.makePhone(), REPO);
    const V = w.MaptripVault;
    const a = H.dayOf('2026-12-26', 5);
    ok(V._mergeDay(a, a.slice(0, 2)).length === 5, '_mergeDay：新資料只有 2 趟，舊的 5 趟一趟都不少');
    const edited = Object.assign({}, a[0], { fare: 999 }); delete edited.coords;
    const m = V._mergeDay(a, [edited]).find(t => t.id === a[0].id);
    ok(m.fare === 999 && Array.isArray(m.coords), '_mergeDay：改過的車資用新的，被瘦身拿掉的路線保留舊的');
    ok(JSON.stringify(V._missing({ d: ['1', '2', '3'] }, { d: [{ id: 1 }] }, { 3: 1 })) === '{"d":["2"]}', '_missing：本機缺、不是刪掉的才算');
    ok(V._ownerKey('ab/c..') === 'u_abc' && V._ownerKey('') === 'local', '_ownerKey 只留安全字元');
    ok(JSON.stringify(V._missing({ '2026-12-25': ['7'], '2026-12-26': ['7'] }, { '2026-12-26': [{ id: 7 }] }, {})) === '{}', '_missing：換日搬到隔天的趟（本機在別天）不會再補一份');
    ok(JSON.stringify(V._missing({ '2026-12-25': ['7'], '2026-12-26': ['7'] }, {}, {})) === '{"2026-12-26":["7"]}', '_missing：保險箱兩天都有的同一趟，只補最後一天');
  }

  console.log('\n① 12/26 重開機：WebView 儲存整個被清空（行程＋登入＋data_uid 都沒了）');
  const phone = H.makePhone();
  {
    const { w } = await openApp(phone);
    w.localStorage.setItem('maptrip_data_uid', UID);
    await w.MaptripVault.onOwner(UID);
    const hist = {}; ['2026-12-23', '2026-12-24', '2026-12-25'].forEach(d => { hist[d] = H.dayOf(d, 18); });
    w.TripStore.setDays(hist, []);
    // 12/26 一趟一趟存（模擬每趟收完車資）
    for (let i = 1; i <= 21; i++) { saveDay(w, '2026-12-26', H.dayOf('2026-12-26', i)); await H.sleep(5); }
    await settle(w);
    ok(H.count(w.TripStore.getAll()) === 75, '重開機前：本機 75 趟（3 天×18＋今天 21）');
    ok(!!phone.docs['DOCUMENTS/Maptrip備份/vault/u_' + UID + '/days/2026-12-26.json'], '今天的行程已寫進「文件」資料夾的保險箱');
  }
  {
    const { w, r } = await openApp(phone, { wipe: true });
    ok(r.state === 'ready' && r.restored === 75, '重開機後開 App：自動補回 75 趟（' + JSON.stringify({ state: r.state, restored: r.restored }) + '）');
    ok((w.TripStore.getAll()['2026-12-26'] || []).length === 21, '今天 21 趟全部回來');
    ok(w.localStorage.getItem('maptrip_data_uid') === UID, 'data_uid 從保險箱補回（登入同帳號才會回推雲端、換帳號才會清）');
    ok(w._vaultRestored === 75, '開機後會跳「已從保險箱補回 75 趟」');
  }

  console.log('\n② OTA 換版：新版開在另一份空的儲存（origin/路徑變了）');
  {
    const { w, r } = await openApp(phone, { wipe: true });
    ok(r.restored === 75 && H.count(w.TripStore.getAll()) === 75, '換版後一樣全部補回');
    const { w: w2, r: r2 } = await openApp(phone);   // 同一份儲存再開一次
    ok(r2.restored === 0 && H.count(w2.TripStore.getAll()) === 75, '儲存沒被清時：不重複補、不會變成兩份');
  }

  console.log('\n③ 刪掉的趟不會被補回來；誤刪仍留在保險箱檔案裡');
  {
    const { w } = await openApp(phone);
    const victim = w.TripStore.getAll()['2026-12-26'][3].id;
    // 走 storage.js 的刪除路徑等價：立墓碑＋保險箱墓碑＋本機移除
    const arr = JSON.parse(w.localStorage.getItem('maptrip_deleted') || '[]'); arr.push({ id: victim, at: Date.now() });
    w.localStorage.setItem('maptrip_deleted', JSON.stringify(arr));
    w.MaptripVault.markDeleted(victim);
    saveDay(w, '2026-12-26', w.TripStore.getDay('2026-12-26').filter(t => t.id !== victim));
    await settle(w);
    const { w: w2, r } = await openApp(phone, { wipe: true });
    const back = (w2.TripStore.getAll()['2026-12-26'] || []).some(t => t.id === victim);
    ok(!back && r.restored === 74, '清空後補回 74 趟，刪掉的那趟沒有復活');
    ok(JSON.parse(w2.localStorage.getItem('maptrip_deleted') || '[]').some(d => String(d.id) === String(victim)), '保險箱的墓碑也補回本機（之後雲端合併也不會把它加回來）');
    const file = JSON.parse(phone.docs['DOCUMENTS/Maptrip備份/vault/u_' + UID + '/days/2026-12-26.json'].data);
    ok(file.trips.length === 21, '保險箱檔案裡仍有 21 趟（只增不減，誤刪找得回來）');
  }

  console.log('\n④ 重開機後還沒解鎖：讀不到「文件」資料夾');
  {
    phone.locked = true;
    const { w, r } = await openApp(phone, { wipe: true });
    ok(r.state === 'locked' && !w.MaptripVault.ready(), '保險箱狀態 locked、not ready');
    saveDay(w, '2026-12-26', [H.trip('2026-12-26', 40)]);   // 鎖著時又跑了一趟
    w.TripStore.setDays({ '2026-12-26': [H.trip('2026-12-26', 40)] }, []);
    const wrote = await w.MaptripFileBackup.writeNow('start');
    ok(wrote === false && w.MaptripFileBackup.info().skipWhy === 'vault', '保險箱還沒確認前，檔案備份一律不寫（16:29 空備份蓋掉好備份的情況不會再發生）');
    phone.locked = false;
    const r2 = await w.MaptripVault.restore('retry');
    await settle(w);
    const d26 = w.TripStore.getAll()['2026-12-26'] || [];
    ok(r2.state === 'ready' && d26.length === 21, '解鎖後重試：補回其餘行程，鎖著時跑的那趟也在（今天 ' + d26.length + ' 趟）');
    const file = JSON.parse(phone.docs['DOCUMENTS/Maptrip備份/vault/u_' + UID + '/days/2026-12-26.json'].data);
    ok(file.trips.some(t => t.id === H.trip('2026-12-26', 40).id), '鎖著時寫不進去的那趟，解鎖後也補寫進保險箱');
  }

  console.log('\n⑤ 寫到一半當掉：主檔不見只剩 .tmp');
  {
    const p = 'DOCUMENTS/Maptrip備份/vault/u_' + UID + '/days/2026-12-25.json';
    phone.docs[p + '.tmp'] = phone.docs[p]; delete phone.docs[p];
    const { w, r } = await openApp(phone, { wipe: true });
    ok((w.TripStore.getAll()['2026-12-25'] || []).length === 18, '從 .tmp 讀回 12/25 的 18 趟');
  }

  console.log('\n⑥ 換帳號：保險箱依帳號分開，不互相污染');
  {
    const { w } = await openApp(phone);
    // 換到記帳帳號：sync.js 會清本機、設 data_uid、onOwner
    w.TripStore.clearAll(); w.localStorage.setItem('maptrip_data_uid', BK);
    await w.MaptripVault.onOwner(BK);
    await settle(w);
    ok(H.count(w.TripStore.getAll()) === 0, '記帳帳號登入後：本機沒有司機的行程');
    saveDay(w, '2026-12-26', [H.trip('2026-12-26', 50, { fare: 1 })]);
    await settle(w);
    ok(!!phone.docs['DOCUMENTS/Maptrip備份/vault/u_' + BK + '/days/2026-12-26.json'], '記帳帳號的資料寫在自己的資料夾');
    const driverFile = JSON.parse(phone.docs['DOCUMENTS/Maptrip備份/vault/u_' + UID + '/days/2026-12-26.json'].data);
    ok(!driverFile.trips.some(t => t.fare === 1), '司機的保險箱沒有被記帳帳號的資料混進去');
    // 切回司機
    w.TripStore.clearAll(); w.localStorage.setItem('maptrip_data_uid', UID);
    await w.MaptripVault.onOwner(UID);
    await settle(w);
    const d = w.TripStore.getAll();
    ok((d['2026-12-26'] || []).length === 21 && !(d['2026-12-26'] || []).some(t => t.fare === 1), '切回司機：不用等雲端，保險箱直接補回司機自己的行程');
  }

  console.log('\n⑦ 記錄中的行程：重開機後接回');
  {
    const { w } = await openApp(phone);
    const act = { id: Date.parse('2026-12-26T20:00:00+08:00'), startTime: Date.now() - 600000, coords: [{ lat: 25, lng: 121, t: Date.now() - 600000 }, { lat: 25.01, lng: 121.01, t: Date.now() }] };
    w.MaptripVault.saveActive(act);
    await H.sleep(50); await w.MaptripVault._chain();
    // 20 秒節流：第一次立刻寫
    const { w: w2 } = await openApp(phone, { wipe: true });
    await w2.MaptripVault._chain();
    const a = JSON.parse(w2.localStorage.getItem('maptrip_active') || 'null');
    ok(a && a.id === act.id && a.coords.length === 2, '清空後開 App：記錄中的行程寫回 maptrip_active（開機會自動接回）');
    w2.MaptripVault.clearActive(); await H.sleep(20); await w2.MaptripVault._chain();
    const { w: w3 } = await openApp(phone, { wipe: true });
    await w3.MaptripVault._chain();
    ok(!w3.localStorage.getItem('maptrip_active'), '行程結束後（cleared）就不會再被接回');
  }

  console.log('\n⑧ 檔案備份只增不減');
  {
    const p2 = H.makePhone();
    const { w } = await openApp(p2);
    w.localStorage.setItem('maptrip_data_uid', UID); await w.MaptripVault.onOwner(UID);
    const big = {}; for (let i = 1; i <= 25; i++) big['2026-12-' + String(i).padStart(2, '0')] = H.dayOf('2026-12-' + String(i).padStart(2, '0'), 18);
    w.TripStore.setDays(big, []); await settle(w);
    ok(await w.MaptripFileBackup.writeNow('start') === true, '有資料：寫 latest＋當天 full');
    const latest0 = JSON.parse(p2.docs['DOCUMENTS/Maptrip備份/maptrip-latest.json'].data);
    // 本機只剩今天 3 趟（像被清空後才剛記了幾趟）：保險箱知道有 450 趟 → 不寫
    const { w: w2 } = await openApp(p2, { wipe: true, files: ['js/store.js', 'js/cloud-outbox.js', 'js/file-backup.js', 'js/trip-vault.js'] });
    // 這次故意讓保險箱「認得」但本機缺很多：先把補回的拿掉，模擬補回前
    w2.TripStore.clearAll(); w2.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 3) }, []);
    const wrote = await w2.MaptripFileBackup.writeNow('auto');
    ok(wrote === false && w2.MaptripFileBackup.info().skipWhy === 'shrunk', '本機比保險箱少很多 → 不寫備份，改叫保險箱補回');
    await H.sleep(50); await w2.MaptripVault._chain();
    ok(H.count(w2.TripStore.getAll()) >= 450, '保險箱自動補回（本機現在 ' + H.count(w2.TripStore.getAll()) + ' 趟）');
    ok(await w2.MaptripFileBackup.writeNow('auto') === true, '補回後才寫備份');
    const latest1 = JSON.parse(p2.docs['DOCUMENTS/Maptrip備份/maptrip-latest.json'].data);
    ok(latest1.tripCount >= latest0.tripCount, 'latest 趟數沒有變少（' + latest0.tripCount + ' → ' + latest1.tripCount + '）');
    // latest 聯集：本機少了一天（非刪除），latest 仍保留
    const B = w2.MaptripFileBackup;
    const u = B._unionDays({ '2026-12-20': H.dayOf('2026-12-20', 5) }, { '2026-12-21': H.dayOf('2026-12-21', 2) }, {}, '2026-12-12');
    ok(H.count(u) === 7, '_unionDays：舊 latest 有、本機沒有的日子保留');
  }

  console.log('\n⑩ 支出（12/26 22:47 支出全部不見）：保險箱另存、清空後補回快取並排進待上傳');
  {
    const p3 = H.makePhone();
    const { w } = await openApp(p3);
    w.localStorage.setItem('maptrip_data_uid', UID); await w.MaptripVault.onOwner(UID);
    const exps = [{ id: UID + '_1', cat: 'fuel', amount: 800, day: '2026-12-20', ts: 1 }, { id: UID + '_2', cat: 'wash', amount: 150, day: '2026-12-21', ts: 2 }, { id: UID + '_3', cat: 'food', amount: 90, day: '2026-12-22', ts: 3 }];
    w.MaptripVault.noteExpenses(exps); await H.sleep(700); await w.MaptripVault._chain();
    w.MaptripVault.markExpenseDeleted(UID + '_3'); await H.sleep(700); await w.MaptripVault._chain();
    w.MaptripVault.noteExpenses([]);   // 換帳號清快取那種空清單：不會讓保險箱變少
    await H.sleep(700); await w.MaptripVault._chain();
    const { w: w2 } = await openApp(p3, { wipe: true });
    const cache = JSON.parse(w2.localStorage.getItem('maptrip_expenses') || '[]');
    ok(cache.length === 2 && cache.some(e => e.amount === 800) && !cache.some(e => e.amount === 90), '清空後開 App：支出快取補回 2 筆（刪掉的那筆不回來）');
    const pend = JSON.parse(w2.localStorage.getItem('maptrip_exp_pending_' + UID) || '[]');
    ok(pend.length === 2, '補回的支出排進待上傳（雲端沒有的會補送，已有的會被略過）');
    ok(w2.MaptripVault.info().lastRestore.expenses === 2, '面板顯示「上次自動補回 2 筆支出」');
  }

  console.log('\n⑨ 網頁版（不是 App）：保險箱安靜停用、照常開機');
  {
    const { w, r } = await openApp(H.makePhone(), { native: false });
    ok(r.state === 'off' && w.MaptripVault.ready(), '網頁版 state=off，不擋任何東西');
  }

  done();
  process.exit(process.exitCode || 0);   // 待辦的重試計時器還掛著，測完直接結束
})().catch(e => { console.error(e); process.exit(1); });
