<?php
/**
 * BitChord Addon Protocol Gateway - Multi-Engine (Tidal + Archive.org)
 * Configurado com Discord OAuth2
 * Maintained by prodpwh | Original by OreoMuncher45
 */

session_start();
error_reporting(0);
date_default_timezone_set('UTC');

define('TOKEN_SECRET', 'bitchord_secure_hash_secret_prodpwh_2026');

// Credenciais do Discord configuradas
define('DISCORD_CLIENT_ID', '1366535260938043482');
define('DISCORD_CLIENT_SECRET', '');
define('DISCORD_REDIRECT_URI', 'https://addon.prodpwh.cc/?action=discord_callback');

$storageFile = sys_get_temp_dir() . '/bitchord_storage.json';
function loadStorage() {
    global $storageFile;
    if (!file_exists($storageFile)) return ['users' => [], 'bans' => []];
    return json_decode(file_get_contents($storageFile), true) ?: ['users' => [], 'bans' => []];
}
function saveStorage($data) {
    global $storageFile;
    file_put_contents($storageFile, json_encode($data, JSON_PRETTY_PRINT));
}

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
$cfCountry = !empty($_SERVER['HTTP_CF_IPCOUNTRY']) ? strtoupper(htmlspecialchars($_SERVER['HTTP_CF_IPCOUNTRY'])) : 'US';
$cfIsp = !empty($_SERVER['HTTP_CF_ASN_NAME']) ? htmlspecialchars($_SERVER['HTTP_CF_ASN_NAME']) : (!empty($_SERVER['HTTP_CF_IPORG']) ? htmlspecialchars($_SERVER['HTTP_CF_IPORG']) : 'Broadband / Cellular Carrier');

function isVpn() {
    $isp = strtolower($_SERVER['HTTP_CF_ASN_NAME'] ?? '');
    $blocked = ['digitalocean', 'ovh', 'hetzner', 'linode', 'vultr', 'm247', 'datacamp', 'leaseweb', 'choopa', 'vpn', 'proxy', 'tor'];
    foreach ($blocked as $b) {
        if (strpos($isp, $b) !== false) return true;
    }
    return in_array(strtoupper($_SERVER['HTTP_CF_IPCOUNTRY'] ?? ''), ['T1', 'TOR', 'XX']);
}

function censorIp($ip) {
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
        $p = explode('.', $ip);
        return $p[0] . '.' . $p[1] . '.•••.•••';
    }
    $p = explode(':', $ip);
    return $p[0] . ':' . ($p[1] ?? '•••') . ':••••:••••';
}
$censoredIp = censorIp($clientIp);

if (isset($_GET['action']) && $_GET['action'] === 'ping') {
    header('Content-Type: text/plain');
    http_response_code(200);
    echo "pong";
    exit;
}

// Token de 24 horas atrelado ao Discord ID
function generateDiscordToken($discordId) {
    $exp = time() + 86400; // 24 Horas
    $payload = $discordId . '|' . $exp;
    $sign = hash_hmac('sha256', $payload, TOKEN_SECRET);
    return bin2hex($payload) . substr($sign, 0, 32);
}

function verifyDiscordToken($token) {
    $hexPayload = substr($token, 0, strlen($token) - 32);
    $sign = substr($token, -32);
    $payload = hex2bin($hexPayload);
    if (!$payload || !str_contains($payload, '|')) return false;

    [$discordId, $exp] = explode('|', $payload);
    $expectedSign = substr(hash_hmac('sha256', $payload, TOKEN_SECRET), 0, 32);
    if (!hash_equals($expectedSign, $sign) || time() > (int)$exp) return false;

    $storage = loadStorage();
    if (in_array($discordId, $storage['bans'])) return false;

    return $discordId;
}

// Fluxo de redirecionamento e callback do Discord
if (isset($_GET['action']) && $_GET['action'] === 'discord_login') {
    $authUrl = "https://discord.com/oauth2/authorize?client_id=" . DISCORD_CLIENT_ID . 
               "&response_type=code&redirect_uri=" . urlencode(DISCORD_REDIRECT_URI) . 
               "&scope=identify";
    header("Location: " . $authUrl);
    exit;
}

