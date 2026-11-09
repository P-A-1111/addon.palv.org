<?php
/*
	@package : themeson.com / BitChord SafeLink
	author : Themeson & BitChord
*/

// ponytail: native preconnect, parallel auction bypass & s2s timeout tuning; upgrade if revbid schema changes
add_action('wp_head', function() {
	echo '<link rel="preconnect" href="https://prebid.revbid.net" crossorigin>' . "\n";
	echo '<link rel="preconnect" href="https://cdn.revbid.io" crossorigin>' . "\n";
	echo '<link rel="preconnect" href="https://s2s.revbid.io" crossorigin>' . "\n";
	echo '<link rel="preconnect" href="https://admd.ink" crossorigin>' . "\n";
	echo '<link rel="dns-prefetch" href="https://cmp.inmobi.com">' . "\n";
	echo '<link rel="preload" href="https://cdn.revbid.io/beta/wrapper.js" as="script">' . "\n";
	echo '<script>' . "\n";
	echo '  (function(){' . "\n";
	echo '    var sc=null;' . "\n";
	echo '    Object.defineProperty(window,"__SITE_CONFIG__",{get:function(){return sc;},set:function(v){if(v&&v.s2s)v.s2s.timeout=1000;sc=v;},configurable:true});' . "\n";
	echo '    window.revpbjs=window.revpbjs||{que:[]};' . "\n";
	echo '    window.revpbjs.que.push(function(){try{window.revpbjs.setConfig({bidderTimeout:1000});}catch(e){}});' . "\n";
	echo '  })();' . "\n";
	echo '</script>' . "\n";
	echo '<script src="https://prebid.revbid.net/1643/revbid.js?raw=1" async fetchpriority="high"></script>' . "\n";
	echo '<script src="//prebid.revbid.net/1643/revbid.js" async></script>' . "\n";
}, 1);

if (!empty($_POST['newwpsafelink'])) {
	$linktarget = json_decode(base64_decode($_POST['newwpsafelink']), true);
	$_GET['newsafelink'] = $linktarget;
}

