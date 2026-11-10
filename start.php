<?php
/**
 * Verification Guide & Portal
 * Hosted on mrtech.cc
 */

$secret = '';

function hexDecode($hex) {
    if (strlen($hex) % 2 !== 0) return null;
    return @hex2bin($hex);
}

function getHmacSignature($payload, $sec) {
    return substr(hash_hmac('sha256', $payload, $sec), 0, 32);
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
    <title>Unauthorized Session &bull; prodpwh</title>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap" rel="stylesheet">
    <style>
        body {
            margin: 0; padding: 0; background: #040711; color: #fff;
            font-family: 'Plus Jakarta Sans', sans-serif;
            display: flex; align-items: center; justify-content: center; min-height: 100vh;
        }
        .box {
            background: #090e1a; border: 1px solid rgba(255,255,255,0.08); border-radius: 16px;
            padding: 32px 24px; max-width: 440px; width: 90%; text-align: center;
        }
        h2 { color: #ef4444; margin: 0 0 10px 0; }
        p { color: #94a3b8; font-size: 14px; margin-bottom: 24px; }
        .btn {
            background: #38bdf8; color: #040711; padding: 12px 24px; border-radius: 50px;
            font-weight: 700; text-decoration: none; display: inline-block;
        }
    </style>
</head>
<body>
    <div class="box">
        <h2>⚠️ Invalid Verification Ticket</h2>
        <p>No active verification ticket found. Please connect your Discord account first.</p>
        <a href="https://addon.palv.org/login" class="btn">Connect with Discord</a>
    </div>
</body>
</html>
<?php
    exit;
}

// Track stats start asynchronously or via SQLite / D1
@file_put_contents(__DIR__ . '/session_stats.log', date('Y-m-d H:i:s') . "|START|{$discordId}\n", FILE_APPEND | LOCK_EX);

// Destination URL calculation
$returnUrl = "https://www.mrtech.cc/checkpoint.php?ticket=" . urlencode($ticket);
$safelinkUrl = "https://www.mrtech.cc/?go=" . base64_encode($returnUrl);
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0">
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
        .container {
            max-width: 760px; width: 92%; margin: 25px auto 45px auto; text-align: center;
        }
        .card {
            background: var(--panel); border: 1px solid var(--border); border-radius: 20px;
            padding: 34px 26px; box-shadow: 0 20px 40px rgba(0,0,0,0.4); text-align: left;
        }
        .card-header { text-align: center; margin-bottom: 24px; }
        .badge {
            display: inline-flex; align-items: center; gap: 6px;
            background: rgba(56,189,248,0.12); color: var(--primary);
            padding: 6px 16px; border-radius: 50px; font-size: 12px; font-weight: 700;
            text-transform: uppercase; margin-bottom: 12px;
        }
        h1 { font-size: 24px; font-weight: 800; margin: 0 0 8px 0; color: #fff; }
        .subtitle { font-size: 14px; color: var(--muted); margin: 0; }
        
        .steps-list {
            display: flex; flex-direction: column; gap: 14px; margin: 26px 0;
        }
        .step-item {
            display: flex; align-items: flex-start; gap: 14px;
            background: rgba(255,255,255,0.02); border: 1px solid var(--border);
            border-radius: 12px; padding: 14px 16px;
        }
        .step-num {
            width: 28px; height: 28px; border-radius: 50%; background: var(--primary);
            color: #040711; font-weight: 800; font-size: 14px; display: flex;
            align-items: center; justify-content: center; flex-shrink: 0;
        }
        .step-title { font-weight: 700; font-size: 14px; color: #fff; margin-bottom: 4px; }
        .step-desc { font-size: 12.5px; color: var(--muted); line-height: 1.4; margin: 0; }

        .btn-continue {
            display: flex; align-items: center; justify-content: center; gap: 8px;
            width: 100%; padding: 16px; background: linear-gradient(135deg, #10b981 0%, #059669 100%);
            color: #fff; border-radius: 12px; font-size: 16px; font-weight: 800;
            text-decoration: none; box-shadow: 0 4px 15px rgba(16,185,129,0.3);
            transition: all 0.2s ease; box-sizing: border-box;
        }
        .btn-continue:hover { transform: translateY(-2px); box-shadow: 0 6px 20px rgba(16,185,129,0.45); }

        .ad-container {
            margin: 18px auto; text-align: center; display: flex; justify-content: center;
            align-items: center; min-height: 60px;
        }
    </style>
</head>
<body>
    <header class="header">
        <a href="/" class="brand">
            <span class="brand-dot"></span>
            prodpwh
        </a>
        <div style="font-size: 13px; color: var(--muted);">Step-by-Step Guide</div>
    </header>

    <div class="container">
        <!-- Top Revbid Leaderboard Ad -->
        <div class="ad-container">
            <div data-placement-id="revbid-leaderboard" id='revbid-leaderboard-5117' style='min-width: 468px; min-height: 60px;text-align:center'></div>
        </div>

        <div class="card">
            <div class="card-header">
                <div class="badge">🚀 Gateway Access Protocol</div>
                <h1>How to Unlock 12-Hour Access</h1>
                <p class="subtitle">Follow the instructions to authenticate your Discord session.</p>
            </div>

            <div class="steps-list">
                <div class="step-item">
                    <div class="step-num">1</div>
                    <div>
                        <div class="step-title">Wait for Step 1 Security Analysis</div>
                        <p class="step-desc">On the article page, wait 30 seconds for the initial security validation to complete.</p>
                    </div>
                </div>

                <div class="step-item">
                    <div class="step-num">2</div>
                    <div>
                        <div class="step-title">Click Continue &amp; Scroll Down</div>
                        <p class="step-desc">Click "Continue to Step 2" and scroll down through the article to locate Step 2.</p>
                    </div>
                </div>

                <div class="step-item">
                    <div class="step-num">3</div>
                    <div>
                        <div class="step-title">Automatic Human Challenge</div>
                        <p class="step-desc">Allow our deep security scanner to verify your browser entropy and complete the automatic verification.</p>
                    </div>
                </div>

                <div class="step-item">
                    <div class="step-num">4</div>
                    <div>
                        <div class="step-title">Claim Your 12-Hour Stream Token</div>
                        <p class="step-desc">Copy your private manifest URL or open directly in the BitChord player.</p>
                    </div>
                </div>
            </div>

            <a href="<?php echo htmlspecialchars($safelinkUrl); ?>" class="btn-continue" id="startBtn">
                <span>Start Verification &amp; Continue →</span>
            </a>
        </div>

        <!-- Bottom Revbid Leaderboard Ad -->
        <div class="ad-container">
            <div data-placement-id="revbid-leaderboard" id='revbid-leaderboard-5117-bot' style='min-width: 468px; min-height: 60px;text-align:center'></div>
        </div>
    </div>

    <script>
        // Disguise URL in browser history and title so ad networks only see clean root
        try {
            if (window.history && window.history.replaceState) {
                window.history.replaceState(null, 'MrTech - Technology News & Insights', '/');
            }
        } catch(e) {}
    </script>
</body>
</html>
