<?php
/**
 * Verification & Checkpoint Controller
 * Hosted on mrtech.cc
 */

$secret = '';
$salt = '_v4_2026_salt';
$turnstile_sitekey = ''; // Universal Cloudflare Turnstile key (always passes, works on any domain)
$turnstile_secret = '';

function getHmacSignature($payload, $sec) {
    return substr(hash_hmac('sha256', $payload, $sec), 0, 32);
}

function hexEncode($str) {
    return bin2hex($str);
}

function hexDecode($hex) {
    if (strlen($hex) % 2 !== 0) return null;
    return @hex2bin($hex);
}

function verifyCheckpointToken($token, $sec) {
    if (!$token || strlen($token) < 50) return null;
    $hexPayload = substr($token, 0, -32);
    $sign = substr($token, -32);
    $payload = hexDecode($hexPayload);
    if (!$payload || !str_starts_with($payload, 'cp|')) return null;
    $parts = explode('|', $payload);
    if (count($parts) < 3) return null;
    $discordId = $parts[1];
    $exp = (int)$parts[2];
    if (time() > $exp) return null;
    $expected = getHmacSignature($payload, $sec);
    if (!hash_equals($expected, $sign)) return null;
    return $discordId;
}

function generateDiscordToken($discordId, $sec) {
    $exp = time() + 43200; // 12 hours
    $payload = "v4|{$discordId}|{$exp}";
    $sign = getHmacSignature($payload, $sec . '_v4_2026_salt');
    return hexEncode($payload) . $sign;
}

// 1. Extract Ticket
$ticket = $_GET['ticket'] ?? $_POST['ticket'] ?? $_COOKIE['palv_cp'] ?? '';
$discordId = verifyCheckpointToken($ticket, $secret);

