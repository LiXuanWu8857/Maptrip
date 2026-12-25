// Maptrip TDX 代理 Worker — 資安加固版（v1.1.498，對應資安檢查 #8）
// 部署方式：Cloudflare 後台 → Workers → maptrip-tdx → Edit code → 整段貼上 → Deploy
// Secret（沿用原本的，不用改）：TDX_ID、TDX_SECRET
//
// 跟舊版差在哪：
//  1. 路徑白名單補齊 App 真的有用的 6 種（台鐵 3、捷運 2、航班 1），其餘一律 403 → 不是開放代理
//  2. 路徑參數只收英數（站代碼/業者代碼/機場代碼），擋 ../ 與奇怪字元
//  3. 查詢字串只保留 $format=JSON，丟掉其他參數（$filter/$top 等）→ 別人不能拿你的額度下大查詢
//  4. 只接受 GET/OPTIONS；只回應來自 Maptrip 的瀏覽器來源（Origin 白名單），CORS 不再是 *
//     注意：Origin 擋得住「別人的網頁偷用」，擋不住有心人用 curl 偽造 → 再搭配後台 Rate limiting 規則
const TOKEN_URL = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
const TDX_BASE = 'https://tdx.transportdata.tw/api/basic';

const ALLOW = [
  /^\/v3\/Rail\/TRA\/Station$/,
  /^\/v3\/Rail\/TRA\/DailyStationTimetable\/Today\/[A-Za-z0-9]{1,10}$/,
  /^\/v3\/Rail\/TRA\/StationLiveBoard\/Station\/[A-Za-z0-9]{1,10}$/,
  /^\/v2\/Rail\/Metro\/Station\/[A-Za-z0-9]{1,10}$/,
  /^\/v2\/Rail\/Metro\/StationTimeTable\/[A-Za-z0-9]{1,10}$/,
  /^\/v2\/Air\/FIDS\/Airport\/(Arrival|Departure)\/[A-Za-z]{3}$/,
];

// App 的來源：iOS 機身副本（capacitor://localhost）、GitHub Pages（網頁版/Android/舊 iOS 外殼）
const ORIGINS = [
  'capacitor://localhost',
  'https://lixuanwu8857.github.io',
  'http://localhost',           // Android Capacitor 本機 origin（保險）
];

function corsFor(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Vary': 'Origin',
  };
}

let tokenCache = { tok: null, exp: 0 };
async function getToken(env) {
  const now = Date.now();
  if (tokenCache.tok && tokenCache.exp > now + 60000) return tokenCache.tok;
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: env.TDX_ID, client_secret: env.TDX_SECRET });
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new Error('token ' + r.status);
  const j = await r.json();
  tokenCache = { tok: j.access_token, exp: now + (j.expires_in || 86400) * 1000 };
  return tokenCache.tok;
}

function ttlFor(p) {
  if (p === '/v3/Rail/TRA/Station' || p.startsWith('/v2/Rail/Metro/Station/')) return 86400;   // 站點清單：1 天
  if (p.includes('LiveBoard') || p.includes('/FIDS/')) return 30;                              // 即時看板/航班：30 秒
  return 300;                                                                                   // 時刻表：5 分鐘
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    if (!ORIGINS.includes(origin)) return new Response('forbidden origin', { status: 403 });
    const cors = corsFor(origin);
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return new Response('method not allowed', { status: 405, headers: cors });

    const url = new URL(request.url);
    if (!ALLOW.some((re) => re.test(url.pathname))) return new Response('forbidden path', { status: 403, headers: cors });

    // 查詢字串只留 $format=JSON（App 只用這個）
    const clean = url.pathname + '?%24format=JSON';
    const cacheKey = new Request('https://cache.maptrip-tdx' + clean);
    const cache = caches.default;
    const hit = await cache.match(cacheKey);
    if (hit) { const r = new Response(hit.body, hit); for (const [k, v] of Object.entries(cors)) r.headers.set(k, v); return r; }

    let token;
    try { token = await getToken(env); } catch (e) { return new Response('token error', { status: 502, headers: cors }); }
    const r = await fetch(TDX_BASE + clean, { headers: { authorization: 'Bearer ' + token, accept: 'application/json' } });
    const resp = new Response(r.body, r);
    resp.headers.set('Cache-Control', `public, max-age=${ttlFor(url.pathname)}`);
    if (r.ok) ctx.waitUntil(cache.put(cacheKey, resp.clone()));
    for (const [k, v] of Object.entries(cors)) resp.headers.set(k, v);
    return resp;
  },
};
