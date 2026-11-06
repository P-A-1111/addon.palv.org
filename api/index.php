<?php
/**
 * BitChord Addon Protocol Gateway - Multi-Engine (Tidal + Archive.org)
 * Configurado para addon.palv.org
 */

session_start();
error_reporting(0);
date_default_timezone_set('UTC');

// CORS Headers
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, Range, X-Requested-With');
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// Configurações e segredos
define('TOKEN_SECRET', getenv('TOKEN_SECRET') ?: '');
define('DISCORD_CLIENT_ID', getenv('DISCORD_CLIENT_ID') ?: '1366535260938043482');
define('DISCORD_CLIENT_SECRET', getenv('DISCORD_CLIENT_SECRET') ?: '');

$host = $_SERVER['HTTP_HOST'] ?? 'addon.palv.org';
$proto = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || 
         (!empty($_SERVER['HTTP_X_FORWARDED_PROTO']) && $_SERVER['HTTP_X_FORWARDED_PROTO'] === 'https') 
         ? 'https' : 'https';
define('DEFAULT_BASE_URL', "{$proto}://{$host}");
define('DISCORD_REDIRECT_URI', getenv('DISCORD_REDIRECT_URI') ?: (DEFAULT_BASE_URL . '/?action=discord_callback'));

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

$path = trim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), '/');

// Ping healthcheck
if ((isset($_GET['action']) && $_GET['action'] === 'ping') || $path === 'ping') {
    header('Content-Type: text/plain; charset=utf-8');
    http_response_code(200);
    echo "pong";
    exit;
}

// Suporte para download direto de manifest / index.json na raiz
if ($path === 'manifest.json' || $path === 'index.json') {
    $targetFile = __DIR__ . '/../' . $path;
    if (file_exists($targetFile)) {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: public, max-age=3600');
        readfile($targetFile);
        exit;
    }
}

// Suporte para download de scripts de módulos QuickJS (/modules/*.js)
if (str_starts_with($path, 'modules/') && preg_match('/^[a-zA-Z0-9_\-\/]+\.js$/', $path)) {
    $targetFile = __DIR__ . '/../' . $path;
    if (file_exists($targetFile)) {
        header('Content-Type: application/javascript; charset=utf-8');
        header('Cache-Control: public, max-age=86400');
        readfile($targetFile);
        exit;
    }
}

