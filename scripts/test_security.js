// Security and contract tests. Run: npm test (builds first via package.json
// is not required; this file builds the bundle if it is missing/stale input
// is the caller's job — CI runs `npm run build` before `npm test`).
//
// Covers the PR review fixes behaviorally where possible:
// - admin CSRF fails closed on unparseable POSTs (no mutation dispatch)
// - login field + action is not a CSRF bypass
// - admin confirm script: single confirmation, cancel never submits
// - OAuth callback never clears another attempt's state cookie
// - Node adapter delivers every Set-Cookie header
// - SSRF: IPv4-mapped IPv6 and private redirect targets are rejected
// - no dead sources / hardcoded mirrors in tracked files; restored
//   modules, changelog, trending, push and tracking stay wired
// - manifest/index contract shape
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
let failures = 0;
function check(name, ok, extra = '') {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!ok) failures++;
}

const src = fs.readFileSync(path.join(ROOT, 'src/index.ts'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

// ── Static regression checks ────────────────────────────────────────────────
check('admin actions are POST-only', src.includes('Admin actions require POST.') && src.includes('READ_ONLY_ADMIN_ACTIONS'));
check('admin POST requires CSRF token', src.includes("formData.get('csrf_token')") && src.includes('adminCsrfToken'));
check('admin POST fails closed on parse/verify error', src.includes('Admin POST rejected:') && src.includes('Invalid admin request.'));
check('login field + action is not a login attempt', src.includes('const isLoginAttempt = hasPasswordField && !postAction;'));
check('confirm script stops propagation before confirming',
  src.includes('e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();'));
check('discord cookie is signed and verified', src.includes('signDiscordCookie') && src.includes('verifyDiscordCookie(cookies.palv_discord, secret)'));
check('unsigned discord cookie JSON is not parsed', !src.includes('JSON.parse(cookies.palv_discord)'));
check('oauth state issued and verified', src.includes('palv_oauth_state') && src.includes('Invalid OAuth state'));
check('oauth callback never clears the state cookie',
  !/palv_oauth_state=; Path=\/; Max-Age=0/.test(src));
check('ssrf private host blocking', src.includes('isPrivateOrReservedHost') && src.includes('parsed.username || parsed.password'));
check('ssrf parses IPv6 to bytes (mapped forms covered)', src.includes('function parseIpv6(') && src.includes('malformed IPv6 literal: fail closed'));
check('ssrf validates redirect hops', src.includes('fetchPublicUrl') && src.includes("redirect: 'manual'"));
check('admin password constant-time + non-empty', src.includes('passwordMatches') && !src.includes('pass === adminPass'));
check('csp header present', src.includes('Content-Security-Policy') && src.includes("frame-ancestors 'none'"));
check('dashboard username escaped', src.includes('USERNAME: escHtml(user.username)'));
check('adapter uses getSetCookie array', serverSrc.includes('getSetCookie()') && serverSrc.includes("res.setHeader('Set-Cookie', setCookies)"));
{
  const h = new Headers();
  h.append('Set-Cookie', 'a=1; Path=/; HttpOnly');
  h.append('Set-Cookie', 'b=2; Path=/; Max-Age=0');
  check('getSetCookie returns every cookie separately',
    typeof h.getSetCookie === 'function' && h.getSetCookie().length === 2);
}
check('host header is allowlisted before Request construction',
  serverSrc.includes('ALLOWED_HOSTS.get(String(host).toLowerCase())') &&
  serverSrc.includes('new URL(rawUrl, `${protocol}://${safeHost}`)'));
check('mirrors come only from env', serverSrc.includes('METING_MIRRORS: splitList(process.env.METING_MIRRORS)'));

// ── Tracked-file sweep: dead sources, tracking, hardcoded mirrors ──────────
function trackedFiles(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    // .env is deployment config (gitignored): mirrors legitimately live
    // there, so the tracked-file sweep must not read it.
    if (['node_modules', 'dist', '.git', 'db', 'data', '.env'].includes(name)) continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) trackedFiles(full, out);
    else if (!full.endsWith('src/assets.ts') && !full.endsWith('package-lock.json') && !full.endsWith('scripts/test_security.js')) out.push(full);
  }
  return out;
}
const files = trackedFiles(ROOT);
const deadPattern = /telegram|fuckingfast|joox|instant\.page/i;
const deadHits = files.filter(f => deadPattern.test(fs.readFileSync(f, 'utf8')))
  .map(f => path.relative(ROOT, f));
check('no dead source references in tracked files', deadHits.length === 0, deadHits.join(', '));

