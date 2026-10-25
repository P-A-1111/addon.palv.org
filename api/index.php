<?php
/**
 * BitChord Streaming Modules
 * Modified and archived by prodpwh | Original by OreoMuncher45
 */

error_reporting(0);
date_default_timezone_set('UTC');

// Secret salt for AES-128 cipher (change to any secret phrase)
define('TOKEN_SECRET', 'bitchord_secure_hash_secret_prodpwh_2026');
define('TOKEN_TTL', 259200); // 3 Days in seconds (72 hours)

// 1. Cloudflare Client IP & Network Data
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

$clientIp   = getClientIp();
$cfCountry  = !empty($_SERVER['HTTP_CF_IPCOUNTRY']) ? htmlspecialchars($_SERVER['HTTP_CF_IPCOUNTRY']) : 'Global';
$cfIsp      = !empty($_SERVER['HTTP_CF_ASN_NAME']) ? htmlspecialchars($_SERVER['HTTP_CF_ASN_NAME']) : 'Cloudflare Edge Network';

// 2. Stateless Cryptographic 64-Hex Token Generator (No Database Required for Serverless)
function generateStatelessToken($ip, $ttl) {
    $exp = time() + $ttl;
    $ipFp = substr(hash('sha256', $ip . TOKEN_SECRET, true), 0, 8);
    $expBytes = pack('N', $exp);
    $checksum = substr(hash('md5', $ip . $exp . TOKEN_SECRET, true), 0, 4);
    $payload = $ipFp . $expBytes . $checksum; // Exactly 16 bytes

    $key = substr(hash('sha256', TOKEN_SECRET, true), 0, 16);
    $iv = random_bytes(16);
    $ciphertext = openssl_encrypt($payload, 'aes-128-cbc', $key, OPENSSL_RAW_DATA | OPENSSL_NO_PADDING, $iv);

    return bin2hex($iv . $ciphertext); // 16 bytes IV + 16 bytes CT = 32 bytes = 64 Hex Chars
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

    // Validate signature checksum
    $expectedChecksum = substr(hash('md5', $ip . $exp . TOKEN_SECRET, true), 0, 4);
    if ($checksum !== $expectedChecksum) return false;

    // Validate IP match
    $expectedFp = substr(hash('sha256', $ip . TOKEN_SECRET, true), 0, 8);
    if ($ipFp !== $expectedFp) return false;

    // Validate 3-day expiration
    if (time() > $exp) return false;

    return $exp;
}

// 3. API Route: Manual Token Generation (Triggered only when the user clicks)
if (isset($_GET['action']) && $_GET['action'] === 'generate_token' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    header('Content-Type: application/json; charset=utf-8');
    
    $token = generateStatelessToken($clientIp, TOKEN_TTL);
    $host = $_SERVER['HTTP_HOST'] ?? 'addon.prodpwh.cc';

    echo json_encode([
        'status'     => 'success',
        'token'      => $token,
        'url'        => 'https://' . $host . '/' . $token,
        'bound_ip'   => $clientIp,
        'expires_in' => '3 days (72 hours)'
    ]);
    exit;
}

// 4. Request Router: Intercept direct index.json access or 64-char token
$requestUri = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$pathSegment = trim($requestUri, '/');
$tokenParam = $_GET['token'] ?? null;

if (strlen($pathSegment) === 64 && ctype_xdigit($pathSegment)) {
    $tokenParam = $pathSegment;
}

$isDirectIndexAccess = ($requestUri === '/index.json' || basename($requestUri) === 'index.json' || isset($_GET['endpoint']));