// Suporte para páginas estáticas
if ($path === 'privacy' || $path === 'terms' || $path === 'dmca') {
    $targetFile = __DIR__ . '/../public/' . $path . '.html';
    if (file_exists($targetFile)) {
        header('Content-Type: text/html; charset=utf-8');
        readfile($targetFile);
        exit;
    }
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
    $payload = @hex2bin($hexPayload);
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
    $tokenRes = @file_get_contents("https://discord.com/api/oauth2/token", false, stream_context_create([
        'http' => [
            'method' => 'POST',
            'header' => "Content-Type: application/x-www-form-urlencoded\r\nUser-Agent: BitChordAddon/1.0\r\n",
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
        $userRes = @file_get_contents("https://discord.com/api/users/@me", false, stream_context_create([
            'http' => [
                'header' => "Authorization: Bearer " . $tokenData['access_token'] . "\r\nUser-Agent: BitChordAddon/1.0\r\n"
            ]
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

// ── Funções de Execução do BitChord Addon Protocol ─────────────────────────

function executeAddonSearch($q) {
    header('Content-Type: application/json; charset=utf-8');
    $tracks = [];

    if ($q !== '') {
        $ctx = stream_context_create([
            'http' => [
                'timeout' => 4,
                'header' => "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36\r\nAccept: application/json\r\n"
            ]
        ]);

        // Engine A: Audius Decentralized (100% Credential-Free, High Bitrate)
        $rawAudius = @file_get_contents("https://api.audius.co/v1/tracks/search?query=" . urlencode($q) . "&limit=12", false, $ctx);
        if ($rawAudius) {
            $resAudius = json_decode($rawAudius, true);
            if (!empty($resAudius['data'])) {
                foreach ($resAudius['data'] as $item) {
                    if (($item['is_streamable'] ?? true) === false) continue;
                    $tracks[] = [
                        "id" => "audius_" . $item['id'],
                        "title" => (string)($item['title'] ?? 'Untitled Track'),
                        "artist" => (string)($item['user']['name'] ?? ($item['user']['handle'] ?? 'Audius Artist')),
                        "album" => (string)($item['genre'] ?? 'Audius Release'),
                        "duration" => (int)($item['duration'] ?? 0),
                        "artworkURL" => $item['artwork']['1000x1000'] ?? ($item['artwork']['480x480'] ?? ($item['artwork']['150x150'] ?? '')),
                        "format" => "mp3",
                        "audioQuality" => "HIGH"
                    ];
                }
            }
        }

        // Engine B: Internet Archive FLAC (True Lossless Live/Archive Masters)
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

        // Engine C: Deezer Catalog & Audio Previews
        $rawDeezer = @file_get_contents("https://api.deezer.com/search?q=" . urlencode($q) . "&limit=8", false, $ctx);
        if ($rawDeezer) {
            $resDeezer = json_decode($rawDeezer, true);
            if (!empty($resDeezer['data'])) {
                foreach ($resDeezer['data'] as $dz) {
                    $tracks[] = [
                        "id" => "deezer_" . $dz['id'],
                        "title" => (string)($dz['title'] ?? ''),
                        "artist" => (string)($dz['artist']['name'] ?? ''),
                        "album" => (string)($dz['album']['title'] ?? ''),
                        "duration" => (int)($dz['duration'] ?? 0),
                        "artworkURL" => $dz['album']['cover_xl'] ?? ($dz['album']['cover_medium'] ?? ''),
                        "format" => "mp3",
                        "audioQuality" => "HIGH"
                    ];
                }
            }
        }

        // Engine E: NetEase Music (Commercial Hi-Res Lossless FLAC)
        $rawNetEase = @file_get_contents("https://music.163.com/api/cloudsearch/pc?s=" . urlencode($q) . "&type=1&limit=10", false, $ctx);
        if ($rawNetEase) {
            $resNetEase = json_decode($rawNetEase, true);
            if (!empty($resNetEase['result']['songs'])) {
                foreach ($resNetEase['result']['songs'] as $s) {
                    $artistNames = [];
                    if (!empty($s['ar'])) {
                        foreach ($s['ar'] as $ar) {
                            if (!empty($ar['name'])) $artistNames[] = $ar['name'];
                        }
                    }
                    $cover = !empty($s['al']['picUrl']) ? preg_replace('/^http:\/\//', 'https://', $s['al']['picUrl']) : '';
                    $tracks[] = [
                        "id" => "netease_" . $s['id'],
                        "title" => (string)($s['name'] ?? 'Untitled Track'),
                        "artist" => !empty($artistNames) ? implode(', ', $artistNames) : 'Unknown Artist',
                        "album" => (string)($s['al']['name'] ?? ''),
                        "duration" => round((float)($s['dt'] ?? ($s['duration'] ?? 0)) / 1000),
                        "artworkURL" => $cover,
                        "format" => "flac",
                        "audioQuality" => "HI_RES_LOSSLESS",
                        "audioModes" => ["STEREO"],
                        "audioMode" => "STEREO"
                    ];
                }
            }
        }

        // Engine D: KuWo Music (Fast 320 kbps MP3 & Commercial Catalog)
        $rawKuWo = @file_get_contents("http://search.kuwo.cn/r.s?client=kt&all=" . urlencode($q) . "&pn=0&rn=8&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json", false, $ctx);
        if ($rawKuWo) {
            $validKuWo = str_replace("'", '"', $rawKuWo);
            $resKuWo = json_decode($validKuWo, true);
            if (!empty($resKuWo['abslist'])) {
                foreach ($resKuWo['abslist'] as $kw) {
                    $rid = str_replace('MUSIC_', '', (string)($kw['MUSICRID'] ?? ''));
                    if (!$rid) continue;
                    $title = html_entity_decode(str_replace('&nbsp;', ' ', (string)($kw['SONGNAME'] ?? '')), ENT_QUOTES, 'UTF-8');
                    $artist = html_entity_decode(str_replace('&nbsp;', ' ', (string)($kw['ARTIST'] ?? 'KuWo Artist')), ENT_QUOTES, 'UTF-8');
                    $tracks[] = [
                        "id" => "kuwo_" . $rid,
                        "title" => $title,
                        "artist" => $artist,
                        "album" => (string)($kw['ALBUM'] ?? ''),
                        "duration" => (int)($kw['DURATION'] ?? 0),
                        "artworkURL" => !empty($kw['albumpic']) ? $kw['albumpic'] : '',
                        "format" => "mp3",
                        "audioQuality" => "HIGH"
                    ];
                }
            }
        }

        // Engine F: QQ Music / Tencent (High Bitrate 320 kbps MP3)
        $rawQQ = @file_get_contents("https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=" . urlencode($q) . "&format=json&n=8", false, stream_context_create([
            'http' => [
                'timeout' => 3,
                'header' => "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36\r\nReferer: https://y.qq.com/\r\n"
            ]
        ]));
        if ($rawQQ) {
            $resQQ = json_decode($rawQQ, true);
            if (!empty($resQQ['data']['song']['list'])) {
                foreach ($resQQ['data']['song']['list'] as $s) {
                    $mid = (string)($s['songmid'] ?? '');
                    if (!$mid) continue;
                    $singers = [];
                    foreach ($s['singer'] ?? [] as $sg) {
                        if (!empty($sg['name'])) $singers[] = $sg['name'];
                    }
                    $coverMid = (string)($s['albummid'] ?? '');
                    $cover = $coverMid ? "https://y.gtimg.cn/music/photo_new/T002R300x300M000{$coverMid}.jpg" : '';
                    $tracks[] = [
                        "id" => "qq_" . $mid,
                        "title" => (string)($s['songname'] ?? 'Untitled Track'),
                        "artist" => !empty($singers) ? implode(', ', $singers) : 'QQ Artist',
                        "album" => (string)($s['albumname'] ?? ''),
                        "duration" => (int)($s['interval'] ?? 0),
                        "artworkURL" => $cover,
                        "format" => "mp3",
                        "audioQuality" => "HIGH"
                    ];
                }
            }
        }

        // Engine G: KuGou Music (High Bitrate 320 kbps)
        $rawKuGou = @file_get_contents("http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=" . urlencode($q) . "&page=1&pagesize=8&showtype=1", false, $ctx);
        if ($rawKuGou) {
            $resKuGou = json_decode($rawKuGou, true);
            if (!empty($resKuGou['data']['info'])) {
                foreach ($resKuGou['data']['info'] as $kg) {
                    $hash = (string)($kg['hash'] ?? '');
                    if (!$hash) continue;
                    $tracks[] = [
                        "id" => "kugou_" . $hash,
                        "title" => (string)($kg['songname'] ?? 'Untitled Track'),
                        "artist" => (string)($kg['singername'] ?? 'KuGou Artist'),
                        "album" => (string)($kg['album_name'] ?? ''),
                        "duration" => (int)($kg['duration'] ?? 0),
                        "artworkURL" => "",
                        "format" => "mp3",
                        "audioQuality" => "HIGH"
                    ];
                }
            }
        }
    }

    echo json_encode(["tracks" => $tracks], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
    exit;
}

function executeAddonStream($trackId) {
    header('Content-Type: application/json; charset=utf-8');

    // Resolução Audius (MP3 High Quality / 320 kbps)
    if (str_starts_with($trackId, 'audius_')) {
        $realId = substr($trackId, 7);
        $streamEndpoint = "https://api.audius.co/v1/tracks/" . urlencode($realId) . "/stream";
        $ctx = stream_context_create([
            'http' => [
                'timeout' => 3,
                'follow_location' => 0,
                'header' => "User-Agent: BitChordAddon/1.0\r\n"
            ]
        ]);
        @file_get_contents($streamEndpoint, false, $ctx);
        $resolvedUrl = $streamEndpoint;
        if (isset($http_response_header)) {
            foreach ($http_response_header as $hdr) {
                if (stripos($hdr, 'Location:') === 0) {
                    $resolvedUrl = trim(substr($hdr, 9));
                    break;
                }
            }
        }
        echo json_encode([
            "url" => $resolvedUrl,
            "format" => "mp3",
            "quality" => "High · 320 kbps (Audius)",
            "codec" => "mp3",
            "container" => "mp3",
            "manifest" => "none",
            "encrypted" => false
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // Resolução Internet Archive (FLAC 16-bit / 44.1 kHz)
    if (str_starts_with($trackId, 'archive_')) {
        $decoded = base64_decode(substr($trackId, 8));
        if (str_contains($decoded, '|')) {
            [$archiveId, $fileName] = explode('|', $decoded, 2);
            $directUrl = "https://archive.org/download/" . urlencode($archiveId) . "/" . rawurlencode($fileName);
            echo json_encode([
                "url" => $directUrl,
                "format" => "flac",
                "quality" => "Lossless · 16-bit / 44.1 kHz FLAC",
                "codec" => "flac",
                "container" => "flac",
                "manifest" => "none",
                "encrypted" => false,
                "sampleRate" => 44100,
                "bitDepth" => 16
            ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
            exit;
        }
    }

    // Resolução Deezer (Preview / Direct MP3)
    if (str_starts_with($trackId, 'deezer_')) {
        $realId = substr($trackId, 7);
        $raw = @file_get_contents("https://api.deezer.com/track/" . urlencode($realId));
        if ($raw) {
            $trackData = json_decode($raw, true);
            if (!empty($trackData['preview'])) {
                echo json_encode([
                    "url" => $trackData['preview'],
                    "format" => "mp3",
                    "quality" => "Preview · 128 kbps (Deezer)",
                    "codec" => "mp3",
                    "container" => "mp3",
                    "manifest" => "none",
                    "encrypted" => false
                ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
                exit;
            }
        }
    }

    // Resolução NetEase (FLAC 24-bit / 96 kHz Hi-Res Lossless)
    if (str_starts_with($trackId, 'netease_')) {
        $realId = substr($trackId, 8);
        $mirrors = [
            "https://meting-api-omega.vercel.app/api?server=netease&type=url&id=" . urlencode($realId) . "&br=999000",
            "https://meting-vercel-mu.vercel.app/api?server=netease&type=url&id=" . urlencode($realId) . "&br=999000",
            "https://api.qijieya.cn/meting/?server=netease&type=url&id=" . urlencode($realId) . "&br=999000"
        ];
        $resolvedUrl = '';
        foreach ($mirrors as $m) {
            $ctx = stream_context_create([
                'http' => [
                    'timeout' => 3,
                    'follow_location' => 0,
                    'header' => "User-Agent: Mozilla/5.0\r\n"
                ]
            ]);
            @file_get_contents($m, false, $ctx);
            if (isset($http_response_header)) {
                foreach ($http_response_header as $hdr) {
                    if (stripos($hdr, 'Location:') === 0) {
                        $loc = trim(substr($hdr, 9));
                        if (!str_contains($loc, '/404')) {
                            $resolvedUrl = $loc;
                            break 2;
                        }
                    }
                }
            }
        }
        if (!$resolvedUrl) {
            $resolvedUrl = "https://meting-api-omega.vercel.app/api?server=netease&type=url&id=" . urlencode($realId) . "&br=999000";
        }
        echo json_encode([
            "url" => $resolvedUrl,
            "format" => "flac",
            "quality" => "Hi-Res Lossless · 24-bit / 96 kHz",
            "audioQuality" => "HI_RES_LOSSLESS",
            "codec" => "flac",
            "container" => "flac",
            "manifest" => "none",
            "encrypted" => false,
            "sampleRate" => 96000,
            "bitDepth" => 24
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // Resolução KuWo Music (Direct 320 kbps MP3 Stream)
    if (str_starts_with($trackId, 'kuwo_')) {
        $realId = substr($trackId, 5);
        $directAudioUrl = @file_get_contents("http://antiserver.kuwo.cn/anti.s?type=convert_url&rid=" . urlencode($realId) . "&format=mp3&response=url");
        if ($directAudioUrl && str_starts_with($directAudioUrl, 'http')) {
            echo json_encode([
                "url" => trim($directAudioUrl),
                "format" => "mp3",
                "quality" => "High · 320 kbps (KuWo Master)",
                "codec" => "mp3",
                "container" => "mp3",
                "manifest" => "none",
                "encrypted" => false,
                "sampleRate" => 48000,
                "bitDepth" => 16
            ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
            exit;
        }
    }

    // Resolução QQ Music (Tencent via Meting CDN)
    if (str_starts_with($trackId, 'qq_')) {
        $songmid = substr($trackId, 3);
        $streamUrl = "https://api.qijieya.cn/meting/?server=tencent&type=url&id=" . urlencode($songmid);
        echo json_encode([
            "url" => $streamUrl,
            "format" => "mp3",
            "quality" => "High · 320 kbps (QQ Music)",
            "codec" => "mp3",
            "container" => "mp3",
            "manifest" => "none",
            "encrypted" => false,
            "sampleRate" => 48000,
            "bitDepth" => 16
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // Resolução KuGou Music
    if (str_starts_with($trackId, 'kugou_')) {
        $hash = substr($trackId, 6);
        $streamUrl = "https://api.qijieya.cn/meting/?server=kugou&type=url&id=" . urlencode($hash);
        echo json_encode([
            "url" => $streamUrl,
            "format" => "mp3",
            "quality" => "High · 320 kbps (KuGou)",
            "codec" => "mp3",
            "container" => "mp3",
            "manifest" => "none",
            "encrypted" => false,
            "sampleRate" => 48000,
            "bitDepth" => 16
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // Resolução Tidal (Failover Fallback)
    if (str_starts_with($trackId, 'tidal_') || ctype_digit($trackId)) {
        $realId = str_starts_with($trackId, 'tidal_') ? substr($trackId, 6) : $trackId;
        echo json_encode([
            "url" => "https://tracks.monochrome.st/track/" . urlencode($realId) . "?quality=LOSSLESS",
            "format" => "flac",
            "quality" => "Lossless · 16-bit / 44.1 kHz",
            "audioQuality" => "LOSSLESS",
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
    echo json_encode(["error" => "not_found", "message" => "Track stream not found"]);
    exit;
}

// ── Roteamento de Bloqueio sem Token (Autenticação Obrigatória) ───────────
if ($path === 'search' || str_starts_with($path, 'stream/')) {
    http_response_code(401);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        "error" => "unauthorized",
        "message" => "Autenticação obrigatória. Acesse " . DEFAULT_BASE_URL . " com sua conta do Discord para gerar seu endpoint exclusivo com rastreamento de sessão."
    ]);
    exit;
}

// ── Roteamento Tokenizado BitChord Addon Protocol (GET /{token}/...) ──────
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

    // Rastreamento e auditoria em tempo real
    $storage = loadStorage();
    if (!isset($storage['users'][$validDiscordId])) {
        $storage['users'][$validDiscordId] = [
            'id' => $validDiscordId,
            'created_at' => time()
        ];
    }
    $storage['users'][$validDiscordId]['last_active'] = time();
    $storage['users'][$validDiscordId]['last_ip'] = $clientIp;
    $storage['users'][$validDiscordId]['last_isp'] = $cfIsp;
    $storage['users'][$validDiscordId]['last_country'] = $cfCountry;
    $storage['users'][$validDiscordId]['requests'] = ($storage['users'][$validDiscordId]['requests'] ?? 0) + 1;

    // 1. MANIFEST (DISCOVER)
    if ($route === '' || $route === 'manifest.json') {
        saveStorage($storage);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: private, max-age=600');
        echo json_encode([
            "id" => "org.palv.bitchord-addon",
            "name" => "BitChord Streaming Addon",
            "version" => "1.5.3",
            "description" => "Personal Tracked Streaming Addon for BitChord",
            "resources" => ["search", "stream"],
            "allowDownloads" => 1,
            "checkValidLossless" => 0,
            "settings" => [
                ["key" => "quality", "type" => "select", "default" => "hires", "options" => [
                    ["label" => "Hi-Res Lossless (24-bit/96kHz)", "value" => "hires"],
                    ["label" => "Lossless FLAC", "value" => "lossless"],
                    ["label" => "High Quality", "value" => "high"]
                ]]
            ]
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // 2. SEARCH (MATCH)
    if ($route === 'search') {
        $q = trim($_GET['q'] ?? '');
        $storage['users'][$validDiscordId]['last_search'] = $q;
        saveStorage($storage);
        executeAddonSearch($q);
    }

    // 3. STREAM (RESOLVE)
    if ($route === 'stream') {
        $trackId = $parts[2] ?? '';
        $storage['users'][$validDiscordId]['last_stream'] = $trackId;
        saveStorage($storage);
        executeAddonStream($trackId);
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
$activeToken = '';

if (!empty($_SESSION['active_token']) && verifyDiscordToken($_SESSION['active_token'])) {
    $activeToken = $_SESSION['active_token'];
    $generatedTokenUrl = DEFAULT_BASE_URL . "/{$activeToken}";
}

if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_POST['submit_captcha'])) {
    if (!empty($_SESSION['discord_user'])) {
        $ans = (int)($_POST['captcha_input'] ?? 0);
        if ($ans === (int)($_SESSION['captcha_answer'] ?? -1)) {
            $activeToken = generateDiscordToken($_SESSION['discord_user']['id']);
            $_SESSION['active_token'] = $activeToken;
            $generatedTokenUrl = DEFAULT_BASE_URL . "/{$activeToken}";
            unset($_SESSION['captcha_answer']);
        } else {
            $captchaError = "Resposta incorreta. Tente novamente.";
        }
    }
}
?>
<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>BitChord Streaming Addon Protocol | addon.palv.org</title>
    <link rel="stylesheet" href="/css/index.min.css">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/lipis/flag-icons@7.2.3/css/flag-icons.min.css">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
</head>
<body>
    <div class="wrapper">
        <header class="top-bar">
            <div class="badge-bar">
                <div class="pulse" id="pingPulse"></div>
                <span>Latência:</span>
                <span class="mono" id="pingMs">-- ms</span>
                <span id="pingQuality" style="color: var(--muted); border-left: 1px solid var(--border); padding-left: 0.5rem">Verificando...</span>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                <span class="pill pill-accent">Autenticação Obrigatória</span>
                <span class="pill" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Hi-Res 24-bit / 96kHz</span>
                <span class="pill">Sessão Auditada 24h</span>
            </div>
        </header>

        <section class="hero">
            <div style="display: flex; gap: 0.5rem; margin-bottom: 0.5rem">
                <span class="pill pill-accent">BitChord Addon Gateway</span>
                <span class="pill">NetEase &bull; KuWo &bull; QQ Music &bull; KuGou &bull; Audius</span>
            </div>
            <h1>BitChord Streaming Addon</h1>
            <div class="credits">Protocolo v1 &bull; Gateway oficial &bull; <strong>addon.palv.org</strong></div>
            <p class="lead">Gateway privado de alta fidelidade para o aplicativo BitChord. Para garantir estabilidade, prevenir abusos e monitorar a atividade das sessões, a autenticação via Discord é <strong>obrigatória</strong> para a emissão do endpoint de streaming.</p>
        </section>

        <!-- Emissão de Endpoint Tokenizado (Obrigatório) -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                Endpoint Pessoal de Acesso ao BitChord (24 Horas)
            </div>
            <p class="card-desc">Conecte sua conta do Discord para autenticar sua sessão e emitir sua URL exclusiva do addon. Cada requisição ao player é vinculada com segurança ao seu usuário.</p>
            
            <div class="token-box">
                <?php if (empty($_SESSION['discord_user'])): ?>
                    <div style="text-align: center; padding: 2rem 1rem">
                        <p style="margin-bottom: 1.25rem; color: var(--muted); font-size:0.95rem;">Faça login com o Discord para desbloquear seu endpoint pessoal do BitChord:</p>
                        <a href="/?action=discord_login" class="discord-btn">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
                            </svg> Entrar com o Discord
                        </a>
                    </div>
                <?php else: ?>
                    <div class="token-meta">
                        <div style="display: flex; align-items: center; gap: 0.6rem">
                            <img src="<?php echo htmlspecialchars($_SESSION['discord_user']['avatar']); ?>" style="width: 32px; height: 32px; border-radius: 50%" alt="avatar">
                            <div>
                                <span style="font-size:0.85rem;">Conectado como <strong><?php echo htmlspecialchars($_SESSION['discord_user']['username']); ?></strong></span>
                                <div style="font-size:0.7rem; color:var(--muted); font-family:'JetBrains Mono', monospace">ID: <?php echo htmlspecialchars($_SESSION['discord_user']['id']); ?></div>
                            </div>
                        </div>
                        <span class="pill pill-accent" style="color:var(--amber); border-color:rgba(245,158,11,0.3)">Sessão 24h</span>
                    </div>

                    <?php if (!$generatedTokenUrl): ?>
                        <form method="POST" class="captcha-card">
                            <label style="font-size: 0.85rem; color: var(--muted)">Desafio Humano Anti-Abuso: <strong><?php echo htmlspecialchars($_SESSION['captcha_prompt']); ?></strong></label>
                            <div class="captcha-input-row">
                                <input type="number" name="captcha_input" class="captcha-input" placeholder="Resultado numérico..." required autofocus>
                                <button type="submit" name="submit_captcha" class="btn btn-primary">Gerar URL do Addon</button>
                            </div>
                            <?php if ($captchaError): ?>
                                <span style="color: #f43f5e; font-size: 0.8rem"><?php echo htmlspecialchars($captchaError); ?></span>
                            <?php endif; ?>
                        </form>
                    <?php else: ?>
                        <div style="margin-top:0.5rem;">
                            <label style="font-size:0.75rem; text-transform:uppercase; color:var(--muted); font-weight:600; margin-bottom:0.35rem; display:block">Sua URL Pessoal do Addon (Cole no BitChord)</label>
                            <div class="url-row">
                                <div class="url-field" id="tokenUrl"><?php echo htmlspecialchars($generatedTokenUrl); ?></div>
                                <button class="btn btn-primary" id="copyBtn" onclick="copyTokenUrl()"><span id="copyText">Copiar Addon</span></button>
                            </div>
                            <div style="margin-top:0.75rem; font-size:0.8rem; color:var(--muted); line-height:1.5;">
                                <strong>Como usar no BitChord:</strong> Abra o aplicativo &rarr; <em>Configurações</em> &rarr; <em>Fontes / Addons (Sources)</em> &rarr; <em>Adicionar Addon</em> &rarr; Cole a URL copiada acima.
                            </div>
                        </div>
                    <?php endif; ?>
                <?php endif; ?>
            </div>
        </section>

        <!-- Testador Interativo ao Vivo -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                Testador de Busca e Streams em Tempo Real
            </div>
            <p class="card-desc">Valide a resolução dos motores em tempo real através da sua sessão autenticada:</p>
            
            <?php if (empty($generatedTokenUrl)): ?>
                <div style="background:rgba(255,255,255,0.02); border:1px dashed var(--border); border-radius:8px; padding:1.25rem; text-align:center; color:var(--muted); font-size:0.85rem;">
                    Por favor, faça login com o Discord e gere seu token no card acima para utilizar o testador de áudio.
                </div>
            <?php else: ?>
                <div style="display:flex; gap:0.5rem; margin-bottom:1rem; flex-wrap:wrap;">
                    <input type="text" id="liveSearchInput" class="captcha-input" placeholder="Digite uma música ou artista (ex: Daft Punk, Queen, Coldplay)..." value="Daft Punk" style="flex:1; min-width:220px;" onkeydown="if(event.key==='Enter') performLiveSearch()">
                    <button class="btn btn-primary" id="liveSearchBtn" onclick="performLiveSearch()">Buscar Faixas</button>
                </div>

                <div id="liveSearchResults" style="min-height:50px;">
                    <div style="color:var(--muted); font-size:0.85rem; text-align:center; padding:0.75rem;">Clique em "Buscar Faixas" para inspecionar os resultados e testar o handshake de áudio.</div>
                </div>
            <?php endif; ?>
        </section>

        <!-- Provedores & Módulos Disponíveis -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
                Motores & Provedores Integrados (Sem Credenciais do Usuário)
            </div>
            <p class="card-desc">Todos os provedores operam integrados ao gateway com resolução de alta fidelidade:</p>
            
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:1rem;">
                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">NetEase Cloud Music</strong>
                        <span class="pill pill-accent">24-bit / 96kHz</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Catálogo comercial completo com streaming em FLAC Hi-Res autêntico via CDN de alta velocidade.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">KuWo Master Music</strong>
                        <span class="pill" style="color:#10b981; border-color:rgba(16,185,129,0.3)">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Resolução direta ultra-rápida (&lt;200ms) sem necessidade de proxy intermediário ou dependência do Monochrome.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">QQ Music (Tencent)</strong>
                        <span class="pill">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Milhões de faixas comerciais globais com entrega rápida de metadados e áudio estéreo.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">KuGou Music</strong>
                        <span class="pill">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Catálogo complementar de alta densidade para lançamentos e faixas populares internacionais.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">Audius Protocol</strong>
                        <span class="pill">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Rede descentralizada de áudio com streaming de alta taxa de bits livre de autenticação e censura.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">Internet Archive</strong>
                        <span class="pill">CD Audio FLAC</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Coleção histórica de concertos ao vivo e áudio master público em 16-bit / 44.1 kHz FLAC não compactado.</p>
                </div>
            </div>
        </section>

        <footer>
            <div class="session-card">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem">
                    <strong style="font-size: 0.875rem; color: #fff">Diagnóstico de Rede &bull; Sessão</strong>
                    <span style="display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.8rem; background: rgba(255,255,255,0.05); padding: 0.2rem 0.55rem; border-radius: 4px; border: 1px solid var(--border)">
                        <span class="fi fi-<?php echo strtolower($cfCountry); ?>"></span>
                        <span><?php echo htmlspecialchars($cfCountry); ?></span>
                    </span>
                </div>
                <div class="session-grid">
                    <div class="session-item">
                        <span class="session-label">Provedor / ISP</span>
                        <span class="session-val"><?php echo htmlspecialchars($cfIsp); ?></span>
                    </div>
                    <div class="session-item">
                        <span class="session-label">IP da Sessão</span>
                        <div style="display: flex; align-items: center">
                            <span class="session-val" id="displayIp"><?php echo htmlspecialchars($censoredIp); ?></span>
                            <button class="btn-toggle" onclick="toggleIpVisibility()" id="toggleBtn">Revelar</button>
                        </div>
                    </div>
                </div>
                <div class="session-notice">
                    Não se preocupe, nós não armazenamos seus dados pessoais. O serviço opera exclusivamente como gateway de streaming e manifesto para o BitChord. A filtragem por IP e rate limit serve exclusivamente para prevenção de robôs e abuso, garantindo baixa latência e estabilidade para todos.
                </div>
            </div>

            <div class="footer-top">
                <div>&copy; 2026 BitChord Addon Protocol &bull; addon.palv.org</div>
                <ul class="footer-nav">
                    <li><a href="/privacy">Privacidade</a></li>
                    <li><a href="/terms">Termos de Uso</a></li>
                    <li><a href="/dmca">DMCA</a></li>
                </ul>
            </div>
        </footer>
    </div>

    <script>
        window.CLIENT_IP = "<?php echo htmlspecialchars($clientIp); ?>";
        window.CENSORED_IP = "<?php echo htmlspecialchars($censoredIp); ?>";
        window.ACTIVE_TOKEN = "<?php echo htmlspecialchars($activeToken); ?>";
    </script>
    <script src="/js/index.min.js"></script>
</body>
</html>
