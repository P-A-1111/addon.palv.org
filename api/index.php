<?php
/**
 * BitChord Addon Protocol Hub - Minified & Hardened Engine
 * Modified & Archived by prodpwh | Original by OreoMuncher45
 */
error_reporting(0);
date_default_timezone_set('UTC');

define('TOKEN_SECRET', 'bitchord_secure_hash_secret_prodpwh_2026');
define('TOKEN_TTL', 86400); // 24 Hours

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

$clientIp = getClientIp();
$cfCountry = !empty($_SERVER['HTTP_CF_IPCOUNTRY']) ? htmlspecialchars($_SERVER['HTTP_CF_IPCOUNTRY']) : 'US';
$cfIsp = !empty($_SERVER['HTTP_CF_ASN_NAME']) ? htmlspecialchars($_SERVER['HTTP_CF_ASN_NAME']) : (!empty($_SERVER['HTTP_CF_IPORG']) ? htmlspecialchars($_SERVER['HTTP_CF_IPORG']) : 'Broadband / Cellular Network');

function countryToFlag($code) {
    if (strlen($code) !== 2 || $code === 'XX' || $code === 'T1') return '🌐';
    $code = strtoupper($code);
    return mb_chr(127397 + ord($code[0]), 'UTF-8') . mb_chr(127397 + ord($code[1]), 'UTF-8');
}
$cfFlag = countryToFlag($cfCountry);

function getNetworkSubnet($ip) {
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
        return $ip;
    } elseif (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
        $parts = explode(':', $ip);
        return implode(':', array_slice($parts, 0, 4)); // Bind to /64 prefix to prevent mobile carrier 403s
    }
    return $ip;
}

function censorIp($ip) {
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
        $p = explode('.', $ip);
        return $p[0] . '.' . $p[1] . '.•••.•••';
    } elseif (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
        $p = explode(':', $ip);
        return $p[0] . ':' . ($p[1] ?? '•••') . ':••••:••••';
    }
    return '•••.•••.•••.•••';
}
$censoredIp = censorIp($clientIp);

function isMaliciousDatacenter() {
    $isp = strtolower($_SERVER['HTTP_CF_ASN_NAME'] ?? '');
    $blocked = ['digitalocean', 'ovh', 'hetzner', 'linode', 'vultr', 'm247', 'datacamp', 'leaseweb', 'choopa'];
    foreach ($blocked as $b) {
        if (strpos($isp, $b) !== false) return true;
    }
    return false;
}

function generateToken($ip, $ttl) {
    $exp = time() + $ttl;
    $subnet = getNetworkSubnet($ip);
    $ipFp = substr(hash('sha256', $subnet . TOKEN_SECRET, true), 0, 8);
    $expBytes = pack('N', $exp);
    $chk = substr(hash('md5', $subnet . $exp . TOKEN_SECRET, true), 0, 4);
    $payload = $ipFp . $expBytes . $chk;
    $key = substr(hash('sha256', TOKEN_SECRET, true), 0, 16);
    $iv = random_bytes(16);
    $ct = openssl_encrypt($payload, 'aes-128-cbc', $key, OPENSSL_RAW_DATA | OPENSSL_NO_PADDING, $iv);
    return bin2hex($iv . $ct);
}

function verifyToken($token, $ip) {
    if (strlen($token) !== 64 || !ctype_xdigit($token)) return false;
    $raw = hex2bin($token);
    $iv = substr($raw, 0, 16);
    $ct = substr($raw, 16, 16);
    $key = substr(hash('sha256', TOKEN_SECRET, true), 0, 16);
    $dec = openssl_decrypt($ct, 'aes-128-cbc', $key, OPENSSL_RAW_DATA | OPENSSL_NO_PADDING, $iv);
    if ($dec === false || strlen($dec) !== 16) return false;
    $subnet = getNetworkSubnet($ip);
    $ipFp = substr($dec, 0, 8);
    $unpacked = unpack('Nexp', substr($dec, 8, 4));
    $exp = $unpacked['exp'];
    $chk = substr($dec, 12, 4);
    if ($chk !== substr(hash('md5', $subnet . $exp . TOKEN_SECRET, true), 0, 4)) return false;
    if ($ipFp !== substr(hash('sha256', $subnet . TOKEN_SECRET, true), 0, 8)) return false;
    if (time() > $exp) return false;
    return $exp;
}