function newwpsafelink_top()
{
	$code = isset($_GET['newsafelink']) ? $_GET['newsafelink'] : null;
	if ($code) {
		$wpsaf = json_decode(get_settings('wpsaf_options'));
?>
<style>
	/* Contenção de emojis */
	img.emoji, .wpsafe-container img.emoji, .mr-box img.emoji {
		width: 1.2em !important;
		height: 1.2em !important;
		display: inline-block !important;
		vertical-align: -0.2em !important;
		box-shadow: none !important;
		border: none !important;
		max-width: 1.5em !important;
		max-height: 1.5em !important;
	}

	/* Dark Mode Card Box */
	.mr-box {
		max-width: 760px;
		margin: 30px auto;
		padding: 28px 22px;
		background: #090e1a;
		border: 1px solid rgba(255, 255, 255, 0.1);
		border-radius: 18px;
		box-shadow: 0 15px 35px rgba(0, 0, 0, 0.25), 0 5px 15px rgba(0, 0, 0, 0.15);
		text-align: center;
		font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
		box-sizing: border-box;
		color: #f1f5f9;
	}

	.mr-badge {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		background: rgba(56, 189, 248, 0.12);
		color: #38bdf8;
		padding: 6px 16px;
		border-radius: 50px;
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.5px;
		text-transform: uppercase;
		margin-bottom: 12px;
		border: 1px solid rgba(56, 189, 248, 0.25);
	}

	.mr-title {
		font-size: 21px;
		font-weight: 800;
		color: #ffffff;
		margin: 0 0 8px 0;
		line-height: 1.3;
	}

	.mr-subtitle {
		font-size: 14px;
		color: #94a3b8;
		margin: 0 0 18px 0;
		line-height: 1.5;
		transition: all 0.3s ease;
	}

	.mr-ad-row {
		display: flex;
		justify-content: center;
		align-items: center;
		margin: 18px auto;
	}

	.mr-ad-box {
		min-width: 300px;
		min-height: 250px;
		background: rgba(255, 255, 255, 0.02);
		border: 1px dashed rgba(255, 255, 255, 0.12);
		border-radius: 10px;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		box-sizing: border-box;
	}

	.mr-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		min-width: 260px;
		padding: 14px 32px;
		font-size: 15px;
		font-weight: 800;
		border-radius: 50px;
		border: none;
		cursor: default;
		transition: all 0.25s ease;
		text-decoration: none !important;
		user-select: none;
		box-sizing: border-box;
	}

	.mr-btn-waiting {
		background: rgba(255, 255, 255, 0.06);
		color: #94a3b8 !important;
		border: 1px solid rgba(255, 255, 255, 0.1);
	}

	.mr-btn-ready {
		background: linear-gradient(135deg, #10b981 0%, #059669 100%);
		color: #ffffff !important;
		cursor: pointer !important;
		box-shadow: 0 4px 16px rgba(16, 185, 129, 0.35);
		animation: mrPulse 2s infinite ease-in-out;
	}

	.mr-btn-ready:hover {
		transform: translateY(-2px);
		box-shadow: 0 6px 22px rgba(16, 185, 129, 0.5);
	}

	.mr-btn-completed {
		background: rgba(16, 185, 129, 0.15);
		color: #10b981 !important;
		border: 1px solid rgba(16, 185, 129, 0.3);
		cursor: default !important;
	}

	@keyframes mrPulse {
		0%, 100% { transform: scale(1); }
		50% { transform: scale(1.02); }
	}

	.mr-scan-card {
		background: #040711;
		border: 1px solid rgba(255, 255, 255, 0.08);
		border-radius: 12px;
		padding: 16px 20px;
		max-width: 480px;
		margin: 16px auto;
		text-align: left;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
	}
	.mr-scan-line {
		font-size: 12.5px;
		color: #38bdf8;
		margin: 4px 0;
		line-height: 1.4;
	}
</style>

<!-- Top Step 1 Box in Dark Mode (Stays Visible Permanently) -->
<div class="mr-box" id="top-safelink-box" style="display: block !important;">
	<div class="mr-badge">
		🛡️ Security Check • Step 1 of 2
	</div>

	<h3 class="mr-title">Validating Destination Link</h3>
	<p class="mr-subtitle" id="top-status-text">
		Security system is analyzing target protocol. Please wait for the countdown.
	</p>

	<!-- Single Revbid Square Ad in Step 1 -->
	<div class="mr-ad-row">
		<div class="mr-ad-box">
			<div data-placement-id="revbid-square" id="revbid-square-9074" style="min-width: 300px; min-height: 250px; text-align:center;"></div>
		</div>
	</div>

	<div>
		<button id="mr-top-btn" class="mr-btn mr-btn-waiting" type="button" disabled>
			⏳ Please Wait <span id="top-timer-val">30</span>s...
		</button>
	</div>
</div>

<script type="text/javascript">
(function() {
	var step1Duration = 30;
	var current1 = step1Duration;
	var timer1 = null;

	function tickStep1() {
		var statusEl = document.getElementById('top-status-text');
		if (timer1) return;

		timer1 = setInterval(function() {
			current1--;
			var curVal = document.getElementById('top-timer-val');
			if (curVal) curVal.textContent = current1;
			var curBtn = document.getElementById('mr-top-btn');
			if (curBtn && current1 > 0) {
				curBtn.innerHTML = '⏳ Please Wait ' + current1 + 's...';
			}

			if (current1 <= 0) {
				clearInterval(timer1);
				if (curBtn) {
					curBtn.className = 'mr-btn mr-btn-ready';
					curBtn.innerHTML = '👉 Click to Continue to Step 2';
					curBtn.disabled = false;

					curBtn.onclick = function() {
						curBtn.className = 'mr-btn mr-btn-completed';
						curBtn.innerHTML = '✅ Step 1 Completed';
						curBtn.disabled = true;

						// Keep Step 1 visible and update instructions
						var topBox = document.getElementById('top-safelink-box');
						if (topBox) topBox.style.display = 'block';

						if (statusEl) {
							statusEl.innerHTML = '📜 <strong>Step 1 verified! Scroll down to the bottom of the article to complete Step 2.</strong>';
							statusEl.style.color = '#38bdf8';
						}

						// Reveal Step 2 container at bottom
						var step2Box = document.getElementById('bottom-safelink-box');
						if (step2Box) {
							step2Box.style.display = 'block';
						}

						// Watch for user scrolling down into Step 2
						if (window.mrInitStep2Watcher) {
							window.mrInitStep2Watcher();
						}
					};
				}
			}
		}, 1000);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', tickStep1);
	} else {
		setTimeout(tickStep1, 100);
	}
})();
</script>
<?php
	}
}

