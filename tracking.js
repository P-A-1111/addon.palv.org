'use strict';

// Sends addon pageview events to a self-hosted Plausible instance.
// Restored from the pre-cleanup tracking.js, with the endpoint and domain
// as deployment configuration from the environment: with no
// PLAUSIBLE_ENDPOINT set, tracking is disabled. User tokens in the path
// are masked before anything is sent.

const ENDPOINT = process.env.PLAUSIBLE_ENDPOINT || '';
const DOMAIN = process.env.PLAUSIBLE_DOMAIN || '';
const MAX_IN_FLIGHT = 20;
let inFlight = 0;

// BitChord URLs look like /<token>/search. Replace that segment with
// :token so no user's private token is ever stored or shown in stats.
function safePageUrl(req) {
  const path = (req.url || '/').split('?')[0];
  const segs = path.split('/');
  if (segs.length > 2 && /^[0-9a-f]{32,}$/i.test(segs[1])) {
    segs[1] = ':token';
  }
  return 'https://' + DOMAIN + segs.join('/');
}

function trackResponse(req, res) {
  if (!ENDPOINT || !DOMAIN) return;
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
        'User-Agent': req.headers['user-agent'] || 'BitChord-Addon'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000)
    }).catch(() => {}).finally(() => { inFlight -= 1; });
  });
}

module.exports = { trackResponse };
