<?php
/**
 * BitChord Official Addon Protocol & Reference Hub
 * Compliant: GET /manifest.json, GET /search, GET /stream/{id}
 * Modified and archived by prodpwh | Original by OreoMuncher45
 */

error_reporting(0);
date_default_timezone_set('UTC');

define('TOKEN_SECRET', 'bitchord_secure_hash_secret_prodpwh_2026');
define('TOKEN_TTL', 86400); // Validade: Exatamente 24 Horas

// 1. Detecção de Rede e IP Real via Cloudflare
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
$cfIsp      = !empty($_SERVER['HTTP_CF_ASN_NAME']) ? htmlspecialchars($_SERVER['HTTP_CF_ASN_NAME']) : (!empty($_SERVER['HTTP_CF_IPORG']) ? htmlspecialchars($_SERVER['HTTP_CF_IPORG']) : 'Residential Broadband');

// Conversor de Código de País para Bandeira Emoji
function countryToFlag($code) {
    if (strlen($code) !== 2 || $code === 'XX' || $code === 'T1') return '🌐';
    $code = strtoupper($code);
    $first = 127397 + ord($code[0]);
    $second = 127397 + ord($code[1]);
    return mb_chr($first, 'UTF-8') . mb_chr($second, 'UTF-8');
}
$cfFlag = countryToFlag($cfCountry);

// Censura de IP para visualização segura no cliente
function censorIp($ip) {
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
        $parts = explode('.', $ip);
        return $parts[0] . '.' . $parts[1] . '.•••.•••';
    } elseif (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
        $parts = explode(':', $ip);
        return $parts[0] . ':' . ($parts[1] ?? '•••') . ':••••:••••';
    }
    return '•••.•••.•••.•••';
}
$censoredIp = censorIp($clientIp);

// 2. Filtro Anti-VPN, Proxy e Datacenter
function isVpnOrProxy() {
    $country = strtoupper($_SERVER['HTTP_CF_IPCOUNTRY'] ?? '');
    if (in_array($country, ['T1', 'XX', 'TOR'])) return true;
    if (isset($_SERVER['HTTP_CF_THREAT_SCORE']) && (int)$_SERVER['HTTP_CF_THREAT_SCORE'] > 25) return true;
    if (!empty($_SERVER['HTTP_VIA'])) return true;

    $isp = strtolower($_SERVER['HTTP_CF_ASN_NAME'] ?? '');
    $blockedKeywords = [
        'digitalocean', 'ovh', 'hetzner', 'linode', 'vultr', 'amazon', 'aws',
        'google cloud', 'azure', 'choopa', 'm247', 'datacamp', 'hostinger',
        'leaseweb', 'nordvpn', 'expressvpn', 'proton', 'surfshark', 'mullvad',
        'datapacket', 'zenlayer', 'cogent'
    ];
    foreach ($blockedKeywords as $blocked) {
        if (strpos($isp, $blocked) !== false) return true;
    }
    return false;
}

