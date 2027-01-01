// ===== UI 動畫（MaptripMotion，v1.1.509）=====
// 2027-01-01 使用者看了「10 High Craft Transitions」影片，挑 6 個放進 Maptrip（開車用得到的）：
//   ① 長按確認：「已抵達 ✓」（結束行程）、取消預約視窗填完原因後的「確定取消」要按住 0.5 秒、圈圈跑滿才生效（防誤觸；1/1 使用者把 1 秒改成 0.5 秒）
//   ② 按鈕變進度條：雲端同步面板「⬇️ 匯出備份」「☁️ 立即上傳」按下後按鈕本身變進度條，完成打勾
//   ③ 骨架畫面：開「歷史紀錄」「收支報表」時先出灰色骨架，資料畫好再淡入
//   ④ 開關壓扁回彈：「跳轉 App」設定裡的開關，圓鈕滑過去時會拉長再回彈
//   ⑤ 膠囊滑動：收支報表「日/週/月/季/年」「收支/分析」選取底色平滑滑過去
//   ⑥ 選單從按鈕長出來：「☰」選單從右上角按鈕的位置展開，收回時縮回按鈕
// 原則：只加視覺，不改原本功能的邏輯（長按只是擋住「沒按滿」的點擊，按滿後照樣呼叫原本 onclick）；
//       系統開「減少動態效果」時不播動畫（長按仍要按滿，只是不跑動畫）。
// 對外：MaptripMotion.handoff(el, fn)、progress(btn)、holdMs、_state（測試用）。
(function () {
  'use strict';

  var HOLD_MS = 500;
  // 長按確認的目標（危險動作）。使用者 1/1 看預覽：取消預約的長按放在「填完備注的確認取消」上，
  // 卡片上的「✕ 取消」維持一般點擊（打開取消視窗）。
  var HOLD_SEL = '#arrive-btn, .bk-cx-ok';
  function holdHint(el) { return el.id === 'arrive-btn' ? '按住 0.5 秒結束行程' : el.classList.contains('bk-cx-ok') ? '按住 0.5 秒確定取消' : '按住 0.5 秒確認'; }
  var MOVE_CANCEL_PX = 12;

  function reduced() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function say(m) { try { if (window.toast) window.toast(m); } catch (e) {} }
  function raf(fn) { return (window.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(fn); }

  // ---------------- CSS ----------------
  var CSS =
    // ① 長按確認：底色從左往右填滿＋左邊小圈圈跑一圈
    '.mt-hold{position:relative;overflow:hidden;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;touch-action:manipulation}' +
    '.mt-hold::after{content:"";position:absolute;inset:0;background:currentColor;opacity:.16;transform-origin:left center;transform:scaleX(var(--mt-hold,0));pointer-events:none}' +
    '.mt-hold .mt-ring{display:none;width:14px;height:14px;border-radius:50%;margin-right:6px;vertical-align:-2px;' +
      'background:conic-gradient(currentColor calc(var(--mt-hold,0) * 360deg),rgba(127,127,127,.25) 0);' +
      '-webkit-mask:radial-gradient(circle,transparent 4px,#000 4.5px);mask:radial-gradient(circle,transparent 4px,#000 4.5px)}' +
    '.mt-hold.mt-holding .mt-ring,.mt-hold.mt-hold-done .mt-ring{display:inline-block}' +
    '.mt-hold.mt-holding{transform:scale(.97);transition:transform .12s}' +
    '.mt-hold.mt-nudge{animation:mtNudge .32s ease}' +
    '@keyframes mtNudge{0%,100%{transform:translateX(0)}25%{transform:translateX(-4px)}60%{transform:translateX(3px)}}' +
    // ② 按鈕變進度條
    '.mt-prog{position:relative;overflow:hidden;pointer-events:none}' +
    '.mt-prog::before{content:"";position:absolute;left:0;top:0;bottom:0;width:calc(var(--mt-prog,0) * 100%);background:currentColor;opacity:.18;transition:width .25s ease}' +
    '.mt-prog.mt-prog-ok{color:#188038!important;border-color:rgba(52,168,83,.5)!important}' +
    '.mt-prog.mt-prog-ok::before{width:100%;opacity:.12}' +
    '.mt-prog.mt-prog-bad{color:#d93025!important}' +
    '.mt-prog .mt-prog-lbl{position:relative}' +
    '.mt-prog.mt-prog-ok .mt-prog-lbl{animation:mtPop .3s ease}' +
    '@keyframes mtPop{0%{transform:scale(.7);opacity:0}70%{transform:scale(1.08);opacity:1}100%{transform:scale(1)}}' +
    // ③ 骨架畫面
    '.mt-skel{padding:12px 16px}.mt-skel-hist{pointer-events:none}.mt-skel-hist .month-caret,.mt-skel-hist .day-caret{opacity:.3}' +
    '.mt-skel-row{display:flex;align-items:center;gap:12px;padding:10px 0}' +
    '.mt-skel-b{border-radius:8px;background:linear-gradient(90deg,rgba(127,127,127,.14) 25%,rgba(127,127,127,.26) 45%,rgba(127,127,127,.14) 65%);background-size:300% 100%;animation:mtShimmer 1.2s linear infinite}' +
    '.mt-skel-dot{width:36px;height:36px;border-radius:10px;flex:none}' +
    '.mt-skel-lines{flex:1;display:flex;flex-direction:column;gap:7px}' +
    '.mt-skel-l1{height:12px;width:62%}.mt-skel-l2{height:10px;width:38%}' +
    '.mt-skel-big{height:64px;width:100%;margin-bottom:6px}' +
    '@keyframes mtShimmer{from{background-position:100% 0}to{background-position:0 0}}' +
    '.mt-fade-in{animation:mtFadeIn .22s ease}' +
    '@keyframes mtFadeIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}' +
    // ④ 開關壓扁回彈（autonav 設定的 .sw；點了會整個重畫，所以用 keyframes 從舊位置播到新位置）
    // 1/1 使用者嫌不夠順：改動 transform（不動 left/width，手機上不掉幀），並在重畫的同一幀掛上（不會先閃到終點）
    '.mt-an .sw.mt-sq-on::after,.mt-an .sw.mt-sq-off::after{will-change:transform}' +
    '.mt-an .sw.mt-sq-on::after{animation:mtSqOn .46s cubic-bezier(.22,1,.36,1) both}' +
    '.mt-an .sw.mt-sq-off::after{animation:mtSqOff .46s cubic-bezier(.22,1,.36,1) both}' +
    '.mt-an .sw.mt-sq-on{animation:mtSqBgOn .3s ease both}.mt-an .sw.mt-sq-off{animation:mtSqBgOff .3s ease both}' +
    '@keyframes mtSqOn{0%{transform:translateX(-19px) scaleX(1)}35%{transform:translateX(-10px) scaleX(1.38)}72%{transform:translateX(1px) scaleX(.94)}100%{transform:translateX(0) scaleX(1)}}' +
    '@keyframes mtSqOff{0%{transform:translateX(19px) scaleX(1)}35%{transform:translateX(10px) scaleX(1.38)}72%{transform:translateX(-1px) scaleX(.94)}100%{transform:translateX(0) scaleX(1)}}' +
    '@keyframes mtSqBgOn{from{background:#c7ccd1}to{background:#34a853}}' +
    '@keyframes mtSqBgOff{from{background:#34a853}to{background:#c7ccd1}}' +
    // ⑤ 膠囊滑動（收支報表期間/分頁）：容器變成一條灰色軌道，藍色膠囊在底下滑
    '.mt-glide{position:relative;isolation:isolate}' +
    '.mt-glide>.mt-pill{position:absolute;top:0;left:0;height:0;border-radius:8px;background:#1a73e8;z-index:0;pointer-events:none;' +
      'transition:transform .28s cubic-bezier(.3,1.2,.5,1),width .28s cubic-bezier(.3,1.2,.5,1)}' +
    '.mt-glide>button{position:relative;z-index:1;transition:color .2s}' +
    '.mt-glide.mt-glide-ready>button,.mt-glide.mt-glide-ready>button.on,.mt-glide.mt-glide-ready>button.active{background:transparent!important}' +
    '.mt-glide.mt-glide-ready>button:not(.on):not(.active){box-shadow:inset 0 0 0 100px rgba(127,127,127,.12)}' +
    // ⑥ 選單從按鈕長出來（clip-path 不改按鈕的 getBoundingClientRect → 選單的座標點擊判斷不受影響）
    '#top-menu.mt-grow{animation:mtGrow .22s cubic-bezier(.2,.8,.2,1)}' +
    '@keyframes mtGrow{from{clip-path:circle(0 at var(--mt-ox,90%) var(--mt-oy,0));opacity:.4}' +
      'to{clip-path:circle(150% at var(--mt-ox,90%) var(--mt-oy,0));opacity:1}}' +
    // 收回：App 的 closeTopMenu 直接 display:none，所以拿一份「複本」在原位縮回按鈕（不碰真的選單狀態）
    '#top-menu.mt-shrink{animation:mtShrink .18s cubic-bezier(.4,0,1,1) forwards;pointer-events:none}' +
    '@keyframes mtShrink{from{clip-path:circle(150% at var(--mt-ox,90%) var(--mt-oy,0));opacity:1}' +
      'to{clip-path:circle(0 at var(--mt-ox,90%) var(--mt-oy,0));opacity:.3}}' +
    '@media (prefers-reduced-motion: reduce){' +
      '.mt-hold.mt-holding{transform:none}#top-menu.mt-shrink{display:none!important}.mt-hold.mt-nudge,.mt-prog .mt-prog-lbl,.mt-fade-in,#top-menu.mt-grow,' +
      '.mt-an .sw.mt-sq-on,.mt-an .sw.mt-sq-off,.mt-an .sw.mt-sq-on::after,.mt-an .sw.mt-sq-off::after{animation:none!important}' +
      '.mt-skel-b{animation:none}.mt-glide>.mt-pill,.mt-prog::before{transition:none}}';

  function injectCss() {
    if (typeof document === 'undefined' || document.getElementById('mt-motion-css')) return;
    var s = document.createElement('style');
    s.id = 'mt-motion-css'; s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  // ================= ① 長按確認 =================
  var _hold = null;            // 目前正在按的 { el, x, y, t0, id }
  var _pass = null;            // 按滿後放行的那一顆（只放行一次 click）
  function holdTarget(t) {
    return (t && t.closest) ? t.closest(HOLD_SEL) : null;
  }
  function ensureRing(el) {
    if (!el.classList.contains('mt-hold')) el.classList.add('mt-hold');
    if (!el.querySelector('.mt-ring')) {
      var r = document.createElement('span'); r.className = 'mt-ring'; r.setAttribute('aria-hidden', 'true');
      el.insertBefore(r, el.firstChild);
    }
  }
  function setHold(el, p) { try { el.style.setProperty('--mt-hold', String(Math.max(0, Math.min(1, p)))); } catch (e) {} }
  function endHold(ok) {
    var h = _hold; _hold = null;
    if (!h) return;
    h.el.classList.remove('mt-holding');
    if (!ok) { setHold(h.el, 0); return; }
    h.el.classList.add('mt-hold-done');
    setTimeout(function () { h.el.classList.remove('mt-hold-done'); setHold(h.el, 0); }, 350);
  }
  function tick() {
    var h = _hold; if (!h) return;
    if (!h.el.isConnected) { endHold(false); return; }      // 清單重畫，按鈕不見了
    var p = (Date.now() - h.t0) / HOLD_MS;
    setHold(h.el, reduced() ? (p >= 1 ? 1 : 0) : p);
    if (p >= 1) {
      var el = h.el;
      endHold(true);
      try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) {}
      _pass = el;
      el.click();                 // 走原本的 onclick（endTrip() / askCancel）
      _pass = null;
      return;
    }
    raf(tick);
  }
  function onDown(e) {
    if (e.button != null && e.button > 0) return;
    var el = holdTarget(e.target); if (!el) return;
    ensureRing(el);
    _hold = { el: el, x: e.clientX, y: e.clientY, t0: Date.now(), id: e.pointerId };
    el.classList.add('mt-holding');
    setHold(el, 0);
    raf(tick);
  }
  function onMove(e) {
    var h = _hold; if (!h || (h.id != null && e.pointerId != null && e.pointerId !== h.id)) return;
    if (Math.abs(e.clientX - h.x) > MOVE_CANCEL_PX || Math.abs(e.clientY - h.y) > MOVE_CANCEL_PX) endHold(false);   // 在滑動清單
  }
  function onUp(e) {
    var h = _hold; if (!h) return;
    var short = Date.now() - h.t0 < 250;
    var el = h.el;
    endHold(false);
    if (e.type === 'pointerup' && short) nudge(el);
  }
  function nudge(el) {
    el.classList.remove('mt-nudge'); void el.offsetWidth; el.classList.add('mt-nudge');
    setTimeout(function () { el.classList.remove('mt-nudge'); }, 400);
    say(holdHint(el));
  }
  // 沒按滿的 click 一律擋掉（capture 階段，比 onclick 屬性早）
  function onClick(e) {
    var el = holdTarget(e.target); if (!el) return;
    if (_pass === el) return;
    e.preventDefault(); e.stopImmediatePropagation();
  }
  function onContext(e) { if (holdTarget(e.target)) e.preventDefault(); }   // 長按不要跳出系統選單

  // ================= ② 按鈕變進度條 =================
  // progress(btn) → { set(p), done(label), fail(label) }；結束 1.8 秒後還原原本的按鈕
  function progress(btn) {
    if (!btn) return null;
    var orig = btn.innerHTML, finished = false;
    btn.classList.add('mt-prog');
    btn.classList.remove('mt-prog-ok', 'mt-prog-bad');
    btn.innerHTML = '<span class="mt-prog-lbl">' + (btn.getAttribute('data-mt-busy') || '處理中…') + '</span>';
    function set(p) { try { btn.style.setProperty('--mt-prog', String(Math.max(0, Math.min(1, p)))); } catch (e) {} }
    function finish(cls, label) {
      if (finished) return; finished = true;
      set(1);
      btn.classList.add(cls);
      btn.innerHTML = '<span class="mt-prog-lbl">' + label + '</span>';
      setTimeout(function () {
        btn.classList.remove('mt-prog', 'mt-prog-ok', 'mt-prog-bad');
        btn.style.removeProperty('--mt-prog');
        btn.innerHTML = orig;
      }, 1800);
    }
    set(0.06);
    return { el: btn, set: set, done: function (l) { finish('mt-prog-ok', l || '✓ 完成'); }, fail: function (l) { finish('mt-prog-bad', l || '沒有完成'); } };
  }

  // 匯出備份：exportFile 是同步的（打包完就交給分享/下載），進度條快速跑滿再打勾
  function runExport(btn) {
    var c = progress(btn); if (!c) return;
    raf(function () { c.set(0.6); });
    setTimeout(function () { c.set(1); }, 220);
    setTimeout(function () { c.done('✓ 已匯出'); }, 480);
  }
  // 立即上傳：看上傳待辦剩幾天，一天傳完進度就往前；全傳完打勾，20 秒還沒好就說會自動重試
  var _upJob = null;
  function runUpload(btn) {
    var O = window.MaptripOutbox; if (!O || !O.info) return;
    if (_upJob) return;
    var total = Math.max(1, (O.info().days || []).length), t0 = Date.now();
    var c = progress(btn);
    _upJob = { c: c, total: total, t0: t0 };
    var iv = setInterval(function () {
      var i = {}; try { i = O.info() || {}; } catch (e) {}
      var left = (i.days || []).length;
      var cur = document.querySelector('[data-mt-progress="upload"]');
      if (cur && cur !== c.el && !c.el.isConnected) {      // 面板重畫了：進度搬到新按鈕
        var p = c.el.style.getPropertyValue('--mt-prog'); c = progress(cur); c.set(parseFloat(p) || 0.06); _upJob.c = c;
      }
      if (left === 0) { clearInterval(iv); _upJob = null; if (c.el.isConnected) c.done('✓ 已上傳'); else say('✓ 行程都已上傳到雲端'); return; }
      // 傳完的天數＝實際進度；傳的途中慢慢往前爬（最多爬到下一天的 85%），不會看起來卡住
      var real = (total - left) / total, cap = Math.min(0.95, (total - left + 0.85) / total);
      _upJob.p = Math.max(real, Math.min(cap, (_upJob.p || 0.06) + 0.012));
      c.set(_upJob.p);
      if (Date.now() - t0 > 20000 || (!i.busy && Date.now() - t0 > 4000 && i.lastTry >= t0 && left >= total)) {
        clearInterval(iv); _upJob = null; c.fail('還沒傳上去，會自動重試');
      }
    }, 300);
  }
  function onProgClick(e) {
    var t = e.target && e.target.closest ? e.target : null; if (!t) return;
    var up = t.closest('[data-mt-progress="upload"]');
    if (up) { runUpload(up); return; }                       // 不擋：原本 onclick 照樣 kick
    var ex = t.closest('button[onclick*="MaptripBackup.exportFile"]');
    if (ex && !ex.classList.contains('mt-prog')) runExport(ex);
  }

  // ================= ③ 骨架畫面 =================
  function bar(w, h) { return '<span class="mt-skel-b" style="display:inline-block;width:' + w + ';height:' + h + 'px;vertical-align:middle"></span>'; }
  // 歷史紀錄的骨架：沿用清單本來的排版（月份卡＋每日列，同樣的 class），只是字換成灰條
  function historySkeleton() {
    var h = '<div class="history-month"><div class="trip-swipe mrow"><div class="month-body">' +
      '<div class="month-title">' + bar('86px', 15) + '</div>' +
      '<div class="month-hero"><div class="m-left">' + bar('120px', 24) + '</div><div class="m-pay">' + bar('70px', 11) + ' ' + bar('70px', 11) + '</div></div>' +
      '<div class="month-meta">' + bar('62%', 10) + '</div></div><span class="month-caret">▼</span></div></div>';
    for (var i = 0; i < 6; i++) {
      h += '<div class="history-day"><div class="trip-swipe day-swipe">' +
        '<div class="hday-num">' + bar('22px', 18) + '</div>' +
        '<div class="hday-body"><div class="hday-hero">' + bar('92px', 17) + '</div><div class="hday-sub">' + bar('58px', 10) + ' ' + bar('58px', 10) + '</div></div>' +
        '<div class="hday-right">' + bar('34px', 13) + '</div><span class="day-caret">▶</span></div></div>';
    }
    return '<div class="mt-skel-hist" aria-busy="true" aria-label="載入中">' + h + '</div>';
  }
  function skeletonHtml(kind) {
    if (kind === 'history') return historySkeleton();
    var rows = '';
    for (var i = 0; i < 6; i++) {
      rows += '<div class="mt-skel-row"><div class="mt-skel-b mt-skel-dot"></div>' +
        '<div class="mt-skel-lines"><div class="mt-skel-b mt-skel-l1"></div><div class="mt-skel-b mt-skel-l2"></div></div></div>';
    }
    return '<div class="mt-skel" aria-busy="true" aria-label="載入中">' + (kind === 'report' ? '<div class="mt-skel-b mt-skel-big"></div>' : '') + rows + '</div>';
  }
  // 先放骨架、讓畫面先出來（面板立刻打開），下一幀才跑真正的 render，畫好淡入。
  // 不加任何等待：只是把原本「畫好才打開」改成「先打開、馬上畫」。
  function handoff(el, fn, kind) {
    if (!el) { fn(); return; }
    el.classList.remove('mt-fade-in');
    el.innerHTML = skeletonHtml(kind);
    var ran = false;
    function go() {
      if (ran) return; ran = true;
      try { fn(); } catch (e) { try { console.error(e); } catch (_) {} if (el.querySelector('.mt-skel, .mt-skel-hist')) el.innerHTML = ''; return; }
      if (!reduced()) { void el.offsetWidth; el.classList.add('mt-fade-in'); setTimeout(function () { el.classList.remove('mt-fade-in'); }, 300); }
    }
    raf(function () { setTimeout(go, 0); });
    setTimeout(go, 120);          // App 在背景時 rAF 不跑，保底
  }

  // ================= ④ 開關壓扁回彈 =================
  function swSig(b) {
    if (b.getAttribute('data-master')) return '[data-master="' + b.getAttribute('data-master') + '"]';
    if (b.getAttribute('data-app')) return '[data-app="' + b.getAttribute('data-app') + '"][data-phase="' + (b.getAttribute('data-phase') || '') + '"]';
    return null;
  }
  function onSwClick(e) {
    var b = e.target && e.target.closest ? e.target.closest('.mt-an .sw') : null; if (!b) return;
    var sig = swSig(b), wasOn = b.classList.contains('on');
    if (!sig) return;
    // autonav 在面板上的 click（冒泡）會整個重畫 → 等它跑完（document 冒泡，同一個事件、還沒畫到螢幕）
    // 再找新的那顆掛動畫；不用 setTimeout，否則會先畫一幀終點再跳回起點＝看起來卡
    document.addEventListener('click', function after() {
      var nb = null, all = document.querySelectorAll('.mt-an .sw');
      for (var i = 0; i < all.length; i++) if (swSig(all[i]) === sig) { nb = all[i]; break; }
      if (!nb) return;
      var isOn = nb.classList.contains('on');
      if (isOn === wasOn) return;
      nb.classList.remove('mt-sq-on', 'mt-sq-off'); void nb.offsetWidth;
      nb.classList.add(isOn ? 'mt-sq-on' : 'mt-sq-off');
      setTimeout(function () { nb.classList.remove('mt-sq-on', 'mt-sq-off'); }, 500);
    }, { once: true });
  }

  // ================= ⑤ 膠囊滑動 =================
  function placePill(box, instant) {
    var pill = box.querySelector(':scope>.mt-pill'); if (!pill) return;
    var act = box.querySelector(':scope>button.on, :scope>button.active');
    if (!act || !act.offsetWidth) { pill.style.opacity = '0'; return; }
    if (instant) pill.style.transition = 'none';
    pill.style.opacity = '1';
    pill.style.width = act.offsetWidth + 'px';
    pill.style.height = act.offsetHeight + 'px';
    pill.style.top = act.offsetTop + 'px';
    try { pill.style.borderRadius = getComputedStyle(act).borderRadius; } catch (e) {}
    pill.style.transform = 'translateX(' + act.offsetLeft + 'px)';
    if (instant) { void pill.offsetWidth; pill.style.transition = ''; }
  }
  function glide(box) {
    if (!box || box.classList.contains('mt-glide')) return;
    box.classList.add('mt-glide');
    var pill = document.createElement('span'); pill.className = 'mt-pill'; pill.setAttribute('aria-hidden', 'true');
    box.insertBefore(pill, box.firstChild);
    var first = true;
    var sync = function () {
      if (!box.offsetWidth) return;                  // 還沒顯示（display:none）
      placePill(box, first); first = false;
      box.classList.add('mt-glide-ready');
    };
    try {
      new MutationObserver(function () { raf(sync); }).observe(box, { subtree: true, attributes: true, attributeFilter: ['class'] });
    } catch (e) {}
    box._mtSync = sync;
    raf(sync);
  }
  function glideFinance() {
    var fs = document.getElementById('finance-sheet'); if (!fs) return;
    glide(fs.querySelector('.fin-pseg'));
    glide(fs.querySelector('.fin-tabs'));
    // 面板打開/改尺寸時重新對位（藏著時量不到寬度）
    if (!fs._mtObs) {
      fs._mtObs = true;
      try {
        new MutationObserver(function () {
          raf(function () { fs.querySelectorAll('.mt-glide').forEach(function (b) { b._mtSync && b._mtSync(); }); });
        }).observe(fs, { attributes: true, attributeFilter: ['class', 'style'] });
      } catch (e) {}
    }
  }
  function onResize() {
    document.querySelectorAll('.mt-glide').forEach(function (b) { if (b.offsetWidth) placePill(b, true); });
  }

  // ================= ⑥ 選單從按鈕長出來 =================
  var _ghost = null;
  function watchMenu() {
    var menu = document.getElementById('top-menu'); if (!menu || menu._mtGrow) return;
    menu._mtGrow = true;
    var wasOpen = menu.style.display !== 'none';
    var obs;
    try {
      obs = new MutationObserver(function (recs) {
        var open = menu.style.display !== 'none';
        if (open && !wasOpen) grow(menu);
        if (!open && wasOpen) {
          // closeTopMenu 同一輪也收合了「設定」子群組 → 看舊值，複本照關之前的樣子
          var grpWasOpen = recs.some(function (r) { return r.target.id === 'menu-settings-group' && /\bopen\b/.test(r.oldValue || ''); });
          shrink(menu, grpWasOpen, obs);
          menu.classList.remove('mt-grow');   // 關了才拿掉（開著拿掉會重播舊的淡入＝閃一下）
        }
        wasOpen = open;
      });
      obs.observe(menu, { attributes: true, attributeFilter: ['style'] });
      var g = document.getElementById('menu-settings-group');
      if (g) obs.observe(g, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    } catch (e) {}
  }
  function origin(menu) {
    var btn = document.querySelector('#top-actions button[onclick*="toggleTopMenu"]');
    var mr = menu.getBoundingClientRect();
    if (!btn || !mr.width) return null;
    var br = btn.getBoundingClientRect();
    return { mr: mr, ox: Math.round(br.left + br.width / 2 - mr.left), oy: Math.round(br.top + br.height / 2 - mr.top) };
  }
  function grow(menu) {
    if (_ghost) { _ghost.remove(); _ghost = null; }
    if (reduced()) return;
    menu.classList.remove('mt-grow');
    var o = origin(menu);
    if (o) { menu.style.setProperty('--mt-ox', o.ox + 'px'); menu.style.setProperty('--mt-oy', o.oy + 'px'); }
    menu.classList.add('mt-grow');
  }
  // 收回動畫：真的選單已經 display:none（App 的狀態不動），在原位放一份不能點的複本縮回 ☰
  function shrink(menu, grpWasOpen, obs) {
    if (reduced()) return;
    if (_ghost) { _ghost.remove(); _ghost = null; }
    var g = document.getElementById('menu-settings-group');
    menu.style.display = 'block';
    if (grpWasOpen && g) g.classList.add('open');
    var o = origin(menu), st = menu.scrollTop;
    var ghost = o ? menu.cloneNode(true) : null;
    if (grpWasOpen && g) g.classList.remove('open');
    menu.style.display = 'none';
    try { obs && obs.takeRecords(); } catch (e) {}   // 上面自己改的不算
    if (!ghost) return;
    ghost.querySelectorAll('[id]').forEach(function (n) { n.removeAttribute('id'); });   // 根節點保留 id＝沿用 #top-menu 樣式；它排在後面，getElementById 仍拿到真的
    ghost.classList.remove('mt-grow');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.cssText = 'display:block;position:fixed;margin:0;right:auto;bottom:auto;top:' + o.mr.top + 'px;left:' + o.mr.left + 'px;width:' + o.mr.width + 'px;height:' + o.mr.height + 'px;' +
      '--mt-ox:' + o.ox + 'px;--mt-oy:' + o.oy + 'px';
    ghost.classList.add('mt-shrink');
    document.body.appendChild(ghost);
    ghost.scrollTop = st;
    _ghost = ghost;
    setTimeout(function () { if (_ghost === ghost) _ghost = null; ghost.remove(); }, 220);
  }

  // ================= 安裝 =================
  function install() {
    if (typeof document === 'undefined') return;
    injectCss();
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('click', onProgClick, true);
    document.addEventListener('click', onSwClick, true);
    document.addEventListener('contextmenu', onContext, true);
    window.addEventListener('resize', onResize);
    var ready = function () {
      watchMenu();
      glideFinance();
      // 收支報表面板是第一次打開才建立 → 看 body 直接子節點有沒有新增
      try {
        new MutationObserver(function (ms) {
          for (var i = 0; i < ms.length; i++) for (var j = 0; j < ms[i].addedNodes.length; j++) {
            var n = ms[i].addedNodes[j];
            if (n.id === 'finance-sheet') raf(glideFinance);
          }
        }).observe(document.body, { childList: true });
      } catch (e) {}
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
    else ready();
  }

  window.MaptripMotion = {
    handoff: handoff, progress: progress, holdMs: HOLD_MS, skeletonHtml: skeletonHtml,
    _state: function () { return { holding: !!_hold, upload: !!_upJob }; }
  };
  install();
})();
