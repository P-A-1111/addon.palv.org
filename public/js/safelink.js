/**
 * Safelink Universal Widget - Anti-IVT & Emoji Sized
 * Compatível com WordPress, Blogger e Sites Customizados.
 * Não requer clique em anúncios (elimina risco de banimento por tráfego inválido - IVT).
 */
(function() {
    // 1. Injeta CSS isolado para conter emojis e formatar a caixa
    var style = document.createElement('style');
    style.innerHTML = `
        .sl-widget-box {
            background: #0d1524;
            color: #f8fafc;
            border: 1px solid rgba(255,255,255,0.1);
            border-radius: 12px;
            padding: 24px;
            text-align: center;
            max-width: 580px;
            margin: 20px auto;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            box-shadow: 0 8px 24px rgba(0,0,0,0.3);
        }
        /* Fix de emoji gigante em qualquer tema WordPress ou Blogger */
        .sl-widget-box .sl-emoji,
        .sl-widget-box img.emoji,
        .sl-widget-box .wp-smiley {
            display: inline-block !important;
            width: 1.25em !important;
            height: 1.25em !important;
            max-width: 24px !important;
            max-height: 24px !important;
            font-size: 1.15em !important;
            line-height: 1 !important;
            vertical-align: -0.15em !important;
            margin: 0 4px !important;
            border: none !important;
            box-shadow: none !important;
        }
        .sl-widget-progress {
            background: rgba(255,255,255,0.1);
            border-radius: 999px;
            height: 8px;
            width: 100%;
            max-width: 320px;
            margin: 14px auto;
            overflow: hidden;
        }
        .sl-widget-fill {
            background: #10b981;
            height: 100%;
            width: 0%;
            transition: width 0.25s linear;
        }
        .sl-widget-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            padding: 12px 28px;
            border-radius: 8px;
            font-size: 15px;
            font-weight: 700;
            border: none;
            cursor: not-allowed;
            background: #1e293b;
            color: #64748b;
            text-decoration: none;
            transition: all 0.2s ease;
        }
        .sl-widget-btn.active {
            background: #10b981;
            color: #040711;
            cursor: pointer;
            box-shadow: 0 4px 12px rgba(16,185,129,0.3);
        }
        .sl-widget-btn.active:hover {
            background: #059669;
            color: #fff;
        }
    `;
    document.head.appendChild(style);

    // 2. Extrai parâmetro ?go=
    function getDestination() {
        try {
            var params = new URLSearchParams(window.location.search);
            var raw = params.get('go') || params.get('url') || params.get('link');
            if (!raw) return 'https://addon.palv.org';
            var b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
            while (b64.length % 4) b64 += '=';
            var decoded = atob(b64);
            if (/^https?:\/\//i.test(decoded)) return decoded;
        } catch (e) {
            console.warn('Safelink decode error:', e);
        }
        return 'https://addon.palv.org';
    }

    var destUrl = getDestination();
    var waitSeconds = 10;
    var startTime = Date.now();

    // 3. Monta elemento caso não exista na página
    var container = document.getElementById('safelink-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'safelink-container';
        var parent = document.querySelector('article') || document.querySelector('.post-content') || document.body;
        parent.insertBefore(container, parent.firstChild);
    }

    container.innerHTML = `
        <div class="sl-widget-box">
            <h3 style="margin:0 0 8px 0; font-size:1.2rem; color:#fff;">
                <span class="sl-emoji">&#x1F512;</span> Secure Link Verification
            </h3>
            <p style="margin:0 0 14px 0; font-size:14px; color:#94a3b8;">
                Your link is being generated. Please wait for the countdown below.
            </p>
            <div class="sl-widget-progress">
                <div class="sl-widget-fill" id="slWFill"></div>
            </div>
            <div style="font-size:24px; font-weight:800; color:#fff; margin-bottom:14px; font-family:monospace;" id="slWTime">
                ${waitSeconds}s
            </div>
            <button class="sl-widget-btn" id="slWBtn" disabled>
                <span class="sl-emoji">&#x23F3;</span> Please wait...
            </button>
        </div>
    `;

    var fillEl = document.getElementById('slWFill');
    var timeEl = document.getElementById('slWTime');
    var btnEl = document.getElementById('slWBtn');

    var timer = setInterval(function() {
        var elapsed = Math.floor((Date.now() - startTime) / 1000);
        var rem = Math.max(0, waitSeconds - elapsed);
        if (timeEl) timeEl.textContent = rem + 's';
        if (fillEl) fillEl.style.width = Math.min(100, Math.round((elapsed / waitSeconds) * 100)) + '%';

        if (rem <= 0) {
            clearInterval(timer);
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.className = 'sl-widget-btn active';
                btnEl.innerHTML = '<span class="sl-emoji">&#x1F680;</span> Acessar Link / Continue';
                btnEl.onclick = function() {
                    window.location.href = destUrl;
                };
            }
        }
    }, 250);
})();
