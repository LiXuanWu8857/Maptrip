// sync.js ＋ 保險箱 ＋ 上傳待辦 端到端（假 Firebase，免模擬器）：node tests/vault/sync-e2e.test.js <repo 路徑>
// 重現 12/26：整天上傳沒成功（卡住/離線）→ 重開機 WebView 被清空 → 重新開 App 登入同帳號 → 行程回來並上雲。
// 另測：上傳是「讀雲端→聯集→寫回」不會蓋掉別台補的趟、換帳號不會把司機行程推進別的帳號、登入失效會明講。
const path = require('path');
const H = require('./harness');
const REPO = path.resolve(process.argv[2] || '.');
const { ok, done } = H.runner('同步端到端測試');

// ---------- 假 Firestore（記憶體；整支手機共用＝雲端） ----------
function makeCloud() { return { docs: {}, offline: false, hang: false, listeners: [], denied: false, tokenExpired: false, sortKeys: false, writes: 0, sdkAssert: false, restWrites: 0, restRace: 0, updated: {} }; }
// ---------- 假 Firestore REST 伺服器（獨立實作編解碼，交叉驗證 firestore-rest.js） ----------
function rEnc(v) { if (v === null) return { nullValue: null }; if (typeof v === 'boolean') return { booleanValue: v }; if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }; if (typeof v === 'string') return { stringValue: v }; if (Array.isArray(v)) return { arrayValue: { values: v.map(rEnc) } }; const f = {}; Object.keys(v).forEach(k => f[k] = rEnc(v[k])); return { mapValue: { fields: f } }; }
function rDec(x) { if ('nullValue' in x) return null; if ('booleanValue' in x) return x.booleanValue; if ('integerValue' in x) { if (!/^-?\d+$/.test(x.integerValue)) throw new Error('bad int'); return Number(x.integerValue); } if ('doubleValue' in x) return x.doubleValue; if ('stringValue' in x) return x.stringValue; if ('arrayValue' in x) return ((x.arrayValue || {}).values || []).map(rDec); if ('mapValue' in x) { const o = {}, f = (x.mapValue || {}).fields || {}; Object.keys(f).forEach(k => o[k] = rDec(f[k])); return o; } throw new Error('bad value'); }
function fakeFetch(cloud) {
  const res = (status, obj) => ({ status, ok: status >= 200 && status < 300, json: async () => obj, text: async () => JSON.stringify(obj || {}) });
  return async (url, opt) => {
    if (cloud.offline) throw new TypeError('Load failed');
    const m = /documents\/(users\/[^/]+\/days\/[^?]+|users\/[^/]+\/expenses(?:\/[^?]+)?)(\?(.*))?$/.exec(url); if (!m) return res(400, {});
    if (!/^Bearer tok/.test((opt.headers || {}).Authorization || '')) return res(401, {});
    const p = decodeURIComponent(m[1]);
    if (/\/expenses\/[^/]+$/.test(p)) {
      if (opt.method === 'DELETE') { delete cloud.docs[p]; cloud.restWrites++; return res(200, {}); }
      if (opt.method === 'PATCH') {
        const q = decodeURIComponent(m[3] || ''), mask = (q.match(/updateMask\.fieldPaths=([^&]+)/g) || []).map(x => x.split('=')[1]);
        const body = JSON.parse(opt.body), o = {}; Object.keys(body.fields).forEach(k => o[k] = rDec(body.fields[k]));
        cloud.docs[p] = mask.length ? Object.assign({}, cloud.docs[p] || {}, o) : o; cloud.restWrites++; cloud.lastMask = mask;
        return res(200, {});
      }
    }
    if (opt.method === 'GET' && /\/expenses$/.test(p.split('?')[0])) {
      const col = p.split('?')[0];
      const docs = Object.keys(cloud.docs).filter(k => k.startsWith(col + '/')).map(k => { const d = cloud.docs[k]; const f = {}; Object.keys(d).forEach(x => f[x] = rEnc(d[x])); return { name: 'projects/x/databases/(default)/documents/' + k, fields: f }; });
      return res(200, { documents: docs });
    }
    if (opt.method === 'GET') {
      const d = cloud.docs[p]; if (!d) return res(404, {});
      const f = {}; Object.keys(d).forEach(k => f[k] = rEnc(d[k]));
      return res(200, { name: p, fields: f, updateTime: cloud.updated[p] || 't0' });
    }
    if (opt.method === 'PATCH') {
      const q = decodeURIComponent(m[3] || '');
      if (cloud.restRace > 0) { cloud.restRace--; const cur = cloud.docs[p] || { trips: [] }; cur.trips = cur.trips.concat([cloud.raceTrip]); cloud.docs[p] = cur; cloud.updated[p] = 't' + Date.now() + 'r'; }
      if (q.startsWith('currentDocument.exists=false') && cloud.docs[p]) return res(400, { error: { status: 'FAILED_PRECONDITION' } });
      const um = /currentDocument\.updateTime=(.*)$/.exec(q);
      if (um && (cloud.updated[p] || 't0') !== um[1]) return res(400, { error: { status: 'FAILED_PRECONDITION' } });
      const body = JSON.parse(opt.body), o = {}; Object.keys(body.fields).forEach(k => o[k] = rDec(body.fields[k]));
      cloud.docs[p] = o; cloud.updated[p] = 't' + Date.now() + Math.random(); cloud.restWrites++;
      return res(200, {});
    }
    return res(405, {});
  };
}
// 真的 Firestore 讀回來的物件欄位是照字母排序的（跟本機寫進去的順序不同）
function sortDeep(v) { if (Array.isArray(v)) return v.map(sortDeep); if (v && typeof v === 'object') { const o = {}; Object.keys(v).sort().forEach(k => { o[k] = sortDeep(v[k]); }); return o; } return v; }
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
  const snapOfDoc = (p) => { const d = cloud.docs[p]; return { exists: !!d, id: p.split('/').pop(), data: () => (d ? (cloud.sortKeys ? sortDeep(JSON.parse(JSON.stringify(d))) : JSON.parse(JSON.stringify(d))) : undefined), metadata: { hasPendingWrites: false } }; };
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
        if (cloud.cacheFirst) setTimeout(() => cb({ docs: [], size: 0, empty: true, forEach() {}, docChanges: () => [], metadata: { fromCache: true } }), 0);
        setTimeout(() => cb(collSnap(p)), cloud.cacheFirst ? 300 : 0);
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
      if (cloud.sdkAssert) throw new Error('FIRESTORE (10.12.2) INTERNAL ASSERTION FAILED: Unexpected state (ID: ca9) CONTEXT: {"Pc":"Aborted"}');
      if (cloud.offline) throw Object.assign(new Error('offline'), { code: 'unavailable' });
      if (cloud.denied) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      const writes = [];
      const tx = { get: r => Promise.resolve(snapOfDoc(r.path)), set: (r, d) => { writes.push([r.path, d]); } };
      const out = await fn(tx);
      writes.forEach(([p, d]) => { cloud.writes++; cloud.docs[p] = JSON.parse(JSON.stringify(d)); fire(p); });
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
  const w = H.newWebView(phone, REPO, { wipe: opts.wipe, fetch: fakeFetch(cloud), files: ['js/store.js', 'js/trip-vault.js', 'js/cloud-outbox.js', 'js/file-backup.js', 'js/firestore-rest.js', 'js/sync.js'],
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

  console.log('\n⑥ 12/26 晚上 v1.1.501 回報：「還有 0 趟沒上傳」列一堆舊日期、一直重試（雲端欄位順序不同＋太大被壓縮的日子）');
  {
    const p6 = H.makePhone(), c6 = makeCloud();
    c6.sortKeys = true;
    // 雲端已有 6/14、6/22 兩天（跟本機同樣的趟）；6/22 是單日超過 900KB、雲端存的是壓縮後版本
    const d1 = H.dayOf('2026-06-14', 5);
    const big = H.dayOf('2026-06-22', 4).map(t => Object.assign({}, t, { roadCoords: Array.from({ length: 9000 }, (_, i) => ({ lat: 25 + i / 1e5, lng: 121 + i / 1e5 })) }));
    const { w, auth } = await openApp(p6, c6);
    w.localStorage.setItem('maptrip_data_uid', UID);
    w.TripStore.setDays({ '2026-06-14': d1, '2026-06-22': big }, []);
    const fit = w.MaptripSync._fitForCloud(JSON.parse(JSON.stringify(big.map(w.slimTripForStorage || (t => t)))));
    c6.docs['users/' + UID + '/days/2026-06-14'] = { trips: JSON.parse(JSON.stringify(d1)) };
    c6.docs['users/' + UID + '/days/2026-06-22'] = { trips: fit.trips };
    auth._login(UID);
    await H.sleep(6000);
    const w1 = c6.writes;
    await H.sleep(4000);
    ok(c6.writes - w1 === 0, '開 App 10 秒後不再重複寫雲端（最後 4 秒寫了 ' + (c6.writes - w1) + ' 次，總共 ' + c6.writes + ' 次）');
    ok(!w.MaptripOutbox.info().days.length, '待辦沒有卡著 0 趟的舊日期（' + w.MaptripOutbox.info().days.join(',') + '）');
    ok(cloudTrips(c6, UID, '2026-06-14').length === 5 && cloudTrips(c6, UID, '2026-06-22').length === 4, '雲端兩天的趟數都沒變（5、4）');
  }

  console.log('\n⑦ 12/26 21:29：Firestore SDK「INTERNAL ASSERTION FAILED」之後每個上傳都失敗 → 改走 REST 備用路線');
  {
    const p7 = H.makePhone(), c7 = makeCloud();
    const { w, auth } = await openApp(p7, c7);
    auth._login(UID); await H.sleep(80);
    c7.sdkAssert = true;
    const today = H.dayOf('2026-12-26', 11).map(t => Object.assign({}, t, { totalDist: 3456.78, paymentMethod: 'card', tip: 0.5 }));
    w.TripStore.setDays({ '2026-12-26': today }, []); w.MaptripSync.syncDays(['2026-12-26']);
    await H.sleep(2500);
    const c = cloudTrips(c7, UID, '2026-12-26');
    ok(c.length === 11 && c7.restWrites >= 1, '11 趟經 REST 上雲（REST 寫入 ' + c7.restWrites + ' 次）');
    ok(JSON.stringify(c[0].coords) === JSON.stringify(today[0].coords) && c[0].totalDist === 3456.78 && c[0].tip === 0.5 && c[0].id === today[0].id, '欄位原封不動（座標、小數、整數 id）');
    ok(!w.MaptripOutbox.info().days.length && w.MaptripOutbox.pendingTrips() === 0, '待辦清空、頂列不再顯示未上傳');
    ok(/INTERNAL ASSERTION/.test(w.MaptripSync.status().sdkBroken || ''), '面板會說「雲端連線元件故障，已改用備用路線」');
    // 之後再存一趟：直接走 REST
    const before = c7.restWrites;
    w.TripStore.setDays({ '2026-12-26': today.concat([H.trip('2026-12-26', 12)]) }, []); w.MaptripSync.syncDays(['2026-12-26']);
    await H.sleep(2000);
    ok(cloudTrips(c7, UID, '2026-12-26').length === 12 && c7.restWrites === before + 1, '下一趟也走 REST 上去（12 趟）');
  }

  console.log('\n⑧ SDK 卡住沒回應：不用等下一輪，0.3 秒（正式 20 秒）後同一次就改走 REST');
  {
    const p8 = H.makePhone(), c8 = makeCloud();
    const { w, auth } = await openApp(p8, c8);
    auth._login(UID); await H.sleep(80);
    c8.hang = true;
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 3) }, []); w.MaptripSync.syncDays(['2026-12-26']);
    await H.sleep(2500);
    ok(cloudTrips(c8, UID, '2026-12-26').length === 3 && !w.MaptripOutbox.info().days.length, '卡住時 3 趟經 REST 上雲、待辦清空');
  }

  console.log('\n⑨ REST 讀完、寫之前雲端被別台改過：重讀重來，兩邊的趟都留著');
  {
    const p9 = H.makePhone(), c9 = makeCloud();
    c9.docs['users/' + UID + '/days/2026-12-26'] = { trips: [H.trip('2026-12-26', 20, { fare: 555 })] };
    const { w, auth } = await openApp(p9, c9);
    w.localStorage.setItem('maptrip_data_uid', UID);
    auth._login(UID); await H.sleep(150);
    c9.sdkAssert = true; c9.restRace = 1; c9.raceTrip = H.trip('2026-12-26', 21, { fare: 666 });
    w.TripStore.setDays({ '2026-12-26': w.TripStore.getDay('2026-12-26').concat(H.dayOf('2026-12-26', 2)) }, []); w.MaptripSync.syncDays(['2026-12-26']);
    await H.sleep(2500);
    const c = cloudTrips(c9, UID, '2026-12-26');
    ok(c.length === 4 && c.some(t => t.fare === 555) && c.some(t => t.fare === 666), '雲端 4 趟：原有的、別台剛補的、本機 2 趟都在');
  }

  console.log('\n⑪ SDK 壞掉時用 REST 讀支出清單');
  {
    const p11 = H.makePhone(), c11 = makeCloud();
    c11.docs['users/' + UID + '/expenses/' + UID + '_1'] = { cat: 'fuel', amount: 800, note: '', day: '2026-12-20', ts: 1766000000000, by: UID };
    c11.docs['users/' + UID + '/expenses/' + UID + '_2'] = { cat: 'wash', amount: 150.5, note: '洗車', day: '2026-12-21', ts: 1766000000001, by: UID };
    const { w, auth } = await openApp(p11, c11);
    auth._login(UID); await H.sleep(80);
    const list = await w.MaptripSync.readExpensesRest(UID);
    ok(list.length === 2 && list.some(e => e.id === UID + '_2' && e.amount === 150.5 && e.note === '洗車'), 'REST 讀回 2 筆支出、欄位正確');
  }

  console.log('\n⑫ 12/26 23:44：新增支出時 SDK「INTERNAL ASSERTION」→ 支出改走 REST 寫入／刪除');
  {
    const p12 = H.makePhone(), c12 = makeCloud();
    c12.docs['users/' + UID + '/expenses/' + UID + '_old'] = { cat: 'fuel', amount: 812, note: '', day: '2026-12-20', ts: 1, by: UID, extra: 'keep' };
    const { w, auth } = await openApp(p12, c12);
    auth._login(UID); await H.sleep(80);
    c12.sdkAssert = true;
    // SDK 的 set 也會丟 INTERNAL ASSERTION
    const origCollection = w.firebase.firestore().collection;
    w.firebase.firestore().collection = n => { const r = origCollection(n); const wrap = ref => new Proxy(ref, { get(t, k) { if (k === 'set' || k === 'delete') return () => Promise.reject(new Error('FIRESTORE (10.12.2) INTERNAL ASSERTION FAILED: Unexpected state')); const v = t[k]; return typeof v === 'function' ? (...a) => { const o = v.apply(t, a); return (o && o.path) ? wrap(o) : o; } : v; } }); return wrap(r); };
    await w.MaptripSync.writeExpense(UID, { id: UID + '_new', cat: 'fuel', amount: 812, day: '2026-12-26', ts: 2 });
    ok(c12.docs['users/' + UID + '/expenses/' + UID + '_new'] && c12.docs['users/' + UID + '/expenses/' + UID + '_new'].amount === 812, '12/26 加油 812 經 REST 寫進雲端');
    ok((c12.lastMask || []).includes('amount') && (c12.lastMask || []).includes('by'), '用 updateMask 只更新給的欄位（等同 merge）');
    await w.MaptripSync.writeExpense(UID, { id: UID + '_old', cat: 'fuel', amount: 900, day: '2026-12-20', ts: 1 });
    ok(c12.docs['users/' + UID + '/expenses/' + UID + '_old'].amount === 900 && c12.docs['users/' + UID + '/expenses/' + UID + '_old'].extra === 'keep', '修改舊支出：沒給的欄位保留');
    await w.MaptripSync.deleteExpense(UID, UID + '_new');
    ok(!c12.docs['users/' + UID + '/expenses/' + UID + '_new'], '刪除支出也走 REST');
    ok(/INTERNAL ASSERTION/.test(w.MaptripSync.status().sdkBroken || ''), '面板會說連線元件故障、已改用備用路線');
  }

  console.log('\n⑬ 不開離線快取後，離線開機先收到空的快取快照：不會把整個本機排進待辦');
  {
    const p13 = H.makePhone(), c13 = makeCloud();
    c13.cacheFirst = true;
    const d = H.dayOf('2026-12-20', 5);
    c13.docs['users/' + UID + '/days/2026-12-20'] = { trips: JSON.parse(JSON.stringify(d)) };
    const { w, auth } = await openApp(p13, c13);
    w.localStorage.setItem('maptrip_data_uid', UID);
    w.TripStore.setDays({ '2026-12-20': d }, []);
    auth._login(UID); await H.sleep(150);
    ok(!w.MaptripOutbox.info().days.length, '空的快取快照被略過，待辦沒有被灌滿');
    await H.sleep(5000);
    ok(c13.writes === 0 && !w.MaptripOutbox.info().days.length, '伺服器快照到了也一樣，沒有多餘寫入');
  }

  console.log('\n⑩ REST 編解碼');
  {
    const w = H.newWebView(H.makePhone(), REPO, { files: ['js/firestore-rest.js'] });
    const R = w.MaptripRest;
    const v = { a: 1, b: 2.5, c: 'x', d: [1, { e: null, f: true }], g: [], h: {}, i: -0.00001, big: 1766736000123 };
    ok(JSON.stringify(R.dec(R.enc(v))) === JSON.stringify(v), '往返一致（整數、小數、空陣列、空物件、巢狀）');
    ok(R.enc(1766736000123).integerValue === '1766736000123' && 'doubleValue' in R.enc(25.03456), '時間戳記→integerValue、座標→doubleValue（跟 SDK 一樣）');
  }

  done();
  process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
