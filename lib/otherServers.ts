/**
 * The setting that blocks all servers but the one of this site. The browser enforces it, with a
 * content security policy. The app itself only turns it on and off.
 */

import { reloadAllWindows } from './windows';

const KEY = 'blockOtherServers';

/** This is only about where requests go. The code of the page may do all it otherwise can. */
const POLICY = "default-src 'self' blob: data: 'unsafe-inline' 'unsafe-eval'; form-action 'self'";

/**
 * Runs at the start of the page, before anything can make a request.
 *
 * A policy cannot be taken back, so a window with another setting than the current one starts over.
 * That includes windows that were left and come back from the browser's memory.
 *
 * Browsers apply the policy of a page only to workers that come from a blob. DuckDB runs in a worker,
 * and queries can read from any address, so all workers get started that way.
 */
export const OTHER_SERVERS_SCRIPT = `(() => {
  const read = () => { try { return localStorage.getItem('${KEY}') === 'true'; } catch { return false; } };
  const isBlocking = read();
  for (const type of ['storage', 'pageshow']) addEventListener(type, () => { if (read() !== isBlocking) location.reload(); });
  if (!isBlocking) return;
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "${POLICY}";
  document.head.append(policy);
  window.Worker = class extends Worker {
    constructor(address, options) {
      const code = 'importScripts(' + JSON.stringify(new URL(address, location.href).href) + ')';
      super(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })), options);
    }
  };
})();`;

/** Whether the browser blocks other servers for this window */
export function isBlockingOtherServers(): boolean {
  return typeof document !== 'undefined' && document.querySelector('meta[http-equiv="Content-Security-Policy"]') !== null;
}

/** Reloads all windows, since they work with the same database. */
export function blockOtherServers(isBlocking: boolean): void {
  if (isBlocking) localStorage.setItem(KEY, 'true');
  else localStorage.removeItem(KEY);
  reloadAllWindows();
}

/** Why something with an address in it may have failed, or null if it is not the setting. DuckDB's errors do not tell. */
export function explainBlocked(text: string): string | null {
  return isBlockingOtherServers() && /\b(https?|s3|gcs|gs|r2|hf):\/\//i.test(text)
    ? 'Other servers are blocked. You can allow them in the settings.'
    : null;
}
