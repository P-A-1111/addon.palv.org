function renderFlip(elId, val, minDigits) {
    var el = document.getElementById(elId);
    if (!el) return;
    var num = Number.parseInt(val, 10);
    if (Number.isNaN(num) || num < 0) num = 0;
    var str = String(num);
    if (minDigits && str.length < minDigits) {
        str = str.padStart(minDigits, '0');
    }
    var units = el.querySelectorAll('.flip-unit');
    if (units.length !== str.length) {
        var html = '';
        for (var i = 0; i < str.length; i++) {
            html += '<span class="flip-unit" data-val="' + str[i] + '">' +
                '<span class="half top"><span>' + str[i] + '</span></span>' +
                '<span class="half bottom"><span>' + str[i] + '</span></span>' +
            '</span>';
        }
        el.innerHTML = html;
        return;
    }
    for (var i = 0; i < str.length; i++) {
        var u = units[i];
        var oldVal = u.getAttribute('data-val');
        var newVal = str[i];
        if (oldVal !== newVal) {
            u.setAttribute('data-val', newVal);
            (function(target, ov, nv) {
                target.innerHTML = 
                    '<span class="half top"><span>' + nv + '</span></span>' +
                    '<span class="half bottom"><span>' + ov + '</span></span>' +
                    '<span class="half top flap-down"><span>' + ov + '</span></span>' +
                    '<span class="half bottom flap-up"><span>' + nv + '</span></span>';
                setTimeout(function() {
                    target.innerHTML = 
                        '<span class="half top"><span>' + nv + '</span></span>' +
                        '<span class="half bottom"><span>' + nv + '</span></span>';
                }, 280);
            })(u, oldVal, newVal);
        }
    }
}

var userLatency = 0;
function updateFlipStats() {
    var t0 = performance.now();
    fetch('/api/stats')
        .then(function(r) { return r.json(); })
        .then(function(d) {
            var t1 = performance.now();
            userLatency = Math.max(8, Math.round(t1 - t0));



            // Update source distribution percentages
            if (d && d.distribution) {
                var setDist = function(id, val) {
                    var el = document.getElementById(id);
                    if (el) el.textContent = (val !== undefined ? val : 0) + '% traffic';
                };
                setDist('dist-engine1', d.distribution.engine1);
                setDist('dist-engine2', d.distribution.engine2);
                setDist('dist-engine3', d.distribution.engine3);
            }


            if (!d) return;
            renderFlip('flip-online', d.online, 3);
            renderFlip('flip-active', d.active24h, 3);
            renderFlip('flip-streams', d.streamsToday, 3);
            renderFlip('flip-requests', d.totalStreams !== undefined ? d.totalStreams : d.totalRequests, 5);
            var latEl = document.getElementById('flip-latency');
            if (latEl) latEl.textContent = userLatency;
        })
        .catch(function() {});
}

function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

updateFlipStats();
setInterval(function() { if (!document.hidden) updateFlipStats(); }, 20000);

// Session Panel Functions
function formatDuration(sec) {
    if (sec <= 0) return 'Expired';
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    return (h > 0 ? h + 'h ' : '') + (m > 0 ? m + 'm ' : '') + s + 's';
}

function updateSessionCountdown() {
    var token = window.ACTIVE_TOKEN;
    if (!token) return;
    var payload = token.split('.')[1];
    if (!payload) return;
    try {
        var decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
        var exp = decoded.exp;
        if (!exp) return;
        var now = Math.floor(Date.now() / 1000);
        var remaining = exp - now;
        var countdownEl = document.getElementById('session-countdown');
        var remainingEl = document.getElementById('session-remaining');
        var progressRing = document.getElementById('progress-ring');
        var progressPercent = document.getElementById('progress-percent');
        var statusBadge = document.getElementById('session-status-badge');
        if (countdownEl) countdownEl.textContent = formatDuration(remaining);
        if (remainingEl) remainingEl.textContent = formatDuration(remaining);
        var totalSec = 24 * 3600;
        var pct = Math.max(0, Math.min(100, (remaining / totalSec) * 100));
        var circumference = 2 * Math.PI * 54;
        var offset = circumference * (1 - pct / 100);
        if (progressRing) progressRing.style.strokeDashoffset = offset;
        if (progressPercent) progressPercent.textContent = Math.round(pct) + '%';
        if (remaining <= 0) {
            if (statusBadge) {
                statusBadge.textContent = 'Expired';
                statusBadge.style.background = 'rgba(239,68,68,0.15)';
                statusBadge.style.borderColor = 'rgba(239,68,68,0.3)';
                statusBadge.style.color = '#ef4444';
            }
            if (progressRing) progressRing.style.stroke = '#ef4444';
        } else if (remaining < 3600) {
            if (statusBadge) {
                statusBadge.textContent = 'Expiring soon';
                statusBadge.style.background = 'rgba(245,158,11,0.15)';
                statusBadge.style.borderColor = 'rgba(245,158,11,0.3)';
                statusBadge.style.color = '#f59e0b';
            }
            if (progressRing) progressRing.style.stroke = '#f59e0b';
        }
    } catch(e) {}
}

