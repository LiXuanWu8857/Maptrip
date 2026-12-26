// 上傳待辦（cloud-outbox.js）情境測試，免模擬器：node tests/vault/outbox.test.js <repo 路徑>
// 情境：斷網重試、上傳卡住（逾時）→ 重開連線、沒登入時等登入、上傳中又存檔、未上傳趟數計算、重開 App 待辦還在。
const path = require('path');
const H = require('./harness');
const REPO = path.resolve(process.argv[2] || '.');
const { ok, done } = H.runner('上傳待辦情境測試');

function setup(phone, behave) {
  const w = H.newWebView(phone, REPO, { files: ['js/store.js', 'js/cloud-outbox.js'] });
  const cloud = {};               // day -> ids
  const st = { signed: true, calls: 0, kicks: 0, mode: behave || 'ok' };
  w.TripStore.init('maptrip_v1');
  const O = w.MaptripOutbox;
  O.init({
    timeoutMs: 120,
    upload: async (day) => {
      st.calls++;
      if (st.mode === 'offline') { const e = new Error('Failed to get document because the client is offline.'); e.code = 'unavailable'; throw e; }
      if (st.mode === 'hang') return new Promise(() => {});
      const ids = (w.TripStore.getDay(day) || []).map(t => t.id);
      cloud[day] = Array.from(new Set([...(cloud[day] || []), ...ids]));
      return cloud[day];
    },
    canUpload: () => st.signed,
    localDay: d => w.TripStore.peekAll()[d] || [],
    localDays: () => w.TripStore.peekAll(),
    kickNetwork: () => { st.kicks++; },
  });
  return { w, O, cloud, st };
}

(async () => {
  const phone = H.makePhone();
  console.log('① 斷網：一直重試，畫面顯示未上傳趟數，連上網就補傳');
  {
    const { w, O, cloud, st } = setup(phone, 'offline');
    await w.TripStore.init('maptrip_v1');
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 3) }, []);
    O.enqueue(['2026-12-26'], 'save');
    await O.flush('manual');
    ok(O.pendingTrips() === 3 && O.info().days.join() === '2026-12-26', '斷網時：待辦 1 天、未上傳 3 趟');
    ok(/unavailable/.test(O.info().lastErr), '面板看得到最近錯誤（' + O.info().lastErr + '）');
    ok(O._q()['2026-12-26'].tries === 1 && O._q()['2026-12-26'].next > Date.now(), '排了下一次重試（退避）');
    await O.flush('manual'); await O.flush('manual');
    ok(O._q()['2026-12-26'].tries === 3, '連續失敗 3 次仍保留，不會放棄');
    st.mode = 'ok';
    O.kick('online'); await H.sleep(700);
    ok(O.pendingTrips() === 0 && !O.info().days.length, '連上網：自動補傳，待辦清空');
    ok((cloud['2026-12-26'] || []).length === 3, '雲端收到 3 趟');
  }

  console.log('\n② 重開 App：待辦還在（記在本機），開機後繼續傳');
  {
    const { w, O, st } = setup(phone, 'offline');
    await w.TripStore.init('maptrip_v1');
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 5) }, []);
    O.enqueue(['2026-12-26'], 'save'); await O.flush('manual');
    const again = setup(phone, 'ok');
    await again.w.TripStore.init('maptrip_v1');
    ok(again.O.info().days.join() === '2026-12-26', '新開的 App 讀到上次沒傳完的待辦');
    await again.O.flush('manual');
    ok(!again.O.info().days.length && again.cloud['2026-12-26'].length === 5, '開機後傳完 5 趟');
  }

  console.log('\n③ 上傳卡住（App 切背景、連線斷掉但沒報錯）：逾時算失敗，連卡兩次重開連線');
  {
    const p = H.makePhone();
    const { w, O, st } = setup(p, 'hang');
    await w.TripStore.init('maptrip_v1');
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 2) }, []);
    O.enqueue(['2026-12-26'], 'save');
    await O.flush('manual');
    ok(O.info().lastErr === 'timeout' && O.pendingTrips() === 2, '卡住 → 逾時，仍算未上傳 2 趟');
    await O.flush('manual');
    ok(st.kicks === 1, '連續卡住兩次 → 重開 Firestore 連線');
    st.mode = 'ok'; await O.flush('manual');
    ok(!O.info().days.length, '連線恢復後傳完');
  }

  console.log('\n④ 沒登入：不傳、顯示「未登入 N 趟」，登入後自動傳');
  {
    const p = H.makePhone();
    const { w, O, cloud, st } = setup(p, 'ok');
    await w.TripStore.init('maptrip_v1');
    st.signed = false;
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 4) }, []);
    O.enqueue(['2026-12-26'], 'save'); await O.flush('manual');
    ok(st.calls === 0 && O.pendingTrips() === 4 && !O.info().signedIn, '未登入：一次都沒呼叫上傳，未上傳 4 趟');
    st.signed = true; O.kick('login'); await H.sleep(1700);
    ok(!O.info().days.length && cloud['2026-12-26'].length === 4, '登入後 1.5 秒內自動傳完');
  }

  console.log('\n⑤ 上傳途中又存了一趟：那天留著再傳一次，不會漏');
  {
    const p = H.makePhone();
    const { w, O, cloud, st } = setup(p, 'ok');
    await w.TripStore.init('maptrip_v1');
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 1) }, []);
    let release;
    const slow = new Promise(r => { release = r; });
    O.init(Object.assign({}, { timeoutMs: 2000, canUpload: () => true,
      localDay: d => w.TripStore.peekAll()[d] || [], localDays: () => w.TripStore.peekAll(),
      upload: async day => { const ids = w.TripStore.getDay(day).map(t => t.id); await slow; cloud[day] = ids; return ids; } }));
    O.enqueue(['2026-12-26'], 'save');
    const f = O.flush('manual');
    await H.sleep(10);
    w.TripStore.setDays({ '2026-12-26': H.dayOf('2026-12-26', 2) }, []);
    await H.sleep(5);
    O.enqueue(['2026-12-26'], 'save');
    release(); await f;
    ok(O.info().days.join() === '2026-12-26' && O.pendingTrips() === 1, '第一次只傳到 1 趟 → 第 2 趟仍在待辦');
    await O.flush('manual');
    ok(!O.info().days.length && cloud['2026-12-26'].length === 2, '再傳一次：2 趟都上去了');
  }

  console.log('\n⑥ 計數：刪掉的不算、雲端已有的不算');
  {
    const p = H.makePhone();
    const { w, O } = setup(p, 'ok');
    const d = H.dayOf('2026-12-26', 4);
    const n = O._countPending({ '2026-12-26': {} }, { '2026-12-26': d }, { '2026-12-26': { [String(d[0].id)]: 1 } }, { [String(d[1].id)]: 1 });
    ok(n === 2, '4 趟－雲端有 1－刪掉 1 ＝ 2');
    ok(O._backoff(1) === 15000 && O._backoff(9) === 300000, '退避 15 秒起、最多 5 分鐘');
  }

  done();
  process.exit(process.exitCode || 0);   // 待辦的重試計時器還掛著，測完直接結束
})().catch(e => { console.error(e); process.exit(1); });