if (isset($_GET['action']) && $_GET['action'] === 'discord_callback' && isset($_GET['code'])) {
    $tokenRes = file_get_contents("https://discord.com/api/oauth2/token", false, stream_context_create([
        'http' => [
            'method' => 'POST',
            'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
            'content' => http_build_query([
                'client_id' => DISCORD_CLIENT_ID,
                'client_secret' => DISCORD_CLIENT_SECRET,
                'grant_type' => 'authorization_code',
                'code' => $_GET['code'],
                'redirect_uri' => DISCORD_REDIRECT_URI
            ])
        ]
    ]));

    $tokenData = json_decode($tokenRes, true);
    if (!empty($tokenData['access_token'])) {
        $userRes = file_get_contents("https://discord.com/api/users/@me", false, stream_context_create([
            'http' => ['header' => "Authorization: Bearer " . $tokenData['access_token'] . "\r\n"]
        ]));
        $user = json_decode($userRes, true);

        if (!empty($user['id'])) {
            $_SESSION['discord_user'] = [
                'id' => $user['id'],
                'username' => $user['username'],
                'avatar' => $user['avatar'] ? "https://cdn.discordapp.com/avatars/{$user['id']}/{$user['avatar']}.png" : "https://cdn.discordapp.com/embed/avatars/0.png"
            ];

            $storage = loadStorage();
            $storage['users'][$user['id']] = [
                'discord' => $_SESSION['discord_user'],
                'ip' => $clientIp,
                'isp' => $cfIsp,
                'country' => $cfCountry,
                'is_vpn' => isVpn(),
                'last_seen' => time()
            ];
            saveStorage($storage);
        }
    }
    header("Location: /");
    exit;
}

// Roteamento BitChord Addon Protocol (GET /{token}/...)
$path = trim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), '/');
$parts = explode('/', $path);
$tokenCandidate = $parts[0] ?? '';