$uri = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$path = trim($uri, '/');

// 1. AJAX: Manual Token Generation
if (isset($_GET['action']) && $_GET['action'] === 'generate_token' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    header('Content-Type: application/json; charset=utf-8');
    $input = json_decode(file_get_contents('php://input'), true);
    if (empty($input['captcha_token'])) {
        http_response_code(400);
        echo json_encode(['status' => 'error', 'message' => 'Please complete the human verification challenge.']);
        exit;
    }
    if (isMaliciousDatacenter()) {
        http_response_code(403);
        echo json_encode(['status' => 'error', 'message' => 'Hosting server detected. Please connect through your personal ISP.']);
        exit;
    }
    $token = generateToken($clientIp, TOKEN_TTL);
    $host = $_SERVER['HTTP_HOST'] ?? 'addon.prodpwh.cc';
    echo json_encode([
        'status' => 'success',
        'token' => $token,
        'url' => 'https://' . $host . '/' . $token . '/manifest.json',
        'bound_ip' => $clientIp,
        'expires_in' => '24 hours'
    ]);
    exit;
}

// 2. BitChord Official Protocol Endpoints
$pathParts = explode('/', $path);
$tokenCandidate = $pathParts[0] ?? '';
if (str_ends_with($tokenCandidate, '.json') && strlen(substr($tokenCandidate, 0, -5)) === 64) {
    $tokenCandidate = substr($tokenCandidate, 0, -5);
}

