<?php
/**
 * Conversion & Ads Analytics Dashboard
 * Hosted on mrtech.cc
 */

header('Content-Type: text/html; charset=utf-8');

$logFile = __DIR__ . '/session_stats.log';
$starts = 0;
$completes = 0;
$events = [];

if (file_exists($logFile)) {
    $lines = file($logFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    foreach ($lines as $line) {
        $parts = explode('|', $line);
        if (count($parts) >= 3) {
            $time = $parts[0];
            $type = $parts[1];
            $userId = $parts[2];

            if ($type === 'START') {
                $starts++;
            } elseif ($type === 'COMPLETED') {
                $completes++;
            }

            $events[] = [
                'time' => $time,
                'type' => $type,
                'userId' => $userId
            ];
        }
    }
}

$rate = $starts > 0 ? round(($completes / $starts) * 100, 1) : 0;

if (isset($_GET['json'])) {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        'total_starts' => $starts,
        'total_completes' => $completes,
        'conversion_rate_pct' => $rate,
        'recent_events' => array_slice(array_reverse($events), 0, 30)
    ], JSON_PRETTY_PRINT);
    exit;
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Analytics &bull; prodpwh</title>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&family=JetBrains+Mono:wght@500;600&display=swap" rel="stylesheet">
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
            margin: 0; padding: 24px; background: var(--bg); color: #fff;
            font-family: 'Plus Jakarta Sans', sans-serif; min-height: 100vh;
        }
        .container { max-width: 900px; margin: 0 auto; }
        .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
        .title { font-size: 22px; font-weight: 800; color: #fff; margin: 0; }
        .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px; }
        .stat-card {
            background: var(--panel); border: 1px solid var(--border); border-radius: 14px;
            padding: 20px; text-align: left;
        }
        .stat-label { font-size: 13px; color: var(--muted); margin-bottom: 6px; }
        .stat-val { font-size: 28px; font-weight: 800; color: #fff; }
        .stat-emerald { color: var(--emerald); }
        .stat-primary { color: var(--primary); }

        .table-card {
            background: var(--panel); border: 1px solid var(--border); border-radius: 14px;
            padding: 20px; overflow-x: auto;
        }
        table { width: 100%; border-collapse: collapse; font-size: 13px; }
        th { text-align: left; padding: 12px 14px; color: var(--muted); border-bottom: 1px solid var(--border); }
        td { padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,0.04); }
        .badge {
            display: inline-block; padding: 4px 10px; border-radius: 50px; font-size: 11px;
            font-weight: 700; text-transform: uppercase;
        }
        .badge-start { background: rgba(56,189,248,0.15); color: var(--primary); }
        .badge-comp { background: rgba(16,185,129,0.15); color: var(--emerald); }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h1 class="title">Gateway Conversion &amp; Ad Statistics</h1>
            <a href="?json=1" target="_blank" style="color: var(--primary); font-size: 13px; text-decoration: none;">View JSON API &rarr;</a>
        </div>

        <div class="stats-grid">
            <div class="stat-card">
                <div class="stat-label">Total Started Sessions (start.php)</div>
                <div class="stat-val stat-primary"><?php echo number_format($starts); ?></div>
            </div>
            <div class="stat-card">
                <div class="stat-label">Total Verified Sessions (checkpoint.php)</div>
                <div class="stat-val stat-emerald"><?php echo number_format($completes); ?></div>
            </div>
            <div class="stat-card">
                <div class="stat-label">Completion Conversion Rate</div>
                <div class="stat-val"><?php echo $rate; ?>%</div>
            </div>
        </div>

        <div class="table-card">
            <h3 style="margin: 0 0 16px 0; font-size: 16px;">Recent Session Events</h3>
            <table>
                <thead>
                    <tr>
                        <th>Timestamp</th>
                        <th>Event</th>
                        <th>Discord ID</th>
                    </tr>
                </thead>
                <tbody>
                    <?php if (empty($events)): ?>
                        <tr><td colspan="3" style="text-align: center; color: var(--muted); padding: 30px;">No events recorded yet.</td></tr>
                    <?php else: ?>
                        <?php foreach (array_slice(array_reverse($events), 0, 20) as $ev): ?>
                            <tr>
                                <td style="font-family: monospace; color: var(--muted);"><?php echo htmlspecialchars($ev['time']); ?></td>
                                <td>
                                    <?php if ($ev['type'] === 'START'): ?>
                                        <span class="badge badge-start">Start</span>
                                    <?php else: ?>
                                        <span class="badge badge-comp">Completed</span>
                                    <?php endif; ?>
                                </td>
                                <td style="font-family: monospace;"><?php echo htmlspecialchars($ev['userId']); ?></td>
                            </tr>
                        <?php endforeach; ?>
                    <?php endif; ?>
                </tbody>
            </table>
        </div>
    </div>
</body>
</html>
