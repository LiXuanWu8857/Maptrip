// Firestore 規則測試（模擬器）— 資安修補 v1.1.498
const fs = require('fs');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const firebase = require('firebase/compat/app'); require('firebase/compat/firestore');
const inc = (n) => firebase.firestore.FieldValue.increment(n);
const DAY = 864e5, now = Date.now();
let env, pass = 0, fail = 0;
async function t(name, p) { try { await p; pass++; console.log('  ✓', name); } catch (e) { fail++; console.log('  ✗', name, '—', (e && e.message || e).toString().slice(0, 160)); } }
const db = (uid) => env.authenticatedContext(uid, { email: uid + '@x.com' }).firestore();

(async () => {
  env = await initializeTestEnvironment({ projectId: 'maptrip-test', firestore: { rules: fs.readFileSync(process.argv[2], 'utf8'), host: '127.0.0.1', port: 8085 } });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const a = ctx.firestore();
    await a.doc('invites/AAAAAA').set({ driverUid: 'driver', driverName: 'D', createdAt: now, exp: now + 30 * DAY });
    await a.doc('invites/BBBBBB').set({ driverUid: 'driver', driverName: 'D', createdAt: now, exp: now + 30 * DAY, claimedBy: 'bk1', claimedName: 'B1' });
    await a.doc('invites/EXPIRD').set({ driverUid: 'driver', driverName: 'D', createdAt: now - 40 * DAY, exp: now - DAY });
    await a.doc('invites/REVOKD').set({ driverUid: 'driver', driverName: 'D', createdAt: now, exp: now + 30 * DAY, claimedBy: 'bkold', claimedName: 'X', revoked: true });
    await a.doc('users/driver/meta/access').set({ bookkeepers: { bk1: 'B1' }, allowFareEdit: true });
    await a.doc('groups/G1').set({ name: 'Team', ownerUid: 'owner', createdAt: now, memberCount: 2 });
    await a.doc('groups/G1/members/owner').set({ name: 'O', joinedAt: now });
    await a.doc('groups/G1/members/mem').set({ name: 'M', joinedAt: now });
    await a.doc('groups/G2').set({ name: 'Other', ownerUid: 'o2', createdAt: now, memberCount: 1 });
    await a.doc('groups/G2/members/o2').set({ name: 'O2', joinedAt: now });
    await a.doc('groupInvites/TEAM01').set({ groupId: 'G1', groupName: 'Team', by: 'owner', createdAt: now, exp: now + 30 * DAY });
    await a.doc('groupInvites/OTHER1').set({ groupId: 'G2', groupName: 'Other', by: 'o2', createdAt: now, exp: now + 30 * DAY });
    await a.doc('groupInvites/OLD001').set({ groupId: 'G1', groupName: 'Team', by: 'owner', createdAt: now - 40 * DAY, exp: now - DAY });
    await a.doc('hotspotGrid/25.035_121.566_wk_3').set({ gLat: 25.035, gLng: 121.566, dayType: 'wk', bucket: 3, count: 5, updatedAt: now });
  });
  const cell = { gLat: 25.035, gLng: 121.566, dayType: 'wk', bucket: 3, updatedAt: now };

  console.log('#1 記帳者邀請碼');
  await t('陌生人列出全部邀請碼 → 擋', assertFails(db('evil').collection('invites').get()));
  await t('陌生人用 where driverUid 列別人的 → 擋', assertFails(db('evil').collection('invites').where('driverUid', '==', 'driver').get()));
  await t('司機列自己的邀請碼（processInviteClaims）→ 可', assertSucceeds(db('driver').collection('invites').where('driverUid', '==', 'driver').get()));
  await t('知道碼的人 get → 可（兌換要用）', assertSucceeds(db('bk2').doc('invites/AAAAAA').get()));
  await t('記帳者兌換有效碼（redeemInvite 同款 payload）→ 可', assertSucceeds(db('bk2').doc('invites/AAAAAA').set({ claimedBy: 'bk2', claimedName: 'B2' }, { merge: true })));
  await t('已被兌換的碼被別人搶 → 擋', assertFails(db('evil').doc('invites/BBBBBB').set({ claimedBy: 'evil', claimedName: 'E' }, { merge: true })));
  await t('同一人重複兌換（冪等）→ 可', assertSucceeds(db('bk1').doc('invites/BBBBBB').set({ claimedBy: 'bk1', claimedName: 'B1' }, { merge: true })));
  await t('過期碼兌換 → 擋', assertFails(db('bk3').doc('invites/EXPIRD').set({ claimedBy: 'bk3', claimedName: 'B3' }, { merge: true })));
  await t('被撤銷的記帳者自己把 revoked 改回 false → 擋', assertFails(db('bkold').doc('invites/REVOKD').set({ claimedBy: 'bkold', revoked: false }, { merge: true })));
  await t('兌換時順便改 exp → 擋', assertFails(db('bk4').doc('invites/AAAAAA').set({ claimedBy: 'bk4', exp: now + 999 * DAY }, { merge: true })));
  await t('司機兌換自己的碼 → 擋', assertFails(db('driver').doc('invites/EXPIRD').set({ claimedBy: 'driver' }, { merge: true })));
  await t('司機撤銷（標 revoked）→ 可', assertSucceeds(db('driver').doc('invites/BBBBBB').set({ revoked: true }, { merge: true })));
  await t('司機建立邀請碼（createInvite 同款）→ 可', assertSucceeds(db('driver').doc('invites/NEW001').set({ driverUid: 'driver', driverName: 'D', createdAt: now, exp: now + 30 * DAY })));
  await t('建立時預填 claimedBy → 擋', assertFails(db('driver').doc('invites/NEW002').set({ driverUid: 'driver', createdAt: now, exp: now + DAY, claimedBy: 'x' })));
  await t('冒用別人 driverUid 建碼 → 擋', assertFails(db('evil').doc('invites/NEW003').set({ driverUid: 'driver', createdAt: now, exp: now + DAY })));

  console.log('#2 加入車隊');
  await t('隊長建隊（createCarTeam 兩步）→ 可', (async () => {
    const d = db('newowner');
    await assertSucceeds(d.doc('groups/G9').set({ name: 'N', ownerUid: 'newowner', createdAt: now, memberCount: 1 }));
    await assertSucceeds(d.doc('groups/G9/members/newowner').set({ name: 'N', joinedAt: now }));
  })());
  await t('沒邀請碼直接把自己加進別人車隊 → 擋', assertFails(db('evil').doc('groups/G1/members/evil').set({ name: 'E', joinedAt: now })));
  await t('拿別隊的碼加進 G1 → 擋', assertFails(db('evil').doc('groups/G1/members/evil').set({ name: 'E', joinedAt: now, code: 'OTHER1' })));
  await t('過期碼加入 → 擋', assertFails(db('evil').doc('groups/G1/members/evil').set({ name: 'E', joinedAt: now, code: 'OLD001' })));
  await t('有效碼加入（joinCarTeam 新 payload）→ 可', assertSucceeds(db('joiner').doc('groups/G1/members/joiner').set({ name: 'J', joinedAt: now, code: 'TEAM01' })));
  await t('加入後 memberCount +1 → 可', assertSucceeds(db('joiner').doc('groups/G1').set({ memberCount: inc(1) }, { merge: true })));
  await t('舊版 App 加入（沒帶 code）→ 擋（要先更新 App）', assertFails(db('oldapp').doc('groups/G1/members/oldapp').set({ name: 'O', joinedAt: now })));
  await t('車隊邀請碼被列舉 → 擋', assertFails(db('evil').collection('groupInvites').get()));
  await t('車隊邀請碼 get → 可', assertSucceeds(db('evil').doc('groupInvites/TEAM01').get()));
  await t('建立者把邀請碼 groupId 改成別隊 → 擋', assertFails(db('o2').doc('groupInvites/OTHER1').set({ groupId: 'G1' }, { merge: true })));
  await t('成員建立車隊邀請碼（createTeamInvite 同款）→ 可', assertSucceeds(db('mem').doc('groupInvites/MEM001').set({ groupId: 'G1', groupName: 'Team', by: 'mem', createdAt: now, exp: now + 30 * DAY })));
  await t('非成員替 G1 建邀請碼 → 擋', assertFails(db('evil').doc('groupInvites/EVL001').set({ groupId: 'G1', groupName: 'x', by: 'evil', createdAt: now, exp: now + 30 * DAY })));
  await t('邀請碼效期設 1 年 → 擋', assertFails(db('mem').doc('groupInvites/MEM002').set({ groupId: 'G1', groupName: 'Team', by: 'mem', createdAt: now, exp: now + 365 * DAY })));

  console.log('#3 搶隊長');
  await t('成員改 ownerUid → 擋', assertFails(db('mem').doc('groups/G1').set({ ownerUid: 'mem' }, { merge: true })));
  await t('成員改隊名 → 擋', assertFails(db('mem').doc('groups/G1').set({ name: 'pwned' }, { merge: true })));
  await t('成員 memberCount +5 → 擋', assertFails(db('mem').doc('groups/G1').set({ memberCount: inc(5) }, { merge: true })));
  await t('退隊：先 −1 再刪 members（新順序）→ 可', (async () => {
    const d = db('mem');
    await assertSucceeds(d.doc('groups/G1').set({ memberCount: inc(-1) }, { merge: true }));
    await assertSucceeds(d.doc('groups/G1/members/mem').delete());
  })());
  await t('建隊時 memberCount 不是 1 → 擋', assertFails(db('x').doc('groups/G8').set({ name: 'N', ownerUid: 'x', createdAt: now, memberCount: 9 })));

  console.log('#4 熱點格子');
  await t('正常貢獻 +1（既有格）→ 可', assertSucceeds(db('anyone').doc('hotspotGrid/25.035_121.566_wk_3').set(Object.assign({}, cell, { count: inc(1) }), { merge: true })));
  await t('新格子 count=1 → 可', assertSucceeds(db('anyone').doc('hotspotGrid/25.038_121.566_we_7').set({ gLat: 25.038, gLng: 121.566, dayType: 'we', bucket: 7, count: inc(1), updatedAt: now }, { merge: true })));
  await t('回填 +300 → 可', assertSucceeds(db('anyone').doc('hotspotGrid/25.035_121.566_wk_3').set(Object.assign({}, cell, { count: inc(300) }), { merge: true })));
  await t('單次 +501 → 擋', assertFails(db('anyone').doc('hotspotGrid/25.035_121.566_wk_3').set(Object.assign({}, cell, { count: inc(501) }), { merge: true })));
  await t('減少 count → 擋', assertFails(db('anyone').doc('hotspotGrid/25.035_121.566_wk_3').set(Object.assign({}, cell, { count: inc(-1) }), { merge: true })));
  await t('多塞欄位（免費倉庫）→ 擋', assertFails(db('anyone').doc('hotspotGrid/25.035_121.566_wk_3').set(Object.assign({}, cell, { count: inc(1), blob: 'x'.repeat(5000) }), { merge: true })));
  await t('亂取 cellId → 擋', assertFails(db('anyone').doc('hotspotGrid/hello_world').set(Object.assign({}, cell, { count: 1 }))));
  await t('cellId 與座標不符 → 擋', assertFails(db('anyone').doc('hotspotGrid/24.000_121.566_wk_3').set(Object.assign({}, cell, { count: 1 }))));
  await t('台灣範圍外 → 擋', assertFails(db('anyone').doc('hotspotGrid/35.682_139.767_wk_3').set({ gLat: 35.682, gLng: 139.767, dayType: 'wk', bucket: 3, count: 1, updatedAt: now })));
  await t('新格子 count=1000 → 擋', assertFails(db('anyone').doc('hotspotGrid/25.041_121.566_wk_3').set({ gLat: 25.041, gLng: 121.566, dayType: 'wk', bucket: 3, count: 1000, updatedAt: now })));
  await t('車隊成員寫車隊 grid → 可', assertSucceeds(db('owner').doc('groups/G1/grid/25.035_121.566_wk_3').set(Object.assign({}, cell, { count: inc(1) }), { merge: true })));
  await t('非成員寫車隊 grid → 擋', assertFails(db('evil').doc('groups/G1/grid/25.035_121.566_wk_3').set(Object.assign({}, cell, { count: inc(1) }), { merge: true })));

  console.log('#7 記帳者寫入的型別檢查（擋 XSS 進司機端）');
  await t('記帳者寫正常抽成＋改車資 → 可', assertSucceeds(db('bk1').doc('users/driver/commissions/1765000000000').set({ commission: 20, dispatch: 10, updatedAt: now, by: 'bk1', fareOverride: 250, payOverride: 'card' }, { merge: true })));
  await t('payOverride 塞 HTML → 擋', assertFails(db('bk1').doc('users/driver/commissions/1765000000001').set({ commission: 0, dispatch: 0, payOverride: '"><img src=x onerror=alert(1)>' }, { merge: true })));
  await t('fareOverride 塞字串 → 擋', assertFails(db('bk1').doc('users/driver/commissions/1765000000002').set({ commission: 0, dispatch: 0, fareOverride: '<b>9</b>' }, { merge: true })));
  await t('清除覆蓋（null）→ 可', assertSucceeds(db('bk1').doc('users/driver/commissions/1765000000000').set({ commission: 20, dispatch: 10, fareOverride: null, payOverride: null }, { merge: true })));
  await t('司機本人寫抽成（_pushCommission）→ 可', assertSucceeds(db('driver').doc('users/driver/commissions/1765000000003').set({ commission: 30, dispatch: 0, updatedAt: now, by: 'driver' }, { merge: true })));
  await t('記帳者補登正常手動趟 → 可', assertSucceeds(db('bk1').doc('users/driver/manualTrips/bk1_1').set({ fare: 300, paymentMethod: 'cash', startTime: now, day: '2026-12-17', label: '', manual: true, by: 'bk1' }, { merge: true })));
  await t('手動趟 paymentMethod 塞 HTML → 擋', assertFails(db('bk1').doc('users/driver/manualTrips/bk1_2').set({ fare: 300, paymentMethod: '<svg onload=x>', startTime: now, day: '2026-12-17' })));
  await t('手動趟 fare 是字串 → 擋', assertFails(db('bk1').doc('users/driver/manualTrips/bk1_3').set({ fare: '<img>', paymentMethod: 'cash', startTime: now, day: '2026-12-17' })));
  await t('記帳者寫支出 → 可', assertSucceeds(db('bk1').doc('users/driver/expenses/bk1_9').set({ cat: 'fuel', amount: 500, note: '加油', day: '2026-12-17', ts: now, by: 'bk1' }, { merge: true })));
  await t('支出 amount 是字串 → 擋', assertFails(db('bk1').doc('users/driver/expenses/bk1_10').set({ cat: 'fuel', amount: '<img>', note: '', day: '2026-12-17', ts: now })));
  await t('未授權者寫抽成 → 擋', assertFails(db('evil').doc('users/driver/commissions/1765000000000').set({ commission: 1 }, { merge: true })));
  await t('記帳者刪支出 → 可', assertSucceeds(db('bk1').doc('users/driver/expenses/bk1_9').delete()));

  console.log('既有功能回歸');
  await t('司機寫自己的 days → 可', assertSucceeds(db('driver').doc('users/driver/days/2026-12-17').set({ trips: [{ id: 1, fare: 100 }] })));
  await t('記帳者讀 days → 可', assertSucceeds(db('bk1').doc('users/driver/days/2026-12-17').get()));
  await t('陌生人讀 days → 擋', assertFails(db('evil').doc('users/driver/days/2026-12-17').get()));
  await t('司機寫 meta/access（授權記帳者）→ 可', assertSucceeds(db('driver').doc('users/driver/meta/access').set({ bookkeepers: { bk1: 'B1', bk2: 'B2' } }, { merge: true })));
  await t('司機寫 bookings → 可', assertSucceeds(db('driver').doc('users/driver/bookings/b1').set({ id: 'b1', t: now })));

  console.log(`\n${pass} 過 / ${fail} 失敗`);
  await env.cleanup();
  process.exit(fail ? 1 : 0);
})();
