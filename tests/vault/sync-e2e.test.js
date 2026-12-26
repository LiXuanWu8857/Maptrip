// sync.js ＋ 保險箱 ＋ 上傳待辦 端到端（假 Firebase，免模擬器）：node tests/vault/sync-e2e.test.js <repo 路徑>
// 重現 12/26：整天上傳沒成功（卡住/離線）→ 重開機 WebView 被清空 → 重新開 App 登入同帳號 → 行程回來並上雲。
// 另測：上傳是「讀雲端→聯集→寫回」不會蓋掉別台補的趟、換帳號不會把司機行程推進別的帳號、登入失效會明講。
const path = require('path');
const H = require('./harness');
const REPO = path.resolve(process.argv[2] || '.');
const { ok, done } = H.runner('同步端到端測試');

// ---------- 假 Firestore（記憶體；整支手機共用＝雲端） ----------
function makeCloud() { return { docs: {}, offline: false, hang: false, listeners: [], denied: false, tokenExpired: false }; }
function fakeFirebase(cloud) {
  let authCb = null;
  const auth = {
    currentUser: null,
    setPersistence: () => Promise.resolve(), getRedirectResult: () => Promise.resolve(),
    onAuthStateChanged: cb => { authCb = cb; },
    _login(uid) {
      const u = { uid, email: uid + '@x.com', displayName: 'A', emailVerified: true,
        getIdToken: force => cloud.tokenExpired ? Promise.reject(Object.assign(new Error('expired'), { code: 'auth/user-token-expired' })) : Promise.resolve('tok') };
      auth.currentUser = u; authCb && authCb(u);
    },
  };
  const snapOfDoc = (p) => { const d = cloud.docs[p]; return { exists: !!d, id: p.split('/').pop(), data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined), metadata: { hasPendingWrites: false } }; };
  const collSnap = (p) => {
    const docs = Object.keys(cloud.docs).filter(k => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map(snapOfDoc);
    return { docs, size: docs.length, forEach: f => docs.forEach(f), empty: !docs.length, metadata: { fromCache: false },
      docChanges: () => docs.map(doc => ({ type: 'added', doc })) };
  };
  const fire = (p) => cloud.listeners.forEach(l => { if (p.startsWith(l.path + '/')) setTimeout(() => l.cb(collSnap(l.path)), 0); });
  function ref(p) {
    const isDoc = p.split('/').length % 2 === 0;
    return {
      path: p, id: p.split('/').pop(),
      collection: n => ref(p + '/' + n), doc: id => ref(p + '/' + id),
      where() { return this; }, orderBy() { return this; }, limit() { return this; },
      get: () => cloud.offline ? Promise.reject(Object.assign(new Error('offline'), { code: 'unavailable' })) : Promise.resolve(isDoc ? snapOfDoc(p) : collSnap(p)),
      set: (data) => { cloud.docs[p] = JSON.parse(JSON.stringify(data)); fire(p); return Promise.resolve(); },
      delete: () => { delete cloud.docs[p]; return Promise.resolve(); },
      onSnapshot(a, b) {
        const cb = typeof a === 'function' ? a : b;
        if (isDoc) { setTimeout(() => cb(snapOfDoc(p)), 0); return () => {}; }
        const l = { path: p, cb }; cloud.listeners.push(l);
        setTimeout(() => cb(collSnap(p)), 0);
        return () => { cloud.listeners = cloud.listeners.filter(x => x !== l); };
      },
    };
  }
  const db = {
    enablePersistence: () => Promise.resolve(),
    collection: n => ref(n),
    disableNetwork: () => Promise.resolve(), enableNetwork: () => Promise.resolve(),
    runTransaction: async (fn) => {
      if (cloud.hang) return new Promise(() => {});
      if (cloud.offline) throw Object.assign(new Error('offline'), { code: 'unavailable' });
      if (cloud.denied) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      const writes = [];
      const tx = { get: r => Promise.resolve(snapOfDoc(r.path)), set: (r, d) => { writes.push([r.path, d]); } };
      const out = await fn(tx);
      writes.forEach(([p, d]) => { cloud.docs[p] = JSON.parse(JSON.stringify(d)); fire(p); });
      return out;
    },
  };
  const fb = { initializeApp() {}, auth: () => auth, firestore: () => db };
  fb.auth.Auth = { Persistence: { LOCAL: 'local' } };
  fb.firestore.FieldValue = { increment: n => n };
  return { fb, auth, db };
}

async function openApp(phone, cloud, opts) {
  opts = opts || {};
  const { fb, auth } = fakeFirebase(cloud);
  const w = H.newWebView(phone, REPO, { wipe: opts.wipe, files: ['js/store.js', 'js/trip-vault.js', 'js/cloud-outbox.js', 'js/file-backup.js', 'js/sync.js'],
  });
  w.firebase = fb;
  w.FIREBASE_CONFIG = { apiKey: 'AIzaFAKEFAKEFAKE1234', projectId: 'x' };
  await w.TripStore.init('maptrip_v1');
  const r = await w.MaptripVault.restoreAtBoot(3000);
  w.MaptripSync.init();
  return { w, auth, r };
}
const cloudTrips = (cloud, uid, day) => ((cloud.docs['users/' + uid + '/days/' + day] || {}).trips || []);
const UID = 'driverA';