function loadSessionDetails() {
    var token = window.ACTIVE_TOKEN;
    if (!token) return;
    var payload = token.split('.')[1];
    if (!payload) return;
    try {
        var decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
        var iat = decoded.iat;
        var exp = decoded.exp;
        var startedEl = document.getElementById('session-started');
        var expiresEl = document.getElementById('session-expires');
        if (iat && startedEl) startedEl.textContent = new Date(iat * 1000).toLocaleString('en-US');
        if (exp && expiresEl) expiresEl.textContent = new Date(exp * 1000).toLocaleString('en-US');
    } catch(e) {}
}

function renewSession() {
    var btn = document.getElementById('earlyRenewBtn');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="animation:spin 1s linear infinite;"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"></circle><path d="M12 2a10 10 0 0 1 10 10" stroke-linecap="round"></path></svg> Renewing...';
    }
    fetch('/?action=renew_token&token=' + encodeURIComponent(window.ACTIVE_TOKEN), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
        .then(function(r) { return r.json(); })
        .then(function(d) {
            if (d.success && d.token) {
                window.ACTIVE_TOKEN = d.token;
                localStorage.setItem('bitchord_token', d.token);
                updateSessionCountdown();
                loadSessionDetails();
                if (btn) {
                    btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg> Renewed!';
                    btn.style.background = '#10b981';
                    setTimeout(function() {
                        btn.disabled = false;
                        btn.innerHTML = '<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><path d=\"M23 4v6h-6\"></path><path d=\"M1 20v-6h6\"></path><path d=\"M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15\"></path></svg> Renew Now';
                        btn.style.background = '';
                    }, 2000);
                }
            } else {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = '<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><path d=\"M23 4v6h-6\"></path><path d=\"M1 20v-6h6\"></path><path d=\"M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15\"></path></svg> Renew Now';
                    alert('Failed to renew: ' + (d.error || 'Unknown error'));
                }
            }
        })
        .catch(function() {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><path d=\"M23 4v6h-6\"></path><path d=\"M1 20v-6h6\"></path><path d=\"M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15\"></path></svg> Renew Now';
                alert('Network error while renewing.');
            }
        });
}

function toggleSessionHistory() {
    var panel = document.getElementById('session-history-panel');
    var btn = document.getElementById('toggleHistoryBtn');
    var text = document.getElementById('historyBtnText');
    if (!panel || !btn || !text) return;
    if (panel.style.display === 'none') {
        panel.style.display = 'block';
        text.textContent = 'Hide Session History';
        loadSessionHistory();
    } else {
        panel.style.display = 'none';
        text.textContent = 'View Session History';
    }
}

function loadSessionHistory() {
    var token = window.ACTIVE_TOKEN;
    if (!token) return;
    fetch('/api/session/history?token=' + encodeURIComponent(token), { cache: 'no-store' })
        .then(function(r) { return r.json(); })
        .then(function(d) {
            var container = document.getElementById('session-history-list');
            if (!container) return;
            if (!d.sessions || d.sessions.length === 0) {
                container.innerHTML = '<div style="text-align:center; padding:1rem; color:#94a3b8; font-size:0.75rem;">No previous sessions found.</div>';
                return;
            }
            var html = '';
            for (var i = 0; i < d.sessions.length; i++) {
                var s = d.sessions[i];
                var created = s.created_at ? new Date(s.created_at * 1000).toLocaleString('en-US') : '-';
                var expires = s.expires_at ? new Date(s.expires_at * 1000).toLocaleString('en-US') : '-';
                var revoked = s.revoked_at ? new Date(s.revoked_at * 1000).toLocaleString('en-US') : null;
                var statusColor = s.status === 'active' ? '#10b981' : (s.status === 'revoked' ? '#ef4444' : '#f59e0b');
                var statusLabel = s.status === 'active' ? 'Active' : (s.status === 'revoked' ? 'Revoked' : 'Expired');
                html += '<div style="padding:0.75rem; background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:8px; font-size:0.7rem;">' +
                    '<div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.5rem;">' +
                        '<span class="pill mono" style="font-size:0.55rem;">' + esc((s.session_id || '').slice(0, 12)) + '...</span>' +
                        '<span class="pill" style="font-size:0.55rem; background:' + statusColor + '22; border:1px solid ' + statusColor + '44; color:' + statusColor + '; font-weight:700;">' + statusLabel + '</span>' +
                    '</div>' +
                    '<div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap:0.5rem; color:#94a3b8; font-family:monospace;">' +
                        '<div><strong>Started:</strong> ' + created + '</div>' +
                        '<div><strong>Expires:</strong> ' + expires + '</div>' +
                        (revoked ? '<div><strong>Revoked:</strong> ' + revoked + '</div>' : '') +
                        '<div><strong>UA:</strong> ' + esc((s.user_agent || '').slice(0, 40)) + '...</div>' +
                    '</div>' +
                '</div>';
            }
            container.innerHTML = html;
        })
        .catch(function() {
            var container = document.getElementById('session-history-list');
            if (container) container.innerHTML = '<div style="text-align:center; padding:1rem; color:#ef4444; font-size:0.75rem;">Failed to load history.</div>';
        });
}

// Initialize session panel if user is authenticated
if (window.ACTIVE_TOKEN) {
    updateSessionCountdown();
    setInterval(updateSessionCountdown, 1000);
    loadSessionDetails();
}
