// 瀏覽器實測（Playwright＋Chromium）：node tests/vault/browser.test.js <repo 路徑>
// 需要 Playwright 的瀏覽器（npx playwright install chromium）。假 Capacitor 檔案外掛，存 21 趟 → 清空 WebView → 重開，確認自動補回、零 pageerror。
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const REPO = process.argv[2];
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html'; const f = path.join(REPO, p); fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(d); }); }).listen(0);
(async () => {
  const port = srv.address().port, URL = 'http://127.0.0.1:' + port + '/index.html';
  const browser = await chromium.launch();
  const docs = {};   // 手機的「文件」資料夾（重新整理/清空 WebView 都還在）
  async function run(native) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());   // 不連外網
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e && e.message || e)));
    if (native) {
      await page.exposeFunction('__fsCall', (op, a) => {
        const P = a.path ? 'D/' + a.path : null;
        const miss = () => ({ err: 'File does not exist.' });
        if (op === 'readFile') return docs[P] ? { data: docs[P] } : miss();
        if (op === 'writeFile') { docs[P] = a.data; return {}; }
        if (op === 'appendFile') { docs[P] = (docs[P] || '') + a.data; return {}; }
        if (op === 'deleteFile') { if (!docs[P]) return miss(); delete docs[P]; return {}; }
        if (op === 'rename') { const f = 'D/' + a.from, t = 'D/' + a.to; if (!(f in docs)) return miss(); docs[t] = docs[f]; delete docs[f]; return {}; }
        if (op === 'stat') return docs[P] != null ? { size: Buffer.byteLength(docs[P]), mtime: Date.now() } : miss();
        if (op === 'readdir') { const pre = P + '/'; return { files: Object.keys(docs).filter(k => k.startsWith(pre) && !k.slice(pre.length).includes('/')).map(k => ({ name: k.slice(pre.length), size: docs[k].length, mtime: Date.now() })) }; }
        return {};
      });
      await page.addInitScript(() => {
        const call = (op) => async (a) => { const r = await window.__fsCall(op, a || {}); if (r && r.err) throw new Error(r.err); return r; };
        const FS = {}; ['readFile', 'writeFile', 'appendFile', 'deleteFile', 'rename', 'stat', 'readdir'].forEach(o => FS[o] = call(o));
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios', isPluginAvailable: n => n === 'Filesystem', Plugins: { Filesystem: FS } };
      });
    }
    await page.goto(URL);
    await page.waitForFunction(() => window.__mtBooted === true, null, { timeout: 30000 });
    return { ctx, page, errs };
  }
  console.log('網頁版');
  { const { ctx, page, errs } = await run(false);
    const st = await page.evaluate(() => ({ v: window.MaptripVault && MaptripVault.info().state, o: !!window.MaptripOutbox, ver: window.INDEX_VERSION }));
    ok(st.v === 'off' && st.o && st.ver === '1.1.501', '開機完成、保險箱 off、上傳待辦載入、v1.1.501');
    ok(errs.length === 0, '零 pageerror ' + (errs.length ? JSON.stringify(errs.slice(0, 3)) : ''));
    await ctx.close(); }
  console.log('App（假 Capacitor 檔案外掛）：存行程 → 清空 WebView → 重開');
  { const { ctx, page, errs } = await run(true);
    await page.evaluate(() => {
      const d = '2026-12-26', a = [];
      for (let i = 0; i < 21; i++) { const t0 = Date.parse(d + 'T08:00:00+08:00') + i * 1800000; a.push({ id: t0, startTime: t0, endTime: t0 + 600000, fare: 200, coords: [{ lat: 25, lng: 121.5 }, { lat: 25.01, lng: 121.51 }] }); }
      TripStore.setDays({ [d]: a }, []); MaptripSync.syncDays([d]);
    });
    await page.waitForTimeout(1500);
    await page.evaluate(() => MaptripVault.flush());
    ok(Object.keys(docs).some(k => /vault\/local\/days\/2026-12-26\.json$/.test(k)), '21 趟寫進保險箱（未登入＝local 資料夾）');
    // 清空 WebView 儲存（localStorage＋IndexedDB）
    await page.evaluate(async () => { localStorage.clear(); await new Promise(r => { const q = indexedDB.deleteDatabase('maptrip_v1'); q.onsuccess = q.onerror = q.onblocked = () => r(); }); });
    await page.reload();
    await page.waitForFunction(() => window.__mtBooted === true, null, { timeout: 30000 });
    await page.waitForTimeout(800);
    const n = await page.evaluate(() => (TripStore.getAll()['2026-12-26'] || []).length);
    ok(n === 21, '清空後重開：12/26 的 21 趟自動補回（' + n + '）');
    const p = await page.evaluate(() => MaptripOutbox.pendingTrips());
    ok(p === 21, '沒登入＝未上傳 21 趟有被記著（' + p + '）');
    const html = await page.evaluate(() => MaptripVault.panelHtml() + MaptripOutbox.panelHtml());
    ok(/行程保險箱：21 趟/.test(html) && /還有 21 趟沒上傳/.test(html), '同步面板顯示保險箱 21 趟、21 趟沒上傳');
    const log = docs['D/Maptrip備份/vault/log.txt'] || '';
    ok(/vault boot ok restored=21/.test(log), '黑盒子寫進文件資料夾（vault/log.txt）');
    ok(errs.length === 0, '零 pageerror ' + (errs.length ? JSON.stringify(errs.slice(0, 3)) : ''));
    await ctx.close(); }
  await browser.close(); srv.close();
  console.log(`\n瀏覽器測試：${pass} 過、${fail} 失敗`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
