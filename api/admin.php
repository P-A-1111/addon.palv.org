<?php
session_start();
error_reporting(0);

define('ADMIN_PASSWORD', getenv('ADMIN_PASSWORD') ?: ''); // Senha do painel configurada via env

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

if (isset($_POST['admin_pass'])) {
    if ($_POST['admin_pass'] === ADMIN_PASSWORD) {
        $_SESSION['admin_logged'] = true;
    } else {
        $loginError = "Senha incorreta.";
    }
}

if (isset($_GET['logout'])) {
    unset($_SESSION['admin_logged']);
    header("Location: /admin");
    exit;
}

if (empty($_SESSION['admin_logged'])) {
    ?>
    <!DOCTYPE html>
    <html lang="pt-BR">
    <head>
        <meta charset="UTF-8">
        <title>Admin - Login</title>
        <style>
            body { font-family: sans-serif; background: #090d16; color: #fff; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
            .box { background: #121826; padding: 2rem; border-radius: 8px; border: 1px solid #333; width: 300px; }
            input { width: 100%; box-sizing: border-box; padding: 8px; margin: 10px 0; background: #000; border: 1px solid #444; color: #fff; }
            button { width: 100%; padding: 8px; background: #38bdf8; border: none; font-weight: 700; cursor: pointer; }
        </style>
    </head>
    <body>
        <form method="POST" class="box">
            <h3>Painel Admin</h3>
            <?php if (!empty($loginError)): ?>
                <p style="color: red; font-size: 12px;"><?php echo htmlspecialchars($loginError); ?></p>
            <?php endif; ?>
            <input type="password" name="admin_pass" placeholder="Senha..." required autofocus>
            <button type="submit">Entrar</button>
        </form>
    </body>
    </html>
    <?php
    exit;
}

$storage = loadStorage();

if (isset($_GET['ban'])) {
    $uid = $_GET['ban'];
    if (!in_array($uid, $storage['bans'])) {
        $storage['bans'][] = $uid;
        saveStorage($storage);
    }
    header("Location: /admin");
    exit;
}

if (isset($_GET['unban'])) {
    $uid = $_GET['unban'];
    $storage['bans'] = array_values(array_diff($storage['bans'], [$uid]));
    saveStorage($storage);
    header("Location: /admin");
    exit;
}

$countryFilter = $_GET['country'] ?? '';
$users = $storage['users'];
if ($countryFilter) {
    $users = array_filter($users, fn($u) => ($u['country'] ?? '') === strtoupper($countryFilter));
}
?>
<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <title>Admin - BitChord Addon</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/lipis/flag-icons@7.2.3/css/flag-icons.min.css">
    <style>
        body { font-family: sans-serif; background: #090d16; color: #fff; padding: 20px; margin: 0; }
        table { width: 100%; border-collapse: collapse; margin-top: 15px; }
        th, td { padding: 10px; border-bottom: 1px solid #222; font-size: 13px; text-align: left; }
        th { color: #888; }
        .btn { padding: 4px 8px; border-radius: 4px; text-decoration: none; font-size: 12px; font-weight: 700; }
        .ban { background: #e11d48; color: #fff; }
        .unban { background: #10b981; color: #fff; }
        .user { display: flex; align-items: center; gap: 8px; }
        .user img { width: 28px; height: 28px; border-radius: 50%; }
    </style>
</head>
<body>
    <div style="display: flex; justify-content: space-between; align-items: center;">
        <h2>Usuários Conectados - BitChord Addon (addon.palv.org)</h2>
        <a href="/admin?logout=1" style="color: #e11d48; text-decoration: none; font-weight: bold;">Sair</a>
    </div>
    <div style="margin: 15px 0;">
        <span style="color: #888; font-size: 13px;">Filtrar: </span>
        <a href="/admin" style="color: #38bdf8; margin-right: 10px;">Todos</a>
        <?php 
        $cnts = array_filter(array_unique(array_map(fn($u) => $u['country'] ?? '', $storage['users'])));
        foreach ($cnts as $c): 
        ?>
            <a href="/admin?country=<?php echo urlencode($c); ?>" style="color: #fff; margin-right: 10px;">
                <span class="fi fi-<?php echo strtolower($c); ?>"></span> <?php echo htmlspecialchars($c); ?>
            </a>
        <?php endforeach; ?>
    </div>
    <table>
        <thead>
            <tr>
                <th>Usuário (Discord)</th>
                <th>País</th>
                <th>Provedor (ISP)</th>
                <th>IP</th>
                <th>Status</th>
                <th>Ação</th>
            </tr>
        </thead>
        <tbody>
            <?php if (empty($users)): ?>
                <tr><td colspan="6" style="text-align: center; color: #666;">Nenhum registro.</td></tr>
            <?php else: foreach ($users as $id => $u): $banned = in_array($id, $storage['bans']); ?>
                <tr>
                    <td>
                        <div class="user">
                            <img src="<?php echo htmlspecialchars($u['discord']['avatar'] ?? ''); ?>" alt="avatar">
                            <span><?php echo htmlspecialchars($u['discord']['username'] ?? 'User'); ?></span>
                        </div>
                    </td>
                    <td>
                        <span class="fi fi-<?php echo strtolower($u['country'] ?? 'xx'); ?>"></span>
                        <?php echo htmlspecialchars($u['country'] ?? 'Unknown'); ?>
                    </td>
                    <td><?php echo htmlspecialchars($u['isp'] ?? 'Unknown'); ?></td>
                    <td style="color: #38bdf8;"><?php echo htmlspecialchars($u['ip'] ?? ''); ?></td>
                    <td>
                        <?php echo !empty($u['is_vpn']) 
                            ? '<span style="color: orange;">VPN/Proxy</span>' 
                            : '<span style="color: #10b981;">Residencial</span>'; ?>
                    </td>
                    <td>
                        <?php if ($banned): ?>
                            <a href="/admin?unban=<?php echo urlencode($id); ?>" class="btn unban">Desbanir</a>
                        <?php else: ?>
                            <a href="/admin?ban=<?php echo urlencode($id); ?>" class="btn ban">Banir</a>
                        <?php endif; ?>
                    </td>
                </tr>
            <?php endforeach; endif; ?>
        </tbody>
    </table>
</body>
</html>