function newwpsafelink_bottom()
{
	$code = isset($_GET['newsafelink']) ? $_GET['newsafelink'] : null;
	if ($code) {
		$wpsaf = json_decode(get_settings('wpsaf_options'));

		$destUrl = 'https://www.mrtech.cc/checkpoint.php';
		if (!empty($code['go'])) {
			$raw = base64_decode($code['go']);
			if (strpos($raw, 'ticket=') !== false) {
				$destUrl = $raw;
			}
		}
		if (!empty($code['linkr'])) {
			parse_str(parse_url($code['linkr'], PHP_URL_QUERY), $query);
			if (!empty($query['safelink_redirect'])) {
				$redirData = json_decode(base64_decode($query['safelink_redirect']), true);
				if (!empty($redirData['safelink'])) {
					$dec = urldecode($redirData['safelink']);
					if (strpos($dec, 'ticket=') !== false) {
						$destUrl = $dec;
					}
				}
			}
		}
?>
<!-- Bottom Step 2 Box in Dark Mode (Revealed after Step 1 Continue) -->
<div class="mr-box" id="bottom-safelink-box" style="display: none;">
	<div class="mr-badge">
		🔒 Final Verification • Step 2 of 2
	</div>

	<h3 class="mr-title">Generate Personal Access Link</h3>
	<p class="mr-subtitle" id="bottom-status-text">
		Final verification in progress. Please wait for the countdown.
	</p>

	<!-- Single Revbid Square Ad in Step 2 -->
	<div class="mr-ad-row">
		<div class="mr-ad-box">
			<div data-placement-id="revbid-square" id="revbid-square-step2-1" style="min-width: 300px; min-height: 250px; text-align:center;"></div>
		</div>
	</div>

	<!-- Step 2 Timer Area -->
	<div id="step2-timer-area">
		<button id="mr-bottom-timer-btn" class="mr-btn mr-btn-waiting" type="button" disabled>
			⏳ Please Wait <span id="bottom-timer-val">30</span>s...
		</button>
	</div>

	<!-- Final Get Link Button (Appears after 30s - Requires user click) -->
	<div id="step2-link-area" style="display: none; margin-top: 15px;">
		<button id="mr-get-link-btn" class="mr-btn mr-btn-ready" type="button">
			🚀 Proceed to Final Checkpoint &rarr;
		</button>
	</div>
</div>

<script type="text/javascript">
(function() {
	var step2Duration = 30;
	var current2 = step2Duration;
	var step2Started = false;
	var step2Timer = null;

	function resolveCheckpointDestination() {
		var serverDest = <?php echo json_encode($destUrl); ?>;
		if (serverDest && serverDest.indexOf('ticket=') !== -1) {
			return serverDest;
		}
		try {
			var sp = new URLSearchParams(window.location.search);
			var go = sp.get('go');
			var raw = '';
			if (go) {
				try { raw = atob(decodeURIComponent(go)); } catch(e) {}
			}
			var ticketMatch = raw.match(/ticket=([^&]+)/) || window.location.href.match(/ticket=([^&]+)/);
			if (ticketMatch && ticketMatch[1]) {
				return 'https://www.mrtech.cc/checkpoint.php?ticket=' + encodeURIComponent(ticketMatch[1]);
			}
		} catch(e) {}

		var linkr = '<?php echo isset($code['linkr']) ? esc_url_raw($code['linkr']) : ''; ?>';
		if (linkr && linkr !== '#') return linkr;

		return 'https://www.mrtech.cc/checkpoint.php';
	}

	function startStep2Countdown() {
		if (step2Started) return;
		step2Started = true;

		var bottomStatus = document.getElementById('bottom-status-text');
		var timerArea = document.getElementById('step2-timer-area');
		var linkArea = document.getElementById('step2-link-area');
		var getLinkBtn = document.getElementById('mr-get-link-btn');

		if (bottomStatus) {
			bottomStatus.textContent = 'Generating personal access link. Please wait for the countdown.';
			bottomStatus.style.color = '#38bdf8';
		}

		step2Timer = setInterval(function() {
			current2--;
			var curVal = document.getElementById('bottom-timer-val');
			if (curVal) curVal.textContent = current2;
			var curBtn = document.getElementById('mr-bottom-timer-btn');
			if (curBtn && current2 > 0) {
				curBtn.innerHTML = '⏳ Please Wait ' + current2 + 's...';
			}

			if (current2 <= 0) {
				clearInterval(step2Timer);
				if (timerArea) timerArea.style.display = 'none';
				if (bottomStatus) {
					bottomStatus.textContent = '✅ Destination link ready! Click below to proceed to checkpoint.';
					bottomStatus.style.color = '#10b981';
				}
				if (linkArea) linkArea.style.display = 'block';
				if (getLinkBtn) {
					getLinkBtn.onclick = function(e) {
						e.preventDefault();
						var dest = resolveCheckpointDestination();
						window.location.href = dest;
					};
				}
			}
		}, 1000);
	}

	window.mrInitStep2Watcher = function() {
		var step2Box = document.getElementById('bottom-safelink-box');
		if (!step2Box) return;

		if ('IntersectionObserver' in window) {
			var io = new IntersectionObserver(function(entries) {
				entries.forEach(function(entry) {
					if (entry.isIntersecting) {
						startStep2Countdown();
						io.disconnect();
					}
				});
			}, { threshold: 0.1 });
			io.observe(step2Box);
		} else {
			window.addEventListener('scroll', function onScroll() {
				var rect = step2Box.getBoundingClientRect();
				if (rect.top < window.innerHeight) {
					startStep2Countdown();
					window.removeEventListener('scroll', onScroll);
				}
			});
		}
	};
})();
</script>
<?php
	}
}

function wpsaf_inject_once($content) {
	if (defined('WPSAF_INJECTED_DONE') || empty($_GET['newsafelink'])) {
		return $content;
	}
	define('WPSAF_INJECTED_DONE', true);

	ob_start();
	newwpsafelink_top();
	$top = ob_get_clean();

	ob_start();
	newwpsafelink_bottom();
	$bottom = ob_get_clean();

	return $top . $content . $bottom;
}

add_filter('the_content', 'wpsaf_inject_once', 99);

add_filter('render_block', function($block_content, $block) {
	if (defined('WPSAF_INJECTED_DONE') || empty($_GET['newsafelink'])) {
		return $block_content;
	}
	if (isset($block['blockName']) && $block['blockName'] === 'core/post-content') {
		return wpsaf_inject_once($block_content);
	}
	return $block_content;
}, 99, 2);