// Mirror-shaped URLs: a meting endpoint baked into source. The variable
// name is fine; a URL with a meting path is not. Values are never printed.
const mirrorPattern = /https?:\/\/[^\s"'`]+meting/i;
const mirrorHits = files.filter(f => mirrorPattern.test(fs.readFileSync(f, 'utf8')))
  .map(f => path.relative(ROOT, f));
check('no hardcoded mirror URLs in tracked files', mirrorHits.length === 0, mirrorHits.join(', '));

// ── Manifest / index contract ───────────────────────────────────────────────
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'index.json'), 'utf8'));
check('manifest id/version/resources contract',
  manifest.id === 'bitchord-gateway' && manifest.version === index.version &&
  JSON.stringify(manifest.resources) === JSON.stringify(['search', 'stream', 'isrc']));
check('manifest has no dead-source fields', !('telegram' in manifest) && !('ffast' in manifest) && !('contributors' in manifest));
const modules = index['category:music'] || [];
check('index lists the restored modules',
  modules.length === 18 && modules.some(m => m.id === 'classical') &&
  modules.every(m => m.download === 'modules/' + m.id + '.js' &&
    fs.existsSync(path.join(ROOT, m.download))),
  modules.map(m => m.id).join(','));
check('index has no showcase fields',
  !('tags' in index) && !('trusted' in index) && !('featured' in index) && !('lastUpdated' in index));


// ── Confirm script simulation: one confirmation, cancel never submits ──────
{
  const m = src.match(/document\.addEventListener\('click',function\(e\)\{[\s\S]*?\},true\);/);
  check('confirm handler found in source', !!m);
  if (m) {
    const runScenario = (confirmAnswer) => {
      const calls = { confirm: 0, submit: 0, preventDefault: 0, stopImmediate: 0 };
      const anchor = {
        href: 'https://addon.palv.org/admin?action=ban&id=1',
        getAttribute: () => "return confirm('Ban this user?')"
      };
      const event = {
        target: { closest: () => anchor },
        preventDefault() { calls.preventDefault++; },
        stopPropagation() {},
        stopImmediatePropagation() { calls.stopImmediate++; }
      };
      const documentStub = {
        addEventListener(type, handler) { this.handler = handler; },
        createElement() { return { style: {}, appendChild() {}, submit() { calls.submit++; } }; },
        body: { appendChild() {} },
        querySelectorAll() { return []; }
      };
      const context = vm.createContext({
        document: documentStub,
        location: { origin: 'https://addon.palv.org' },
        confirm: () => { calls.confirm++; return confirmAnswer; },
        addCsrf: () => {},
        t: 'csrf',
        URL
      }, { codeGeneration: { strings: false, wasm: false } });
      // Sonar S1523 reviewed: m[0] is this repo's own admin confirm handler
      // extracted from src/index.ts above, executed only against the stubbed
      // globals in this sandbox. No user input reaches it, and code
      // generation inside the context is disabled so the snippet cannot
      // eval further code.
      vm.runInContext(m[0], context); // NOSONAR
      const handler = documentStub.handler;
      handler(event);
      return calls;
    };
    const cancelled = runScenario(false);
    check('cancel: one confirmation, no submit, propagation stopped',
      cancelled.confirm === 1 && cancelled.submit === 0 &&
      cancelled.preventDefault === 1 && cancelled.stopImmediate === 1,
      JSON.stringify(cancelled));
    const accepted = runScenario(true);
    check('accept: one confirmation, exactly one submit',
      accepted.confirm === 1 && accepted.submit === 1, JSON.stringify(accepted));
  }
}

