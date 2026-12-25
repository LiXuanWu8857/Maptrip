#!/usr/bin/env node
/* =============================================================
 * build-app-www.js — 把整個網頁 App 打包成「機身副本」（v1.1.495，離線冷開 Phase 2）
 * -------------------------------------------------------------
 * 用法（Mac 上，重建 iOS 前）：  npm run build   （= node scripts/build-app-www.js）
 *   → 產生 app-www/（capacitor.config.json 的 webDir），npx cap sync ios 會把它放進 App 裡。
 *
 * 內容＝OTA 更新器（js/ota.js）會下載的同一組檔案：
 *   index.html、version.json、manifest.json、css/**、js/**、vendor/**、icons/**
 * 另寫 app-www/ota-manifest.json：每個檔的 git blob SHA-1（與 GitHub tree API 的 sha 同算法），
 *   ota.js 比對它決定「哪些檔沒變→直接從本機副本複製、哪些要下載」。
 *
 * 無第三方相依（只用 Node 內建模組）。
 * ============================================================= */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'app-www');

// ⚠️ 與 js/ota.js 的 _include() 必須一致
const ROOT_FILES = ['index.html', 'version.json', 'manifest.json'];
const DIRS = ['css', 'js', 'vendor', 'icons'];

function include(rel) {
  if (ROOT_FILES.indexOf(rel) >= 0) return true;
  const top = rel.split('/')[0];
  if (DIRS.indexOf(top) < 0) return false;
  return !/\.md$/i.test(rel) && !/(^|\/)\./.test(rel);
}

function walk(dir, base, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
    const abs = path.join(dir, e.name);
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) walk(abs, rel, out);
    else if (e.isFile()) out.push(rel);
  });
  return out;
}

function gitBlobSha(buf) {
  return crypto.createHash('sha1').update('blob ' + buf.length + '\0').update(buf).digest('hex');
}

function main() {
  const files = [];
  ROOT_FILES.forEach(function (f) { if (fs.existsSync(path.join(ROOT, f))) files.push(f); });
  DIRS.forEach(function (d) { if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d), d, files); });
  const list = files.filter(include).sort();

  fs.rmSync(OUT, { recursive: true, force: true });
  const manifest = { files: {} };
  let bytes = 0;
  list.forEach(function (rel) {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    const dst = path.join(OUT, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
    manifest.files[rel] = { sha: gitBlobSha(buf), size: buf.length };
    bytes += buf.length;
  });
  const ver = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')).version;
  let commit = '';
  try { commit = require('child_process').execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim(); } catch (_) {}
  manifest.version = ver;
  manifest.commit = commit;
  manifest.builtAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'ota-manifest.json'), JSON.stringify(manifest));

  if (!fs.existsSync(path.join(OUT, 'index.html'))) throw new Error('index.html missing');
  console.log('app-www 完成：v' + ver + '，' + list.length + ' 個檔，' + (bytes / 1048576).toFixed(1) + ' MB' +
    (commit ? '（commit ' + commit.slice(0, 7) + '）' : ''));
}

if (require.main === module) main();
module.exports = { include: include, gitBlobSha: gitBlobSha, ROOT_FILES: ROOT_FILES, DIRS: DIRS };