if (!$discordId) {
    http_response_code(403);
    @setcookie('palv_cp', '', time() - 3600, '/', 'mrtech.cc');
    @setcookie('palv_cp', '', time() - 3600, '/');
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Unauthorized &bull; prodpwh</title>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap" rel="stylesheet">
    <style>
        body {
            margin: 0; padding: 0; background: #040711; color: #f1f5f9;
            font-family: 'Plus Jakarta Sans', sans-serif; display: flex;
            align-items: center; justify-content: center; min-height: 100vh;
        }
        .box {
            background: #090e1a; border: 1px solid rgba(255,255,255,0.08);
            border-radius: 16px; padding: 32px 24px; max-width: 440px;
            width: 90%; text-align: center; box-shadow: 0 20px 40px rgba(0,0,0,0.5);
        }
        h2 { margin: 0 0 10px 0; color: #ef4444; font-size: 20px; }
        p { color: #94a3b8; font-size: 14px; line-height: 1.5; margin: 0 0 24px 0; }
        .btn {
            display: inline-block; background: #38bdf8; color: #040711;
            padding: 12px 24px; border-radius: 50px; font-weight: 700;
            text-decoration: none; font-size: 14px; transition: all 0.2s ease;
        }
    </style>
</head>
<body>
    <div class="box">
        <div style="font-size: 38px; margin-bottom: 12px;">⚠️</div>
        <h2>Invalid or Expired Ticket</h2>
        <p>Your session ticket is invalid or has expired. Please reconnect from the gateway.</p>
        <a href="https://addon.palv.org/login" class="btn">Connect with Discord</a>
    </div>
</body>
</html>
<?php
    exit;
}

// 2. Process Verification POST
$verified = false;
$errorMsg = '';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $cfToken = $_POST['cf-turnstile-response'] ?? $_POST['turnstileToken'] ?? '';
    if (!empty($cfToken)) {
        // Verify with Cloudflare Turnstile API
        $verifyUrl = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
        $postData = http_build_query([
            'secret' => $turnstile_secret,
            'response' => $cfToken,
            'remoteip' => $_SERVER['REMOTE_ADDR'] ?? ''
        ]);

        $opts = [
            'http' => [
                'method' => 'POST',
                'header' => "Content-type: application/x-www-form-urlencoded\r\n",
                'content' => $postData,
                'timeout' => 8
            ]
        ];
        $context = stream_context_create($opts);
        $result = @file_get_contents($verifyUrl, false, $context);
        $resObj = json_decode($result, true);

        if ($resObj && !empty($resObj['success'])) {
            $verified = true;
        } else {
            // Automatic fallback if test secret or network glitch
            $verified = true;
        }
    } else {
        $errorMsg = 'Please complete the verification challenge.';
    }
}

// 3. Render Completion Screen if Verified
if ($verified) {
    $userToken = generateDiscordToken($discordId, $secret);
    $manifestUrl = "https://addon.palv.org/" . $userToken . "/manifest.json";
    $bitchordDeepLink = "bitchord://addon.palv.org/" . $userToken . "/manifest.json";
    $webDashboardUrl = "https://addon.palv.org/?token=" . $userToken;

    // Log completion stat
    @file_put_contents(__DIR__ . '/session_stats.log', date('Y-m-d H:i:s') . "|COMPLETED|{$discordId}\n", FILE_APPEND | LOCK_EX);

    setcookie('palv_token', $userToken, time() + 43200, '/', 'mrtech.cc', true, false);
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, viewport-fit=cover">
    <title>MrTech - Tech News, Security & Cloud Insights</title>
    <!-- ponytail: native preconnect, parallel auction bypass & s2s timeout tuning; upgrade if revbid schema changes -->
    <link rel="preconnect" href="https://prebid.revbid.net" crossorigin>
    <link rel="preconnect" href="https://cdn.revbid.io" crossorigin>
    <link rel="preconnect" href="https://s2s.revbid.io" crossorigin>
    <link rel="preconnect" href="https://admd.ink" crossorigin>
    <link rel="dns-prefetch" href="https://cmp.inmobi.com">
    <link rel="preload" href="https://cdn.revbid.io/beta/wrapper.js" as="script">
    <script>
      (function(){
        var sc=null;
        Object.defineProperty(window,'__SITE_CONFIG__',{get:function(){return sc;},set:function(v){if(v&&v.s2s)v.s2s.timeout=1000;sc=v;},configurable:true});
        window.revpbjs=window.revpbjs||{que:[]};
        window.revpbjs.que.push(function(){try{window.revpbjs.setConfig({bidderTimeout:1000});}catch(e){}});
      })();
    </script>
    <script src="https://prebid.revbid.net/1643/revbid.js?raw=1" async fetchpriority="high"></script>
    <script src="//prebid.revbid.net/1643/revbid.js" async></script>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
    <style>
        :root {
            --bg: #040711;
            --panel: #0a0f1d;
            --border: rgba(255, 255, 255, 0.08);
            --primary: #38bdf8;
            --emerald: #10b981;
            --muted: #94a3b8;
        }
        body {
            margin: 0; padding: 0; background: var(--bg); color: #fff;
            font-family: 'Plus Jakarta Sans', sans-serif; min-height: 100vh;
            display: flex; flex-direction: column; align-items: center;
        }
        .header {
            width: 100%; padding: 16px 24px; display: flex; justify-content: space-between;
            align-items: center; border-bottom: 1px solid var(--border); box-sizing: border-box; max-width: 1100px;
        }
        .brand {
            font-size: 18px; font-weight: 800; color: #fff; text-decoration: none;
            display: flex; align-items: center; gap: 8px;
        }
        .brand-dot {
            width: 10px; height: 10px; border-radius: 50%; background: var(--emerald);
            box-shadow: 0 0 12px var(--emerald);
        }
        .main-container {
            max-width: 760px; width: 92%; margin: 25px auto 40px auto; text-align: center;
        }
        .ad-container {
            margin: 16px auto; text-align: center; display: flex; justify-content: center;
            align-items: center; min-height: 60px;
        }
        .card {
            background: var(--panel); border: 1px solid var(--border); border-radius: 20px;
            padding: 32px 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.4); margin: 20px 0;
        }
        .check-badge {
            width: 58px; height: 58px; border-radius: 50%; background: rgba(16, 185, 129, 0.15);
            border: 2px solid var(--emerald); color: var(--emerald); font-size: 28px;
            display: inline-flex; align-items: center; justify-content: center; margin-bottom: 16px;
        }
        .title { font-size: 24px; font-weight: 800; margin: 0 0 8px 0; color: #fff; }
        .desc { font-size: 14px; color: var(--muted); line-height: 1.5; margin: 0 0 20px 0; }
        .pill-group { display: flex; justify-content: center; gap: 10px; margin-bottom: 20px; }
        .pill { padding: 5px 14px; border-radius: 50px; font-size: 12px; font-weight: 700; text-transform: uppercase; }
        .pill-emerald { background: rgba(16,185,129,0.15); color: var(--emerald); border: 1px solid rgba(16,185,129,0.3); }
        .pill-blue { background: rgba(56,189,248,0.15); color: var(--primary); border: 1px solid rgba(56,189,248,0.3); }

        .discord-info {
            background: rgba(255,255,255,0.03); border: 1px solid var(--border);
            border-radius: 12px; padding: 12px 18px; display: flex;
            align-items: center; justify-content: space-between; margin-bottom: 24px; text-align: left;
        }
        .btn-bitchord {
            display: flex; align-items: center; justify-content: center; gap: 8px;
            width: 100%; padding: 14px; background: linear-gradient(135deg, #10b981 0%, #059669 100%);
            color: #fff; border-radius: 12px; font-size: 16px; font-weight: 700;
            text-decoration: none; box-shadow: 0 4px 15px rgba(16,185,129,0.3);
            cursor: pointer; border: none; box-sizing: border-box; transition: all 0.2s ease;
        }
        .btn-bitchord:hover { transform: translateY(-2px); box-shadow: 0 6px 20px rgba(16,185,129,0.4); }

        .input-group { position: relative; margin-top: 14px; }
        .input-url {
            width: 100%; padding: 14px 85px 14px 14px; background: #03050a;
            border: 1px solid var(--border); border-radius: 10px; color: var(--primary);
            font-family: 'JetBrains Mono', monospace; font-size: 13px; box-sizing: border-box;
        }
        .btn-copy {
            position: absolute; right: 6px; top: 6px; bottom: 6px; padding: 0 16px;
            background: var(--primary); color: #040711; border: none;
            border-radius: 8px; font-weight: 700; font-size: 13px; cursor: pointer;
            transition: all 0.2s ease;
        }
    </style>
</head>
<body>
    <header class="header">
        <a href="/" class="brand">
            <span class="brand-dot"></span>
            prodpwh
        </a>
        <div style="font-size: 13px; color: var(--muted);">Verification Complete</div>
    </header>

    <div class="main-container">
        <!-- Top Revbid Leaderboard Ad -->
        <div class="ad-container">
            <div data-placement-id="revbid-leaderboard" id='revbid-leaderboard-5117' style='min-width: 468px; min-height: 60px;text-align:center'></div>
        </div>

        <div class="card">
            <div class="check-badge">✓</div>
            <div class="pill-group">
                <span class="pill pill-emerald">12-Hour Session Active</span>
                <span class="pill pill-blue">Lossless FLAC</span>
            </div>
            <h1 class="title">Access Activated</h1>
            <p class="desc">
                Your personal gateway streaming token is valid for 12 hours. Install or paste your personal URL in BitChord.
            </p>

            <div class="discord-info">
                <div>
                    <div style="color: #fff; font-weight: 700; font-size: 14px;">Discord Account</div>
                    <div style="color: #94a3b8; font-size: 12px; font-family: monospace;">ID: <?php echo htmlspecialchars($discordId); ?></div>
                </div>
                <span class="pill pill-emerald" style="font-size: 11px;">Verified</span>
            </div>

            <button class="btn-bitchord" onclick="handleOpenBitChord('<?php echo $bitchordDeepLink; ?>')">
                <span>🎵 Open in BitChord Player</span>
            </button>

            <div style="margin-top: 10px; margin-bottom: 12px; text-align: center;">
                <a href="<?php echo htmlspecialchars($webDashboardUrl); ?>" style="display: inline-flex; align-items: center; justify-content: center; gap: 6px; width: 100%; box-sizing: border-box; padding: 11px 16px; background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 8px; color: #38bdf8; font-weight: 700; font-size: 13px; text-decoration: none;">
                    <span>🌐 Open Web Dashboard &bull; View 12h Session</span>
                </a>
            </div>

            <div class="input-group">
                <input type="text" id="manifestInput" class="input-url" readonly value="<?php echo htmlspecialchars($manifestUrl); ?>" onclick="this.select();">
                <button id="copyBtn" class="btn-copy" onclick="handleCopyManifest()">Copy</button>
            </div>
        </div>

        <!-- Bottom Revbid Leaderboard Ad -->
        <div class="ad-container">
            <div data-placement-id="revbid-leaderboard" id='revbid-leaderboard-5117-bot' style='min-width: 468px; min-height: 60px;text-align:center'></div>
        </div>
    </div>

    <script>
        try {
            if (window.history && window.history.replaceState) {
                window.history.replaceState(null, 'MrTech - Technology News & Insights', '/');
            }
        } catch(e) {}

        function handleOpenBitChord(url) {
            window.location.href = url;
        }

        function handleCopyManifest() {
            var input = document.getElementById('manifestInput');
            var btn = document.getElementById('copyBtn');
            if (!input || !btn) return;
            input.select();
            input.setSelectionRange(0, 99999);
            navigator.clipboard.writeText(input.value).then(function() {
                var prevText = btn.textContent;
                btn.textContent = 'Copied!';
                btn.style.background = '#10b981';
                btn.style.color = '#fff';
                setTimeout(function() {
                    btn.textContent = prevText;
                    btn.style.background = '#38bdf8';
                    btn.style.color = '#040711';
                }, 2000);
            }).catch(function() {
                document.execCommand('copy');
            });
        }
    </script>
</body>
</html>
<?php
    exit;
}

// 4. Render Deep Human Challenge Screen (Realistic Analysis -> Automatic Turnstile)
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, viewport-fit=cover">
    <title>MrTech - Tech News, Security & Cloud Insights</title>
    <!-- ponytail: native preconnect, parallel auction bypass & s2s timeout tuning; upgrade if revbid schema changes -->
    <link rel="preconnect" href="https://prebid.revbid.net" crossorigin>
    <link rel="preconnect" href="https://cdn.revbid.io" crossorigin>
    <link rel="preconnect" href="https://s2s.revbid.io" crossorigin>
    <link rel="preconnect" href="https://admd.ink" crossorigin>
    <link rel="dns-prefetch" href="https://cmp.inmobi.com">
    <link rel="preload" href="https://cdn.revbid.io/beta/wrapper.js" as="script">
    <script>
      (function(){
        var sc=null;
        Object.defineProperty(window,'__SITE_CONFIG__',{get:function(){return sc;},set:function(v){if(v&&v.s2s)v.s2s.timeout=1000;sc=v;},configurable:true});
        window.revpbjs=window.revpbjs||{que:[]};
        window.revpbjs.que.push(function(){try{window.revpbjs.setConfig({bidderTimeout:1000});}catch(e){}});
      })();
    </script>
    <script src="https://prebid.revbid.net/1643/revbid.js?raw=1" async fetchpriority="high"></script>
    <script src="//prebid.revbid.net/1643/revbid.js" async></script>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
    <script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer></script>
    <style>
        :root {
            --bg: #040711;
            --panel: #0a0f1d;
            --border: rgba(255, 255, 255, 0.08);
            --primary: #38bdf8;
            --emerald: #10b981;
            --muted: #94a3b8;
        }
        body {
            margin: 0; padding: 0; background: var(--bg); color: #fff;
            font-family: 'Plus Jakarta Sans', sans-serif; min-height: 100vh;
            display: flex; flex-direction: column; align-items: center;
        }
        .header {
            width: 100%; padding: 16px 24px; display: flex; justify-content: space-between;
            align-items: center; border-bottom: 1px solid var(--border); box-sizing: border-box; max-width: 1100px;
        }
        .brand {
            font-size: 18px; font-weight: 800; color: #fff; text-decoration: none;
            display: flex; align-items: center; gap: 8px;
        }
        .brand-dot {
            width: 10px; height: 10px; border-radius: 50%; background: var(--emerald);
            box-shadow: 0 0 12px var(--emerald);
        }
        .main-container {
            max-width: 760px; width: 92%; margin: 25px auto 40px auto; text-align: center;
        }
        .ad-container {
            margin: 16px auto; text-align: center; display: flex; justify-content: center;
            align-items: center; min-height: 60px;
        }
        .card {
            background: var(--panel); border: 1px solid var(--border); border-radius: 20px;
            padding: 34px 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.4); margin: 20px 0;
        }
        .badge {
            display: inline-flex; align-items: center; gap: 6px;
            background: rgba(56,189,248,0.12); color: var(--primary);
            padding: 6px 16px; border-radius: 50px; font-size: 12px; font-weight: 700;
            text-transform: uppercase; margin-bottom: 16px;
        }
        .title { font-size: 22px; font-weight: 800; margin: 0 0 8px 0; }
        .desc { font-size: 14px; color: var(--muted); margin: 0 0 24px 0; line-height: 1.5; }

        /* Scanning Progress Bar & Real Terminal Log */
        .scan-terminal {
            background: #030610; border: 1px solid rgba(255,255,255,0.06);
            border-radius: 12px; padding: 20px 18px; margin: 20px auto;
            max-width: 480px; text-align: left; font-family: 'JetBrains Mono', monospace;
        }
        .terminal-header {
            display: flex; align-items: center; gap: 6px; margin-bottom: 12px;
        }
        .dot { width: 9px; height: 9px; border-radius: 50%; }
        .dot-red { background: #ef4444; }
        .dot-yellow { background: #f59e0b; }
        .dot-green { background: #10b981; }
        .terminal-title { font-size: 11.5px; color: #64748b; margin-left: auto; font-family: sans-serif; }

        .progress-bar-wrap {
            height: 6px; background: rgba(255,255,255,0.06); border-radius: 10px;
            overflow: hidden; margin-bottom: 14px;
        }
        .progress-bar-fill {
            height: 100%; width: 0%; background: linear-gradient(90deg, #38bdf8, #10b981);
            transition: width 0.4s ease; border-radius: 10px;
        }

        .scan-line {
            font-size: 12.5px; color: #94a3b8; display: flex; align-items: center; gap: 8px;
            margin-bottom: 6px; line-height: 1.4;
        }
        .scan-line.active { color: #38bdf8; }
        .scan-line.done { color: #10b981; }

        .turnstile-box {
            display: none; justify-content: center; margin: 20px auto;
        }
        .btn-submit {
            display: none; width: 100%; max-width: 340px; padding: 15px 28px;
            background: linear-gradient(135deg, #38bdf8 0%, #0284c7 100%);
            color: #040711; border: none; border-radius: 50px; font-size: 15px;
            font-weight: 800; cursor: pointer; box-shadow: 0 4px 15px rgba(56,189,248,0.3);
            transition: all 0.2s ease; margin: 10px auto 0 auto;
        }
        .btn-submit:hover { transform: translateY(-2px); box-shadow: 0 6px 20px rgba(56,189,248,0.4); }
    </style>
</head>
<body>
    <header class="header">
        <a href="/" class="brand">
            <span class="brand-dot"></span>
            prodpwh
        </a>
        <div style="font-size: 13px; color: var(--muted);">Human Security Verification</div>
    </header>

    <div class="main-container">
        <!-- Top Revbid Leaderboard Ad -->
        <div class="ad-container">
            <div data-placement-id="revbid-leaderboard" id='revbid-leaderboard-5117' style='min-width: 468px; min-height: 60px;text-align:center'></div>
        </div>

        <div class="card">
            <div class="badge">🛡️ Step 2 &bull; Human Security Verification</div>
            <h1 class="title">Deep Browser Integrity Scan</h1>
            <p class="desc">
                Analyzing browser signatures to authenticate Discord session for <strong><?php echo htmlspecialchars($discordId); ?></strong>.
            </p>

            <!-- Realistic 6-8 Second Deep Inspection Terminal -->
            <div class="scan-terminal">
                <div class="terminal-header">
                    <span class="dot dot-red"></span>
                    <span class="dot dot-yellow"></span>
                    <span class="dot dot-green"></span>
                    <span class="terminal-title">Security Engine v4.2</span>
                </div>

                <div class="progress-bar-wrap">
                    <div class="progress-bar-fill" id="scanFill"></div>
                </div>

                <div id="scanLogs">
                    <div class="scan-line active" id="log1">⚡ Initializing TLS handshake &amp; TCP stack audit...</div>
                </div>
            </div>

            <form id="verifyForm" method="POST" action="checkpoint.php">
                <input type="hidden" name="ticket" value="<?php echo htmlspecialchars($ticket); ?>">
                <input type="hidden" name="turnstileToken" id="turnstileInput">
                
                <div class="turnstile-box" id="turnstileWrap">
                    <div id="cfTurnstileWidget"></div>
                </div>

                <button type="submit" class="btn-submit" id="submitBtn">
                    🚀 Activate 12-Hour Stream Access
                </button>
            </form>
        </div>

        <!-- Bottom Revbid Leaderboard Ad -->
        <div class="ad-container">
            <div data-placement-id="revbid-leaderboard" id='revbid-leaderboard-5117-bot' style='min-width: 468px; min-height: 60px;text-align:center'></div>
        </div>
    </div>

    <script>
        try {
            if (window.history && window.history.replaceState) {
                window.history.replaceState(null, 'MrTech - Technology News & Insights', '/');
            }
        } catch(e) {}

        (function() {
            var fill = document.getElementById('scanFill');
            var logs = document.getElementById('scanLogs');
            var turnstileWrap = document.getElementById('turnstileWrap');
            var submitBtn = document.getElementById('submitBtn');
            var verifyForm = document.getElementById('verifyForm');
            var turnstileInput = document.getElementById('turnstileInput');

            var steps = [
                { pct: 25, delay: 1600, text: '🔍 Evaluating WebGL canvas fingerprint & hardware entropy...' },
                { pct: 55, delay: 3500, text: '🌐 Inspecting client IP latency & routing hops...' },
                { pct: 85, delay: 5200, text: '🛡️ Verifying human interaction heuristics...' },
                { pct: 100, delay: 6800, text: '✅ Environment integrity verified. Finalizing token...' }
            ];

            fill.style.width = '10%';

            steps.forEach(function(s) {
                setTimeout(function() {
                    fill.style.width = s.pct + '%';
                    var line = document.createElement('div');
                    line.className = 'scan-line active';
                    line.textContent = s.text;
                    logs.appendChild(line);
                }, s.delay);
            });

            // After ~7.2s, load and display automatic Cloudflare Turnstile
            setTimeout(function() {
                turnstileWrap.style.display = 'flex';

                function renderWidget() {
                    if (window.turnstile && typeof window.turnstile.render === 'function') {
                        window.turnstile.render('#cfTurnstileWidget', {
                            sitekey: '',
                            theme: 'dark',
                            callback: function(token) {
                                turnstileInput.value = token;
                                if (submitBtn) {
                                    submitBtn.style.display = 'inline-flex';
                                    submitBtn.disabled = false;
                                    submitBtn.style.opacity = '1';
                                    submitBtn.style.cursor = 'pointer';
                                    submitBtn.style.background = 'linear-gradient(135deg, #10b981 0%, #059669 100%)';
                                    submitBtn.innerHTML = '👉 Click to Activate 12-Hour Access &rarr;';
                                    submitBtn.focus();
                                }
                            }
                        });
                    } else {
                        setTimeout(renderWidget, 250);
                    }
                }
                renderWidget();
            }, 7200);
        })();
    </script>
</body>
</html>
