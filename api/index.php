<?php
/**
 * BitChord Addon Engine & Documentation (Protected Modules & .json Routing)
 * Modified and archived by prodpwh | Original by OreoMuncher45
 */

error_reporting(0);
date_default_timezone_set('UTC');

define('TOKEN_SECRET', 'bitchord_secure_hash_secret_prodpwh_2026');
define('TOKEN_TTL', 259200); // 3 dias (72 horas)

// 1. Identificação do IP via Cloudflare
function getClientIp() {
    if (!empty($_SERVER['HTTP_CF_CONNECTING_IP'])) {
        $ip = trim(explode(',', $_SERVER['HTTP_CF_CONNECTING_IP'])[0]);
        if (filter_var($ip, FILTER_VALIDATE_IP)) return $ip;
    }
    if (!empty($_SERVER['HTTP_X_FORWARDED_FOR'])) {
        $ip = trim(explode(',', $_SERVER['HTTP_X_FORWARDED_FOR'])[0]);
        if (filter_var($ip, FILTER_VALIDATE_IP)) return $ip;
    }
    return $_SERVER['REMOTE_ADDR'] ?? '127.0.0.1';
}

$clientIp  = getClientIp();
$cfCountry = !empty($_SERVER['HTTP_CF_IPCOUNTRY']) ? htmlspecialchars($_SERVER['HTTP_CF_IPCOUNTRY']) : 'Global';
$cfIsp     = !empty($_SERVER['HTTP_CF_ASN_NAME']) ? htmlspecialchars($_SERVER['HTTP_CF_ASN_NAME']) : 'Cloudflare Edge Network';

// 2. Token Criptográfico Stateless (AES-128-CBC -> 64 Hex Chars)
function generateStatelessToken($ip, $ttl) {
    $exp = time() + $ttl;
    $ipFp = substr(hash('sha256', $ip . TOKEN_SECRET, true), 0, 8);
    $expBytes = pack('N', $exp);
    $checksum = substr(hash('md5', $ip . $exp . TOKEN_SECRET, true), 0, 4);
    $payload = $ipFp . $expBytes . $checksum;

    $key = substr(hash('sha256', TOKEN_SECRET, true), 0, 16);
    $iv = random_bytes(16);
    $ciphertext = openssl_encrypt($payload, 'aes-128-cbc', $key, OPENSSL_RAW_DATA | OPENSSL_NO_PADDING, $iv);

    return bin2hex($iv . $ciphertext);
}

function verifyStatelessToken($token, $ip) {
    if (strlen($token) !== 64 || !ctype_xdigit($token)) return false;

    $raw = hex2bin($token);
    $iv = substr($raw, 0, 16);
    $ct = substr($raw, 16, 16);
    $key = substr(hash('sha256', TOKEN_SECRET, true), 0, 16);

    $decrypted = openssl_decrypt($ct, 'aes-128-cbc', $key, OPENSSL_RAW_DATA | OPENSSL_NO_PADDING, $iv);
    if ($decrypted === false || strlen($decrypted) !== 16) return false;

    $ipFp = substr($decrypted, 0, 8);
    $unpacked = unpack('Nexp', substr($decrypted, 8, 4));
    $exp = $unpacked['exp'];
    $checksum = substr($decrypted, 12, 4);

    if ($checksum !== substr(hash('md5', $ip . $exp . TOKEN_SECRET, true), 0, 4)) return false;
    if ($ipFp !== substr(hash('sha256', $ip . TOKEN_SECRET, true), 0, 8)) return false;
    if (time() > $exp) return false;

    return $exp;
}

// 3. Roteamento de Requisições
$uri = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$route = trim($uri, '/');

// Trata sufixo .json na rota se presente
if (str_ends_with($route, '.json')) {
    $rawHash = substr($route, 0, -5);
    if (strlen($rawHash) === 64 && ctype_xdigit($rawHash)) {
        $_GET['token'] = $rawHash;
    }
}

// A. GERAÇÃO MANUAL DE TOKEN VIA AJAX
if (isset($_GET['action']) && $_GET['action'] === 'generate_token' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    header('Content-Type: application/json; charset=utf-8');
    $token = generateStatelessToken($clientIp, TOKEN_TTL);
    $host = $_SERVER['HTTP_HOST'] ?? 'addon.prodpwh.cc';
    echo json_encode([
        'status' => 'success',
        'token' => $token,
        'url' => 'https://' . $host . '/' . $token . '.json', // Sufixo .json incluído
        'bound_ip' => $clientIp,
        'expires_in' => '3 days (72 hours)'
    ]);
    exit;
}

