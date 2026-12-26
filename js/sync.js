// ===== 雲端同步（Firebase + Google 登入 + Firestore）=====
// 設計：
//   - 資料仍以 localStorage 為「主來源」，雲端只是備份/同步副本。
//   - 登入後：監聽雲端 → 合併進本地 → 重繪；本地每次儲存 → 推上雲端。
//   - 合併以「日期」為單位，同一天內以每趟 id 去重，多裝置不會互相覆蓋。
//   - 未設定 Firebase 或未登入時，整個功能安靜停用，App 照常運作。
(function () {
  'use strict';

  let auth = null, db = null, user = null, unsub = null, unsubDel = null, unsubComm = null, unsubManual = null, unsubBooking = null, ready = false;
  let cloudInfo = { days: 0, trips: 0, at: 0 };   // 雲端資料摘要（診斷用）
  const warnedDays = new Set();                    // 已提示過備份失敗的日期（避免重複跳提示）
  const trimmedDays = new Set();                   // 已提示過「資料太大、壓縮後上傳」的日期

  // Firestore 單筆文件上限 ~1MiB。單日資料太大（多半是「沒貼到路的原始 GPS 軌跡」）會讓
  // 整天「上傳失敗、靜默掉資料」（12/13 血淚）。上傳前先量大小，太大就「逐級瘦身」，
  // 務必讓「紀錄（車資/時間/付款/里程）」一定上得去，只在必要時才犧牲可畫的路線細節。
  const CLOUD_MAX = 900 * 1024;                    // 留安全邊際
  function _docBytes(o) {
    try { return new Blob([JSON.stringify(o)]).size; } catch (_) {}
    try { return unescape(encodeURIComponent(JSON.stringify(o))).length; } catch (_) { return (JSON.stringify(o) || '').length; }
  }
  function _stripKey(trips, key) {
    return trips.map(function (t) { var c = Object.assign({}, t); delete c[key]; return c; });
  }
  // 回 { trips, level }：0=原樣、1=丟 roadCoords、2=coords 壓頭尾、3=丟 coords（只留紀錄）。
  // 每一級都保留車資/時間/付款等紀錄欄位，只動「畫路線用」的座標。
  function _fitForCloud(trips) {
    if (_docBytes({ trips: trips }) <= CLOUD_MAX) return { trips: trips, level: 0 };
    var t1 = _stripKey(trips, 'roadCoords');
    if (_docBytes({ trips: t1 }) <= CLOUD_MAX) return { trips: t1, level: 1 };
    var t2 = t1.map(function (t) {
      var c = Object.assign({}, t);
      if (Array.isArray(c.coords) && c.coords.length > 2)
        c.coords = [c.coords[0], c.coords[c.coords.length - 1]].map(function (p) { return { lat: p.lat, lng: p.lng }; });
      return c;
    });
    if (_docBytes({ trips: t2 }) <= CLOUD_MAX) return { trips: t2, level: 2 };
    return { trips: _stripKey(t2, 'coords'), level: 3 };
  }

  // v1.1.502：比對內容用（物件鍵排序後再序列化）。Firestore 讀回來的欄位順序跟本機不同，
  // 直接 JSON.stringify 比會永遠「不一樣」→ 每次快照都回推、回推又觸發快照（無限重傳）。
  function _canon(v) {
    if (Array.isArray(v)) return '[' + v.map(_canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + _canon(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  // 這天「要寫上雲的版本」（瘦身後）跟雲端現有的一樣 → 不用寫。
  //   單日太大被壓縮過的日子，雲端本來就比本機少路線，要拿壓縮後的版本比，否則永遠不一樣。
  function _sameAsCloud(merged, cloudTrips) {
    try { return _canon(_fitForCloud(JSON.parse(JSON.stringify(merged))).trips) === _canon(cloudTrips || []); } catch (_) { return false; }
  }

  function log(...a) { try { if (window.dbg) window.dbg('[sync] ' + a.join(' ')); } catch (_) {} }
  function toastMsg(m) { try { if (window.toast) window.toast(m); } catch (_) {} }

  function cfgValid(c) {
    return c && typeof c.apiKey === 'string' && c.apiKey.length > 10 && !c.apiKey.includes('PASTE');
  }

  function init() {
    const cfg = window.FIREBASE_CONFIG;
    if (typeof firebase === 'undefined' || !cfgValid(cfg)) { updateUI(); return; }
    try {
      firebase.initializeApp(cfg);
      auth = firebase.auth();
      db = firebase.firestore();
      // 離線佇列：離線時的讀取走本地快取、寫入自動排隊，連網後 Firestore 自己補送。
      // 失敗（多分頁/環境不支援）就安靜略過，不影響既有「localStorage 備援＋開機合併」路徑。
      // v1.1.504：不再開啟 Firestore 的 IndexedDB 離線快取。12/26 21:29、23:44 兩次「INTERNAL ASSERTION FAILED:
      //   Unexpected state」，很可能是那份快取在 WebView 儲存被清/換過之後壞掉。離線排隊/重送現在由
      //   上傳待辦（cloud-outbox.js）＋行程保險箱負責，不需要 SDK 的離線快取。
      if (window.__MT_FS_PERSIST) { try { db.enablePersistence({ synchronizeTabs: false }).catch(() => {}); } catch (_) {} }
      ready = true;
      _initOutbox();
      // 持久化登入狀態（即使關 App 也保持登入）
      auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});
      auth.onAuthStateChanged(u => { user = u; onAuth(u); });
      // 用 redirect 方式登入時，回來後取結果
      auth.getRedirectResult().catch(() => {});
    } catch (e) {
      log('init failed ' + (e && e.code));
    }
    updateUI();
  }

  function onAuth(u) {
    _authGen++;                                // v1.1.499：身分換了 → 舊的重試/自檢計時器全部作廢
    _authErr = ''; _serverSnapSeen = false; Object.keys(_cloudDayIds).forEach(k => { delete _cloudDayIds[k]; });
    cloudInfo = null; _daysErr = ''; _daysRetry = 0; _healSettled = '';   // 不再沿用上一個帳號的「雲端 N 天」（12/20 面板顯示的是舊數字）
    if (_daysRetryT) { clearTimeout(_daysRetryT); _daysRetryT = null; }
    if (_healT) { clearTimeout(_healT); _healT = null; }
    updateUI();
    if (u) {
      // 帳號隔離：本機（IndexedDB/localStorage）不是照帳號分開的。換帳號時若不清，
      // 會① 顯示到上一個帳號的行程 ② 首快照把上一個帳號的「本機獨有日子」回推進新帳號雲端（污染）。
      var prev = _getDataUid();
      var dec = _switchDecision(prev, u.uid);
      _pushLocalOK = dec.pushLocalOK;          // 只有「延續同帳號」才可回推本機獨有日子
      if (dec.clear) {
        // v1.1.494：清本機前先留一份 App 外的完整檔案（原生 App＋Filesystem 外掛才有；必須在清之前同步取資料）
        try { if (window.MaptripFileBackup) MaptripFileBackup.writeNow('preswitch-' + (prev || '')); } catch (_) {}
        _clearLocalForSwitch();                // 換帳號 → 先清本機
        try { if (window.MaptripOutbox) MaptripOutbox._reset(); } catch (_) {}   // 上一個帳號的待辦不能推進這個帳號
      }
      _setDataUid(u.uid);
      // v1.1.501：行程保險箱記住擁有者（WebView 被清空也知道是誰的）；換帳號則補回這個帳號保險箱裡的趟
      try { if (window.MaptripVault) MaptripVault.onOwner(u.uid, { adoptLocal: !prev }); } catch (_) {}
      try { if (window.MaptripOutbox) MaptripOutbox.kick('login'); } catch (_) {}
      // 記住登入過的帳號（給「免密碼快速切換」用；是否存密碼由同意欄決定，見 account-switch.js）
      try { if (window.MaptripAccounts) MaptripAccounts.onLogin(u.uid, u.email || '', u.displayName || ''); } catch (_) {}
      pullAndListen(); loadProfile(); loadPrefs(); setTimeout(processInviteClaims, 1500);
      _scheduleHeal('login', HEAL_LOGIN_MS);   // v1.1.499 保險：登入/換帳號後確認雲端行程真的抓回本機
    }
    else {
      profileName = ''; needsName = false;
      if (unsub) { unsub(); unsub = null; }
      if (unsubDel) { unsubDel(); unsubDel = null; }
      if (unsubComm) { unsubComm(); unsubComm = null; }
      if (unsubManual) { unsubManual(); unsubManual = null; }
      if (unsubBooking) { unsubBooking(); unsubBooking = null; }
    }
  }

  // ===== 換帳號後「沒從雲端抓回本機」的保險（v1.1.499，12/20 血淚）=====
  // 12/20 晚 Gmail↔記帳 來回切 4 次：22:17 切回有抓回，22:50 切回卻沒抓回，本機 0 MB、歷史空白，
  // 要手動按「清除本機並重抓雲端」才回來。程式碼路徑（模擬器實測切 6 次）每次都會抓回，
  // 所以缺口在「下載監聽沒送到資料就斷掉」時沒有任何補救：
  //   ① days 監聽出錯（換身分當下權限錯誤、網路中斷…）＝永久停止，沒有重試
  //   ② 面板的「雲端 N 天」從不重置，顯示的是上一個身分的舊數字，看不出監聽已經斷了
  // 修法：監聽出錯自動重試（退避）；登入後 15 秒、回到前景時，若本機缺雲端的日子就直接讀雲端補回。
  //   補回只「寫本機、不回推雲端」，所以不會碰雲端資料。
  var HEAL_LOGIN_MS = 15000, HEAL_MIN_GAP_MS = 60000;
  var RETRY_MS = [2000, 5000, 15000, 30000, 60000, 120000];
  var _authGen = 0;            // 每次 onAuth +1；非同步回呼看到 gen 變了就放棄（避免舊帳號的結果寫進新帳號）
  var _daysErr = '';           // 最近一次 days 監聽錯誤碼（面板顯示）
  var _daysRetry = 0, _daysRetryT = null;
  var _healT = null, _healBusy = false, _healAt = 0, _lastHeal = null;
  var _healSettled = '';       // 上次自檢「沒缺」時的 雲端天數:本機天數；一樣就不再讀（有些雲端日子全是已刪趟，本機天數本來就少）

  // 純函式（供測試）：雲端有、本機沒有的「活」趟（不在墓碑裡）所在的日子。
  //   cloud/local：{ day: trips[] }；dead：Set(已刪除趟 id)。
  function _missingDays(cloud, local, dead) {
    var out = [];
    Object.keys(cloud || {}).forEach(function (day) {
      var have = {};
      ((local || {})[day] || []).forEach(function (t) { if (t && t.id != null) have[String(t.id)] = 1; });
      var miss = (cloud[day] || []).some(function (t) {
        return t && t.id != null && !(dead && dead.has(t.id)) && !have[String(t.id)];
      });
      if (miss) out.push(day);
    });
    return out.sort();
  }
  // 純函式（供測試）：要不要花一次「讀全部雲端日子」來自檢。
  //   監聽有送到資料、本機天數也不少於雲端 → 不用讀（省讀取次數）；其他情況都讀。
  function _needHealRead(cloudInfo, localDayCount, daysErr) {
    if (daysErr) return true;
    if (!cloudInfo) return true;                       // 監聽一直沒送到資料
    return localDayCount < (cloudInfo.days || 0);
  }
  function _scheduleHeal(reason, ms) {
    if (_healT) clearTimeout(_healT);
    var gen = _authGen;
    _healT = setTimeout(function () { _healT = null; if (gen === _authGen) healFromCloud(reason); }, ms);
  }
  // 讀雲端全部日子，把本機缺的補回本機（不回推）。回傳補回的天數；沒做事回 0。
  async function healFromCloud(reason, force) {
    if (!ready || !user || _healBusy) return 0;
    var localCount = Object.keys(TripStore.peekAll ? TripStore.peekAll() : getLocal()).length;
    if (!force && !_needHealRead(cloudInfo, localCount, _daysErr)) return 0;
    if (!force && !_daysErr && cloudInfo && _healSettled === cloudInfo.days + ':' + localCount) return 0;
    if (!force && Date.now() - _healAt < HEAL_MIN_GAP_MS) return 0;
    var gen = _authGen;
    _healBusy = true; _healAt = Date.now();
    try {
      var snap = await daysCol().get();
      if (gen !== _authGen || !user) return 0;          // 讀的期間換了帳號 → 丟掉
      var cloud = {}, trips = 0;
      snap.forEach(function (doc) { cloud[doc.id] = (doc.data() || {}).trips || []; trips += cloud[doc.id].length; });
      if (!cloudInfo || !(snap.metadata && snap.metadata.fromCache)) cloudInfo = { days: snap.size, trips: trips, at: Date.now() };
      var miss = _missingDays(cloud, TripStore.peekAll ? TripStore.peekAll() : getLocal(), deletedIdSet());
      _lastHeal = { at: Date.now(), reason: reason, days: miss.length };
      _healSettled = miss.length ? '' : (cloudInfo.days + ':' + Object.keys(TripStore.peekAll ? TripStore.peekAll() : getLocal()).length);
      if (miss.length) {
        var sub = {}; miss.forEach(function (d) { sub[d] = cloud[d]; });
        mergeCloudIntoLocal(sub, false, { noPush: true });
        log('heal ' + reason + ': 補回 ' + miss.length + ' 天');
        toastMsg('已從雲端補回 ' + miss.length + ' 天行程');
        try { if (window.__mtLog) window.__mtLog('sync:heal ' + reason + ' days=' + miss.length); } catch (_) {}
      }
      updateUI();
      return miss.length;
    } catch (e) {
      log('heal fail ' + reason + ' ' + (e && e.code));
      return 0;
    } finally { _healBusy = false; }
  }
  // days 監聽出錯：記下錯誤、退避重試整組監聽，並安排一次補回自檢
  function _onDaysErr(err) {
    var code = (err && err.code) || 'error';
    log('snapshot err ' + code);
    try { if (window.__mtLog) window.__mtLog('sync:days listen err ' + code + ' retry=' + _daysRetry); } catch (_) {}
    _daysErr = code; unsub = null;
    updateUI();
    if (!user || _daysRetry >= RETRY_MS.length) return;
    var gen = _authGen, wait = RETRY_MS[_daysRetry++];
    if (_daysRetryT) clearTimeout(_daysRetryT);
    _daysRetryT = setTimeout(function () {
      _daysRetryT = null;
      if (gen !== _authGen || !user) return;
      pullAndListen();
      _scheduleHeal('retry', 8000);
    }, wait);
  }
  // 回到前景：本機是空的、或監聽斷了 → 自檢一次（有節流）
  try {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || !user) return;
      if (_daysErr && !unsub && !_daysRetryT) { _daysRetry = 0; pullAndListen(); }
      healFromCloud('resume');
    });
  } catch (_) {}

  // ===== 帳號隔離（換帳號不再看到/回推上一個帳號的行程）=====
  var DATAUID_KEY = 'maptrip_data_uid';
  var _pushLocalOK = false;   // 是否可把「本機有、雲端沒有」的日子回推雲端（延續同帳號才安全）
  function _getDataUid() { try { return localStorage.getItem(DATAUID_KEY) || ''; } catch (_) { return ''; } }
  function _setDataUid(uid) { try { localStorage.setItem(DATAUID_KEY, uid || ''); } catch (_) {} }
  // 純函式（供測試）：prev＝上一個擁有本機資料的帳號；uid＝現在登入的帳號。
  //   clear＝是否清本機（換帳號才清）；pushLocalOK＝是否可回推本機獨有日子（延續同帳號才可）。
  function _switchDecision(prev, uid) {
    return { clear: !!(prev && prev !== uid), pushLocalOK: prev === uid };
  }
  // 預約本機備份（按帳號分開）：換帳號清本機前先備份，登入後雲端快照再併回。
  // 這樣即使規則沒部署（預約沒上雲）或離線 backlog，切帳號也不會弄丟預約。
  function _bkBakKey(uid) { return 'mt_bk_bak_' + (uid || ''); }
  // 「雲端上看過的預約 id」（上一次伺服器快照的 id 清單）：用來分辨「本機有、雲端沒有」是
  // ①還沒上雲（要補回）還是 ②已被刪除（不可復活）。
  function _bkSeenKey(uid) { return 'mt_bk_seen_' + (uid || ''); }
  // 純函式（供測試）：雲端清單 ∪ 本機（備份＋目前清單），以 id 去重、雲端優先。
  //   seen＝上次伺服器快照有的 id；fromServer＝這次快照來自伺服器（非離線快取）。
  //   本機有、雲端沒有：
  //     - 沒在雲端出現過 → 還沒上雲 → 保留並補回雲端（push）
  //     - 曾在雲端出現過、這次伺服器快照卻沒有 → 已被刪除（本機或別台）→ 丟掉，不復活
  //     - 曾出現過但這次是離線快取（可能不完整）→ 先保留、不補寫
  //   v1.1.416 版沒有 seen → 刪掉的預約每次快照都被備份「救回來」＝刪不掉（使用者回報）。
  function _mergeBk(cloud, bak, seen, fromServer) {
    cloud = cloud || []; bak = bak || [];
    var ids = {}; cloud.forEach(function (b) { if (b && b.id != null) ids[String(b.id)] = 1; });
    var was = {}; (seen || []).forEach(function (id) { was[String(id)] = 1; });
    var push = [], keep = [], done = {};
    bak.forEach(function (b) {
      if (!b || b.id == null) return;
      var id = String(b.id);
      if (ids[id] || done[id]) return;
      done[id] = 1;
      if (!was[id]) { push.push(b); keep.push(b); }
      else if (!fromServer) keep.push(b);
    });
    var nextSeen = fromServer ? Object.keys(ids) : Object.keys(Object.assign({}, was, ids));
    return { list: cloud.concat(keep), push: push, seen: nextSeen };
  }
  // Firestore 不接受 undefined 欄位（set() 直接丟錯）。新預約的座標在還沒查到前是
  // {text, lat: undefined, lng: undefined} → 以前每筆新預約都寫不上雲（被 catch 靜默吞掉），
  // 規則部署後雲端快照一來就把本機蓋掉＝「新增後更新就不見」。→ 寫入前先剝掉 undefined。
  function _cleanBk(b) { try { return JSON.parse(JSON.stringify(b)); } catch (_) { return b; } }
  function _bkBakRead(uid) { try { return JSON.parse(localStorage.getItem(_bkBakKey(uid)) || '[]') || []; } catch (_) { return []; } }
  function _bkBakWrite(uid, list) { try { localStorage.setItem(_bkBakKey(uid), JSON.stringify(list || [])); } catch (_) {} }
  function _clearLocalForSwitch() {
    try { if (window.TripStore && TripStore.clearAll) TripStore.clearAll(); } catch (_) {}
    try { localStorage.removeItem('maptrip_deleted'); } catch (_) {}
    try { localStorage.removeItem('maptrip_active'); } catch (_) {}
    // 換帳號一併重置支出雲端同步（取消舊訂閱、清支出快取、下次開報表重新綁新帳號），
    // 否則會顯示上一個帳號的支出、舊訂閱還在跑（與 v265 行程隔離同一類坑）。
    try { if (window.MaptripFinance && MaptripFinance.resetExpenseSync) MaptripFinance.resetExpenseSync(); } catch (_) {}
    try { if (window.MaptripManual && MaptripManual.clear) MaptripManual.clear(); } catch (_) {}   // 換帳號清手動紀錄快取
    try { if (window.MaptripBookkeeper && MaptripBookkeeper.clearDataCache) MaptripBookkeeper.clearDataCache(); } catch (_) {}   // 換帳號清記帳者的司機資料快取（避免看到上一個帳號快取）
    // 換帳號清預約前，先把「上一個帳號」的預約備份到該帳號專屬 key（切回來或雲端空時可還原，杜絕遺失）
    try {
      var _prevUid = _getDataUid();                       // 此時尚未 _setDataUid，仍是上一個帳號
      var _bkRaw = localStorage.getItem('maptrip_bookings');
      if (_prevUid && _bkRaw && _bkRaw !== '[]') localStorage.setItem(_bkBakKey(_prevUid), _bkRaw);
    } catch (_) {}
    try { localStorage.removeItem('maptrip_bookings'); if (window.MaptripBooking && MaptripBooking.clear) MaptripBooking.clear(); } catch (_) {}   // 換帳號清預約
    // 換帳號清共享熱點偏好快取（groupId 屬於帳號；貢獻計數/去重也重來）
    _prefs = null;
    try { localStorage.removeItem('mt_hs_prefs'); localStorage.removeItem('mt_hs_contrib'); localStorage.removeItem('mt_hs_done'); } catch (_) {}
    try { if (window.refreshAfterSync) window.refreshAfterSync(); } catch (_) {}
    log('account switch → local cleared');
  }
  // 手動：清本機並重新從雲端下載（換帳號後、或本機顯示到別帳號資料時修復）
  function resetLocal() {
    if (!ready || !user) { toastMsg('請先登入雲端'); return; }
    _clearLocalForSwitch();
    _pushLocalOK = false;                     // 剛清完、未驗證延續 → 這次不回推（避免污染雲端）
    _authGen++; cloudInfo = null; _daysErr = ''; _daysRetry = 0;
    if (_daysRetryT) { clearTimeout(_daysRetryT); _daysRetryT = null; }
    if (unsub) { unsub(); unsub = null; }
    if (unsubDel) { unsubDel(); unsubDel = null; }
    if (unsubComm) { unsubComm(); unsubComm = null; }
    if (unsubManual) { unsubManual(); unsubManual = null; }
    if (unsubBooking) { unsubBooking(); unsubBooking = null; }
    pullAndListen();
    _scheduleHeal('reset', HEAL_LOGIN_MS);
    toastMsg('已清除本機並重新從雲端下載');
  }

  // ===== 使用者顯示名稱（記帳者/司機互相辨識用）=====
  let profileName = '', needsName = false;
  function profileDoc() { return db.collection('users').doc(user.uid).collection('meta').doc('profile'); }
  async function loadProfile() {
    needsName = false; profileName = '';
    try {
      const snap = await profileDoc().get();
      const nm = snap.exists && snap.data() && snap.data().name;
      if (nm) profileName = nm;
      else needsName = true;                 // 成功讀到、但沒名字 → 要求輸入
    } catch (_) {
      needsName = false;                      // 讀取失敗（網路）→ 不強制，避免把人鎖在外面
    }
    updateUI();
  }
  function setName(name) {
    name = (name || '').trim();
    if (!ready || !user || !name) return;
    profileName = name; needsName = false;
    try { profileDoc().set({ name: name, updatedAt: Date.now() }, { merge: true }).catch(function () {}); } catch (_) {}
    try { if (user.updateProfile) user.updateProfile({ displayName: name }).catch(function () {}); } catch (_) {}
    updateUI();
  }

  // ===== 記帳者模式（設計 X：記帳者只能讀行程、讀寫抽成）=====
  function myUid() { return user ? user.uid : null; }
  // 資安（v1.1.498）：別人寫的雲端資料進本機前消毒（safe-data.js；沒載到就原樣，相容舊版）
  function _safe() { return window.MaptripSafe || null; }
  function _sName(v, max) { var S = _safe(); return S ? S.text(v, max || 60) : String(v == null ? '' : v); }
  function _sComm(c) { var S = _safe(); return S ? S.commission(c) : (c || {}); }
  function myName() { return profileName || (user && user.displayName) || ''; }
  function _randCode() {
    var s = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', c = '';
    for (var i = 0; i < 6; i++) c += s[Math.floor(Math.random() * s.length)];
    return c;
  }
  // 司機：產生邀請碼
  async function createInvite() {
    if (!ready || !user) throw new Error('尚未登入');
    for (var t = 0; t < 6; t++) {
      var code = _randCode();
      var ref = db.collection('invites').doc(code);
      var snap = await ref.get();
      if (snap.exists) continue;
      await ref.set({ driverUid: user.uid, driverName: _sName(myName()), createdAt: Date.now(), exp: Date.now() + 30 * 864e5 });
      return code;
    }
    throw new Error('請再試一次');
  }
  // 純函式（供測試）：邀請碼是否可被 myUid 兌換 → 回傳阻擋原因字串，null=可兌換。
  // 一碼一用：已被別人兌換就擋（先兌換者贏）；同一人重複兌換視為冪等（放行）。
  function _claimBlock(d, myUid) {
    if (!d) return '邀請碼不存在';
    if (d.exp && d.exp < Date.now()) return '邀請碼已過期';
    if (d.driverUid === myUid) return '不能加入自己';
    if (d.claimedBy && d.claimedBy !== myUid) return '此邀請碼已被使用，請向司機索取新的一組';
    return null;
  }
  // 純函式（供測試）：司機端 processInviteClaims 是否該把此邀請的兌換者加進授權清單。
  // 跳過 revoked（撤銷後標記）→ 撤銷才不會被下一次自動處理又加回來。
  function _shouldAuthorize(d, bk) {
    return !!(d && d.claimedBy && !d.revoked && d.claimedBy !== d.driverUid && bk[d.claimedBy] === undefined);
  }
  // 記帳者：輸入邀請碼綁定
  async function redeemInvite(code) {
    if (!ready || !user) throw new Error('尚未登入');
    code = (code || '').trim().toUpperCase();
    if (!code) throw new Error('請輸入邀請碼');
    var ref = db.collection('invites').doc(code);
    var snap = await ref.get();
    var d = snap.exists ? snap.data() : null;
    var block = _claimBlock(d, user.uid);
    if (block) throw new Error(block);
    await ref.set({ claimedBy: user.uid, claimedName: _sName(myName()) }, { merge: true });   // 回填 → 司機端自動授權
    await db.collection('users').doc(user.uid).collection('linkedDrivers').doc(d.driverUid)
      .set({ name: _sName(d.driverName), since: Date.now() }, { merge: true });
    return { driverUid: d.driverUid, driverName: _sName(d.driverName) };
  }
  // 司機：把已被兌換的邀請 → 加進授權清單（自己產生的碼＝已同意，自動處理）
  async function processInviteClaims() {
    if (!ready || !user) return;
    try {
      var q = await db.collection('invites').where('driverUid', '==', user.uid).get();
      var accessRef = db.collection('users').doc(user.uid).collection('meta').doc('access');
      var accSnap = await accessRef.get();
      var bk = (accSnap.exists && accSnap.data().bookkeepers) || {};
      var changed = false;
      q.forEach(function (doc) {
        var d = doc.data();
        if (_shouldAuthorize(d, bk)) { bk[d.claimedBy] = _sName(d.claimedName); changed = true; }
      });
      if (changed) { await accessRef.set({ bookkeepers: bk }, { merge: true }); updateUI(); }
    } catch (_) {}
    // 開關鏡像獨立於邀請處理（invites 查詢失敗也要補寫）
    try {
      var as2 = await db.collection('users').doc(user.uid).collection('meta').doc('access').get();
      await _mirrorFareFlag(as2.exists ? as2.data() : null);
    } catch (_) {}
  }
  // 司機：目前授權的記帳者清單
  async function listBookkeepers() {
    if (!ready || !user) return [];
    try {
      var snap = await db.collection('users').doc(user.uid).collection('meta').doc('access').get();
      var bk = (snap.exists && snap.data().bookkeepers) || {};
      return Object.keys(bk).map(function (uid) { return { uid: uid, name: _sName(bk[uid]) }; });
    } catch (_) { return []; }
  }
  // 司機：移除某記帳者授權（並把他兌換過的邀請碼標記 revoked，
  // 否則下次 processInviteClaims 會看到舊 claimedBy 又把他加回來＝撤銷無效）
  async function removeBookkeeper(uid) {
    if (!ready || !user) return;
    var ref = db.collection('users').doc(user.uid).collection('meta').doc('access');
    var snap = await ref.get();
    var bk = (snap.exists && snap.data().bookkeepers) || {};
    delete bk[uid];
    await ref.set({ bookkeepers: bk }, { merge: true });
    // 撤銷持久化：把此記帳者兌換過的邀請碼標記 revoked
    try {
      var q = await db.collection('invites').where('driverUid', '==', user.uid).get();
      var ps = [];
      q.forEach(function (doc) {
        if ((doc.data() || {}).claimedBy === uid) ps.push(doc.ref.set({ revoked: true }, { merge: true }));
      });
      await Promise.all(ps);
    } catch (_) {}
    updateUI();
  }
  // 記帳者：我協助記帳的司機清單
  async function listLinkedDrivers() {
    if (!ready || !user) return [];
    var out = [];
    try {
      var q = await db.collection('users').doc(user.uid).collection('linkedDrivers').get();
      q.forEach(function (doc) { out.push({ driverUid: doc.id, name: _sName((doc.data() || {}).name) }); });
    } catch (_) {}
    return out;
  }
  // 記帳者：取消一位司機（只移除自己這邊的清單；司機端可自行撤銷授權）
  async function unlinkDriver(driverUid) {
    if (!ready || !user) return;
    try { await db.collection('users').doc(user.uid).collection('linkedDrivers').doc(driverUid).delete(); } catch (_) {}
  }
  // 記帳者：讀某司機的行程 + 抽成 + 名稱
  // 記帳者用不到 GPS 路徑：剝掉 coords/roadCoords，其餘欄位（車資/付款/時間/抽成/叫車/小費…）全留。
  function _slimTripForBk(t) {
    if (!t || typeof t !== 'object') return t;
    var o = {};
    for (var k in t) {
      if (k === 'coords' || k === 'roadCoords') continue;
      if (Object.prototype.hasOwnProperty.call(t, k)) o[k] = t[k];
    }
    return o;
  }
  async function readDriverData(driverUid) {
    var res = { days: {}, commissions: {}, expenses: [], manualTrips: [], name: '', allowFareEdit: false };
    if (!ready || !user) return res;
    var base = db.collection('users').doc(driverUid);
    // 五個子集合原本逐一 await（序列 5 趟 round-trip，記帳者選司機後常等很久）。
    // 改成 Promise.all 一次併發送出，總延遲≈最慢的那一個 → 明顯加快（v271）。
    // days 是授權關鍵：讀不到多半＝未授權/規則未部署 → 必須讓錯誤往上拋出提示；
    // 其餘（profile/commissions/expenses/manualTrips）讀不到不擋，各自吞掉。
    var soft = function (p) { return p.then(function (s) { return s; }, function () { return null; }); };
    var r = await Promise.all([
      soft(base.collection('meta').doc('profile').get()),
      base.collection('days').get(),                 // 不吞：失敗要拋
      soft(base.collection('commissions').get()),
      soft(base.collection('expenses').get()),
      soft(base.collection('manualTrips').get()),
      soft(base.collection('meta').doc('access').get())   // 授權改車資開關（#3）；記帳者通常讀不到（規則只放 profile）
    ]);
    var p = r[0], q = r[1], cq = r[2], eq = r[3], mq = r[4], ac = r[5];
    if (p && p.exists) res.name = _sName(p.data().name);
    // 效能：記帳者只看車資/付款/時間，用不到 GPS 路徑。下載回來的每趟仍帶 coords/roadCoords
    // （貼路路徑，重度司機累積起來很肥）→ 讀進來當下就剝掉，省記憶體＋後續處理（_resolve/
    // _summary/paint）＋讓本機快取小到可安全存 localStorage。只剝這兩個欄位，其餘全留。
    var S = _safe();
    var tr = function (t) { t = _slimTripForBk(t); return S ? S.trip(t) : t; };
    q.forEach(function (doc) { res.days[doc.id] = ((doc.data() || {}).trips || []).map(tr); });
    if (cq) cq.forEach(function (doc) { res.commissions[doc.id] = _sComm(doc.data()); });
    if (eq) eq.forEach(function (doc) { var e = doc.data() || {}; e.id = doc.id; res.expenses.push(S ? S.expense(e) : e); });
    if (mq) mq.forEach(function (doc) { var m = doc.data() || {}; m.id = doc.id; res.manualTrips.push(S ? S.manualTrip(m) : m); });
    res.allowFareEdit = _fareFlag(p && p.exists ? p.data() : null, ac && ac.exists ? ac.data() : null);
    return res;
  }
  // 司機本人或記帳者：寫某司機某趟的抽成（extra 可帶 {fareOverride, payOverride}＝記帳者改車資，#3）。
  // fareOverride/payOverride 傳 undefined 就不動該欄位（merge:true）；傳 null 代表清除覆蓋。
  async function writeCommission(driverUid, tripId, commission, dispatch, extra) {
    if (!ready || !user) throw new Error('尚未登入');
    var payload = { commission: commission || 0, dispatch: dispatch || 0, updatedAt: Date.now(), by: user.uid };
    if (extra && 'fareOverride' in extra) payload.fareOverride = extra.fareOverride;   // 可為數字或 null（清除）
    if (extra && 'payOverride' in extra) payload.payOverride = extra.payOverride;
    await db.collection('users').doc(driverUid).collection('commissions').doc(String(tripId))
      .set(payload, { merge: true });
  }
  // 司機本人：主動抓一次自己的抽成集合（記帳者填的抽成/車資覆蓋），套進本機各趟。
  // 平常有 onSnapshot 即時同步，這支供「收支」手動更新鈕：登入即抓、不必等監聽。回傳套用筆數。
  async function pullCommissions() {
    if (!ready || !user) throw new Error('尚未登入');
    var snap = await db.collection('users').doc(user.uid).collection('commissions').get();
    var applied = 0;
    snap.forEach(function (doc) {
      var c = _sComm(doc.data());
      if (window.applyCommission && window.applyCommission(doc.id, c.commission || 0, c.dispatch || 0, c.fareOverride, c.payOverride)) applied++;
    });
    return applied;
  }
  // ── 授權記帳者改車資的開關（meta/access.allowFareEdit）──
  // 讀司機的 access 文件（bookkeepers + allowFareEdit）。記帳者讀某司機、司機讀自己皆可。
  async function getAccess(driverUid) {
    if (!ready || !user) return { bookkeepers: {}, allowFareEdit: false };
    var uid = driverUid || user.uid;
    var snap = await db.collection('users').doc(uid).collection('meta').doc('access').get();
    var d = (snap.exists && snap.data()) || {};
    return { bookkeepers: d.bookkeepers || {}, allowFareEdit: !!d.allowFareEdit };
  }
  // 司機本人：設定「允許記帳者修改車資」開關。
  // 血淚（v1.1.428）：規則只讓記帳者讀 meta/profile、讀 meta/access 被拒 → readDriverData 一律讀成「沒開」，
  // 開關從 v328 起在記帳者端從沒生效過。修法：真正的授權仍在 access（規則用 get() 檢查寫入），
  // 另鏡像一份到 profile.allowFareEdit 讓記帳者「看得到」；profile 只有司機本人可寫，記帳者無法偽造。
  async function setAllowFareEdit(on) {
    if (!ready || !user) throw new Error('尚未登入');
    var meta = db.collection('users').doc(user.uid).collection('meta');
    await meta.doc('access').set({ allowFareEdit: !!on }, { merge: true });
    try { await meta.doc('profile').set({ allowFareEdit: !!on }, { merge: true }); } catch (_) {}
  }
  // 純函式：記帳者端判斷開關。讀得到 access（司機本人/規則放行）以 access 為準；否則看 profile 鏡像。
  function _fareFlag(profile, access) {
    if (access && typeof access.allowFareEdit === 'boolean') return access.allowFareEdit;
    return !!(profile && profile.allowFareEdit === true);
  }
  // 司機端開機：access 的開關若與 profile 鏡像不一致就補寫（修好「已經開過、但鏡像還不存在」的舊資料）
  async function _mirrorFareFlag(accData) {
    if (!ready || !user) return;
    var want = !!(accData && accData.allowFareEdit);
    var pref = db.collection('users').doc(user.uid).collection('meta').doc('profile');
    var ps = await pref.get();
    var have = ps.exists ? (ps.data() || {}).allowFareEdit : undefined;
    if (have === want || (!want && have === undefined)) return;
    await pref.set({ allowFareEdit: want }, { merge: true });
  }

  // ── 支出（expenses）：司機本人或記帳者皆可讀寫某司機的支出集合 ──
  // 文件 id 用 <寫入者uid>_<ts>，避免司機/記帳者同毫秒雙寫撞號。
  // 讀取某司機全部支出（回傳陣列，每筆帶 id）。
  async function readExpenses(driverUid) {
    var out = [];
    if (!ready || !user) return out;
    var eq = await db.collection('users').doc(driverUid).collection('expenses').get();
    var S = _safe();
    eq.forEach(function (doc) { var e = doc.data() || {}; e.id = doc.id; out.push(S ? S.expense(e) : e); });
    return out;
  }
  // 寫一筆支出。傳入的 e = { id?, cat, amount, note, day, ts }；回傳最終 id。
  async function writeExpense(driverUid, e) {
    if (!ready || !user) throw new Error('尚未登入');
    var id = (e && e.id) ? String(e.id) : (user.uid + '_' + Date.now());
    var data = { cat: (e && e.cat) || 'other', amount: (e && e.amount) || 0,
                 note: (e && e.note) || '', day: (e && e.day) || '',
                 ts: (e && e.ts) || Date.now(), by: user.uid };
    // v1.1.504：SDK 壞掉/沒回應 → 改走 REST（12/26 23:44 新增支出跳 INTERNAL ASSERTION）
    await _withRest('expense write',
      () => db.collection('users').doc(driverUid).collection('expenses').doc(id).set(data, { merge: true }),
      token => MaptripRest.patchDoc({ projectId: (window.FIREBASE_CONFIG || {}).projectId, token: token, path: 'users/' + driverUid + '/expenses/' + id, data: data, merge: true }));
    return id;
  }
  // SDK 先試（15 秒），壞掉就走 REST；看到 INTERNAL ASSERTION 之後這次開 App 都直接走 REST
  async function _withRest(what, sdkFn, restFn) {
    if (!(_sdkBroken || _preferRest) || !window.MaptripRest) {
      try { return await Promise.race([sdkFn(), new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('sdk-timeout'), { code: 'sdk-timeout' })), SDK_WAIT_MS))]); }
      catch (e) {
        if (!window.MaptripRest || !_sdkFatal(e)) throw e;
        if (/INTERNAL ASSERTION/i.test(String(e && e.message))) { _sdkBroken = String(e.message).slice(0, 120); updateUI(); }
        try { if (window.__mtLog) window.__mtLog('sync:' + what + ' → REST (' + String((e && (e.code || e.message)) || '').slice(0, 40) + ')'); } catch (_) {}
      }
    }
    const token = await user.getIdToken();
    const r = await restFn(token);
    _restOk++;
    return r;
  }
  // 刪一筆支出。
  async function deleteExpense(driverUid, id) {
    if (!ready || !user) throw new Error('尚未登入');
    await _withRest('expense delete',
      () => db.collection('users').doc(driverUid).collection('expenses').doc(String(id)).delete(),
      token => MaptripRest.deleteDoc({ projectId: (window.FIREBASE_CONFIG || {}).projectId, token: token, path: 'users/' + driverUid + '/expenses/' + String(id) }));
  }
  // ── 手動紀錄（manualTrips）：記帳者代司機補登當日路程（司機忘記按/現金單）──
  // 獨立子集合 users/{driverUid}/manualTrips/{id}，id＝<寫入者uid>_<ts>，
  // 刻意「不寫進司機的 days 文件」以免蓋掉司機 App 的 GPS 行程；記帳者端讀取時再併進當日顯示。
  // 抽成/叫車沿用既有 commissions 集合（key＝此 id），機制單一。
  async function writeManualTrip(driverUid, t) {
    if (!ready || !user) throw new Error('尚未登入');
    var id = (t && t.id) ? String(t.id) : (user.uid + '_' + Date.now());
    await db.collection('users').doc(driverUid).collection('manualTrips').doc(id)
      .set({ fare: (t && t.fare) || 0, paymentMethod: (t && t.paymentMethod) || 'cash',
             startTime: (t && t.startTime) || Date.now(), day: (t && t.day) || '',
             label: (t && t.label) || '', manual: true, by: user.uid }, { merge: true });
    return id;
  }
  async function deleteManualTrip(driverUid, id) {
    if (!ready || !user) throw new Error('尚未登入');
    await db.collection('users').doc(driverUid).collection('manualTrips').doc(String(id)).delete();
  }

  // ── 預約（bookings）：司機本人的預約，users/{uid}/bookings/{id} 每筆一份 ──
  async function writeBooking(b) {
    if (!ready || !user || !b || !b.id) return;
    var clean = _cleanBk(b);
    // 先記進本帳號備份：就算這次寫雲端失敗（離線/規則），下次快照也會補寫、不會被雲端蓋掉
    var bak = _bkBakRead(user.uid).filter(function (x) { return x && String(x.id) !== String(clean.id); });
    bak.push(clean); _bkBakWrite(user.uid, bak);
    try { await db.collection('users').doc(user.uid).collection('bookings').doc(String(clean.id)).set(clean, { merge: true }); }
    catch (e) { log('booking write fail ' + (e && (e.code || e.message))); }
  }
  async function deleteBooking(id) {
    if (!ready || !user || id == null) return;
    // 備份一併移除，否則下次快照又把它「救回來」
    _bkBakWrite(user.uid, _bkBakRead(user.uid).filter(function (x) { return x && String(x.id) !== String(id); }));
    try { await db.collection('users').doc(user.uid).collection('bookings').doc(String(id)).delete(); }
    catch (e) { log('booking del fail ' + (e && e.code)); }
  }

  // 訂閱某司機支出的即時變動（司機端本機用，記帳者改的支出即時回讀）。
  // cb 收到完整陣列；回傳 unsubscribe 函式。
  function listenExpenses(driverUid, cb) {
    if (!ready || !user) return function () {};
    // includeMetadataChanges：排隊中的寫入被伺服器確認時也通知（finance 據此放掉待上傳備份）。
    return db.collection('users').doc(driverUid).collection('expenses').onSnapshot({ includeMetadataChanges: true }, function (snap) {
      var out = [], confirmed = {}, fromCache = !!(snap.metadata && snap.metadata.fromCache);
      var S = _safe();
      snap.forEach(function (doc) {
        var e = doc.data() || {}; e.id = doc.id; out.push(S ? S.expense(e) : e);
        if (!fromCache && !(doc.metadata && doc.metadata.hasPendingWrites)) confirmed[doc.id] = 1;
      });
      try { cb(out, { fromCache: fromCache, confirmed: confirmed }); } catch (_) {}
    }, function (e) { log('expenses listen fail ' + (e && e.code)); try { if (window.__mtLog) window.__mtLog('expense:listen fail ' + (e && e.code)); } catch (_) {} });
  }

  // ===== 共享找客熱點 / 車隊（Phase 1，私人小圈）=====
  // 池子只存去識別化格子次數：groups/{gid}/grid/{cellId} = {gLat,gLng,dayType,bucket,count,updatedAt}
  //   —— 無 uid、無精確座標、無車資、無實際時間點。k-匿名（讀取時 count<2 丟）在 hotspot-share.js。
  // prefs（users/{uid}/meta/prefs）記 { shareHotspots, groupId, groupName }；本機鏡像一份 mt_hs_prefs
  //   供 contribute 快讀（完成一趟就寫，不宜每趟再 round-trip 讀雲端）。
  var PREFS_KEY = 'mt_hs_prefs';         // 本機鏡像 { shareHotspots, groupId, groupName }
  var CONTRIB_KEY = 'mt_hs_contrib';     // 每日貢獻計數 { day:'YYYY-MM-DD', n }
  var DONE_KEY = 'mt_hs_done';           // 已貢獻的 tripId 陣列（前端去重，一趟一次）
  var DAILY_CAP = 300, BACKFILL_CAP = 500, BATCH = 400;
  var _prefs = null;

  function prefsDoc() { return db.collection('users').doc(user.uid).collection('meta').doc('prefs'); }
  function _readPrefsLocal() { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'); } catch (_) { return null; } }
  function _writePrefsLocal(p) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p || {})); } catch (_) {} }
  // 登入後載入偏好（先用本機鏡像秒回、再以雲端校正）。
  async function loadPrefs() {
    _prefs = _readPrefsLocal() || { shareHotspots: false, groupId: null, groupName: '', shareGlobal: false };
    try {
      var snap = await prefsDoc().get();
      if (snap.exists) {
        var d = snap.data() || {};
        _prefs = { shareHotspots: !!d.shareHotspots, groupId: d.groupId || null, groupName: d.groupName || '', shareGlobal: !!d.shareGlobal };
        _writePrefsLocal(_prefs);
      }
    } catch (_) {}
    updateUI();
  }
  function _prefsNow() { return _prefs || _readPrefsLocal() || {}; }
  // 目前車隊狀態（面板/貢獻用；優先記憶體快取、否則本機鏡像）。
  function myTeam() {
    var p = _prefsNow();
    return { groupId: p.groupId || null, shareHotspots: !!p.shareHotspots, name: p.groupName || '' };
  }
  // 全體共享（Phase 2）開關狀態。
  function shareGlobalOn() { return !!_prefsNow().shareGlobal; }
  // 合併寫入 prefs（保留未帶到的欄位）。
  function _savePrefs(patch) {
    var p = Object.assign({}, _prefsNow(), patch);
    _prefs = p; _writePrefsLocal(p); return prefsDoc().set(p, { merge: true });
  }
  // 開/關「貢獻＋看隊友熱點」（沒退隊，只切分享）。
  async function setShareHotspots(on) {
    if (!ready || !user) throw new Error('尚未登入');
    await _savePrefs({ shareHotspots: !!on });
    updateUI();
  }
  // 開/關「貢獻＋看全體熱點」（Phase 2；與車隊獨立）。
  async function setShareGlobal(on) {
    if (!ready || !user) throw new Error('尚未登入');
    await _savePrefs({ shareGlobal: !!on });
    updateUI();
  }
  // 建立車隊（自己當隊長，自動加入並開分享）。回傳 { groupId, name }。
  async function createCarTeam(name) {
    if (!ready || !user) throw new Error('尚未登入');
    name = (name || '').trim() || '我的車隊';
    var ref = db.collection('groups').doc();
    var gid = ref.id;
    name = _sName(name, 40) || '我的車隊';
    await ref.set({ name: name, ownerUid: user.uid, createdAt: Date.now(), memberCount: 1 });
    await ref.collection('members').doc(user.uid).set({ name: _sName(myName()), joinedAt: Date.now() });
    await _saveTeamPrefs({ shareHotspots: true, groupId: gid, groupName: name });
    updateUI();
    return { groupId: gid, name: name };
  }
  // 產生車隊邀請碼（比照記帳者邀請碼；30 天效期）。
  async function createTeamInvite() {
    if (!ready || !user) throw new Error('尚未登入');
    var t = myTeam();
    if (!t.groupId) throw new Error('請先建立或加入車隊');
    for (var i = 0; i < 6; i++) {
      var code = _randCode();
      var ref = db.collection('groupInvites').doc(code);
      var snap = await ref.get();
      if (snap.exists) continue;
      await ref.set({ groupId: t.groupId, groupName: _sName(t.name, 40), by: user.uid, createdAt: Date.now(), exp: Date.now() + 30 * 864e5 });
      return code;
    }
    throw new Error('請再試一次');
  }
  // 純函式（供測試）：車隊邀請碼是否可被 myUid 加入 → 阻擋原因字串，null=可加入。
  function _teamClaimBlock(d, myUid, myGroupId) {
    if (!d) return '邀請碼不存在';
    if (d.exp && d.exp < Date.now()) return '邀請碼已過期';
    if (d.groupId && d.groupId === myGroupId) return '你已經在這個車隊了';
    return null;
  }
  // 用邀請碼加入車隊（加入 members、memberCount +1、寫 prefs 並開分享）。
  async function joinCarTeam(code) {
    if (!ready || !user) throw new Error('尚未登入');
    code = (code || '').trim().toUpperCase();
    if (!code) throw new Error('請輸入邀請碼');
    var ref = db.collection('groupInvites').doc(code);
    var snap = await ref.get();
    var d = snap.exists ? snap.data() : null;
    var block = _teamClaimBlock(d, user.uid, myTeam().groupId);
    if (block) throw new Error(block);
    var gref = db.collection('groups').doc(d.groupId);
    // 資安（v1.1.498）：members 文件帶邀請碼，Firestore 規則回查 groupInvites 驗證（沒碼＝不能自己加入別人車隊）
    await gref.collection('members').doc(user.uid).set({ name: _sName(myName()), joinedAt: Date.now(), code: code });
    try { await gref.set({ memberCount: firebase.firestore.FieldValue.increment(1) }, { merge: true }); } catch (_) {}
    var gName = _sName(d.groupName, 40);
    await _saveTeamPrefs({ shareHotspots: true, groupId: d.groupId, groupName: gName });
    updateUI();
    return { groupId: d.groupId, name: gName };
  }
  // 退出車隊（移除 members、memberCount −1、清 prefs.groupId 並關分享）。
  async function leaveCarTeam() {
    if (!ready || !user) return;
    var t = myTeam();
    if (t.groupId) {
      // 先 −1 再刪 members：規則只准「成員」改 memberCount，先刪就沒資格扣（以前人數只增不減）
      try { await db.collection('groups').doc(t.groupId).set({ memberCount: firebase.firestore.FieldValue.increment(-1) }, { merge: true }); } catch (_) {}
      try { await db.collection('groups').doc(t.groupId).collection('members').doc(user.uid).delete(); } catch (_) {}
    }
    await _saveTeamPrefs({ shareHotspots: false, groupId: null, groupName: '' });
    updateUI();
  }
  // 純函式（供測試）：每日貢獻上限。state＝已存 {day,n}、today＝'YYYY-MM-DD'、want＝要加幾次。
  //   回 { take:實際可加, next:更新後 {day,n} }。跨日自動歸零。
  function _capTake(state, today, want) {
    want = (want == null) ? 1 : want;
    var cur = (state && state.day === today) ? (state.n || 0) : 0;
    var take = Math.max(0, Math.min(DAILY_CAP - cur, want));
    return { take: take, next: { day: today, n: cur + take } };
  }
  function _todayStr() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function _capRead() { try { return JSON.parse(localStorage.getItem(CONTRIB_KEY) || 'null'); } catch (_) { return null; } }
  function _capWrite(s) { try { localStorage.setItem(CONTRIB_KEY, JSON.stringify(s)); } catch (_) {} }
  function _doneList() { try { return JSON.parse(localStorage.getItem(DONE_KEY) || '[]'); } catch (_) { return []; } }
  function _doneHas(id) { return _doneList().indexOf(String(id)) >= 0; }
  function _doneAdd(id) { try { var s = _doneList(); s.push(String(id)); if (s.length > 2000) s = s.slice(-2000); localStorage.setItem(DONE_KEY, JSON.stringify(s)); } catch (_) {} }
  // ── grid 集合橋接：車隊 grid ＝ groups/{gid}/grid；全體 grid ＝ hotspotGrid（Phase 2）──
  function teamGridCol() { var t = myTeam(); return t.groupId ? db.collection('groups').doc(t.groupId).collection('grid') : null; }
  function globalGridCol() { return db.collection('hotspotGrid'); }
  function _gridSet(col, f, delta) {
    return col.doc(f.cellId).set({ gLat: f.gLat, gLng: f.gLng, dayType: f.dayType, bucket: f.bucket,
      count: firebase.firestore.FieldValue.increment(delta || 1), updatedAt: Date.now() }, { merge: true });
  }
  // 完成一趟載客 → 對去識別化格子 count +1。車隊（開分享＋在隊）與全體（開全體分享）**各自都寫**。
  // 前端去重＝一趟一次、每日上限。回傳有無寫入任何池。
  async function contributeHotspot(lat, lng, date, tripId) {
    if (!ready || !user) return false;
    var t = myTeam(), toTeam = !!(t.shareHotspots && t.groupId), toGlobal = shareGlobalOn();
    if (!toTeam && !toGlobal) return false;
    if (typeof lat !== 'number' || typeof lng !== 'number') return false;
    if (tripId != null && _doneHas(tripId)) return false;         // 一趟一次
    var cap = _capTake(_capRead(), _todayStr(), 1);
    if (cap.take < 1) return false;                               // 超過每日上限
    var S = window.MaptripHotspotShare;
    if (!S) return false;
    var f = S.cellFields(lat, lng, date || new Date());
    if (S.inPoolArea && !S.inPoolArea(f.gLat, f.gLng)) return false;   // 規則只收台灣範圍（v1.1.498）
    var writes = [];
    if (toTeam) writes.push(_gridSet(teamGridCol(), f, 1));
    if (toGlobal) writes.push(_gridSet(globalGridCol(), f, 1));
    try {
      await Promise.all(writes);
      _capWrite(cap.next);
      if (tripId != null) _doneAdd(tripId);
      return true;
    } catch (_) { return false; }
  }
  // 讀「當前時段＋附近緯度帶」的 grid（複合查詢，需建索引 dayType+bucket+gLat）。經度在前端過濾。
  // col＝要查的 grid 集合。回傳 [{gLat,gLng,count,updatedAt}]（k-匿名/半徑過濾由 hotspot-share 做）。
  async function _readGrid(col, lat, ctx, radiusM, tag) {
    var out = [];
    if (!ready || !user || !col) return out;
    var S = window.MaptripHotspotShare;
    if (!S) return out;
    ctx = ctx || S.nowContext();
    var band = S.latBand(lat, radiusM);
    try {
      var q = await col.where('dayType', '==', ctx.dayType).where('bucket', '==', ctx.bucket)
        .where('gLat', '>=', band.min).where('gLat', '<=', band.max).get();
      q.forEach(function (doc) { var d = doc.data() || {}; out.push({ gLat: d.gLat, gLng: d.gLng, count: d.count || 0, updatedAt: d.updatedAt || 0 }); });
    } catch (e) { log((tag || 'readGrid') + ' ' + (e && e.code)); }
    return out;
  }
  function readGroupGrid(lat, ctx, radiusM) { var c = teamGridCol(); return c ? _readGrid(c, lat, ctx, radiusM, 'readGroupGrid') : Promise.resolve([]); }
  function readGlobalGrid(lat, ctx, radiusM) { return _readGrid(globalGridCol(), lat, ctx, radiusM, 'readGlobalGrid'); }
  // 回填：把「自己的歷史上車點」聚成去識別化格子、分批寫進指定 grid（單次上限 500 格）。回傳寫入格數。
  async function _backfill(col, pickups) {
    if (!ready || !user || !col) throw new Error('尚未登入或未指定池');
    var S = window.MaptripHotspotShare;
    if (!S) return 0;
    // 規則（v1.1.498）：格子要在台灣範圍、單次最多 +500；一格不合格整批都會被拒，所以先過濾/封頂
    var cells = S.aggregateHistoryCells(pickups, BACKFILL_CAP)
      .filter(function (c) { return !S.inPoolArea || S.inPoolArea(c.gLat, c.gLng); })
      .map(function (c) { if (c.delta > 500) c.delta = 500; return c; });
    var written = 0, i = 0;
    while (i < cells.length) {
      var batch = db.batch();
      var chunk = cells.slice(i, i + BATCH);
      chunk.forEach(function (c) {
        batch.set(col.doc(c.cellId), { gLat: c.gLat, gLng: c.gLng, dayType: c.dayType, bucket: c.bucket,
          count: firebase.firestore.FieldValue.increment(c.delta), updatedAt: Date.now() }, { merge: true });
      });
      await batch.commit();
      written += chunk.length; i += BATCH;
    }
    return written;
  }
  function backfillTeamGrid(pickups) { var c = teamGridCol(); if (!c) throw new Error('請先建立或加入車隊'); return _backfill(c, pickups); }
  function backfillGlobalGrid(pickups) { return _backfill(globalGridCol(), pickups); }

  // Email + 密碼登入：純 API、不靠彈窗/轉址，在 App 內嵌瀏覽器 100% 可用。
  // 沒帳號就自動註冊，有帳號就登入；密碼錯誤才提示。
  function signIn(email, password) {
    if (!ready) { toastMsg('雲端尚未設定'); return; }
    email = (email || '').trim();
    if (!email || !password) { toastMsg('請輸入電子郵件與密碼'); return; }
    if (password.length < 6) { toastMsg('密碼至少 6 碼'); return; }
    setBusy(true);
    // 新版 Firebase 開啟「Email 列舉保護」後，查無帳號與密碼錯誤會回同一個
    // auth/invalid-credential，無法靠登入錯誤碼判斷是不是新帳號。
    // 改成「先嘗試註冊」：成功＝新帳號；已存在＝email-already-in-use→改登入。
    auth.createUserWithEmailAndPassword(email, password)
      .then((cred) => {
        setBusy(false); toastMsg('已建立帳號並登入');
        // 資安 #6（v1.1.498）：新帳號自動寄驗證信（不強制、不擋登入；同步面板會提示未驗證＋可重寄）
        try { var u = (cred && cred.user) || auth.currentUser; if (u && !u.emailVerified && u.sendEmailVerification) u.sendEmailVerification().catch(function () {}); } catch (_) {}
      })
      .catch(err => {
        const code = err && err.code;
        if (code === 'auth/email-already-in-use') {
          // 已有帳號 → 用密碼登入
          auth.signInWithEmailAndPassword(email, password)
            .then(() => { setBusy(false); })
            .catch(e => {
              setBusy(false);
              const c = e && e.code;
              if (c === 'auth/wrong-password' || c === 'auth/invalid-credential') toastMsg('密碼錯誤');
              else toastMsg(authErrMsg(c));
            });
        } else {
          setBusy(false); toastMsg(authErrMsg(code));
        }
      });
  }

  function authErrMsg(code) {
    switch (code) {
      case 'auth/invalid-email': return '電子郵件格式不正確';
      case 'auth/email-already-in-use': return '此信箱已註冊，請直接登入';
      case 'auth/weak-password': return '密碼太弱（至少 6 碼）';
      case 'auth/network-request-failed': return '網路連線失敗';
      case 'auth/too-many-requests': return '嘗試太多次，請稍後再試';
      default: return '登入失敗：' + (code || '未知錯誤');
    }
  }

  let busy = false;
  function setBusy(b) { busy = b; updateUI(); }
  function isBusy() { return busy; }

  function signOut() { if (auth) auth.signOut().then(updateUI); }

  // 帳號快速切換（記住的帳號一鍵切換）：登出目前帳號 → 用另一組登入。
  // 資料面沿用帳號隔離：onAuth → _switchDecision（prev!==uid＝換帳號）→ _clearLocalForSwitch
  // 自動清本機、重抓新帳號雲端。本方法只負責「換 auth 身分」，不手動搬資料。
  function switchTo(email, password) {
    if (!ready) { toastMsg('雲端尚未設定'); return Promise.resolve(false); }
    var p = auth.currentUser ? auth.signOut() : Promise.resolve();
    return p.catch(function () {}).then(function () { signIn(email, password); return true; });
  }

  function daysCol() {
    return db.collection('users').doc(user.uid).collection('days');
  }

  // 雲端刪除名單（墓碑）：讓「刪除」跨裝置生效，任何裝置都不會把刪掉的趟推回來
  function deletedDoc() {
    return db.collection('users').doc(user.uid).collection('meta').doc('deleted');
  }

  // 讀本機墓碑
  function localTombstones() {
    try { return JSON.parse(localStorage.getItem('maptrip_deleted') || '[]'); }
    catch (_) { return []; }
  }

  // 雲端墓碑併入本機，並把該刪的趟從本機清掉；本機有新墓碑則推上雲端
  function mergeCloudTombstones(cloudArr) {
    const local = localTombstones();
    const byId = new Map();
    [...local, ...(cloudArr || [])].forEach(d => {
      if (!d || d.id == null) return;
      const ex = byId.get(d.id);
      if (!ex || (d.at || 0) > (ex.at || 0)) byId.set(d.id, d);
    });
    const cutoff = Date.now() - 90 * 864e5;
    const merged = [...byId.values()].filter(d => (d.at || 0) > cutoff);
    localStorage.setItem('maptrip_deleted', JSON.stringify(merged));

    // 本機若還留著已刪除的趟 → 清掉並刷新畫面
    const dead = new Set(merged.map(d => d.id));
    const localDays = getLocal();
    let changed = false;
    Object.keys(localDays).forEach(day => {
      const before = (localDays[day] || []).length;
      localDays[day] = (localDays[day] || []).filter(t => !dead.has(t.id));
      if (localDays[day].length !== before) changed = true;
      if (!localDays[day].length) delete localDays[day];
    });
    if (changed) {
      TripStore.setAll(localDays);
      if (window.refreshAfterSync) window.refreshAfterSync();
    }

    // 本機墓碑比雲端多 → 推上去（推完雲端一致，不會無限循環）
    const cloudIds = new Set((cloudArr || []).map(d => d && d.id));
    if (merged.some(d => !cloudIds.has(d.id))) pushDeleted(merged);
  }

  async function pushDeleted(list) {
    if (!ready || !user) return;
    try {
      const ids = list || localTombstones();
      await deletedDoc().set({ ids, updatedAt: Date.now() });
    } catch (e) { log('pushDel fail ' + (e && e.code)); }
  }

  // 復原用：把某趟 id 從墓碑移除（本機 maptrip_deleted ＋ 更新雲端墓碑），
  // 否則 _deletedIdSet()/雲端 deletedIdSet() 會在下次合併/同步把剛還原的趟再濾掉／再刪。
  function undeleteId(id) {
    try {
      const arr = localTombstones().filter(d => d && d.id !== id);
      localStorage.setItem('maptrip_deleted', JSON.stringify(arr));
      try { if (window.MaptripVault) MaptripVault.undelete(id); } catch (_) {}
      pushDeleted();   // 讀更新後的本機墓碑推上雲端（去掉這個 id）
    } catch (_) {}
  }

  // 監聽雲端（首次也會收到一次完整快照 → 等同初次下載）
  function pullAndListen() {
    if (unsub) unsub();
    if (unsubDel) unsubDel();
    if (unsubComm) unsubComm();
    if (unsubManual) unsubManual();
    if (unsubBooking) unsubBooking();
    try {
      // 監聽自己的「抽成」集合：記帳者改的抽成/車資覆蓋會即時同步回司機本機
      unsubComm = db.collection('users').doc(user.uid).collection('commissions').onSnapshot(snap => {
        let changed = false;
        snap.forEach(doc => {
          const c = _sComm(doc.data());
          if (window.applyCommission && window.applyCommission(doc.id, c.commission || 0, c.dispatch || 0, c.fareOverride, c.payOverride)) changed = true;
        });
        if (changed && window.refreshAfterSync) window.refreshAfterSync();
      }, err => log('comm snapshot err ' + (err && err.code)));
    } catch (_) {}
    try {
      // 監聽自己的「手動補登」集合：記帳者代補的紀錄 → 顯示層合併（不進 days）
      unsubManual = db.collection('users').doc(user.uid).collection('manualTrips').onSnapshot(snap => {
        var list = []; snap.forEach(doc => { var m = doc.data() || {}; m.id = doc.id; list.push(m); });
        if (window.MaptripManual) { MaptripManual.set(list); if (window.refreshAfterSync) window.refreshAfterSync(); }
      }, err => log('manual snapshot err ' + (err && err.code)));
    } catch (_) {}
    try {
      // 監聽自己的「預約」集合：多裝置即時同步（Phase 1）
      unsubBooking = db.collection('users').doc(user.uid).collection('bookings').onSnapshot(snap => {
        var list = []; snap.forEach(doc => { var b = doc.data() || {}; b.id = doc.id; list.push(b); });
        // 併入本機（目前清單＋本帳號備份）：涵蓋「還沒上雲」的預約與離線 backlog，切帳號不再遺失；
        // 用 seen 分辨「還沒上雲（補回）」與「已刪除（不復活）」。
        try {
          var fromServer = !(snap.metadata && snap.metadata.fromCache);
          var local = (window.MaptripBooking && MaptripBooking.all) ? MaptripBooking.all() : [];
          var seen = []; try { seen = JSON.parse(localStorage.getItem(_bkSeenKey(user.uid)) || '[]') || []; } catch (_) {}
          var mg = _mergeBk(list, local.concat(_bkBakRead(user.uid)), seen, fromServer);
          list = mg.list;
          try { localStorage.setItem(_bkSeenKey(user.uid), JSON.stringify(mg.seen)); } catch (_) {}
          mg.push.forEach(function (b) { writeBooking(b); });   // 補回雲端
        } catch (_) {}
        if (window.MaptripBooking) MaptripBooking.set(list);
        _bkBakWrite(user.uid, list.map(_cleanBk));   // 更新本帳號備份
      }, err => log('booking snapshot err ' + (err && err.code)));
    } catch (_) {}
    try {
      // 先訂閱刪除名單（墓碑），確保天資料抵達前就知道哪些趟已刪除
      unsubDel = deletedDoc().onSnapshot(snap => {
        mergeCloudTombstones((snap.exists && snap.data().ids) || []);
      }, err => log('del snapshot err ' + (err && err.code)));

      let firstSnap = true;
      unsub = daysCol().onSnapshot(snap => {
        // v1.1.504：沒有離線快取後，離線開機可能先收到一個「空的快取快照」——不能當成雲端是空的（會把整個本機排進待辦），等伺服器的
        if (firstSnap && snap.metadata && snap.metadata.fromCache && snap.empty) return;
        // 只處理「有變動的日子」（首個快照全部視為變動）：合併成本與變動量成正比。
        // 之前每個快照都全量解析＋全量合併＋逐日 stringify 整個資料集，
        // 而自己的回推寫入又觸發下一個快照 —— 資料量成長後（數 MB）
        // 這條鏈就是每次同步數十 MB 暫存配置的記憶體風暴
        const cloud = {};
        snap.docChanges().forEach(ch => {
          if (ch.type === 'removed') return;   // 雲端整天消失交由墓碑機制處理，不動本機
          cloud[ch.doc.id] = ch.doc.data().trips || [];
        });
        // v1.1.501：伺服器確認過的雲端趟 id（快取/尚未送出的本機寫入不算）
        const fromServer = !(snap.metadata && snap.metadata.fromCache);
        if (fromServer) {
          const docs = firstSnap || !_serverSnapSeen ? snap.docs : snap.docChanges().filter(ch => ch.type !== 'removed').map(ch => ch.doc);
          docs.forEach(doc => {
            if (doc.metadata && doc.metadata.hasPendingWrites) return;
            const ids = ((doc.data() || {}).trips || []).map(t => String(t && t.id));
            _cloudDayIds[doc.id] = ids;
            try { if (window.MaptripOutbox) MaptripOutbox.markCloud(doc.id, ids); } catch (_) {}
          });
          if (!_serverSnapSeen) { _serverSnapSeen = true; setTimeout(_reconcile, 4000); }
        }
        _daysErr = ''; _daysRetry = 0;
        let tripCount = cloudInfo ? cloudInfo.trips : 0;
        if (firstSnap) {
          tripCount = 0;
          snap.forEach(doc => { tripCount += (doc.data().trips || []).length; });
        }
        cloudInfo = { days: snap.size, trips: tripCount, at: Date.now() };
        updateUI();
        if (Object.keys(cloud).length || firstSnap) mergeCloudIntoLocal(cloud, firstSnap);
        // 首個快照合併完本機卻還是空的（雲端明明有）→ 很快再自檢一次
        if (firstSnap && snap.size && !Object.keys(TripStore.peekAll ? TripStore.peekAll() : getLocal()).length) _scheduleHeal('empty-after-merge', 3000);
        firstSnap = false;
      }, _onDaysErr);
    } catch (e) { log('listen failed'); }
  }

  function getLocal() { return TripStore.getAll(); }   // 行程儲存改走 IndexedDB（js/store.js）

  // 已刪除的趟 id（墓碑）：合併時要排除，避免刪掉的又被同步加回來
  function deletedIdSet() {
    try {
      const arr = JSON.parse(localStorage.getItem('maptrip_deleted') || '[]');
      return new Set(arr.map(d => d && d.id).filter(v => v != null));
    } catch (_) { return new Set(); }
  }

  function mergeTrips(a, b) {
    const map = new Map();
    const dead = deletedIdSet();
    // 每筆先過瘦身（app.js 提供）：雲端殘留的胖資料不會再把本機灌肥
    const slim = (typeof window.slimTripForStorage === 'function')
      ? window.slimTripForStorage : (t => t);
    const score = x => (x.fare ? 1 : 0) + (x.roadCoords ? 2 : 0);
    [...(a || []), ...(b || [])].forEach(t => {
      if (!t || t.id == null || dead.has(t.id)) return;   // 排除墓碑
      t = slim(t);
      const ex = map.get(t.id);
      if (!ex || score(t) > score(ex)) map.set(t.id, t);
    });
    return [...map.values()].sort((x, y) => x.startTime - y.startTime);
  }

  // 從雲端移除某趟（使用者明確刪除時）
  async function deleteTripFromCloud(day, id) {
    if (!ready || !user) return;
    try {
      const ref = daysCol().doc(day);
      const snap = await ref.get();
      if (!snap.exists) return;
      const trips = JSON.parse(JSON.stringify((snap.data().trips || []).filter(t => t.id !== id)));
      if (trips.length) await ref.set({ trips: _fitForCloud(trips).trips, updatedAt: Date.now() });
      else await ref.delete();
    } catch (e) { log('delTrip fail ' + day + ' ' + (e && e.code)); }
  }

  function mergeCloudIntoLocal(cloud, includeLocalOnly, opts) {
    const noPush = !!(opts && opts.noPush);   // 補回（heal）只寫本機，不回推雲端
    const local = getLocal();
    let changed = false;
    const toPush = [];
    // 首個快照才需要把「本機有、雲端沒有」的日子納入（推上雲端補齊）；
    // 之後的快照只合併雲端有變動的日子，成本與變動量成正比
    const days = new Set(includeLocalOnly
      ? [...Object.keys(local), ...Object.keys(cloud)]
      : Object.keys(cloud));
    days.forEach(day => {
      const merged = mergeTrips(local[day], cloud[day]);
      // 雲端與瘦身後的合併結果不同（缺趟或仍是胖資料）→ 回推，雲端也跟著瘦身。
      // 但「本機獨有日子」只在延續同帳號（_pushLocalOK）時才回推——否則會把上一個帳號
      // 殘留在本機的行程灌進現在這個帳號的雲端（跨帳號污染）。
      if (!noPush && _pushLocalOK && merged.length && !_sameAsCloud(merged, cloud[day])) toPush.push(day);
      if (_canon(merged) !== _canon(local[day] || [])) {
        if (merged.length) local[day] = merged; else delete local[day];
        changed = true;
      }
    });
    if (changed) {
      TripStore.setAll(local);
      if (window.refreshAfterSync) window.refreshAfterSync();
    }
    if (toPush.length) {
      if (window.MaptripOutbox) MaptripOutbox.enqueue(toPush, 'merge'); else toPush.forEach(syncDay);
    }
  }

  // v1.1.501：上傳一天＝交易「讀雲端→聯集→寫回」，成功（伺服器確認）才 resolve，回傳雲端這天的趟 id。
  //   以前用 get()+set()：get 失敗被吞掉＝拿本機當全部去覆蓋雲端（可能蓋掉別台補的趟）、
  //   失敗只跳一次 toast 就再也不試。現在失敗會丟錯，交給 MaptripOutbox 退避重試＋畫面顯示「未上傳 N 趟」。
  // v1.1.503：SDK 壞掉（INTERNAL ASSERTION、卡住、以為離線）時改走 REST 備用路線（firestore-rest.js）。
  //   一旦看到內部錯誤，這次開 App 剩下的上傳都直接走 REST（SDK 不重開不會好）。
  let _sdkBroken = '', _preferRest = false, _restOk = 0;
  const SDK_WAIT_MS = (window.__MT_SDK_WAIT || 20000);
  function _sdkFatal(e) { const m = String((e && (e.message || e.code)) || ''); return /INTERNAL ASSERTION|internal|unknown|deadline-exceeded|unavailable|sdk-timeout/i.test(m) || /^(internal|unknown|deadline-exceeded|unavailable)$/.test((e && e.code) || ''); }
  async function uploadDay(day) {
    if (!ready || !user) { const e = new Error('signed-out'); e.code = 'signed-out'; throw e; }
    if (!(_sdkBroken || _preferRest) || !window.MaptripRest) {
      // SDK 20 秒沒回應也當成壞掉，這一次就直接改走 REST（不用等上傳待辦的下一輪）
      try { return await Promise.race([_sdkUpload(day), new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('sdk-timeout'), { code: 'sdk-timeout' })), SDK_WAIT_MS))]); }
      catch (e) {
        if (!window.MaptripRest || !_sdkFatal(e)) throw e;
        if (/INTERNAL ASSERTION/i.test(String(e && e.message))) {
          _sdkBroken = String(e.message).slice(0, 120);
          try { if (window.__mtLog) window.__mtLog('sync:sdk broken ' + _sdkBroken.slice(0, 60)); } catch (_) {}
          updateUI();
        }
      }
    }
    return _restUpload(day);
  }
  async function _restUpload(day) {
    const gen = _authGen, uid = user.uid;
    const token = await user.getIdToken();
    const local = (TripStore.getDay ? TripStore.getDay(day) : (getLocal()[day] || []));
    let level = 0;
    try {
      const trips = await MaptripRest.uploadDay({
        projectId: (window.FIREBASE_CONFIG || {}).projectId, uid: uid, token: token, day: day,
        build: cloud => {
          if (gen !== _authGen) { const e = new Error('account-changed'); e.code = 'account-changed'; throw e; }
          const clean = JSON.parse(JSON.stringify(mergeTrips(local, cloud)));
          if (!clean.length) return { skip: true, trips: [] };
          const fit = _fitForCloud(clean); level = fit.level;
          return { trips: fit.trips, skip: _canon(fit.trips) === _canon(cloud) };
        }
      });
      if (level && !trimmedDays.has(day)) { trimmedDays.add(day); toastMsg('ℹ️ ' + day + ' 資料較大，已壓縮路線後備份（車資等紀錄完整）'); }
      warnedDays.delete(day);
      _restOk++;
      const ids = (trips || []).map(t => t.id);
      _cloudDayIds[day] = ids.map(String);
      try { if (window.__mtLog) window.__mtLog('sync:rest ok ' + day + ' n=' + ids.length); } catch (_) {}
      return ids;
    } catch (e) {
      log('rest fail ' + day + ' ' + (e && e.code));
      if (e && /rest-40[13]/.test(e.code || '')) _refreshToken('rest ' + e.code);
      throw e;
    }
  }
  // v1.1.503：SDK 壞掉時用 REST 讀支出清單（finance.js bindExpenseSync 用）
  async function readExpensesRest(driverUid) {
    if (!ready || !user || !window.MaptripRest) throw new Error('尚未登入');
    const token = await user.getIdToken();
    const S = _safe();
    const list = await MaptripRest.listDocs({ projectId: (window.FIREBASE_CONFIG || {}).projectId, token: token, path: 'users/' + encodeURIComponent(driverUid) + '/expenses' });
    return list.map(e => (S ? S.expense(e) : e));
  }
  async function _sdkUpload(day) {
    const gen = _authGen;
    const local = (TripStore.getDay ? TripStore.getDay(day) : (getLocal()[day] || []));
    const ref = daysCol().doc(day);
    let level = 0;
    try {
      const ids = await db.runTransaction(tx => tx.get(ref).then(snap => {
        if (gen !== _authGen) { const e = new Error('account-changed'); e.code = 'account-changed'; throw e; }
        const cloud = snap.exists ? ((snap.data() || {}).trips || []) : [];
        // JSON 往返去掉 undefined 欄位（Firestore 會以 invalid-argument 拒收 undefined）
        const clean = JSON.parse(JSON.stringify(mergeTrips(local, cloud)));
        if (!clean.length) return [];
        const fit = _fitForCloud(clean);     // 太大就瘦身，保證紀錄一定上得去
        level = fit.level;
        // v1.1.502：跟雲端一模一樣就不寫（省流量、也不會觸發快照→再回推的無限循環）
        if (_canon(fit.trips) !== _canon(cloud)) tx.set(ref, { trips: fit.trips, updatedAt: Date.now() });
        return fit.trips.map(t => t.id);
      }));
      if (level && !trimmedDays.has(day)) {
        trimmedDays.add(day);
        toastMsg('ℹ️ ' + day + ' 資料較大，已壓縮路線後備份（車資等紀錄完整）');
      }
      warnedDays.delete(day);
      _cloudDayIds[day] = ids.map(String);
      return ids;
    } catch (e) {
      log('syncDay fail ' + day + ' ' + (e && e.code));
      if (e && /permission-denied|unauthenticated/.test(e.code || '')) _refreshToken('upload ' + e.code);
      if (e && e.code !== 'timeout' && e.code !== 'unavailable' && !warnedDays.has(day)) {
        warnedDays.add(day);
        toastMsg('⚠ 雲端備份失敗：' + day + '（' + ((e && e.code) || '未知錯誤') + '），會自動重試');
      }
      throw e;
    }
  }
  function syncDay(day) {
    if (window.MaptripOutbox) { MaptripOutbox.enqueue([day]); return Promise.resolve(); }
    return uploadDay(day).catch(() => {});
  }

  function syncDays(keys) {
    // v1.1.494：每次存檔也排一份 App 外檔案備份（原生 App；20 秒防抖）——雲端沒上去時資料仍拿得出來
    try { if (keys && window.MaptripFileBackup) MaptripFileBackup.schedule(); } catch (_) {}
    if (!keys || !keys.length) return;
    // v1.1.501：不管有沒有登入都先記進上傳待辦；登入/連網/回前景會自動補傳，沒確認前頂列顯示「未上傳 N 趟」
    if (window.MaptripOutbox) { MaptripOutbox.enqueue(keys, 'save'); return; }
    if (ready && user) keys.forEach(d => uploadDay(d).catch(() => {}));
  }

  // 雲端每天有哪些趟（只算伺服器確認過的）：給「未上傳 N 趟」計數、以及保險箱補回後的對帳
  const _cloudDayIds = {};
  let _serverSnapSeen = false;
  // 本機有、雲端沒有的活趟所在日子 → 放進待辦（只在延續同帳號時；避免把別帳號殘留推進來）
  function _reconcile() {
    if (!ready || !user || !_pushLocalOK || !_serverSnapSeen || !window.MaptripOutbox) return;
    const local = TripStore.peekAll ? TripStore.peekAll() : getLocal();
    const dead = deletedIdSet(), days = [];
    Object.keys(local).forEach(day => {
      const have = {}; (_cloudDayIds[day] || []).forEach(i => { have[i] = 1; });
      if ((local[day] || []).some(t => t && t.id != null && !dead.has(t.id) && !have[String(t.id)])) days.push(day);
    });
    if (days.length) { log('reconcile ' + days.length + ' days'); MaptripOutbox.enqueue(days, 'reconcile'); }
  }
  // 12/26：整天有網路卻沒上傳、重新登入後馬上正常 → 那份登入很可能早就失效（權杖換不到新的），
  // 寫入一直排隊、沒有任何錯誤。上傳卡住/被拒時主動換一次權杖；換不到＝登入失效，頂列直接寫「登入失效」。
  let _authErr = '', _tokAt = 0;
  function _refreshToken(why) {
    if (!user || !user.getIdToken || Date.now() - _tokAt < 60000) return;
    _tokAt = Date.now();
    user.getIdToken(true).then(() => {
      if (_authErr) { _authErr = ''; updateUI(); try { MaptripOutbox.kick('token'); } catch (_) {} }
    }, e => {
      const c = (e && e.code) || 'error';
      if (c !== 'auth/network-request-failed') { _authErr = c; updateUI(); try { MaptripOutbox.render(); } catch (_) {} }
      try { if (window.__mtLog) window.__mtLog('sync:token refresh fail ' + c + ' (' + why + ')'); } catch (_) {}
    });
  }
  function _initOutbox() {
    if (!window.MaptripOutbox) return;
    MaptripOutbox.init({
      upload: uploadDay,
      canUpload: () => !!(ready && user),
      localDay: day => (TripStore.peekAll ? (TripStore.peekAll()[day] || []) : (getLocal()[day] || [])),
      localDays: () => (TripStore.peekAll ? TripStore.peekAll() : getLocal()),
      // v1.1.503：SDK 寫入連卡兩次 → 改走 REST 備用路線＋換一次權杖。
      //   （不再 disableNetwork/enableNetwork：12/26 21:29 的 INTERNAL ASSERTION 很可能就是在背景時這樣重開連線觸發的）
      kickNetwork: () => { _preferRest = true; log('outbox: switch to REST'); _refreshToken('stuck'); },
      authErr: () => _authErr,
      reconcile: _reconcile
    });
  }

  // 換日遷移專用：把指定日子的雲端文件「覆寫」成本機給定內容（不 merge、不 union）。
  // 一般 syncDay 是聯集合併（永不移除），遷移要「把某趟從舊桶搬到新桶」必須能移除舊桶那筆，
  // 故用 set 覆寫；daysObj[key] 為空/未定義 → 刪掉該日文件。遷移期間先停 days 監聽，
  // 避免每次 set 觸發快照又把舊資料 merge 回本機（競態）。完成後重新掛回監聽。
  async function overwriteDays(keys, daysObj) {
    if (!ready || !user) throw new Error('尚未登入');
    if (unsub) { unsub(); unsub = null; }        // 暫停 days 監聽
    try {
      for (var i = 0; i < (keys || []).length; i++) {
        var day = keys[i];
        var trips = (daysObj && daysObj[day]) || [];
        var ref = daysCol().doc(day);
        var clean = JSON.parse(JSON.stringify(trips));   // 去掉 undefined，Firestore 才收
        if (clean.length) await ref.set({ trips: _fitForCloud(clean).trips, updatedAt: Date.now() });
        else await ref.delete();
      }
    } finally {
      pullAndListen();                             // 重新掛回監聽（首快照本機＝雲端，無變動）
    }
  }

  function status() {
    if (!cfgValid(window.FIREBASE_CONFIG) || typeof firebase === 'undefined') return { state: 'unconfigured' };
    if (!user) return { state: 'signedout' };
    return { sdkBroken: _sdkBroken, viaRest: _restOk, state: 'signedin', email: user.email, emailVerified: !!user.emailVerified, name: profileName || user.displayName || '', needsName: needsName, cloud: cloudInfo, cloudErr: _daysErr, lastHeal: _lastHeal };
  }
  // 資安 #6：重寄 Email 驗證信（同步面板「未驗證」提示的按鈕）。驗證完要重新整理才會更新狀態（reload user）。
  var _verifySentAt = 0;
  async function sendVerifyEmail() {
    if (!ready || !user) { toastMsg('尚未登入'); return; }
    try { await user.reload(); } catch (_) {}
    if (user.emailVerified) { toastMsg('Email 已驗證 ✓'); updateUI(); return; }
    if (Date.now() - _verifySentAt < 60000) { toastMsg('剛寄過，請稍候 1 分鐘再試'); return; }
    try { await user.sendEmailVerification(); _verifySentAt = Date.now(); toastMsg('驗證信已寄到 ' + (user.email || '你的信箱') + '，點信中連結即可'); }
    catch (e) { toastMsg(authErrMsg(e && e.code)); }
  }

  function updateUI() { if (window.renderSyncPanel) window.renderSyncPanel(); }

  window.MaptripSync = { init, signIn, signOut, switchTo: switchTo, syncDays, status, isBusy, deleteTripFromCloud, pushDeleted, setName: setName,
    myUid: myUid, myName: myName,
    createInvite: createInvite, redeemInvite: redeemInvite, processInviteClaims: processInviteClaims,
    listBookkeepers: listBookkeepers, removeBookkeeper: removeBookkeeper,
    listLinkedDrivers: listLinkedDrivers, unlinkDriver: unlinkDriver,
    readDriverData: readDriverData, _slimTripForBk: _slimTripForBk, writeCommission: writeCommission, pullCommissions: pullCommissions,
    _fitForCloud: _fitForCloud, _docBytes: _docBytes, _canon: _canon, _sameAsCloud: _sameAsCloud, uploadDay: uploadDay, reconcile: _reconcile, _sdkFatal: _sdkFatal,   // 供測試：單日太大時逐級瘦身保證紀錄上得去
    getAccess: getAccess, setAllowFareEdit: setAllowFareEdit,
    readExpenses: readExpenses, readExpensesRest: readExpensesRest, writeExpense: writeExpense, deleteExpense: deleteExpense, listenExpenses: listenExpenses,
    writeManualTrip: writeManualTrip, deleteManualTrip: deleteManualTrip,
    writeBooking: writeBooking, deleteBooking: deleteBooking,
    resetLocal: resetLocal, healFromCloud: healFromCloud, _missingDays: _missingDays, _needHealRead: _needHealRead, overwriteDays: overwriteDays, undeleteId: undeleteId, sendVerifyEmail: sendVerifyEmail,
    // 共享熱點/車隊（Phase 1）＋全體池（Phase 2）
    myTeam: myTeam, setShareHotspots: setShareHotspots,
    shareGlobalOn: shareGlobalOn, setShareGlobal: setShareGlobal,
    createCarTeam: createCarTeam, createTeamInvite: createTeamInvite, joinCarTeam: joinCarTeam, leaveCarTeam: leaveCarTeam,
    contributeHotspot: contributeHotspot, readGroupGrid: readGroupGrid, readGlobalGrid: readGlobalGrid,
    backfillTeamGrid: backfillTeamGrid, backfillGlobalGrid: backfillGlobalGrid,
    _fareFlag: _fareFlag, _claimBlock: _claimBlock, _shouldAuthorize: _shouldAuthorize, _switchDecision: _switchDecision, _mergeBk: _mergeBk, _cleanBk: _cleanBk,
    _teamClaimBlock: _teamClaimBlock, _capTake: _capTake };
})();