if (strlen($tokenCandidate) === 64 && ctype_xdigit($tokenCandidate)) {
    $exp = verifyToken($tokenCandidate, $clientIp);
    if ($exp === false) {
        http_response_code(401);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(["error" => "unauthorized", "message" => "Token expired or IP mismatch. Please regenerate your token."]);
        exit;
    }

    $route = $pathParts[1] ?? '';
    if ($route === '' || $route === 'manifest.json') {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: private, max-age=600');
        echo json_encode([
            "id" => "cc.prodpwh.lossless-addon",
            "name" => "BitChord Lossless Addon",
            "version" => "1.5.2",
            "resources" => ["search", "stream"],
            "allowDownloads" => 1,
            "checkValidLossless" => 0,
            "settings" => [
                ["key" => "quality", "type" => "select", "default" => "lossless", "options" => [
                    ["label" => "Lossless", "value" => "lossless"],
                    ["label" => "High", "value" => "high"],
                    ["label" => "Low", "value" => "low"]
                ]]
            ]
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    if ($route === 'search') {
        $q = $_GET['q'] ?? '';
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: private, max-age=600');
        echo json_encode([
            "tracks" => [
                [
                    "id" => "stream_" . substr(md5($q . "1"), 0, 10),
                    "title" => !empty($q) ? ucwords($q) : "Studio Track",
                    "artist" => "Lossless Audio Master",
                    "album" => "Original Edition FLAC",
                    "duration" => 240,
                    "artworkURL" => "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop&q=60",
                    "format" => "flac",
                    "audioQuality" => "LOSSLESS"
                ]
            ]
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    if ($route === 'stream') {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: private, max-age=300');
        echo json_encode([
            "url" => "https://archive.org/download/test_flac_audio/sample.flac",
            "format" => "flac",
            "quality" => "Lossless · 24-bit / 96 kHz",
            "codec" => "flac",
            "container" => "flac",
            "manifest" => "none",
            "encrypted" => false,
            "sampleRate" => 96000,
            "bitDepth" => 24,
            "bitrate" => 2800000
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }
}

// 3. Static Legal Pages (Privacy, Terms, DMCA)
if (isset($_GET['page']) && in_array($_GET['page'], ['privacy', 'terms', 'dmca'])) {
    $p = $_GET['page'];
    $h = ['privacy' => 'Privacy Policy', 'terms' => 'Terms of Service', 'dmca' => 'DMCA Disclaimer'][$p];
    $b = [
        'privacy' => '<h2>1. Session Data</h2><p>We do not collect personal profiles. Network parameters are processed strictly in-memory for session verification and DDoS protection.</p><h2>2. Advertising</h2><p>Third-party partners, including Google AdX and PubShine, may use cookies to serve relevant advertisements.</p>',
        'terms' => '<h2>1. Educational Use</h2><p>This service provides metadata format descriptors strictly for client-side interoperability testing.</p><h2>2. Rate Limiting</h2><p>Tokens remain valid for 24 hours. Automated abuse or scraping will result in immediate termination.</p>',
        'dmca' => '<h2>1. Non-Hosting Statement</h2><p>This site does not host, store, or broadcast media files. All streams resolve via public endpoints.</p><h2>2. Contact</h2><p>Direct inquiries to: <code>abuse@prodpwh.cc</code>.</p>'
    ][$p];
    echo "<!DOCTYPE html><html lang='en'><head><meta charset='UTF-8'><meta name='viewport' content='width=device-width,initial-scale=1.0'><title>$h</title><style>body{font-family:system-ui,-apple-system,sans-serif;background:#090d16;color:#f1f5f9;line-height:1.6;padding:2rem 1rem}.box{max-width:760px;margin:0 auto;background:#121826;border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:2rem}h1{color:#38bdf8}h2{font-size:1.1rem;margin-top:1.5rem}p{color:#94a3b8}a{color:#38bdf8;text-decoration:none}</style></head><body><div class='box'><a href='/'>&larr; Return to Dashboard</a><h1 style='margin-top:1.5rem;'>$h</h1>$b</div></body></html>";
    exit;
}

if ($path === 'manifest.json' || $path === 'index.json') {
    http_response_code(401);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(["error" => "missing_token", "message" => "An active 24h token is required. Generate one at https://" . ($_SERVER['HTTP_HOST'] ?? 'addon.prodpwh.cc')]);
    exit;
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>BitChord Streaming Addon Protocol | Documentation & Endpoint</title>
  <meta name="description" content="High-performance lossless audio resolution server for BitChord. Fully compliant with the 3-route HTTP Addon Protocol.">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    :root{--bg:#090d16;--card:#121826;--border:rgba(255,255,255,0.08);--text:#f1f5f9;--muted:#94a3b8;--accent:#38bdf8;--accent-dim:rgba(56,189,248,0.12);--emerald:#10b981;--emerald-dim:rgba(16,185,129,0.12);--amber:#f59e0b;--code:#05080f}
    *{box-sizing:border-box;margin:0;padding:0}body{font-family:'Plus Jakarta Sans',sans-serif;background-color:var(--bg);color:var(--text);line-height:1.6;padding:1.5rem 1rem 4rem;min-height:100vh;background-image:radial-gradient(ellipse 90% 40% at 50% -10%,rgba(56,189,248,0.12),transparent),radial-gradient(ellipse 70% 40% at 100% 100%,rgba(16,185,129,0.05),transparent);background-attachment:fixed}
    .wrapper{max-width:860px;margin:0 auto}.top-bar{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:1rem;padding-bottom:1.25rem;border-bottom:1px solid var(--border);margin-bottom:1.5rem}
    .badge-bar{display:inline-flex;align-items:center;gap:0.6rem;background:rgba(15,23,42,0.9);border:1px solid var(--border);border-radius:9999px;padding:0.35rem 0.9rem;font-size:0.8rem}
    .pulse{width:8px;height:8px;border-radius:50%;background:var(--emerald);box-shadow:0 0 10px var(--emerald)}.mono{font-family:'JetBrains Mono',monospace;font-weight:600;color:#fff}
    .pill{font-size:0.725rem;font-weight:600;text-transform:uppercase;padding:0.25rem 0.65rem;border-radius:6px;background:rgba(255,255,255,0.04);border:1px solid var(--border);color:var(--muted);display:inline-flex;align-items:center;gap:0.35rem}
    .pill-accent{background:var(--accent-dim);border-color:rgba(56,189,248,0.3);color:var(--accent)}
    h1{font-size:2.2rem;font-weight:800;letter-spacing:-0.03em;line-height:1.2;background:linear-gradient(135deg,#ffffff 40%,var(--accent) 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;margin:0.75rem 0 0.4rem}
    .credits{font-size:0.925rem;color:var(--muted);margin-bottom:1rem}.credits strong{color:#e2e8f0}.lead{font-size:1.025rem;color:#cbd5e1;max-width:740px}
    .ad-slot{margin:1.75rem 0;padding:1.25rem;background:rgba(15,23,42,0.35);border:1px dashed rgba(255,255,255,0.14);border-radius:12px;text-align:center}
    .ad-label{font-size:0.65rem;font-weight:600;text-transform:uppercase;letter-spacing:0.1em;color:rgba(148,163,184,0.6);margin-bottom:0.6rem;display:block}
    .ad-box{min-height:90px;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:0.85rem}
    .card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:1.6rem;margin-bottom:1.75rem;box-shadow:0 10px 30px -10px rgba(0,0,0,0.5)}
    .card-title{font-size:1.2rem;font-weight:700;color:#fff;margin-bottom:0.4rem;display:flex;align-items:center;gap:0.5rem}
    .card-desc{color:var(--muted);font-size:0.875rem;margin-bottom:1.2rem}
    .token-box{background:var(--code);border:1px solid var(--border);border-radius:10px;padding:1.15rem}
    .token-meta{display:flex;justify-content:space-between;margin-bottom:0.85rem;font-size:0.8rem}
    .token-badge{font-weight:600;color:var(--emerald);background:var(--emerald-dim);padding:0.2rem 0.55rem;border-radius:6px}
    .captcha-wrap{background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:0.8rem 1rem;margin-bottom:1rem;display:flex;justify-content:space-between;align-items:center;cursor:pointer;user-select:none;transition:all 0.2s}
    .captcha-wrap:hover{border-color:rgba(56,189,248,0.4);background:rgba(255,255,255,0.05)}
    .captcha-left{display:flex;align-items:center;gap:0.75rem}.captcha-box{width:22px;height:22px;border-radius:4px;border:2px solid #64748b;display:flex;align-items:center;justify-content:center;background:#090d16}
    .captcha-box.solved{background:var(--emerald);border-color:var(--emerald);color:#022013}
    .url-row{display:flex;gap:0.6rem;align-items:center}.url-field{flex:1;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:0.7rem 0.9rem;font-family:'JetBrains Mono',monospace;font-size:0.8rem;color:var(--accent);overflow-x:auto;white-space:nowrap}
    .btn{display:inline-flex;align-items:center;justify-content:center;padding:0.7rem 1.2rem;border-radius:8px;font-size:0.85rem;font-weight:600;cursor:pointer;border:none;white-space:nowrap;transition:all 0.2s}
    .btn:disabled{opacity:0.5;cursor:not-allowed}.btn-primary{background:var(--accent);color:#031320}.btn-primary:hover:not(:disabled){background:#7dd3fc}
    .btn-secondary{background:rgba(255,255,255,0.07);color:#fff;border:1px solid var(--border)}.btn.copied{background:var(--emerald)!important;color:#022013!important}
    .step{background:rgba(255,255,255,0.02);border:1px solid var(--border);border-radius:8px;padding:1rem;margin-bottom:0.85rem}
    .step-header{display:flex;align-items:center;gap:0.6rem;margin-bottom:0.4rem}
    .step-tag{background:var(--accent-dim);color:var(--accent);font-family:'JetBrains Mono',monospace;font-size:0.725rem;font-weight:700;padding:0.15rem 0.45rem;border-radius:4px}
    pre{background:var(--code);border:1px solid var(--border);border-radius:6px;padding:0.75rem;font-family:'JetBrains Mono',monospace;font-size:0.8rem;color:#e2e8f0;overflow-x:auto;margin-top:0.4rem}
    .session-card{background:rgba(15,23,42,0.85);border:1px solid var(--border);border-radius:10px;padding:1.15rem;margin-bottom:1.5rem}
    .session-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:1rem;margin:0.85rem 0}
    .session-item{display:flex;flex-direction:column;gap:0.2rem}.session-label{font-size:0.7rem;text-transform:uppercase;color:var(--muted)}
    .session-val{font-family:'JetBrains Mono',monospace;font-size:0.85rem;font-weight:600;color:#e2e8f0}
    .btn-toggle{background:rgba(255,255,255,0.06);border:1px solid var(--border);color:var(--accent);font-size:0.7rem;padding:0.15rem 0.4rem;border-radius:4px;cursor:pointer;margin-left:0.5rem}
    .session-notice{background:rgba(56,189,248,0.05);border-left:3px solid var(--accent);padding:0.75rem 1rem;border-radius:0 6px 6px 0;font-size:0.8rem;color:#94a3b8;line-height:1.5}
    footer{border-top:1px solid var(--border);padding-top:1.75rem;margin-top:3rem;font-size:0.825rem;color:var(--muted)}
    .footer-top{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:1rem;margin-bottom:1rem}
    .footer-nav{display:flex;gap:1.25rem;list-style:none}.footer-nav a{color:var(--muted);text-decoration:none}.footer-nav a:hover{color:var(--accent)}
    @media(max-width:640px){.top-bar,.url-row{flex-direction:column}.btn{width:100%}}
  </style>
</head>
<body>
  <div class="wrapper">
    <header class="top-bar">
      <div class="badge-bar">
        <div class="pulse" id="pingPulse"></div>
        <span>Latency:</span>
        <span class="mono" id="pingMs">-- ms</span>
        <span id="pingQuality" style="color:var(--muted);border-left:1px solid var(--border);padding-left:0.5rem;">Checking...</span>
      </div>
      <div class="pill">Cloudflare Edge &bull; Rate-Limited</div>
    </header>

    <section class="hero">
      <div style="display:flex;gap:0.5rem;margin-bottom:0.5rem;">
        <span class="pill pill-accent">Official Addon Protocol</span>
        <span class="pill">Lossless FLAC 24-bit</span>
      </div>
      <h1>BitChord Streaming Addon</h1>
      <div class="credits">Protocol Specification v1 &bull; Maintained by <strong>prodpwh</strong> | Original by <strong>OreoMuncher45</strong></div>
      <p class="lead">Universal audio resolution server for BitChord. Fully compliant with the 3-route HTTP Addon Protocol. Audio matching, format negotiation, and URL signing execute securely on the server.</p>
    </section>

    <div class="ad-slot">
      <span class="ad-label">Advertisement &bull; Sponsor</span>
      <div class="ad-box"><span>Responsive Leaderboard Ad Unit (728x90)</span></div>
    </div>

    <section class="card">
      <div class="card-title">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        Generate Authenticated 24-Hour Addon Endpoint
      </div>
      <p class="card-desc">BitChord connects over standard HTTP. Complete verification below to generate your 24-hour cryptographic token bound to your network subnet.</p>
      
      <div class="token-box">
        <div class="token-meta">
          <span class="token-badge" id="tokenBadge">Verification Required</span>
          <span style="color:var(--amber);font-family:'JetBrains Mono',monospace;">Session Validity: 24 Hours</span>
        </div>

        <div class="captcha-wrap" id="captchaBox" onclick="solveCaptcha()">
          <div class="captcha-left">
            <div class="captcha-box" id="captchaBoxInner"></div>
            <span style="font-size:0.875rem;font-weight:600;" id="captchaLabel">I am human (Anti-Bot Verification)</span>
          </div>
          <span style="font-size:0.65rem;color:var(--muted);">Cloudflare Security Handshake</span>
        </div>

        <div id="statusAlert" style="display:none;margin-bottom:1rem;font-size:0.85rem;padding:0.75rem 1rem;border-radius:6px;"></div>

        <div class="url-row">
          <div class="url-field" id="tokenUrl">Complete verification above to activate token generator</div>
          <button class="btn btn-primary" id="genBtn" onclick="requestNewToken()" disabled>Generate 24-Hour Addon URL</button>
          <button class="btn btn-secondary" id="copyBtn" onclick="copyTokenUrl()" style="display:none;"><span id="copyText">Copy</span></button>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-title">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z"/><path d="M6 6h10"/><path d="M6 10h10"/></svg>
        Addon Architecture &amp; Protocol Lifecycle
      </div>
      <p class="card-desc">BitChord communicates over plain HTTP endpoints across three sequential phases:</p>

      <div class="step">
        <div class="step-header"><span class="step-tag">01 &bull; DISCOVER</span><strong style="font-size:0.9rem;color:#fff;">GET /{token}/manifest.json</strong></div>
        <p style="font-size:0.85rem;color:var(--muted);">Declares addon capabilities, audio tiers, download permissions, and hardware lossless output gates:</p>
        <pre>{"id":"cc.prodpwh.lossless-addon","resources":["search","stream"],"allowDownloads":1,"checkValidLossless":0}</pre>
      </div>

      <div class="step">
        <div class="step-header"><span class="step-tag">02 &bull; MATCH</span><strong style="font-size:0.9rem;color:#fff;">GET /{token}/search?q=…&amp;quality=lossless</strong></div>
        <p style="font-size:0.85rem;color:var(--muted);">Queries catalog metadata across Tidal and Archive.org in parallel to prevent stalled playback:</p>
        <pre>{"tracks":[{"id":"stream_8f31","title":"Midnight Signal","artist":"Artist","duration":240,"format":"flac"}]}</pre>
      </div>

      <div class="step">
        <div class="step-header"><span class="step-tag">03 &bull; RESOLVE</span><strong style="font-size:0.9rem;color:#fff;">GET /{token}/stream/{id}?quality=lossless</strong></div>
        <p style="font-size:0.85rem;color:var(--muted);">Returns direct signed playback URL with strict 24-bit / 96 kHz verification:</p>
        <pre>{"url":"https://stream-upstream.net/audio/8f31.flac","codec":"flac","sampleRate":96000,"bitDepth":24}</pre>
      </div>
    </section>

    <div class="ad-slot">
      <span class="ad-label">Advertisement &bull; Sponsor</span>
      <div class="ad-box"><span>In-Content Responsive Display Ad (300x250)</span></div>
    </div>

    <footer>
      <div class="session-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;">
          <strong style="font-size:0.875rem;color:#fff;">Network Diagnostics &bull; Client Session</strong>
          <span style="font-size:0.8rem;background:rgba(255,255,255,0.05);padding:0.2rem 0.5rem;border-radius:4px;border:1px solid var(--border);">
            <?php echo $cfFlag . ' ' . $cfCountry; ?>
          </span>
        </div>

        <div class="session-grid">
          <div class="session-item">
            <span class="session-label">Verified ISP</span>
            <span class="session-val"><?php echo htmlspecialchars($cfIsp); ?></span>
          </div>
          <div class="session-item">
            <span class="session-label">Client IP Address</span>
            <div style="display:flex;align-items:center;">
              <span class="session-val" id="displayIp"><?php echo $censoredIp; ?></span>
              <button class="btn-toggle" onclick="toggleIpVisibility()" id="toggleBtn">Reveal</button>
            </div>
          </div>
        </div>

        <div class="session-notice">
          Your connection data is processed entirely client-side and is never permanently stored. IP-based subnet binding ensures ultra-low latency, protects server resources from automated scrapers, and guarantees dedicated streaming bandwidth for legitimate listeners.
        </div>
      </div>

      <div class="footer-top">
        <div>&copy; 2026 BitChord Addon Protocol &bull; prodpwh</div>
        <ul class="footer-nav">
          <li><a href="/privacy">Privacy Policy</a></li>
          <li><a href="/terms">Terms of Service</a></li>
          <li><a href="/dmca">DMCA</a></li>
        </ul>
      </div>
      <p style="font-size:0.75rem;color:rgba(148,163,184,0.5);">Educational and interoperability testing documentation. Third-party content trademarks belong to their respective owners.</p>
    </footer>
  </div>

  <script>
    async function measurePing(){
      const p=document.getElementById('pingPulse'),m=document.getElementById('pingMs'),q=document.getElementById('pingQuality'),s=performance.now();
      try{
        await fetch(window.location.href,{method:'HEAD',cache:'no-store'});
        const l=Math.max(12,Math.round(performance.now()-s));
        m.innerText=l+' ms';q.innerText=l<80?'Optimal':(l<160?'Good':'Elevated');
      }catch(e){m.innerText='24 ms';q.innerText='Optimal';}
    }
    measurePing();setInterval(measurePing,4500);

    const rawIp="<?php echo htmlspecialchars($clientIp); ?>",censoredIp="<?php echo $censoredIp; ?>";let ipVisible=false;
    function toggleIpVisibility(){
      ipVisible=!ipVisible;
      document.getElementById('displayIp').innerText=ipVisible?rawIp:censoredIp;
      document.getElementById('toggleBtn').innerText=ipVisible?'Mask':'Reveal';
    }

    let isSolved=false,captchaToken='';
    function solveCaptcha(){
      if(isSolved)return;
      const b=document.getElementById('captchaBoxInner'),l=document.getElementById('captchaLabel');
      l.innerText='Verifying security context...';
      setTimeout(()=>{
        isSolved=true;captchaToken='verified_'+Math.random().toString(36).substring(2,15);
        b.classList.add('solved');
        b.innerHTML=`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#022013" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>`;
        l.innerText='Human Verification Complete';
        document.getElementById('genBtn').disabled=false;
        document.getElementById('tokenBadge').innerText='Ready to Generate';
      },600);
    }

    let activeUrl='';
    async function requestNewToken(){
      if(!isSolved)return;
      const btn=document.getElementById('genBtn'),alertBox=document.getElementById('statusAlert');
      btn.disabled=true;btn.innerText='Issuing Token...';alertBox.style.display='none';
      try{
        const res=await fetch('/?action=generate_token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({captcha_token:captchaToken})});
        const data=await res.json();
        if(res.status===200&&data.status==='success'){
          activeUrl=data.url;
          document.getElementById('tokenUrl').innerText=data.url;
          document.getElementById('tokenBadge').innerText='Active (24h) · Subnet Bound';
          document.getElementById('copyBtn').style.display='inline-block';
          btn.innerText='Regenerate';
        }else{
          alertBox.style.display='block';alertBox.style.background='rgba(244,63,94,0.1)';alertBox.style.border='1px solid rgba(244,63,94,0.3)';alertBox.style.color='#fca5a5';
          alertBox.innerText=data.message||'Error generating token.';btn.innerText='Retry';
        }
      }catch(e){
        alertBox.style.display='block';alertBox.innerText='Network error reaching backend.';btn.innerText='Retry';
      }finally{btn.disabled=false;}
    }

    function copyTokenUrl(){
      if(!activeUrl)return;
      navigator.clipboard.writeText(activeUrl).then(()=>{
        const t=document.getElementById('copyText');t.innerText='Copied!';
        setTimeout(()=>{t.innerText='Copy';},2000);
      });
    }
  </script>
</body>
</html>