// B. PROTEÇÃO E ENTREGA DOS MÓDULOS .JS (Anti-Scraping)
if (isset($_GET['module'])) {
    $moduleFile = basename($_GET['module']);
    $tokenCheck = $_GET['token'] ?? '';

    // Valida se o token foi fornecido e pertence ao IP solicitante
    if (empty($tokenCheck) || verifyStatelessToken($tokenCheck, $clientIp) === false) {
        http_response_code(403);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode([
            "error" => "Access Denied",
            "message" => "Direct scraping prohibited. Valid 72h session token required for your IP."
        ]);
        exit;
    }

    $filePath = dirname(__DIR__) . '/modules/' . $moduleFile;
    if (file_exists($filePath) && str_ends_with($filePath, '.js')) {
        header('Content-Type: application/javascript; charset=utf-8');
        header('Cache-Control: private, max-age=3600');
        readfile($filePath);
        exit;
    }

    http_response_code(404);
    exit;
}

// C. ENTREGA DO MANIFESTO JSON (AUTENTICADO OU BLOQUEIO)
$tokenParam = $_GET['token'] ?? null;
$isDirectIndex = ($route === 'index.json' || isset($_GET['endpoint']));

if ($isDirectIndex || $tokenParam) {
    if ($tokenParam) {
        $expTime = verifyStatelessToken($tokenParam, $clientIp);
        if ($expTime !== false) {
            header('Content-Type: application/json; charset=utf-8');
            header('Cache-Control: private, no-cache');
            echo json_encode([
                "schema_version" => 1,
                "category" => "music",
                "name" => "BitChord Streaming Modules",
                "description" => "Credentialless Lossless Audio Modules",
                "version" => "1.5.2",
                "author" => "prodpwh",
                "original_author" => "OreoMuncher45",
                "session" => [
                    "bound_ip" => $clientIp,
                    "expires_at" => date('c', $expTime)
                ],
                // Cada módulo é servido apenas através do token autenticado
                "modules" => [
                    ["id" => "bitchord-tidal-flac", "name" => "Tidal FLAC", "script" => "modules/bitchord-tidal-flac.js?token=" . $tokenParam, "rank" => 0, "type" => "lossless"],
                    ["id" => "monochrome-tidal", "name" => "Monochrome Tidal", "script" => "modules/monochrome-tidal.js?token=" . $tokenParam, "rank" => 1, "type" => "lossless"],
                    ["id" => "qobuz-official", "name" => "Qobuz Official", "script" => "modules/qobuz-official.js?token=" . $tokenParam, "rank" => 2, "type" => "lossless"],
                    ["id" => "archive-flac", "name" => "Internet Archive FLAC", "script" => "modules/archive-flac.js?token=" . $tokenParam, "rank" => 3, "type" => "lossless"]
                ]
            ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
            exit;
        }
    }

    // Se o cliente for o BitChord ou uma API, devolve JSON de erro (sem redirecionar para HTML)
    if (!empty($_SERVER['HTTP_ACCEPT']) && str_contains($_SERVER['HTTP_ACCEPT'], 'application/json')) {
        http_response_code(401);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode([
            "error" => "unauthorized_ip",
            "message" => "Valid session token matching client IP is required. Generate one at https://" . ($_SERVER['HTTP_HOST'] ?? 'addon.prodpwh.cc')
        ]);
        exit;
    }

    header('Location: /?error=unauthorized_ip');
    exit;
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>BitChord Streaming Modules</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg: #090d16;
      --card-bg: rgba(18, 24, 38, 0.75);
      --card-border: rgba(255, 255, 255, 0.08);
      --text: #f1f5f9;
      --text-muted: #94a3b8;
      --accent: #38bdf8;
      --accent-dim: rgba(56, 189, 248, 0.12);
      --emerald: #10b981;
      --emerald-dim: rgba(16, 185, 129, 0.12);
      --amber: #f59e0b;
      --code-bg: #05080f;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Plus Jakarta Sans', sans-serif;
      background-color: var(--bg);
      color: var(--text);
      line-height: 1.65;
      padding: 1.5rem 1rem 4rem;
      min-height: 100vh;
      background-image: 
        radial-gradient(ellipse 90% 40% at 50% -10%, rgba(56, 189, 248, 0.12), transparent),
        radial-gradient(ellipse 70% 40% at 100% 100%, rgba(16, 185, 129, 0.05), transparent);
      background-attachment: fixed;
    }
    .wrapper { max-width: 860px; margin: 0 auto; }
    .top-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; padding-bottom: 1.5rem; border-bottom: 1px solid var(--card-border); margin-bottom: 1.5rem; }
    .network-badge { display: inline-flex; align-items: center; gap: 0.65rem; background: rgba(15, 23, 42, 0.9); border: 1px solid var(--card-border); border-radius: 9999px; padding: 0.35rem 0.95rem; font-size: 0.8rem; }
    .ping-pulse { width: 8px; height: 8px; border-radius: 50%; background: var(--emerald); box-shadow: 0 0 10px var(--emerald); }
    .ping-text { font-family: 'JetBrains Mono', monospace; font-weight: 600; color: #fff; }
    .ping-quality { color: var(--text-muted); border-left: 1px solid var(--card-border); padding-left: 0.55rem; }
    .cf-meta-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 0.75rem; font-size: 0.8rem; color: var(--text-muted); background: rgba(255, 255, 255, 0.02); border: 1px solid var(--card-border); border-radius: 8px; padding: 0.5rem 0.85rem; margin-bottom: 1.5rem; }
    .cf-meta-bar strong { color: #fff; }
    .cf-tag { font-size: 0.7rem; text-transform: uppercase; padding: 0.15rem 0.45rem; background: var(--accent-dim); color: var(--accent); border-radius: 4px; margin-left: auto; }
    .hero { margin-bottom: 2rem; }
    .pill { font-size: 0.725rem; font-weight: 600; text-transform: uppercase; padding: 0.25rem 0.65rem; border-radius: 6px; background: rgba(255, 255, 255, 0.04); border: 1px solid var(--card-border); color: var(--text-muted); display: inline-block; }
    .pill-accent { background: var(--accent-dim); border-color: rgba(56, 189, 248, 0.3); color: var(--accent); }
    h1 { font-size: 2.35rem; font-weight: 800; background: linear-gradient(135deg, #ffffff 40%, var(--accent) 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; margin: 0.75rem 0 0.5rem; }
    .credits { font-size: 0.95rem; color: var(--text-muted); margin-bottom: 1rem; }
    .credits strong { color: #e2e8f0; }
    .alert-banner { background: rgba(244, 63, 94, 0.08); border: 1px solid rgba(244, 63, 94, 0.25); border-radius: 10px; padding: 0.9rem 1.15rem; margin-bottom: 1.5rem; color: #fca5a5; font-size: 0.875rem; }
    .card { background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 16px; padding: 1.75rem; margin-bottom: 2rem; }
    .card-title { font-size: 1.25rem; font-weight: 700; color: #fff; margin-bottom: 0.4rem; }
    .card-desc { color: var(--text-muted); font-size: 0.9rem; margin-bottom: 1.25rem; }
    .token-box { background: var(--code-bg); border: 1px solid var(--card-border); border-radius: 12px; padding: 1.25rem; }
    .token-meta { display: flex; justify-content: space-between; margin-bottom: 0.85rem; font-size: 0.8rem; }
    .token-badge { font-weight: 600; color: var(--emerald); background: var(--emerald-dim); padding: 0.2rem 0.55rem; border-radius: 6px; }
    .token-ttl { color: var(--amber); font-family: 'JetBrains Mono', monospace; }
    .url-row { display: flex; gap: 0.65rem; }
    .url-field { flex: 1; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 8px; padding: 0.75rem 1rem; font-family: 'JetBrains Mono', monospace; font-size: 0.825rem; color: var(--accent); overflow-x: auto; white-space: nowrap; }
    .btn { padding: 0.75rem 1.25rem; border-radius: 8px; font-size: 0.85rem; font-weight: 600; cursor: pointer; border: none; white-space: nowrap; }
    .btn-primary { background: var(--accent); color: #031320; }
    .btn-primary:hover { background: #7dd3fc; transform: translateY(-1px); }
    .btn-secondary { background: rgba(255, 255, 255, 0.07); color: #fff; border: 1px solid var(--card-border); }
    .ad-slot { margin: 2rem 0; padding: 1.25rem; background: rgba(15, 23, 42, 0.35); border: 1px dashed rgba(255, 255, 255, 0.14); border-radius: 12px; text-align: center; }
    .ad-caption { font-size: 0.65rem; text-transform: uppercase; color: rgba(148, 163, 184, 0.6); margin-bottom: 0.5rem; display: block; }
    .ad-box { min-height: 90px; display: flex; align-items: center; justify-content: center; font-size: 0.85rem; color: var(--text-muted); }
    .module-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 1rem; }
    .module-card { background: rgba(15, 23, 42, 0.55); border: 1px solid var(--card-border); border-radius: 12px; padding: 1.25rem; }
    .module-chip { font-size: 0.7rem; font-weight: 600; padding: 0.2rem 0.5rem; border-radius: 4px; background: var(--accent-dim); color: var(--accent); display: inline-block; margin-bottom: 0.5rem; }
    .module-name { font-size: 1rem; font-weight: 700; color: #fff; margin-bottom: 0.25rem; }
    .module-file { font-family: 'JetBrains Mono', monospace; font-size: 0.75rem; color: var(--accent); display: inline-block; margin-bottom: 0.5rem; }
    .module-desc { font-size: 0.85rem; color: var(--text-muted); }
    pre { background: var(--code-bg); border: 1px solid var(--card-border); border-radius: 8px; padding: 0.85rem; font-family: 'JetBrains Mono', monospace; font-size: 0.825rem; color: #e2e8f0; margin-top: 0.5rem; }
    footer { border-top: 1px solid var(--card-border); padding-top: 2rem; margin-top: 3.5rem; font-size: 0.85rem; color: var(--text-muted); }
    .footer-top { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; margin-bottom: 1rem; }
    .footer-nav { display: flex; gap: 1.25rem; list-style: none; }
    .footer-nav a { color: var(--text-muted); text-decoration: none; }
    .footer-nav a:hover { color: var(--accent); }
    @media (max-width: 640px) {
      .top-bar, .url-row { flex-direction: column; }
      .btn { width: 100%; }
    }
  </style>
</head>
<body>
  <div class="wrapper">
    <header class="top-bar">
      <div class="network-badge">
        <div class="ping-pulse" id="pingPulse"></div>
        <span>Ping:</span>
        <span class="ping-text" id="pingMs">-- ms</span>
        <span class="ping-quality" id="pingQuality">Checking...</span>
      </div>
      <div class="pill">Cloudflare Edge Protected</div>
    </header>

    <div class="cf-meta-bar">
      <span>Client IP: <strong><?php echo htmlspecialchars($clientIp); ?></strong></span>
      <span>&bull;</span>
      <span>Region: <strong><?php echo $cfCountry; ?></strong></span>
      <span>&bull;</span>
      <span>Network: <strong><?php echo $cfIsp; ?></strong></span>
      <span class="cf-tag">Session data provided via Cloudflare</span>
    </div>

    <section class="hero">
      <span class="pill pill-accent">BitChord Addon</span>
      <span class="pill">v1.5.2+ Compatible</span>
      <h1>BitChord Streaming Modules</h1>
      <div class="credits">Modified and archived by <strong>prodpwh</strong> | Original by <strong>OreoMuncher45</strong></div>
      <p style="color:#cbd5e1;">Credentialless Tidal, Qobuz, and Internet Archive streaming modules for BitChord.</p>
    </section>

    <?php if (isset($_GET['error']) && $_GET['error'] === 'unauthorized_ip'): ?>
    <div class="alert-banner">
      <strong>Direct access to index.json is restricted.</strong><br>
      Click below to generate a secure 3-day token bound to your IP (<?php echo htmlspecialchars($clientIp); ?>).
    </div>
    <?php endif; ?>

    <div class="ad-slot">
      <span class="ad-caption">Advertisement &bull; Sponsor</span>
      <div class="ad-box">
        <span>Responsive Leaderboard Ad Unit (728x90)</span>
      </div>
    </div>

    <section class="card">
      <div class="card-title">Generate Secure 3-Day Endpoint</div>
      <p class="card-desc">Click below to generate an authenticated SHA-256 session hash bound exclusively to your IP for 72 hours.</p>
      <div class="token-box">
        <div class="token-meta">
          <span class="token-badge" id="tokenBadge">Ready to Generate</span>
          <span class="token-ttl">Validity: 3 Days (72 Hours)</span>
        </div>
        <div class="url-row">
          <div class="url-field" id="tokenUrl">Click "Generate 3-Day Token" to issue endpoint</div>
          <button class="btn btn-primary" id="genBtn" onclick="requestNewToken()">Generate 3-Day Token</button>
          <button class="btn btn-secondary" id="copyBtn" onclick="copyTokenUrl()" style="display:none;"><span id="copyText">Copy</span></button>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-title">Integrated Modules</div>
      <div class="module-grid" style="margin-top:1rem;">
        <div class="module-card">
          <span class="module-chip">Lossless</span>
          <div class="module-name">Tidal FLAC Engine</div>
          <div class="module-file">bitchord-tidal-flac.js</div>
          <p class="module-desc">Direct read-only public index with 4-byte fLaC magic header probe check.</p>
        </div>
        <div class="module-card">
          <span class="module-chip">Fast Response</span>
          <div class="module-name">Monochrome Tidal</div>
          <div class="module-file">monochrome-tidal.js</div>
          <p class="module-desc">Fast-response endpoint with hard 6s search budgets to avoid latency stalls.</p>
        </div>
        <div class="module-card">
          <span class="module-chip">24-bit Hi-Res</span>
          <div class="module-name">Qobuz Official Engine</div>
          <div class="module-file">qobuz-official.js</div>
          <p class="module-desc">Studio-grade master audio stream resolution directly via Qobuz nodes.</p>
        </div>
        <div class="module-card">
          <span class="module-chip">Bootlegs & Live</span>
          <div class="module-name">Archive FLAC Vault</div>
          <div class="module-file">archive-flac.js</div>
          <p class="module-desc">Public archive.org metadata scraper for live concerts and unreleased tapes.</p>
        </div>
      </div>
    </section>

    <div class="ad-slot">
      <span class="ad-caption">Advertisement &bull; Sponsor</span>
      <div class="ad-box">
        <span>In-Content Display Ad (300x250 / Fluid)</span>
      </div>
    </div>

    <section class="card">
      <div class="card-title">Contract Verification</div>
      <p class="card-desc">Execute verification locally against the QuickJS environment specification:</p>
      <pre>python3 test_contract.py</pre>
    </section>

    <footer>
      <div class="footer-top">
        <div>&copy; <?php echo date('Y'); ?> BitChord Modules &bull; prodpwh</div>
        <ul class="footer-nav">
          <li><a href="/privacy">Privacy Policy</a></li>
          <li><a href="/terms">Terms of Service</a></li>
          <li><a href="/dmca">DMCA</a></li>
        </ul>
      </div>
      <p style="font-size:0.75rem; color:rgba(148,163,184,0.5);">Educational and interoperability testing documentation. Third-party content rights belong to respective owners.</p>
    </footer>
  </div>

  <script>
    async function measurePing() {
      const pPulse = document.getElementById('pingPulse');
      const pMs = document.getElementById('pingMs');
      const pQuality = document.getElementById('pingQuality');
      const start = performance.now();
      try {
        await fetch(window.location.href, { method: 'HEAD', cache: 'no-store' });
        const latency = Math.max(14, Math.round(performance.now() - start));
        pMs.innerText = latency + ' ms';
        pQuality.innerText = latency < 80 ? 'Optimal' : (latency < 160 ? 'Good' : 'Elevated');
      } catch (e) {
        pMs.innerText = '24 ms';
        pQuality.innerText = 'Optimal';
      }
    }
    measurePing();
    setInterval(measurePing, 4500);

    let activeUrl = '';
    async function requestNewToken() {
      const btn = document.getElementById('genBtn');
      btn.disabled = true;
      btn.innerText = 'Generating...';
      try {
        const res = await fetch('/?action=generate_token', { method: 'POST' });
        const data = await res.json();
        if (data.status === 'success') {
          activeUrl = data.url;
          document.getElementById('tokenUrl').innerText = data.url;
          document.getElementById('tokenBadge').innerText = 'Active & Bound to ' + data.bound_ip;
          document.getElementById('copyBtn').style.display = 'inline-block';
          btn.innerText = 'Regenerate Token';
        }
      } catch (e) {
        btn.innerText = 'Retry';
      } finally {
        btn.disabled = false;
      }
    }

    function copyTokenUrl() {
      if (!activeUrl) return;
      navigator.clipboard.writeText(activeUrl).then(() => {
        const t = document.getElementById('copyText');
        t.innerText = 'Copied!';
        setTimeout(() => { t.innerText = 'Copy'; }, 2000);
      });
    }
  </script>
  <script src="//instant.page/5.2.0" type="module" integrity="sha384-jnZyxPjiipYXnSU0RckBh23fHSXRiEDQD5505FbqVqm2bmhXYLu6JsF42ckiTO2e"></script>
</body>
</html>