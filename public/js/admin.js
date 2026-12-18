// Server rows arrive as HTML with user data already escaped server-side.
// Parse and strip anything executable before inserting, so a compromised
// or buggy payload cannot inject script into the admin page.
function setSanitizedRows(tbody, html) {
    var doc = new DOMParser().parseFromString(
        '<table><tbody>' + String(html || '') + '</tbody></table>', 'text/html');
    doc.querySelectorAll('script, iframe, object, embed, link, meta, base, form')
        .forEach(function (node) { node.remove(); });
    doc.querySelectorAll('*').forEach(function (node) {
        Array.from(node.attributes).forEach(function (attr) {
            var name = attr.name.toLowerCase();
            var value = attr.value.trim().toLowerCase();
            if (name.startsWith('on') ||
                ((name === 'href' || name === 'src' || name === 'xlink:href') &&
                 (value.startsWith('javascript:') || value.startsWith('data:text/html')))) {
                node.removeAttribute(attr.name);
            }
        });
    });
    var rows = doc.querySelector('tbody');
    tbody.replaceChildren(...(rows ? Array.from(rows.childNodes) : []));
}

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
                var total = document.createElement('span');
                total.style.cssText = 'font-size:0.85rem; color:#94a3b8; font-weight:600;';
                total.textContent = '/ ' + (data.kpis.totalStreams || data.kpis.totalRequests || 0);
                elReq.replaceChildren(document.createTextNode((data.kpis.streamsToday || 0) + ' '), total);
            } else if (elReq && data.kpis.totalRequests !== undefined) {
                elReq.textContent = data.kpis.totalRequests;
            }
        }
        if (data.usersHtml) {
            var uBody = document.getElementById('users-tbody');
            if (uBody) setSanitizedRows(uBody, data.usersHtml);
        }
        if (data.ipAuditHtml) {
            var ipBody = document.getElementById('ip-audit-tbody');
            if (ipBody) setSanitizedRows(ipBody, data.ipAuditHtml);
        }
        if (data.bansHtml) {
            var bBody = document.getElementById('bans-tbody');
            if (bBody) setSanitizedRows(bBody, data.bansHtml);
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
