// Static regression checks for the security fixes (CSRF, signed cookie,
// OAuth state, SSRF, constant-time password, CSP). Run: node scripts/test_security.js
const fs = require('fs');
const src = fs.readFileSync(__dirname + '/../src/index.ts', 'utf8');
let failures = 0;
function check(name, ok) {
  console.log((ok ? 'ok   ' : 'FAIL ') + name);
  if (!ok) failures++;
}
check('admin actions are POST-only', src.includes('Admin actions require POST.') && src.includes('READ_ONLY_ADMIN_ACTIONS'));
check('admin POST requires CSRF token', src.includes("formData.get('csrf_token')") && src.includes('adminCsrfToken'));
check('no GET logout handler', !src.includes("if (url.searchParams.get('action') === 'logout') {\n        return new Response(null, {\n          status: 302,\n          headers: {\n            Location: '/admin',"));
check('discord cookie is signed and verified', src.includes('signDiscordCookie') && src.includes('verifyDiscordCookie(cookies.palv_discord, secret)'));
check('unsigned discord cookie JSON is not parsed', !src.includes('JSON.parse(cookies.palv_discord)'));
check('oauth state issued and verified', src.includes('palv_oauth_state') && src.includes('Invalid OAuth state'));
check('ssrf private host blocking', src.includes('isPrivateOrReservedHost') && src.includes('parsed.username || parsed.password'));
check('admin password constant-time + non-empty', src.includes('passwordMatches') && !src.includes('pass === adminPass'));
check('csp header present', src.includes('Content-Security-Policy') && src.includes("frame-ancestors 'none'"));
check('dashboard username escaped', src.includes('${escHtml(user.username)}'));
if (failures) { console.error(failures + ' security check(s) failed'); process.exit(1); }
console.log('all security checks passed');