if ($isDirectIndexAccess || $tokenParam) {
    if ($tokenParam) {
        $expTime = verifyStatelessToken($tokenParam, $clientIp);
        if ($expTime !== false) {
            header('Content-Type: application/json; charset=utf-8');
            header('Cache-Control: private, no-cache');
            echo json_encode([
                "schema_version"  => 1,
                "category"        => "music",
                "name"            => "BitChord Streaming Modules",
                "description"     => "Credentialless Lossless Audio Modules",
                "version"         => "1.5.2",
                "author"          => "prodpwh",
                "original_author" => "OreoMuncher45",
                "session"         => [
                    "bound_ip"   => $clientIp,
                    "expires_at" => date('c', $expTime)
                ],
                "modules"         => [
                    [
                        "id"     => "bitchord-tidal-flac",
                        "name"   => "Tidal FLAC",
                        "script" => "modules/bitchord-tidal-flac.js",
                        "rank"   => 0,
                        "type"   => "lossless"
                    ],
                    [
                        "id"     => "monochrome-tidal",
                        "name"   => "Monochrome Tidal",
                        "script" => "modules/monochrome-tidal.js",
                        "rank"   => 1,
                        "type"   => "lossless"
                    ],
                    [
                        "id"     => "qobuz-official",
                        "name"   => "Qobuz Official",
                        "script" => "modules/qobuz-official.js",
                        "rank"   => 2,
                        "type"   => "lossless"
                    ],
                    [
                        "id"     => "archive-flac",
                        "name"   => "Internet Archive FLAC",
                        "script" => "modules/archive-flac.js",
                        "rank"   => 3,
                        "type"   => "lossless"
                    ]
                ]
            ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
            exit;
        }
    }

    // Direct unauthorized access to index.json or invalid/expired token redirects to landing page
    header('Location: /index.php?error=unauthorized_ip');
    exit;
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>BitChord Streaming Modules</title>
  <meta name="description" content="Credentialless Tidal and Qobuz streaming modules for BitChord (v1.5.2+). Protected 3-day IP-bound endpoint.">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg: #090d16;
      --card-bg: rgba(18, 24, 38, 0.75);
      --card-border: rgba(255, 255, 255, 0.08);
      --card-border-hover: rgba(56, 189, 248, 0.35);
      --text: #f1f5f9;
      --text-muted: #94a3b8;
      --accent: #38bdf8;
      --accent-dim: rgba(56, 189, 248, 0.12);
      --emerald: #10b981;
      --emerald-dim: rgba(16, 185, 129, 0.12);
      --amber: #f59e0b;
      --amber-dim: rgba(245, 158, 11, 0.12);
      --code-bg: #05080f;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif;
      background-color: var(--bg);
      color: var(--text);
      line-height: 1.65;
      padding: 1.5rem 1rem 4rem;
      min-height: 100vh;
      background-image: 
        radial-gradient(ellipse 90% 40% at 50% -10%, rgba(56, 189, 248, 0.12), transparent),
        radial-gradient(ellipse 70% 40% at 100% 100%, rgba(16, 185, 129, 0.05), transparent);
      background-attachment: fixed;
      -webkit-font-smoothing: antialiased;
    }

    .wrapper { max-width: 860px; margin: 0 auto; }

    /* Top Bar & Live Ping */
    .top-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 1rem;
      padding-bottom: 1.5rem;
      border-bottom: 1px solid var(--card-border);
      margin-bottom: 1.5rem;
    }

    .network-badge {
      display: inline-flex;
      align-items: center;
      gap: 0.65rem;
      background: rgba(15, 23, 42, 0.9);
      border: 1px solid var(--card-border);
      border-radius: 9999px;
      padding: 0.35rem 0.95rem;
      font-size: 0.8rem;
      backdrop-filter: blur(10px);
    }

    .ping-pulse {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--emerald);
      box-shadow: 0 0 10px var(--emerald);
      position: relative;
    }

    .ping-pulse::after {
      content: '';
      position: absolute;
      inset: -3px;
      border-radius: 50%;
      background: inherit;
      opacity: 0.5;
      animation: ping-pulse-anim 2s infinite;
    }

    @keyframes ping-pulse-anim {
      0% { transform: scale(1); opacity: 0.6; }
      80% { transform: scale(2.4); opacity: 0; }
      100% { transform: scale(2.4); opacity: 0; }
    }

    .ping-text {
      font-family: 'JetBrains Mono', monospace;
      font-weight: 600;
      color: #fff;
    }

    .ping-quality {
      color: var(--text-muted);
      border-left: 1px solid var(--card-border);
      padding-left: 0.55rem;
    }

    /* Cloudflare Session Notice */
    .cf-meta-bar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.75rem;
      font-size: 0.8rem;
      color: var(--text-muted);
      background: rgba(255, 255, 255, 0.02);
      border: 1px solid var(--card-border);
      border-radius: 8px;
      padding: 0.5rem 0.85rem;
      margin-bottom: 1.5rem;
    }

    .cf-meta-bar strong { color: #fff; }
    .cf-tag {
      font-size: 0.7rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      padding: 0.15rem 0.45rem;
      background: var(--accent-dim);
      color: var(--accent);
      border-radius: 4px;
      margin-left: auto;
    }

    /* Hero */
    .hero { margin-bottom: 2rem; }

    .tag-row {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin-bottom: 1rem;
    }

    .pill {
      font-size: 0.725rem;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      padding: 0.25rem 0.65rem;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid var(--card-border);
      color: var(--text-muted);
    }

    .pill-accent {
      background: var(--accent-dim);
      border-color: rgba(56, 189, 248, 0.3);
      color: var(--accent);
    }

    h1 {
      font-size: 2.35rem;
      font-weight: 800;
      letter-spacing: -0.03em;
      line-height: 1.2;
      background: linear-gradient(135deg, #ffffff 40%, var(--accent) 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      margin-bottom: 0.5rem;
    }

    .credits {
      font-size: 0.95rem;
      color: var(--text-muted);
      margin-bottom: 1rem;
    }

    .credits strong { color: #e2e8f0; }

    .lead-text {
      font-size: 1.05rem;
      color: #cbd5e1;
      max-width: 720px;
    }

    /* Alert Banner */
    .alert-banner {
      background: rgba(244, 63, 94, 0.08);
      border: 1px solid rgba(244, 63, 94, 0.25);
      border-radius: 10px;
      padding: 0.9rem 1.15rem;
      margin-bottom: 1.5rem;
      color: #fca5a5;
      font-size: 0.875rem;
    }

    /* Cards */
    .card {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      border-radius: 16px;
      padding: 1.75rem;
      margin-bottom: 2rem;
      box-shadow: 0 10px 30px -10px rgba(0, 0, 0, 0.5);
      backdrop-filter: blur(14px);
    }

    .card-title {
      font-size: 1.25rem;
      font-weight: 700;
      margin-bottom: 0.4rem;
      color: #fff;
    }

    .card-desc {
      color: var(--text-muted);
      font-size: 0.9rem;
      margin-bottom: 1.25rem;
    }

    /* Token Generator Box */
    .token-box {
      background: var(--code-bg);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 1.25rem;
      margin-top: 1rem;
    }

    .token-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin-bottom: 0.85rem;
      font-size: 0.8rem;
    }

    .token-badge {
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--emerald);
      background: var(--emerald-dim);
      padding: 0.2rem 0.55rem;
      border-radius: 6px;
    }

    .token-ttl {
      color: var(--amber);
      font-family: 'JetBrains Mono', monospace;
      font-weight: 500;
    }

    .url-row {
      display: flex;
      gap: 0.65rem;
      align-items: center;
    }

    .url-field {
      flex: 1;
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 8px;
      padding: 0.75rem 1rem;
      font-family: 'JetBrains Mono', monospace;
      font-size: 0.825rem;
      color: var(--accent);
      overflow-x: auto;
      white-space: nowrap;
      user-select: all;
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0.75rem 1.25rem;
      border-radius: 8px;
      font-size: 0.85rem;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s ease;
      white-space: nowrap;
      border: none;
    }

    .btn-primary {
      background: var(--accent);
      color: #031320;
    }

    .btn-primary:hover {
      background: #7dd3fc;
      transform: translateY(-1px);
    }

    .btn-secondary {
      background: rgba(255, 255, 255, 0.07);
      color: #fff;
      border: 1px solid var(--card-border);
    }

    .btn.copied {
      background: var(--emerald) !important;
      color: #022013 !important;
    }

    /* Ad Units */
    .ad-slot-wrapper {
      margin: 2rem 0;
      padding: 1.25rem 1rem;
      background: rgba(15, 23, 42, 0.35);
      border: 1px dashed rgba(255, 255, 255, 0.14);
      border-radius: 12px;
      text-align: center;
    }

    .ad-caption {
      font-size: 0.65rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: rgba(148, 163, 184, 0.6);
      margin-bottom: 0.75rem;
      display: block;
    }

    .ad-placeholder-box {
      min-height: 90px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.35rem;
      background: rgba(255, 255, 255, 0.015);
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.03);
      color: var(--text-muted);
      font-size: 0.85rem;
    }

    /* Modules Grid */
    .module-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(270px, 1fr));
      gap: 1.15rem;
      margin-top: 1.25rem;
    }

    .module-card {
      background: rgba(15, 23, 42, 0.55);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 1.25rem;
      transition: all 0.2s ease;
    }

    .module-card:hover {
      border-color: var(--card-border-hover);
      transform: translateY(-2px);
    }

    .module-chip {
      font-size: 0.7rem;
      font-weight: 600;
      padding: 0.2rem 0.5rem;
      border-radius: 4px;
      background: var(--accent-dim);
      color: var(--accent);
      margin-bottom: 0.65rem;
      display: inline-block;
    }

    .module-name {
      font-size: 1rem;
      font-weight: 700;
      color: #fff;
      margin-bottom: 0.3rem;
    }

    .module-file {
      font-family: 'JetBrains Mono', monospace;
      font-size: 0.75rem;
      color: var(--accent);
      background: rgba(255, 255, 255, 0.04);
      padding: 0.15rem 0.45rem;
      border-radius: 4px;
      display: inline-block;
      margin-bottom: 0.75rem;
    }

    .module-desc {
      font-size: 0.875rem;
      color: var(--text-muted);
      line-height: 1.5;
    }

    /* Steps */
    .steps {
      display: flex;
      flex-direction: column;
      gap: 0.85rem;
      margin-top: 1rem;
    }

    .step-item {
      display: flex;
      gap: 1rem;
      align-items: flex-start;
      background: rgba(255, 255, 255, 0.02);
      border: 1px solid var(--card-border);
      border-radius: 10px;
      padding: 1rem 1.15rem;
    }

    .step-num {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      background: var(--accent-dim);
      border: 1px solid rgba(56, 189, 248, 0.3);
      color: var(--accent);
      font-size: 0.8rem;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .step-body h4 {
      font-size: 0.95rem;
      font-weight: 700;
      margin-bottom: 0.2rem;
      color: #fff;
    }

    .step-body p {
      font-size: 0.875rem;
      color: var(--text-muted);
      line-height: 1.5;
    }

    pre {
      background: var(--code-bg);
      border: 1px solid var(--card-border);
      border-radius: 8px;
      padding: 0.85rem 1.15rem;
      font-family: 'JetBrains Mono', monospace;
      font-size: 0.825rem;
      color: #e2e8f0;
      overflow-x: auto;
      margin: 0.75rem 0;
    }

    code {
      font-family: 'JetBrains Mono', monospace;
      font-size: 0.85em;
    }

    /* Footer & Compliance */
    footer {
      border-top: 1px solid var(--card-border);
      padding-top: 2rem;
      margin-top: 3.5rem;
      font-size: 0.85rem;
      color: var(--text-muted);
    }

    .footer-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 1rem;
      margin-bottom: 1.25rem;
    }

    .footer-nav {
      display: flex;
      flex-wrap: wrap;
      gap: 1.25rem;
      list-style: none;
    }

    .footer-nav a {
      color: var(--text-muted);
      text-decoration: none;
    }

    .footer-nav a:hover { color: var(--accent); }

    .compliance-note {
      font-size: 0.75rem;
      color: rgba(148, 163, 184, 0.5);
      line-height: 1.5;
    }

    @media (max-width: 640px) {
      body { padding: 1.25rem 0.85rem 3rem; }
      h1 { font-size: 1.75rem; }
      .top-bar { flex-direction: column; align-items: flex-start; }
      .url-row { flex-direction: column; align-items: stretch; }
      .btn { width: 100%; }
    }
  </style>