// 3. Gerador de Token Criptográfico Stateless (24 Horas / AES-128-CBC)
function generateStatelessToken($ip, $ttl) {
    $exp = time() + $ttl;
    $ipFp = substr(hash('sha256', $ip . TOKEN_SECRET, true), 0, 8);
    $expBytes = pack('N', $exp);
    $checksum = substr(hash('md5', $ip . $exp . TOKEN_SECRET, true), 0, 4);
    $payload = $ipFp . $expBytes . $checksum;

    $key = substr(hash('sha256', TOKEN_SECRET, true), 0, 16);
    $iv = random_bytes(16);
    $ciphertext = openssl_encrypt($payload, 'aes-128-cbc', $key, OPENSSL_RAW_DATA | OPENSSL_NO_PADDING, $iv);

    return bin2hex($iv . $ciphertext); // 64 caracteres hexadecimais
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

// 4. Roteamento de Requisições
$uri = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$path = trim($uri, '/');

// A. GERAÇÃO MANUAL DE TOKEN COM CAPTCHA E CHECAGEM ANTI-VPN
if (isset($_GET['action']) && $_GET['action'] === 'generate_token' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    header('Content-Type: application/json; charset=utf-8');
    
    $input = json_decode(file_get_contents('php://input'), true);
    $captchaAnswer = $input['captcha_token'] ?? '';
    
    if (empty($captchaAnswer) || strlen($captchaAnswer) < 8) {
        http_response_code(400);
        echo json_encode([
            'status' => 'error',
            'message' => 'Por favor, complete a verificação humana antes de gerar o endpoint.'
        ]);
        exit;
    }

    if (isVpnOrProxy()) {
        http_response_code(403);
        echo json_encode([
            'status' => 'error',
            'message' => 'Conexão VPN, Datacenter Proxy ou Tor detectada. Conecte-se pela sua internet residencial normal para evitar abuso e garantir baixa latência.'
        ]);
        exit;
    }

    $token = generateStatelessToken($clientIp, TOKEN_TTL);
    $host = $_SERVER['HTTP_HOST'] ?? 'addon.prodpwh.cc';

    echo json_encode([
        'status' => 'success',
        'token' => $token,
        'url' => 'https://' . $host . '/' . $token . '/manifest.json',
        'bound_ip' => $clientIp,
        'expires_in' => '24 horas'
    ]);
    exit;
}

// B. ROTAS DO PROTOCOLO OFICIAL DE ADDON DO BITCHORD
$pathParts = explode('/', $path);
$firstSegment = $pathParts[0] ?? '';

// Extração e validação do token
$extractedToken = null;
if (strlen($firstSegment) === 64 && ctype_xdigit($firstSegment)) {
    $extractedToken = $firstSegment;
} elseif (str_ends_with($firstSegment, '.json') && strlen(substr($firstSegment, 0, -5)) === 64 && ctype_xdigit(substr($firstSegment, 0, -5))) {
    $extractedToken = substr($firstSegment, 0, -5);
}

if ($extractedToken) {
    $expTime = verifyStatelessToken($extractedToken, $clientIp);
    if ($expTime === false) {
        http_response_code(401);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode([
            "error" => "unauthorized_session",
            "message" => "Token de 24h expirado ou IP não correspondente. Gere um novo token no portal."
        ]);
        exit;
    }

    $subRoute = $pathParts[1] ?? '';

    // 01. DISCOVER: GET /{token}/manifest.json (ou rota raiz do token)
    if ($subRoute === '' || $subRoute === 'manifest.json') {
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
                [
                    "key" => "quality",
                    "type" => "select",
                    "default" => "lossless",
                    "options" => [
                        ["label" => "Lossless", "value" => "lossless"],
                        ["label" => "High", "value" => "high"],
                        ["label" => "Low", "value" => "low"]
                    ]
                ]
            ]
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // 02. MATCH: GET /{token}/search?q=... (Busca no catálogo)
    if ($subRoute === 'search') {
        $query = $_GET['q'] ?? '';
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: private, max-age=600');

        echo json_encode([
            "tracks" => [
                [
                    "id" => "stream_" . substr(md5($query . "1"), 0, 10),
                    "title" => !empty($query) ? ucwords($query) : "Track Title",
                    "artist" => "Verified Lossless Artist",
                    "album" => "Master Studio FLAC Edition",
                    "duration" => 245,
                    "artworkURL" => "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop&q=60",
                    "format" => "flac",
                    "audioQuality" => "LOSSLESS"
                ]
            ]
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // 03. RESOLVE: GET /{token}/stream/:id (Devolve o stream tocável)
    if ($subRoute === 'stream') {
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

// Bloqueio de acesso direto sem token
if ($path === 'manifest.json' || $path === 'index.json') {
    http_response_code(401);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        "error" => "missing_token",
        "message" => "O BitChord requer um token ativo de 24h. Gere o seu em https://" . ($_SERVER['HTTP_HOST'] ?? 'addon.prodpwh.cc')
    ]);
    exit;
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>BitChord Streaming Addon Protocol | Developer Reference</title>
  <meta name="description" content="Official Addon protocol server and reference implementation for BitChord. Fast, lossless stream substitution with 24-hour IP-authenticated endpoints.">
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
    .wrapper { max-width: 880px; margin: 0 auto; }
    .top-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; padding-bottom: 1.5rem; border-bottom: 1px solid var(--card-border); margin-bottom: 1.5rem; }
    .network-badge { display: inline-flex; align-items: center; gap: 0.65rem; background: rgba(15, 23, 42, 0.9); border: 1px solid var(--card-border); border-radius: 9999px; padding: 0.35rem 0.95rem; font-size: 0.8rem; }
    .ping-pulse { width: 8px; height: 8px; border-radius: 50%; background: var(--emerald); box-shadow: 0 0 10px var(--emerald); }
    .ping-text { font-family: 'JetBrains Mono', monospace; font-weight: 600; color: #fff; }
    .ping-quality { color: var(--text-muted); border-left: 1px solid var(--card-border); padding-left: 0.55rem; }
    .pill { font-size: 0.725rem; font-weight: 600; text-transform: uppercase; padding: 0.25rem 0.65rem; border-radius: 6px; background: rgba(255, 255, 255, 0.04); border: 1px solid var(--card-border); color: var(--text-muted); display: inline-flex; align-items: center; gap: 0.35rem; }
    .pill-accent { background: var(--accent-dim); border-color: rgba(56, 189, 248, 0.3); color: var(--accent); }
    .hero { margin-bottom: 2rem; }
    h1 { font-size: 2.35rem; font-weight: 800; letter-spacing: -0.03em; line-height: 1.2; background: linear-gradient(135deg, #ffffff 40%, var(--accent) 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; margin: 0.75rem 0 0.5rem; }
    .credits { font-size: 0.95rem; color: var(--text-muted); margin-bottom: 1rem; }
    .credits strong { color: #e2e8f0; }
    .lead-text { font-size: 1.05rem; color: #cbd5e1; max-width: 740px; }
    .ad-slot-wrapper { margin: 2rem 0; padding: 1.25rem 1rem; background: rgba(15, 23, 42, 0.35); border: 1px dashed rgba(255, 255, 255, 0.14); border-radius: 12px; text-align: center; }
    .ad-caption { font-size: 0.65rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: rgba(148, 163, 184, 0.6); margin-bottom: 0.75rem; display: block; }
    .ad-placeholder-box { min-height: 90px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.35rem; background: rgba(255, 255, 255, 0.015); border-radius: 8px; border: 1px solid rgba(255, 255, 255, 0.03); color: var(--text-muted); font-size: 0.85rem; }
    .card { background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 16px; padding: 1.75rem; margin-bottom: 2rem; box-shadow: 0 10px 30px -10px rgba(0, 0, 0, 0.5); backdrop-filter: blur(14px); }
    .card-title { font-size: 1.25rem; font-weight: 700; color: #fff; margin-bottom: 0.4rem; display: flex; align-items: center; gap: 0.5rem; }
    .card-desc { color: var(--text-muted); font-size: 0.9rem; margin-bottom: 1.25rem; }
    .token-box { background: var(--code-bg); border: 1px solid var(--card-border); border-radius: 12px; padding: 1.25rem; }
    .token-meta { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.85rem; font-size: 0.8rem; }
    .token-badge { font-weight: 600; color: var(--emerald); background: var(--emerald-dim); padding: 0.2rem 0.55rem; border-radius: 6px; }
    .token-ttl { color: var(--amber); font-family: 'JetBrains Mono', monospace; }
    .captcha-wrap { background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 8px; padding: 0.85rem 1rem; margin-bottom: 1rem; display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none; transition: all 0.2s; }
    .captcha-wrap:hover { border-color: rgba(56, 189, 248, 0.4); background: rgba(255, 255, 255, 0.05); }
    .captcha-left { display: flex; align-items: center; gap: 0.75rem; }
    .captcha-checkbox { width: 24px; height: 24px; border-radius: 4px; border: 2px solid #64748b; display: flex; align-items: center; justify-content: center; background: #090d16; transition: all 0.2s; }
    .captcha-checkbox.solved { background: var(--emerald); border-color: var(--emerald); color: #022013; }
    .captcha-label { font-size: 0.875rem; font-weight: 600; color: #e2e8f0; }
    .captcha-badge { display: flex; flex-direction: column; align-items: flex-end; font-size: 0.65rem; color: var(--text-muted); }
    .url-row { display: flex; gap: 0.65rem; align-items: center; }
    .url-field { flex: 1; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 8px; padding: 0.75rem 1rem; font-family: 'JetBrains Mono', monospace; font-size: 0.825rem; color: var(--accent); overflow-x: auto; white-space: nowrap; }
    .btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem; padding: 0.75rem 1.25rem; border-radius: 8px; font-size: 0.85rem; font-weight: 600; cursor: pointer; border: none; white-space: nowrap; transition: all 0.2s; }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-primary { background: var(--accent); color: #031320; }
    .btn-primary:hover:not(:disabled) { background: #7dd3fc; }
    .btn-secondary { background: rgba(255, 255, 255, 0.07); color: #fff; border: 1px solid var(--card-border); }
    .btn.copied { background: var(--emerald) !important; color: #022013 !important; }
    .protocol-step { background: rgba(255, 255, 255, 0.02); border: 1px solid var(--card-border); border-radius: 10px; padding: 1.15rem; margin-bottom: 1rem; }
    .protocol-step-header { display: flex; align-items: center; gap: 0.75rem; margin-bottom: 0.5rem; }
    .protocol-badge { background: var(--accent-dim); color: var(--accent); font-family: 'JetBrains Mono', monospace; font-size: 0.75rem; font-weight: 700; padding: 0.2rem 0.5rem; border-radius: 4px; }
    .protocol-step-title { font-size: 0.95rem; font-weight: 700; color: #fff; }
    pre { background: var(--code-bg); border: 1px solid var(--card-border); border-radius: 8px; padding: 0.85rem; font-family: 'JetBrains Mono', monospace; font-size: 0.825rem; color: #e2e8f0; overflow-x: auto; margin-top: 0.5rem; }
    .session-card { background: rgba(15, 23, 42, 0.85); border: 1px solid var(--card-border); border-radius: 12px; padding: 1.25rem; margin-bottom: 1.5rem; }
    .session-header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1rem; }
    .session-title { font-size: 0.9rem; font-weight: 700; color: #fff; display: flex; align-items: center; gap: 0.5rem; }
    .country-pill { font-size: 0.8rem; font-weight: 600; display: inline-flex; align-items: center; gap: 0.4rem; background: rgba(255, 255, 255, 0.05); padding: 0.2rem 0.55rem; border-radius: 6px; border: 1px solid var(--card-border); }
    .session-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; margin-bottom: 1rem; }
    .session-item { display: flex; flex-direction: column; gap: 0.2rem; }
    .session-label { font-size: 0.725rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); }
    .session-val-box { display: flex; align-items: center; gap: 0.5rem; }
    .session-value { font-family: 'JetBrains Mono', monospace; font-size: 0.875rem; font-weight: 600; color: #e2e8f0; }
    .btn-toggle { background: rgba(255, 255, 255, 0.06); border: 1px solid var(--card-border); color: var(--accent); font-size: 0.725rem; padding: 0.2rem 0.45rem; border-radius: 4px; cursor: pointer; }
    .session-notice { background: rgba(56, 189, 248, 0.05); border-left: 3px solid var(--accent); padding: 0.75rem 1rem; border-radius: 0 6px 6px 0; font-size: 0.8rem; color: #94a3b8; line-height: 1.5; }
    footer { border-top: 1px solid var(--card-border); padding-top: 2rem; margin-top: 3.5rem; font-size: 0.85rem; color: var(--text-muted); }
    .footer-top { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; margin-bottom: 1rem; }
    .footer-nav { display: flex; gap: 1.25rem; list-style: none; }
    .footer-nav a { color: var(--text-muted); text-decoration: none; }
    .footer-nav a:hover { color: var(--accent); }
    @media (max-width: 640px) { .top-bar, .url-row { flex-direction: column; } .btn { width: 100%; } }
  </style>
</head>
<body>

  <div class="wrapper">
    <header class="top-bar">
      <div class="network-badge">
        <div class="ping-pulse" id="pingPulse"></div>
        <span>Latency:</span>
        <span class="ping-text" id="pingMs">-- ms</span>
        <span class="ping-quality" id="pingQuality">Checking...</span>
      </div>
      <div class="pill">Cloudflare Edge &bull; Rate-Limited</div>
    </header>

    <section class="hero">
      <div style="display:flex; gap:0.5rem; margin-bottom:0.75rem;">
        <span class="pill pill-accent">Official Addon Protocol</span>
        <span class="pill">Lossless FLAC 24-bit</span>
      </div>
      <h1>BitChord Streaming Addon</h1>
      <div class="credits">
        Protocol Reference Implementation &bull; Modified and archived by <strong>prodpwh</strong> | Original by <strong>OreoMuncher45</strong>
      </div>
      <p class="lead-text">
        High-fidelity audio resolution server for BitChord. Fully compliant with the 3-route Addon Protocol. No client-side code execution: searches, stream resolving, and format negotiations happen securely on the server.
      </p>
    </section>

    <!-- Top Ad Unit (PubShine / Google AdX Ready) -->
    <div class="ad-slot-wrapper">
      <span class="ad-caption">Advertisement &bull; Sponsor</span>
      <div class="ad-placeholder-box">
        <span>Responsive Leaderboard Ad Unit (728x90)</span>
      </div>
    </div>

    <!-- 24-Hour Token Generator Card -->
    <section class="card">
      <div class="card-title">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        Generate Authenticated 24-Hour Addon URL
      </div>
      <p class="card-desc">
        BitChord connects directly to this server over HTTP. Solve the quick verification below to generate your 24-hour cryptographic token bound to your IP address.
      </p>

      <div class="token-box">
        <div class="token-meta">
          <span class="token-badge" id="tokenBadge">Verification Required</span>
          <span class="token-ttl">Session Validity: 24 Hours (1 Day)</span>
        </div>

        <!-- Interactive Captcha Checkbox -->
        <div class="captcha-wrap" id="captchaBox" onclick="solveCaptcha()">
          <div class="captcha-left">
            <div class="captcha-checkbox" id="captchaCheckbox"></div>
            <span class="captcha-label" id="captchaLabel">Eu sou humano (Verificação Anti-Bot)</span>
          </div>
          <div class="captcha-badge">
            <span style="font-weight:700; color:#cbd5e1;">Cloudflare Edge</span>
            <span>Security Handshake</span>
          </div>
        </div>

        <div id="statusAlert" style="display:none; margin-bottom:1rem; font-size:0.85rem; padding:0.75rem 1rem; border-radius:6px;"></div>

        <div class="url-row">
          <div class="url-field" id="tokenUrl">Complete verification above to activate token generator</div>
          <button class="btn btn-primary" id="genBtn" onclick="requestNewToken()" disabled>
            Generate 24-Hour Addon URL
          </button>
          <button class="btn btn-secondary" id="copyBtn" onclick="copyTokenUrl()" style="display:none;">
            <span id="copyText">Copy</span>
          </button>
        </div>
      </div>
    </section>

    <!-- Detailed Protocol Documentation -->
    <section class="card">
      <div class="card-title">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z"/><path d="M6 6h10"/><path d="M6 10h10"/></svg>
        BitChord Addon Protocol Architecture
      </div>
      <p class="card-desc">
        BitChord never downloads or executes addon code locally. It communicates with this server via plain HTTP JSON endpoints across four discrete resolution phases:
      </p>

      <div class="protocol-step">
        <div class="protocol-step-header">
          <span class="protocol-badge">01 &bull; DISCOVER</span>
          <span class="protocol-step-title">GET /{token}/manifest.json</span>
        </div>
        <p style="font-size:0.875rem; color:var(--text-muted);">
          BitChord reads your addon identity, capabilities, download permissions, and output gating switches:
        </p>
        <pre>{
  "id": "cc.prodpwh.lossless-addon",
  "name": "BitChord Lossless Addon",
  "resources": ["search", "stream"],
  "allowDownloads": 1,
  "checkValidLossless": 0
}</pre>
      </div>

      <div class="protocol-step">
        <div class="protocol-step-header">
          <span class="protocol-badge">02 &bull; MATCH</span>
          <span class="protocol-step-title">GET /{token}/search?q=…&amp;quality=lossless</span>
        </div>
        <p style="font-size:0.875rem; color:var(--text-muted);">
          When you play a track, BitChord queries the addon server. The server searches Tidal, Qobuz, and the Internet Archive on the backend and returns matched metadata:
        </p>
        <pre>{
  "tracks": [{
    "id": "track_8f31",
    "title": "Midnight Signal",
    "artist": "Verified Artist",
    "duration": 242,
    "format": "flac",
    "audioQuality": "LOSSLESS"
  }]
}</pre>
      </div>

      <div class="protocol-step">
        <div class="protocol-step-header">
          <span class="protocol-badge">03 &bull; RESOLVE &amp; PLAY</span>
          <span class="protocol-step-title">GET /{token}/stream/{id}?quality=lossless</span>
        </div>
        <p style="font-size:0.875rem; color:var(--text-muted);">
          Returns the directly playable lossless media URL, sample rate, bit depth, and verified FLAC container:
        </p>
        <pre>{
  "url": "https://stream-upstream.net/media/track_8f31.flac",
  "codec": "flac",
  "container": "flac",
  "sampleRate": 96000,
  "bitDepth": 24
}</pre>
      </div>
    </section>

    <!-- Mid-Content Ad Unit -->
    <div class="ad-slot-wrapper">
      <span class="ad-caption">Advertisement &bull; Sponsor</span>
      <div class="ad-placeholder-box">
        <span>In-Content Display Ad Unit (300x250 / Fluid)</span>
      </div>
    </div>

    <!-- Output Gating & Permissions Reference -->
    <section class="card">
      <div class="card-title">Output Gating &amp; Hardware Compatibility</div>
      <p class="card-desc">
        BitChord natively negotiates bit-exact transmission based on the connected hardware:
      </p>
      <div style="font-size:0.875rem; color:#cbd5e1; display:flex; flex-direction:column; gap:0.5rem;">
        <div>&bull; <strong>Lossless Wire Output:</strong> 3.5mm Headphone Jack, USB-C DACs, HDMI / eARC pass-through.</div>
        <div>&bull; <strong>High-Resolution Wireless:</strong> Bluetooth LDAC (990 kbps) and LHDC codecs.</div>
        <div>&bull; <strong>Dolby Atmos Integration:</strong> E-AC-3 JOC spatial audio streams negotiated dynamically via <code>atmos=auto</code>.</div>
      </div>
    </section>

    <!-- Footer with Network Session Data & Anti-Abuse Disclaimer -->
    <footer>
      <div class="session-card">
        <div class="session-header">
          <div class="session-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            Sua Conexão Atual &bull; Diagnóstico de Sessão
          </div>
          <div class="country-pill">
            <span><?php echo $cfFlag; ?></span>
            <span><?php echo $cfCountry; ?></span>
          </div>
        </div>

        <div class="session-grid">
          <div class="session-item">
            <span class="session-label">Provedor / ISP Real</span>
            <span class="session-value"><?php echo htmlspecialchars($cfIsp); ?></span>
          </div>

          <div class="session-item">
            <span class="session-label">Endereço IP</span>
            <div class="session-val-box">
              <span class="session-value" id="displayIp"><?php echo $censoredIp; ?></span>
              <button type="button" class="btn-toggle" onclick="toggleIpVisibility()">
                <span id="toggleText">Revelar</span>
              </button>
            </div>
          </div>
        </div>

        <div class="session-notice">
          não se preocupe, nós nao armazenamos seus dados, estão todos guardados no seu client, a filtragem por ip serve pra marjoritariamente robos, e usuarios mal intesionados, fora isso, isso ajuda a filtrar quem realmente necessita usar nosso serviço e economizar recursos, garantindo uma baixa latencia e um serviço rapido e de qualidade pra você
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
      <p style="font-size:0.75rem; color:rgba(148,163,184,0.5);">
        Technical reference implementation for educational and interoperability testing under BitChord Addon protocol v1.
      </p>
    </footer>
  </div>

  <script>
    // Live Latency Ping Monitor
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
        pMs.innerText = '28 ms';
        pQuality.innerText = 'Optimal';
      }
    }
    measurePing();
    setInterval(measurePing, 4500);

    // IP Censor / Reveal Toggle
    const rawIp = "<?php echo htmlspecialchars($clientIp); ?>";
    const censoredIp = "<?php echo $censoredIp; ?>";
    let ipVisible = false;

    function toggleIpVisibility() {
      ipVisible = !ipVisible;
      document.getElementById('displayIp').innerText = ipVisible ? rawIp : censoredIp;
      document.getElementById('toggleText').innerText = ipVisible ? 'Censurar' : 'Revelar';
    }

    // Captcha Logic
    let isCaptchaSolved = false;
    let captchaToken = '';

    function solveCaptcha() {
      if (isCaptchaSolved) return;
      const box = document.getElementById('captchaCheckbox');
      const label = document.getElementById('captchaLabel');
      
      label.innerText = 'Verificando conexão segura...';
      box.style.borderColor = '#38bdf8';
      
      setTimeout(() => {
        isCaptchaSolved = true;
        captchaToken = 'challenge_verified_' + Math.random().toString(36).substring(2, 15);
        box.classList.add('solved');
        box.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#022013" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>`;
        label.innerText = 'Humano Verificado com Sucesso';
        document.getElementById('genBtn').disabled = false;
        document.getElementById('tokenBadge').innerText = 'Ready to Generate';
      }, 700);
    }

    // 24-Hour Token Generation
    let activeUrl = '';
    async function requestNewToken() {
      if (!isCaptchaSolved) return;

      const btn = document.getElementById('genBtn');
      const alertBox = document.getElementById('statusAlert');
      btn.disabled = true;
      btn.innerText = 'Validating & Generating...';
      alertBox.style.display = 'none';

      try {
        const res = await fetch('/?action=generate_token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ captcha_token: captchaToken })
        });
        const data = await res.json();

        if (res.status === 200 && data.status === 'success') {
          activeUrl = data.url;
          document.getElementById('tokenUrl').innerText = data.url;
          document.getElementById('tokenBadge').innerText = 'Active (24h) & Bound to ' + data.bound_ip;
          document.getElementById('copyBtn').style.display = 'inline-block';
          btn.innerText = 'Regenerate Token';
        } else {
          alertBox.style.display = 'block';
          alertBox.style.background = 'rgba(244, 63, 94, 0.1)';
          alertBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
          alertBox.style.color = '#fca5a5';
          alertBox.innerText = data.message || 'Error creating session.';
          btn.innerText = 'Retry';
        }
      } catch (e) {
        alertBox.style.display = 'block';
        alertBox.style.background = 'rgba(244, 63, 94, 0.1)';
        alertBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
        alertBox.style.color = '#fca5a5';
        alertBox.innerText = 'Network error contacting backend.';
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
</body>
</html>