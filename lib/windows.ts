/** Reloads all windows of the app together, after changes that none of them can take over while it runs. */

const CHANNEL = 'homebench:reset';

export function reloadAllWindows(): void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(null);
  channel.close();
  window.location.reload();
}

/** Reload when another window asks for it. Returns a function that ends this. */
export function followReloads(): () => void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = () => window.location.reload();
  return () => channel.close();
}