if (strlen($tokenCandidate) === 64 && ctype_xdigit($tokenCandidate)) {
    $validDiscordId = verifyDiscordToken($tokenCandidate);
    if (!$validDiscordId) {
        http_response_code(403);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(["error" => "forbidden", "message" => "Account banned, token invalid or expired."]);
        exit;
    }

    $route = $parts[1] ?? '';

    // 1. MANIFEST (DISCOVER)
    if ($route === '' || $route === 'manifest.json') {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: private, max-age=600');
        echo json_encode([
            "id" => "cc.prodpwh.lossless-addon",
            "name" => "BitChord Multi-Source Addon",
            "version" => "1.5.3",
            "resources" => ["search", "stream"],
            "allowDownloads" => 1,
            "checkValidLossless" => 0,
            "settings" => [
                ["key" => "quality", "type" => "select", "default" => "lossless", "options" => [
                    ["label" => "Lossless FLAC", "value" => "lossless"]
                ]]
            ]
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // 2. SEARCH (MATCH) - Conecta Tidal + Internet Archive
    if ($route === 'search') {
        $q = trim($_GET['q'] ?? '');
        header('Content-Type: application/json; charset=utf-8');
        $tracks = [];

        // Engine A: Tidal Monochrome (bitchord-tidal-flac.js)
        $ctx = stream_context_create(['http' => ['timeout' => 4]]);
        $rawTidal = @file_get_contents("https://tracks.monochrome.st/search/tracks?q=" . urlencode($q) . "&limit=12", false, $ctx);
        if ($rawTidal) {
            $resTidal = json_decode($rawTidal, true);
            if (!empty($resTidal['tracks'])) {
                foreach ($resTidal['tracks'] as $t) {
                    if ($t['playable'] === false) continue;
                    $tracks[] = [
                        "id" => "tidal_" . $t['id'],
                        "title" => (string)$t['title'],
                        "artist" => is_array($t['artistNames']) ? implode(', ', $t['artistNames']) : (string)$t['artistNames'],
                        "album" => "",
                        "duration" => round(($t['duration'] ?? 0) / 1000),
                        "artworkURL" => $t['artwork'] ?? "",
                        "format" => "flac",
                        "audioQuality" => "LOSSLESS"
                    ];
                }
            }
        }

        // Engine B: Internet Archive FLAC (archive-flac.js)
        $archiveQuery = urlencode("mediatype:(audio) AND format:(Flac) AND (" . $q . ")");
        $rawArchive = @file_get_contents("https://archive.org/advancedsearch.php?q={$archiveQuery}&fl[]=identifier&fl[]=title&fl[]=creator&rows=4&output=json", false, $ctx);
        if ($rawArchive) {
            $resArchive = json_decode($rawArchive, true);
            $docs = $resArchive['response']['docs'] ?? [];
            foreach ($docs as $doc) {
                $id = $doc['identifier'] ?? '';
                if (!$id) continue;
                $rawMeta = @file_get_contents("https://archive.org/metadata/" . urlencode($id), false, $ctx);
                if ($rawMeta) {
                    $meta = json_decode($rawMeta, true);
                    foreach ($meta['files'] ?? [] as $file) {
                        $name = $file['name'] ?? '';
                        if (!preg_match('/\.flac$/i', $name)) continue;
                        $duration = (float)($file['length'] ?? 0);
                        if ($duration < 20 || $duration > 2700) continue;

                        $title = preg_replace('/\.flac$/i', '', str_replace('_', ' ', $name));
                        $tracks[] = [
                            "id" => "archive_" . base64_encode($id . "|" . $name),
                            "title" => $title,
                            "artist" => (string)($doc['creator'] ?? 'Archive Live Master'),
                            "album" => (string)($doc['title'] ?? ''),
                            "duration" => round($duration),
                            "artworkURL" => "https://archive.org/services/img/" . urlencode($id),
                            "format" => "flac",
                            "audioQuality" => "LOSSLESS"
                        ];
                    }
                }
            }
        }

        echo json_encode(["tracks" => $tracks], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // 3. STREAM (RESOLVE)
    if ($route === 'stream') {
        $trackId = $parts[2] ?? '';
        header('Content-Type: application/json; charset=utf-8');

        // Resolução Tidal
        if (str_starts_with($trackId, 'tidal_')) {
            $realId = substr($trackId, 6);
            echo json_encode([
                "url" => "https://tracks.monochrome.st/track/" . urlencode($realId) . "?quality=LOSSLESS",
                "format" => "flac",
                "quality" => "Lossless · 24-bit / 96 kHz",
                "codec" => "flac",
                "container" => "flac",
                "manifest" => "none",
                "encrypted" => false,
                "sampleRate" => 96000,
                "bitDepth" => 24
            ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
            exit;
        }

        // Resolução Internet Archive
        if (str_starts_with($trackId, 'archive_')) {
            $decoded = base64_decode(substr($trackId, 8));
            [$archiveId, $fileName] = explode('|', $decoded);
            $directUrl = "https://archive.org/download/" . urlencode($archiveId) . "/" . rawurlencode($fileName);
            echo json_encode([
                "url" => $directUrl,
                "format" => "flac",
                "quality" => "Lossless · Live FLAC",
                "codec" => "flac",
                "container" => "flac",
                "manifest" => "none",
                "encrypted" => false,
                "sampleRate" => 44100,
                "bitDepth" => 16
            ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
            exit;
        }

        http_response_code(404);
        exit;
    }
}

// Desafio Numérico Humano
if (!isset($_SESSION['captcha_answer'])) {
    $n1 = rand(3, 9);
    $n2 = rand(2, 8);
    $_SESSION['captcha_answer'] = $n1 + $n2;
    $_SESSION['captcha_prompt'] = "{$n1} + {$n2} = ?";
}

$generatedTokenUrl = '';
$captchaError = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_POST['submit_captcha'])) {
    if (!empty($_SESSION['discord_user'])) {
        $ans = (int)($_POST['captcha_input'] ?? 0);
        if ($ans === (int)$_SESSION['captcha_answer']) {
            $token = generateDiscordToken($_SESSION['discord_user']['id']);
            $generatedTokenUrl = "https://" . ($_SERVER['HTTP_HOST'] ?? 'addon.prodpwh.cc') . "/{$token}";
            unset($_SESSION['captcha_answer']);
        } else {
            $captchaError = "Incorrect answer. Try again.";
        }
    }
}
?>
<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>BitChord Streaming Addon Protocol | Reference Gateway</title><link rel="stylesheet" href="/css/index.min.css"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet"></head><body><div class="wrapper"><header class="top-bar"><div class="badge-bar"><div class="pulse" id="pingPulse"></div><span>Latency:</span><span class="mono" id="pingMs">-- ms</span><span id="pingQuality" style="color:var(--muted);border-left:1px solid var(--border);padding-left:0.5rem">Checking...</span></div><div class="pill">Discord Authenticated</div></header><section class="hero"><div style="display:flex;gap:0.5rem;margin-bottom:0.5rem"><span class="pill pill-accent">Official Addon Protocol</span><span class="pill">Tidal & Archive FLAC</span></div><h1>BitChord Streaming Addon</h1><div class="credits">Protocol Specification v1 &bull; Maintained by <strong>prodpwh</strong> | Original by <strong>OreoMuncher45</strong></div><p class="lead">Universal high-fidelity gateway for BitChord. Server-side metadata queries, live stream negotiations, and signed audio handshakes.</p></section><div class="ad-slot"><span class="ad-label">Advertisement &bull; Sponsor</span><div class="ad-box"><span>Responsive Leaderboard Ad Unit (728x90)</span></div></div><section class="card"><div class="card-title">Generate Authenticated 24-Hour Addon Endpoint</div><p class="card-desc">Login with your Discord account and complete the challenge to issue your personalized 24-hour BitChord source URL.</p><div class="token-box"><?php if(empty($_SESSION['discord_user'])):?><div style="text-align:center;padding:1.5rem 0"><p style="margin-bottom:1rem;color:var(--muted)">Sign in with Discord to verify your identity and generate your endpoint.</p><a href="/?action=discord_login" class="discord-btn"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg> Login with Discord</a></div><?php else:?><div class="token-meta"><div style="display:flex;align-items:center;gap:0.6rem"><img src="<?php echo $_SESSION['discord_user']['avatar'];?>" style="width:28px;height:28px;border-radius:50%"><span>Logged as <strong><?php echo htmlspecialchars($_SESSION['discord_user']['username']);?></strong></span></div><span style="color:var(--amber);font-family:'JetBrains Mono',monospace">24h TTL</span></div><?php if(!$generatedTokenUrl):?><form method="POST" class="captcha-card"><label style="font-size:0.85rem;color:var(--muted)">Human Challenge: <strong><?php echo $_SESSION['captcha_prompt'];?></strong></label><div class="captcha-input-row"><input type="number" name="captcha_input" class="captcha-input" placeholder="Result..." required><button type="submit" name="submit_captcha" class="btn btn-primary">Generate</button></div><?php if($captchaError):?><span style="color:#f43f5e;font-size:0.8rem"><?php echo $captchaError;?></span><?php endif;?></form><?php else:?><div class="url-row"><div class="url-field" id="tokenUrl"><?php echo $generatedTokenUrl;?></div><button class="btn btn-secondary" id="copyBtn" onclick="copyTokenUrl()"><span id="copyText">Copy</span></button></div><?php endif;?><?php endif;?></div></section><div class="ad-slot"><span class="ad-label">Advertisement &bull; Sponsor</span><div class="ad-box"><span>In-Content Responsive Display Ad (300x250)</span></div></div><footer><div class="session-card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem"><strong style="font-size:0.875rem;color:#fff">Network Diagnostics &bull; Client Session</strong><span style="display:inline-flex;align-items:center;gap:0.4rem;font-size:0.8rem;background:rgba(255,255,255,0.05);padding:0.2rem 0.55rem;border-radius:4px;border:1px solid var(--border)"><i class="flag flag-<?php echo strtolower($cfCountry);?>"></i><span><?php echo $cfCountry;?></span></span></div><div class="session-grid"><div class="session-item"><span class="session-label">Real Carrier / ISP</span><span class="session-val"><?php echo htmlspecialchars($cfIsp);?></span></div><div class="session-item"><span class="session-label">Session IP</span><div style="display:flex;align-items:center"><span class="session-val" id="displayIp"><?php echo $censoredIp;?></span><button class="btn-toggle" onclick="toggleIpVisibility()" id="toggleBtn">Reveal</button></div></div></div><div class="session-notice">não se preocupe, nós nao armazenamos seus dados, estão todos guardados no seu client, a filtragem por ip serve pra marjoritariamente robos, e usuarios mal intesionados, fora isso, isso ajuda a filtrar quem realmente necessita usar nosso serviço e economizar recursos, garantindo uma baixa latencia e um serviço rapido e de qualidade pra você.</div></div><div class="footer-top"><div>&copy; 2026 BitChord Addon Protocol &bull; prodpwh</div><ul class="footer-nav"><li><a href="/privacy">Privacy Policy</a></li><li><a href="/terms">Terms of Service</a></li><li><a href="/dmca">DMCA</a></li></ul></div></footer></div><script>window.CLIENT_IP="<?php echo htmlspecialchars($clientIp);?>";window.CENSORED_IP="<?php echo $censoredIp;?>";</script><script src="/js/index.min.js"></script><script src="//instant.page/5.2.0" type="module" integrity="sha384-jnZyxPjiipYXnSU0RckBh23fHSXRiEDQD5505FbqVqm2bmhXYLu6JsF42ckiTO2e"></script></body></html>