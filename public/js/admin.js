function toggleIpModal() {
    var el = document.getElementById('ipAuditBlock');
    if (!el) return;
    el.style.display = (el.style.display === 'none' || !el.style.display) ? 'block' : 'none';
    if (el.style.display === 'block') {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

// Live KPIs every 10s; full tables every 100s.
var isPolling = true;
var pollTick = 0;
async function fetchLiveTelemetry() {
    if (!isPolling || document.hidden) return;
    var light = (pollTick++ % 10) !== 0;
    try {
        var res = await fetch('/admin?action=' + (light ? 'live_kpis' : 'live_telemetry'), {
            headers: { 'Accept': 'application/json' },
            cache: 'no-store'
        });
        if (!res.ok) return;
        var data = await res.json();
        if (data.kpis) {
            var elAct = document.getElementById('kpi-active-24h');
            if (elAct && data.kpis.active24h !== undefined) elAct.textContent = data.kpis.active24h;
            var elOn = document.getElementById('kpi-online-now');
            if (elOn && data.kpis.onlineNow !== undefined) elOn.textContent = data.kpis.onlineNow;
            var elReq = document.getElementById('kpi-total-requests');
            if (elReq && data.kpis.totalStreams !== undefined) {
                elReq.innerHTML = (data.kpis.streamsToday || 0) + ' <span style="font-size:0.85rem; color:#94a3b8; font-weight:600;">/ ' + (data.kpis.totalStreams || data.kpis.totalRequests || 0) + '</span>';
            } else if (elReq && data.kpis.totalRequests !== undefined) {
                elReq.textContent = data.kpis.totalRequests;
            }
        }
        if (data.usersHtml) {
            var uBody = document.getElementById('users-tbody');
            if (uBody) uBody.innerHTML = data.usersHtml;
        }
        if (data.ipAuditHtml) {
            var ipBody = document.getElementById('ip-audit-tbody');
            if (ipBody) ipBody.innerHTML = data.ipAuditHtml;
        }
        if (data.bansHtml) {
            var bBody = document.getElementById('bans-tbody');
            if (bBody) bBody.innerHTML = data.bansHtml;
        }
        var lt = document.getElementById('live-text');
        if (lt) {
            var nowTime = new Date().toLocaleTimeString();
            lt.textContent = 'Live • ' + nowTime;
        }
    } catch (e) {
        var lt = document.getElementById('live-text');
        if (lt) lt.textContent = 'Reconnecting...';
    }
}
setInterval(fetchLiveTelemetry, 10000);