(async () => {
  console.log('① 正常：存檔 → 交易上傳 → 雲端確認 → 待辦清空');
  {
    const phone = H.makePhone(), cloud = makeCloud();
    const { w, auth } = await openApp(phone, cloud);
    auth._login(UID); await H.sleep(50);
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 3) }, []);
    w.MaptripSync.syncDays(['2026-12-26']);
    await H.sleep(1500);
    ok(cloudTrips(cloud, UID, '2026-12-26').length === 3, '雲端有 3 趟');
    ok(w.MaptripOutbox.pendingTrips() === 0 && !w.MaptripOutbox.info().days.length, '待辦清空、未上傳 0 趟');
  }

  console.log('\n② 上傳是聯集：雲端那天有別台補的趟，不會被本機蓋掉');
  {
    const phone = H.makePhone(), cloud = makeCloud();
    const other = H.trip('2026-12-26', 9, { fare: 777 });
    cloud.docs['users/' + UID + '/days/2026-12-26'] = { trips: [other] };
    const { w, auth } = await openApp(phone, cloud);
    w.localStorage.setItem('maptrip_data_uid', UID);
    auth._login(UID); await H.sleep(100);
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 2).concat(w.TripStore.getDay('2026-12-26').filter(t => t.id === other.id)) }, []);
    w.MaptripSync.syncDays(['2026-12-26']); await H.sleep(1500);
    const c = cloudTrips(cloud, UID, '2026-12-26');
    ok(c.length === 3 && c.some(t => t.fare === 777), '雲端 3 趟，別台補的那趟還在');
  }

  console.log('\n③ 12/26 重現：整天上傳卡住 → 重開機 WebView 被清空 → 重開 App 登入同帳號');
  const phone = H.makePhone(), cloud = makeCloud();
  {
    const { w, auth } = await openApp(phone, cloud, {});
    auth._login(UID); await H.sleep(80);
    cloud.hang = true;                                  // 寫入一直排隊、沒有任何錯誤
    for (let i = 1; i <= 21; i++) { w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', i) }, []); w.MaptripSync.syncDays(['2026-12-26']); }
    await H.sleep(800); await w.MaptripVault.flush();
    ok(cloudTrips(cloud, UID, '2026-12-26').length === 0, '雲端 0 趟（跟 12/26 一樣沒上去）');
    ok(w.MaptripOutbox.pendingTrips() === 21, '但待辦清楚記著：未上傳 21 趟（頂列會顯示）');
  }
  {
    cloud.hang = false;
    const { w, auth, r } = await openApp(phone, cloud, { wipe: true });
    ok(r.restored === 21, '重開機後：保險箱補回 21 趟（登入前就回來）');
    ok(w.localStorage.getItem('maptrip_data_uid') === UID, '知道這些行程屬於原帳號');
    auth._login(UID); await H.sleep(5000);
    ok(cloudTrips(cloud, UID, '2026-12-26').length === 21, '重新登入同帳號：21 趟自動上雲（' + cloudTrips(cloud, UID, '2026-12-26').length + '）');
  }

  console.log('\n④ 被清空後登入的是別的帳號（例如記帳帳號）：司機的行程不會被推進去');
  {
    const p2 = H.makePhone(), c2 = makeCloud();
    const { w, auth } = await openApp(p2, c2);
    w.localStorage.setItem('maptrip_data_uid', UID); await w.MaptripVault.onOwner(UID);
    auth._login(UID); await H.sleep(50);
    c2.offline = true;
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 5) }, []); w.MaptripSync.syncDays(['2026-12-26']);
    await H.sleep(600); await w.MaptripVault.flush();
    c2.offline = false;
    const { w: w2, auth: a2 } = await openApp(p2, c2, { wipe: true });
    a2._login('bookkeeperB'); await H.sleep(5000);
    ok(cloudTrips(c2, 'bookkeeperB', '2026-12-26').length === 0, '記帳帳號的雲端沒有被推進司機的行程');
    ok(H.count(w2.TripStore.getAll()) === 0, '記帳帳號登入後本機是空的（換帳號照舊清本機）');
    ok(!w2.MaptripOutbox.info().days.length, '上一個帳號的待辦一併清掉');
    const f = p2.docs['DOCUMENTS/Maptrip備份/vault/u_' + UID + '/days/2026-12-26.json'];
    ok(f && JSON.parse(f.data).trips.length === 5, '司機自己的保險箱 5 趟原封不動');
    const pre = Object.keys(p2.docs).filter(k => /maptrip-preswitch-/.test(k));
    ok(pre.length >= 1, '換帳號前還留了一份 preswitch 完整備份');
  }

  console.log('\n⑤ 登入失效（權杖換不到新的）：頂列寫「登入失效」，不再無聲');
  {
    const p3 = H.makePhone(), c3 = makeCloud();
    const { w, auth } = await openApp(p3, c3);
    auth._login(UID); await H.sleep(50);
    c3.denied = true; c3.tokenExpired = true;
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 2) }, []); w.MaptripSync.syncDays(['2026-12-26']);
    await H.sleep(1500);
    const html = w.MaptripOutbox.panelHtml();
    ok(/登入已失效/.test(html) && /請登出再登入一次/.test(html), '同步面板：「登入已失效，請登出再登入一次」');
    ok(w.MaptripOutbox.pendingTrips() === 2, '未上傳 2 趟仍保留');
    c3.denied = false; c3.tokenExpired = false;
    auth._login(UID); await H.sleep(2500);
    ok(cloudTrips(c3, UID, '2026-12-26').length === 2 && !/登入已失效/.test(w.MaptripOutbox.panelHtml()), '重新登入後自動補傳、提示消失');
  }

  done();
  process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
