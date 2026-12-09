'use strict';

// Sends addon access events to Plausible CE (stats.palv.org).
// Never includes user tokens in the page path.
const ENDPOINT = 'https://stats.palv.org/api/event';
const DOMAIN = 'addon.palv.org';
const MAX_IN_FLIGHT = 20;
let inFlight = 0;

function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    || req.headers['x-real-ip']
    || (req.socket && req.socket.remoteAddress)
    || '127.0.0.1';
}

// BitChord URLs look like /<token>/search. Replace that segment with :token
// so no user's private token is ever stored or shown in public stats.
function safePageUrl(req) {
  const path = (req.url || '/').split('?')[0];
  const segs = path.split('/');
  if (segs.length > 2 && /^[0-9a-f]{32,}$/i.test(segs[1])) {
    segs[1] = ':token';
  }
  return 'https://' + DOMAIN + segs.join('/');
}

function trackResponse(req, res) {
  const path = (req.url || '/').split('?')[0].toLowerCase();
  if (path === '/health' || path === '/favicon.ico') return;

  res.once('finish', () => {
    if (inFlight >= MAX_IN_FLIGHT) return;
    inFlight += 1;

    const payload = {
      domain: DOMAIN,
      name: 'pageview',
      url: safePageUrl(req),
      referrer: ''
    };

    fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': req.headers['user-agent'] || 'BitChord-Addon/2.5',
        'X-Forwarded-For': clientIp(req)
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000)
    }).catch(() => {}).finally(() => { inFlight -= 1; });
  });
}

module.exports = { trackResponse };