// ── Behavioral tests against the built bundle ───────────────────────────────
async function behavioral() {
  const bundlePath = path.join(ROOT, 'dist/worker_bundle.js');
  if (!fs.existsSync(bundlePath)) {
    check('bundle exists for behavioral tests', false, 'run npm run build first');
    return;
  }
  const worker = require(bundlePath).default;

  const mutations = [];
  const settings = new Map();
  const fakeDb = {
    prepare(sql) {
      const stmt = {
        bind() { return stmt; },
        async first() {
          if (sql.includes('FROM system_settings')) {
            const m = sql.match(/key = '([^']+)'/);
            const key = m && m[1];
            return key && settings.has(key) ? { value: settings.get(key) } : null;
          }
          return null;
        },
        async all() { return { results: [] }; },
        async run() {
          if (/INSERT|UPDATE|DELETE/i.test(sql)) mutations.push(sql.slice(0, 60));
          return { success: true };
        }
      };
      return stmt;
    }
  };
  const kvStore = new Map();
  const fakeKv = {
    async get(k) { return kvStore.has(k) ? kvStore.get(k) : null; },
    async put(k, v) { kvStore.set(k, String(v)); },
    async delete(k) { kvStore.delete(k); },
    async list() { return { keys: [] }; }
  };
  const env = {
    DB: fakeDb,
    BITCHORD_KV: fakeKv,
    TOKEN_SECRET: crypto.randomBytes(32).toString('hex'),
    ADMIN_PASSWORD: crypto.randomBytes(18).toString('hex'),
    DISCORD_CLIENT_ID: '123456789012345678',
    DISCORD_CLIENT_SECRET: crypto.randomBytes(24).toString('hex'),
    METING_MIRRORS: [],
    DMCA_BLOCKLIST: new Set()
  };
  const base = 'https://addon.palv.org';
  const call = (url, init = {}) => worker.fetch(new Request(base + url, {
    ...init,
    headers: { 'cf-connecting-ip': '203.0.113.10', 'user-agent': 'Mozilla/5.0', ...(init.headers || {}) }
  }), env);

  // Public pages and stats smoke
  for (const p of ['/', '/docs', '/help', '/about', '/status', '/privacy', '/terms', '/contact', '/dmca', '/safelink']) {
    const r = await call(p);
    check('GET ' + p + ' is 200', r.status === 200, 'got ' + r.status);
  }
  const stats = await (await call('/api/stats')).json();
  check('stats shape has 3-engine distribution, no avgLatency',
    stats.distribution && Object.keys(stats.distribution).length === 3 && !('avgLatency' in stats));
  const man = await (await call('/manifest.json')).json();
  check('manifest route serves contract', man.id === 'bitchord-gateway' && Array.isArray(man.resources));
  const idx = await (await call('/index.json')).json();
  check('index route serves restored modules', (idx['category:music'] || []).length === 18);
  const mod = await call('/modules/classical.js');
  check('classical module route is 200', mod.status === 200);
  const mod2 = await call('/modules/georgeblood.js');
  check('restored module route is 200', mod2.status === 200);
  const dead = await call('/modules/joox.js');
  check('dead module route is 404', dead.status === 404);
  for (const p of ['/api/trending', '/api/changelog', '/api/push/vapid-public-key']) {
    const r = await call(p);
    check('restored route ' + p + ' is 200 JSON', r.status === 200 && (await r.clone().text()).includes('"success"'));
  }
  const ads = await call('/ads.txt');
  check('ads.txt route is 200 text', ads.status === 200 && (ads.headers.get('content-type') || '').includes('text/plain'));
  const sw = await call('/sw.js');
  check('service worker route is 200', sw.status === 200 && (await sw.text()).includes('addEventListener'));

  // Admin login, then CSRF behavior
  const login = await call('/admin', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ admin_pass: env.ADMIN_PASSWORD }).toString()
  });
  const cookies = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie() : [];
  check('admin login sets session cookie', login.status === 302 && cookies.some(c => c.startsWith('palv_admin=')));
  const adminCookie = (cookies.find(c => c.startsWith('palv_admin=')) || '').split(';')[0];

  mutations.length = 0;
  const badParse = await call('/admin?action=ban&id=123456789012345678', {
    method: 'POST',
    headers: { cookie: adminCookie, 'content-type': 'multipart/form-data; boundary=----broken' },
    body: 'this is not multipart at all'
  });
  check('unparseable admin POST fails closed', badParse.status === 400, 'got ' + badParse.status);
  check('unparseable admin POST dispatched no mutation', mutations.length === 0, mutations.join(' | '));

  mutations.length = 0;
  const bypass = await call('/admin', {
    method: 'POST',
    headers: { cookie: adminCookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ admin_pass: 'whatever', action: 'ban', id: '123456789012345678' }).toString()
  });
  check('login field + action without CSRF is rejected', bypass.status === 403, 'got ' + bypass.status);
  check('login-field bypass dispatched no mutation', mutations.length === 0, mutations.join(' | '));

  const getAction = await call('/admin?action=ban&id=123456789012345678', { headers: { cookie: adminCookie } });
  check('GET admin mutation is 405', getAction.status === 405, 'got ' + getAction.status);

  // OAuth state mismatch must not clear another attempt's cookie
  const mismatch = await call('/callback?code=fake&state=wrong', {
    headers: { cookie: 'palv_oauth_state=real-state-value' }
  });
  const mismatchCookies = typeof mismatch.headers.getSetCookie === 'function' ? mismatch.headers.getSetCookie() : [];
  check('oauth mismatch is 400', mismatch.status === 400, 'got ' + mismatch.status);
  check('oauth mismatch does not clear state cookie',
    !mismatchCookies.some(c => c.startsWith('palv_oauth_state=')));

  // SSRF: stream resolution must refuse private targets. A classical ID
  // pointing at a private host never yields a stream URL. (No network:
  // resolution is rejected before fetch, or fetch fails fast.)
  const ssrfIds = [
    'classical:[::ffff:127.0.0.1]|x.flac',
    'classical:127.0.0.1|x.flac'
  ];
  for (const id of ssrfIds) {
    const r = await call('/stream/' + encodeURIComponent(id), {
      headers: { 'x-bitchord-token': env.TOKEN_SECRET }
    });
    const body = await r.text();
    check('ssrf target refused: ' + id, r.status >= 400 && !body.includes('"url"'), 'got ' + r.status);
  }
}

behavioral()
  .catch(err => { console.error('behavioral tests crashed:', err); failures++; })
  .finally(() => {
    if (failures) { console.error(failures + ' check(s) failed'); process.exit(1); }
    console.log('all checks passed');
  });