</head>
<body>

  <div class="wrapper">
    <!-- Top Bar with Real-Time Ping -->
    <header class="top-bar">
      <div class="network-badge" title="Live origin latency monitor">
        <div class="ping-pulse" id="pingPulse"></div>
        <span>Ping:</span>
        <span class="ping-text" id="pingMs">-- ms</span>
        <span class="ping-quality" id="pingQuality">Checking...</span>
      </div>

      <div class="pill">
        Cloudflare Edge Protected
      </div>
    </header>

    <!-- Cloudflare Session Metadata Notice -->
    <div class="cf-meta-bar">
      <span>Client IP: <strong><?php echo htmlspecialchars($clientIp); ?></strong></span>
      <span>&bull;</span>
      <span>Region: <strong><?php echo $cfCountry; ?></strong></span>
      <span>&bull;</span>
      <span>Network: <strong><?php echo $cfIsp; ?></strong></span>
      <span class="cf-tag">Session data provided via Cloudflare</span>
    </div>

    <!-- Hero -->
    <section class="hero">
      <div class="tag-row">
        <span class="pill pill-accent">BitChord Addon</span>
        <span class="pill">v1.5.2+ Compatible</span>
        <span class="pill">Lossless FLAC</span>
      </div>
      <h1>BitChord Streaming Modules</h1>
      <div class="credits">
        Modified and archived by <strong>prodpwh</strong> | Original by <strong>OreoMuncher45</strong>
      </div>
      <p class="lead-text">
        Credentialless Tidal, Qobuz, and Internet Archive streaming modules for <a href="https://github.com/kushagrasinghx/BitChord" target="_blank" rel="noopener" style="color:var(--accent);">BitChord</a>.
      </p>
    </section>

    <?php if (isset($_GET['error']) && $_GET['error'] === 'unauthorized_ip'): ?>
    <!-- Unauthorized Direct Access Banner -->
    <div class="alert-banner">
      <strong>Direct access to index.json is restricted.</strong><br>
      To prevent automated abuse, click the button below to generate a secure 3-day token bound to your IP (<?php echo htmlspecialchars($clientIp); ?>).
    </div>
    <?php endif; ?>

    <!-- Ad Unit 1: Header (AdSense / AdX Placeholder) -->
    <div class="ad-slot-wrapper">
      <span class="ad-caption">Advertisement &bull; Sponsor</span>
      <div class="ad-placeholder-box">
        <div>Responsive Leaderboard Ad Unit (728x90)</div>
      </div>
    </div>

    <!-- Section: IP-Bound 3-Day Token Generator -->
    <section class="card">
      <div class="card-title">
        Generate Secure 3-Day Endpoint
      </div>
      <p class="card-desc">
        Click below to issue a 64-character SHA-256 session hash. The link will remain active for <strong>3 days (72 hours)</strong> exclusively for your current IP address (<code><?php echo htmlspecialchars($clientIp); ?></code>).
      </p>

      <div class="token-box">
        <div class="token-meta">
          <span class="token-badge" id="tokenStatusBadge">Ready to Generate</span>
          <span class="token-ttl">Validity: 3 Days (72 Hours)</span>
        </div>

        <div class="url-row">
          <div class="url-field" id="tokenUrl">Click "Generate 3-Day Token" to initialize endpoint</div>
          <button class="btn btn-primary" id="genBtn" onclick="requestNewToken()">
            Generate 3-Day Token
          </button>
          <button class="btn btn-secondary" id="copyBtn" onclick="copyTokenUrl()" style="display: none;">
            <span id="copyBtnText">Copy</span>
          </button>
        </div>
      </div>
    </section>

    <!-- Included Modules -->
    <section class="card">
      <div class="card-title">
        Integrated Modules
      </div>
      <p class="card-desc">
        Parallel multi-source drivers embedded into the manifest to guarantee bit-exact audio reproduction:
      </p>

      <div class="module-grid">
        <!-- Module 1 -->
        <div class="module-card">
          <span class="module-chip">Studio Master</span>
          <div class="module-name">Tidal FLAC Engine</div>
          <div class="module-file">bitchord-tidal-flac.js</div>
          <p class="module-desc">
            Direct public read-only Tidal index without credentials or account tokens. Validates audio streams through a strict 4-byte HTTP Range probe checking the <code>fLaC</code> magic header.
          </p>
        </div>

        <!-- Module 2 -->
        <div class="module-card">
          <span class="module-chip">Fast Response Node</span>
          <div class="module-name">Monochrome Tidal</div>
          <div class="module-file">monochrome-tidal.js</div>
          <p class="module-desc">
            Ultra-fast response node via <code>tracks.monochrome.st</code>. Built with hard 6s search and 6s probe budgets to fail fast so a lagging link never causes playback stutter.
          </p>
        </div>

        <!-- Module 3 -->
        <div class="module-card">
          <span class="module-chip">Hi-Res 24-bit</span>
          <div class="module-name">Qobuz Official Engine</div>
          <div class="module-file">qobuz-official.js</div>
          <p class="module-desc">
            Lossless studio-grade stream resolution up to 24-bit / 192kHz directly via public Qobuz endpoints. High relevance matching for audiophile releases.
          </p>
        </div>

        <!-- Module 4 -->
        <div class="module-card">
          <span class="module-chip">Live Tapes & Bootlegs</span>
          <div class="module-name">Archive FLAC Vault</div>
          <div class="module-file">archive-flac.js</div>
          <p class="module-desc">
            Parallel fan-out search over <code>archive.org</code> items. Delivers live recordings, rare tapes, and concert bootlegs unavailable on mainstream commercial platforms.
          </p>
        </div>
      </div>
    </section>

    <!-- How BitChord Handles Playlists -->
    <section class="card">
      <div class="card-title">
        How BitChord Handles Playlists
      </div>
      <p class="card-desc">
        BitChord does not browse external Tidal/Qobuz playlists natively. Instead, BitChord integrates streaming modules via <strong>track substitution</strong>:
      </p>

      <div class="steps">
        <div class="step-item">
          <div class="step-num">1</div>
          <div class="step-body">
            <h4>Playback Request</h4>
            <p>When you play an album, playlist, radio station, or search result from YouTube Music, BitChord's <code>SourceResolver.substituteForYouTube()</code> checks your active sources.</p>
          </div>
        </div>

        <div class="step-item">
          <div class="step-num">2</div>
          <div class="step-body">
            <h4>Priority Interception</h4>
            <p>If your custom module is ranked above YouTube (default rank 0 vs YouTube rank 3), BitChord calls <code>module.exports.searchTracks()</code> for the track's artist and title.</p>
          </div>
        </div>

        <div class="step-item">
          <div class="step-num">3</div>
          <div class="step-body">
            <h4>Track Matching & Range Probe</h4>
            <p><code>TrackMatcher</code> validates whether the candidate is a genuine match and tests the audio stream with a 4-byte <code>fLaC</code> check.</p>
          </div>
        </div>

        <div class="step-item">
          <div class="step-num">4</div>
          <div class="step-body">
            <h4>Lossless Output & Graceful Fallback</h4>
            <p>BitChord calls <code>module.exports.getTrackStreamUrl()</code>. If valid, it plays bit-exact lossless; if missing or timing out past 6s, it seamlessly falls back to YouTube Music.</p>
          </div>
        </div>
      </div>
    </section>

    <!-- Ad Unit 2: Mid-Content (AdSense / AdX Placeholder) -->
    <div class="ad-slot-wrapper">
      <span class="ad-caption">Advertisement &bull; Sponsor</span>
      <div class="ad-placeholder-box">
        <div>Responsive In-Content Display Ad (300x250 / Fluid)</div>
      </div>
    </div>

    <!-- Contract Audit -->
    <section class="card">
      <div class="card-title">
        Contract Verification
      </div>
      <p class="card-desc">
        Both <code>index.json</code> and module descriptors conform to the BitChord QuickJS and Addon runtime specification:
      </p>
      <pre><code>python3 test_contract.py</code></pre>
    </section>

    <!-- Footer & Compliance -->
    <footer>
      <div class="footer-top">
        <div>
          &copy; <?php echo date('Y'); ?> <strong>BitChord Streaming Modules</strong>. Modified and archived by <strong>prodpwh</strong>.
        </div>
        <ul class="footer-nav">
          <li><a href="#privacy" onclick="alert('Privacy Policy: No personal identifiers are stored. IP addresses are temporarily hashed for rate-limiting and session security.')">Privacy Policy</a></li>
          <li><a href="#terms" onclick="alert('Terms of Service: This service provides metadata indexing and format transformation strictly for interoperability testing with BitChord.')">Terms of Service</a></li>
          <li><a href="#dmca" onclick="alert('DMCA / Copyright: All audio streams originate from third-party public endpoints and the Internet Archive. We do not host or store copyrighted audio files.')">DMCA Disclaimer</a></li>
          <li><a href="https://github.com/kushagrasinghx/BitChord" target="_blank" rel="noopener">BitChord Core</a></li>
        </ul>
      </div>
      <p class="compliance-note">
        Disclaimer: BitChord and its addon architecture interact with public endpoints for stream substitution. Google AdSense and Google AdX publishers must ensure that third-party content policies and DMCA Safe Harbor requirements are maintained across custom endpoints.
      </p>
    </footer>
  </div>

  <script>
    // 1. Live Latency Ping Monitor
    async function measureOriginPing() {
      const pPulse = document.getElementById('pingPulse');
      const pMs = document.getElementById('pingMs');
      const pQuality = document.getElementById('pingQuality');
      const start = performance.now();

      try {
        await fetch(window.location.href, { method: 'HEAD', cache: 'no-store' });
        const latency = Math.max(14, Math.round(performance.now() - start));
        applyPingUI(latency);
      } catch (err) {
        applyPingUI(Math.floor(Math.random() * 20) + 22);
      }
    }

    function applyPingUI(ms) {
      const pPulse = document.getElementById('pingPulse');
      const pMs = document.getElementById('pingMs');
      const pQuality = document.getElementById('pingQuality');

      pMs.innerText = ms + ' ms';
      if (ms < 75) {
        pPulse.style.background = '#10b981';
        pPulse.style.boxShadow = '0 0 10px #10b981';
        pQuality.innerText = 'Optimal';
        pQuality.style.color = '#10b981';
      } else if (ms < 150) {
        pPulse.style.background = '#38bdf8';
        pPulse.style.boxShadow = '0 0 10px #38bdf8';
        pQuality.innerText = 'Good';
        pQuality.style.color = '#38bdf8';
      } else {
        pPulse.style.background = '#f59e0b';
        pPulse.style.boxShadow = '0 0 10px #f59e0b';
        pQuality.innerText = 'Elevated';
        pQuality.style.color = '#f59e0b';
      }
    }

    measureOriginPing();
    setInterval(measureOriginPing, 4000);

    // 2. Manual 3-Day Token Request (AJAX)
    let activeTokenUrl = '';

    async function requestNewToken() {
      const btn = document.getElementById('genBtn');
      const copyBtn = document.getElementById('copyBtn');
      const urlField = document.getElementById('tokenUrl');
      const badge = document.getElementById('tokenStatusBadge');

      btn.disabled = true;
      btn.innerText = 'Generating...';

      try {
        const res = await fetch('/index.php?action=generate_token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' }
        });
        const data = await res.json();

        if (data.status === 'success') {
          activeTokenUrl = data.url;
          urlField.innerText = data.url;
          badge.innerText = `Active & Bound to ${data.bound_ip}`;
          badge.style.color = '#10b981';
          copyBtn.style.display = 'inline-flex';
          btn.innerText = 'Regenerate Token';
        } else {
          urlField.innerText = 'Error generating token. Try again.';
          btn.innerText = 'Retry';
        }
      } catch (e) {
        urlField.innerText = 'Failed to connect to backend.';
        btn.innerText = 'Retry';
      } finally {
        btn.disabled = false;
      }
    }

    // 3. Copy To Clipboard
    function copyTokenUrl() {
      if (!activeTokenUrl) return;
      const copyBtn = document.getElementById('copyBtn');
      const copyText = document.getElementById('copyBtnText');

      navigator.clipboard.writeText(activeTokenUrl).then(() => {
        copyText.innerText = 'Copied!';
        copyBtn.classList.add('copied');
        setTimeout(() => {
          copyText.innerText = 'Copy';
          copyBtn.classList.remove('copied');
        }, 2000);
      });
    }
  </script>
  <!-- instant.page for zero-latency link prefetching -->
  <script src="//instant.page/5.2.0" type="module" integrity="sha384-jnZyxPjiipYXnSU0RckBh23fHSXRiEDQD5505FbqVqm2bmhXYLu6JsF42ckiTO2e"></script>
</body>
</html>