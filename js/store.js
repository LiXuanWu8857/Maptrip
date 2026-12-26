// ===== 行程儲存層（IndexedDB）=====
// localStorage 只有 ~10MB 上限，行程累積會撞牆且滿載時「靜默存不進去」；
// IndexedDB 配額為數百 MB 起跳，一勞永逸。
//
// 設計：記憶體快取為同步讀寫來源（介面與舊 localStorage 用法等價），
// 寫入以「日」為單位做髒檢查後非同步寫回 IndexedDB（寫入串行化，順序保證）。
// 第一次啟動自動把 localStorage 舊資料搬過來並核對筆數；
// 舊資料保留 7 天當保險，之後開機時自動清除釋放空間。
// IndexedDB 不可用（極舊環境/隱私模式）時整層退回 localStorage，行為與舊版相同。
window.TripStore = (function () {
  let db = null;
  let cache = {};            // day -> trips[]（記憶體即時來源）
  let dayJson = {};          // day -> 最後落盤的 JSON（髒檢查用）
  let useLS = false;         // 退回 localStorage 模式
  let lsKey = 'maptrip_v1';
  let writeChain = Promise.resolve();

  const clone = (o) => (typeof structuredClone === 'function')
    ? structuredClone(o) : JSON.parse(JSON.stringify(o));
  const countTrips = (o) => Object.values(o).reduce((s, a) => s + (Array.isArray(a) ? a.length : 0), 0);

  // v1.1.501：每次落盤的日子同時交給行程保險箱（Documents 檔案，WebView 儲存被清空也還在；見 trip-vault.js）
  function _vault(puts) {
    if (String(lsKey).indexOf('test') >= 0) return;   // 測試模式的資料不進保險箱
    try { if (window.MaptripVault && puts && Object.keys(puts).length) window.MaptripVault.noteDays(puts); } catch (_) {}
  }

  function openDb(name) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('days'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('idb open error'));
      setTimeout(() => reject(new Error('idb open timeout')), 8000);   // onblocked 等不到就退回
    });
  }

  function idbReadAll() {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('days', 'readonly');
      const out = {};
      const req = tx.objectStore('days').openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) { out[cur.key] = cur.value; cur.continue(); }
        else resolve(out);
      };
      req.onerror = () => reject(req.error);
    });
  }

  function idbWrite(puts, dels) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('days', 'readwrite');
      const st = tx.objectStore('days');
      Object.keys(puts).forEach(day => st.put(puts[day], day));
      (dels || []).forEach(day => st.delete(day));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('idb abort'));
    });
  }

  // 純函式：把 days 物件裡順序不對的日子就地照 startTime 排好（同時間再比 id，結果固定）。回傳有動到的日子。
  function byStart(a, b) {
    const x = (a && a.startTime) || 0, y = (b && b.startTime) || 0;
    if (x !== y) return x - y;
    return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
  }
  function sortDays(days) {
    const changed = [];
    Object.keys(days || {}).forEach(d => {
      const arr = days[d];
      if (!Array.isArray(arr) || arr.length < 2) return;
      for (let i = 1; i < arr.length; i++) {
        if (byStart(arr[i - 1], arr[i]) > 0) { arr.sort(byStart); changed.push(d); return; }
      }
    });
    return changed;
  }

  async function init(storageKey) {
    lsKey = storageKey;
    try {
      if (!window.indexedDB) throw new Error('no idb');
      db = await openDb(storageKey);          // DB 名稱=儲存鍵：正式/測試模式自然隔離
      cache = await idbReadAll();

      // 只要 localStorage 還有行程資料，每次開機都做「聯集合併」（以趟 id 為鍵，永不減少）。
      // 不是一次性搬移：這樣不論是 (a) 搬移被開機自動 reload 攔腰打斷留下半套資料、
      // (b) 某場次 IndexedDB 開太慢退回 localStorage 模式、行程寫在 localStorage、
      // (c) 系統把 IndexedDB 清掉，下次開機都會自動把兩邊資料補齊，不會有缺趟。
      const legacy = localStorage.getItem(storageKey);
      if (legacy) {
        const old = JSON.parse(legacy);
        // 墓碑（使用者刪除的趟 id）：備份裡可能還留著已刪的趟，合併時必須排除，否則刪掉的會復活
        let dead = new Set();
        try {
          const delKey = storageKey.indexOf('test') >= 0 ? 'maptrip_deleted_test' : 'maptrip_deleted';
          dead = new Set(JSON.parse(localStorage.getItem(delKey) || '[]')
            .map(d => d && d.id).filter(v => v != null));
        } catch (_) {}
        const puts = {};
        let recovered = 0;
        Object.keys(old).forEach(day => {
          const byId = new Map();
          (cache[day] || []).forEach(t => { if (t && t.id != null) byId.set(t.id, t); });
          let added = 0;
          (old[day] || []).forEach(t => {
            if (t && t.id != null && !byId.has(t.id) && !dead.has(t.id)) { byId.set(t.id, t); added++; }
          });
          if (added) {
            puts[day] = [...byId.values()].sort((a, b) => a.startTime - b.startTime);
            recovered += added;
          }
        });
        if (Object.keys(puts).length) {
          await idbWrite(puts, []);
          const check = await idbReadAll();              // 重讀逐日核對：寫進去的必須讀得回來
          Object.keys(puts).forEach(day => {
            if (JSON.stringify(check[day]) !== JSON.stringify(puts[day])) throw new Error('merge verify fail');
          });
          cache = check;
          try { localStorage.setItem(storageKey + '_migrated', String(Date.now())); } catch (_) {}
          window._storeMerged = recovered;               // 開機提示用（app.js 讀取）
        }
      }

      // 合併狀態穩定滿 7 天 → 移除 localStorage 舊備份（釋放空間；期間都是雙保險）
      try {
        const mig = +localStorage.getItem(storageKey + '_migrated') || 0;
        if (mig && Date.now() - mig > 7 * 864e5 &&
            Object.keys(cache).length && localStorage.getItem(storageKey) != null) {
          localStorage.removeItem(storageKey);
        }
      } catch (_) {}

      // v1.1.504：每天的趟一律照開始時間排（12/26 匯入救回的趟接在今晚之後＝順序亂掉；
      // 歷史清單、編輯車資都靠陣列順序，存檔就要是對的）。只改順序、不增不減。
      try {
        const fixed = sortDays(cache);
        if (fixed.length) {
          const puts = {}; fixed.forEach(d => { puts[d] = cache[d]; });
          await idbWrite(puts, []);
        }
      } catch (_) {}

      Object.keys(cache).forEach(d => { dayJson[d] = JSON.stringify(cache[d]); });
    } catch (e) {
      // IndexedDB 整層失敗 → 退回 localStorage（行為與舊版完全相同）
      useLS = true;
      db = null;
      try { cache = JSON.parse(localStorage.getItem(storageKey) || '{}'); } catch (_) { cache = {}; }
      try { if (sortDays(cache).length) localStorage.setItem(storageKey, JSON.stringify(cache)); } catch (_) {}
    }
  }

  // 同步讀：回傳深拷貝（維持舊「每次 parse 都是新物件」的語意，呼叫端可放心改）
  function getAll() { return clone(cache); }

  // 同步寫：更新快取，變動的日子非同步寫回 IndexedDB。
  // localStorage 退回模式下與舊版相同（quota 例外會往外拋，呼叫端既有壓實重試邏輯照舊）
  function setAll(obj) {
    cache = clone(obj);
    if (useLS) {
      const lsPuts = {};
      Object.keys(cache).forEach(day => { const j = JSON.stringify(cache[day]); if (dayJson[day] !== j) { lsPuts[day] = cache[day]; dayJson[day] = j; } });
      _vault(lsPuts);
      localStorage.setItem(lsKey, JSON.stringify(cache));
      return;
    }
    const puts = {}, dels = [];
    Object.keys(cache).forEach(day => {
      const j = JSON.stringify(cache[day]);
      if (dayJson[day] !== j) { puts[day] = cache[day]; dayJson[day] = j; }
    });
    Object.keys(dayJson).forEach(day => {
      if (!(day in cache)) { dels.push(day); delete dayJson[day]; }
    });
    if (!Object.keys(puts).length && !dels.length) return;
    const putsCopy = clone(puts);
    _vault(putsCopy);
    writeChain = writeChain
      .then(() => idbWrite(putsCopy, dels))
      .catch(() => {
        // IndexedDB 寫入失敗（罕見）：盡力寫進 localStorage 保底，下次成功寫入會回到正軌
        try { localStorage.setItem(lsKey, JSON.stringify(cache)); } catch (_) {}
      });
  }

  // 只拷貝「某一天」（存檔/編輯/同步熱路徑用，避免 clone 整個歷史）。回傳深拷貝陣列。
  function getDay(day) { return clone(cache[day] || []); }

  // 唯讀「全量視圖」：直接回快取本體、不 clone。**呼叫端保證只讀不改**（如 assignKeys）。
  // 用在「需要看全部天、但不會 mutate」的地方，省掉整個歷史的深拷貝。
  function peekAll() { return cache; }

  // 只更新「指定的這幾天」（update/新增）＋刪除「明確點名要刪的天」；其他天原封不動。
  // 血淚護欄：絕不「沒列到就當作要刪」——沒出現在 partial/delDays 的天一律保留。
  // changedDays/delDays 只處理熱路徑（存檔/編輯/刪一天/單日同步），避免 setAll 的全量 clone＋全日 stringify。
  function setDays(partial, delDays) {
    const puts = {}, dels = [];
    Object.keys(partial || {}).forEach(day => {
      const v = partial[day] || [];
      const j = JSON.stringify(v);
      if (dayJson[day] !== j) { cache[day] = clone(v); dayJson[day] = j; puts[day] = cache[day]; }
    });
    (delDays || []).forEach(day => {
      if ((day in cache) || (day in dayJson)) { delete cache[day]; delete dayJson[day]; dels.push(day); }
    });
    if (useLS) {
      // localStorage 退回模式：單一 blob，只能整包寫（quota 例外往外拋，呼叫端壓實重試）。
      _vault(puts);
      if (Object.keys(puts).length || dels.length) localStorage.setItem(lsKey, JSON.stringify(cache));
      return;
    }
    if (!Object.keys(puts).length && !dels.length) return;
    const putsCopy = clone(puts);
    _vault(putsCopy);
    writeChain = writeChain
      .then(() => idbWrite(putsCopy, dels))
      .catch(() => { try { localStorage.setItem(lsKey, JSON.stringify(cache)); } catch (_) {} });
  }

  // 等待所有排隊中的寫入完成（測試/診斷用）
  function flush() { return writeChain; }

  // 儲存用量估算（bytes；IndexedDB 模式回報快取 JSON 大小，直觀等於行程資料量）
  function bytes() {
    try { return JSON.stringify(cache).length * 2; } catch (_) { return 0; }
  }

  function mode() { return useLS ? 'localStorage' : 'IndexedDB'; }

  // 某日趟數（不做深拷貝，供每秒更新的 UI 使用）
  function dayCount(day) { return (cache[day] || []).length; }

  // 徹底清空本機行程（換帳號用）：記憶體快取＋IndexedDB 物件庫內容＋localStorage 舊備份＋搬移旗標。
  // 少清任何一處都會在下次開機被聯集合併「復活」回來，所以四處都要清。
  function clearAll() {
    cache = {}; dayJson = {};
    try { localStorage.removeItem(lsKey); localStorage.removeItem(lsKey + '_migrated'); } catch (_) {}
    if (useLS) { try { localStorage.setItem(lsKey, '{}'); } catch (_) {} return Promise.resolve(); }
    writeChain = writeChain.then(function () {
      return new Promise(function (res) {
        try {
          var tx = db.transaction('days', 'readwrite');
          tx.objectStore('days').clear();
          tx.oncomplete = function () { res(); };
          tx.onerror = function () { res(); };
          tx.onabort = function () { res(); };
        } catch (_) { res(); }
      });
    });
    return writeChain;
  }

  return { init, getAll, setAll, getDay, setDays, peekAll, flush, bytes, mode, dayCount, clearAll, _sortDays: sortDays };
})();
