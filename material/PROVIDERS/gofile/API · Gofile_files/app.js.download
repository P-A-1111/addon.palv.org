import { $ } from './core/dom.js';
import { initAnalytics } from './core/analytics.js';
import { Router } from './core/router.js';
import { setRouter } from './core/navigation.js';
import { initShell } from './layout/shell.js';
import { initAccounts } from './accounts/accountService.js';
import { routes, notFound } from './pages/index.js';

try {
  initAnalytics();
  initShell($('#app'));

  const router = new Router({ outlet: $('#page'), notFound });
  setRouter(router);
  for (const [path, route] of routes) router.register(path, route);
  router.start();

  // Accounts init must never block the app: an unreachable API only degrades
  // the account area instead of locking the whole app.
  initAccounts().catch((error) => console.error('[accounts] init failed:', error));
} catch (error) {
  // A boot failure must never leave the visitor on the loading spinner.
  console.error('[gofile] Boot failed:', error);
  const app = $('#app');
  if (app) {
    app.innerHTML = `
      <div class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p class="text-sm font-semibold text-white">Something went wrong while starting the app.</p>
        <p class="text-sm text-slate-400">Check the browser console, then reload the page.</p>
      </div>
    `;
  }
}
