// Confirm-gating for the two dangerous Remote Management toggles (P0-4, P0-5).
// Pure decisions, kept out of the component so they can be unit-tested.

/**
 * P0-4: turning "Disable Control Panel" ON hides the panel itself; the
 * change is only reversible via API/SSH. Confirm only when the toggle is
 * being switched on — switching it back off is safe and needs no dialog.
 */
export function shouldConfirmDisableControlPanel(current: boolean, next: boolean): boolean {
  return next && !current;
}

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '0.0.0.0',
]);

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  // Empty/unknown is NOT loopback: fail-safe is remote (show the dialog).
  return normalized !== '' && LOOPBACK_HOSTNAMES.has(normalized);
}

function apiBaseHostname(apiBase: string): string {
  const normalized = (apiBase || '').trim();
  if (!normalized) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(normalized) ? normalized : `http://${normalized}`);
    return url.hostname;
  } catch {
    return '';
  }
}

/**
 * P0-5: the backend treats a management client as local only when the TCP
 * connection comes from 127.0.0.1/::1 (handler.go Middleware:
 * `localClient := clientIP == "127.0.0.1" || clientIP == "::1"`). The
 * browser reaches the gateway through apiBase, so apiBase's hostname is
 * the right signal: a loopback apiBase means a local client, anything
 * else means remote. A relative/empty apiBase is same-origin, so fall
 * back to the page's own hostname. Unknown or unparseable input is
 * treated as remote (fail-safe: show the dialog rather than risk a
 * silent lockout).
 */
export function isRemoteConnection(apiBase: string, locationHostname: string): boolean {
  const host = apiBaseHostname(apiBase) || (locationHostname || '').trim();
  return !isLoopbackHostname(host);
}

/**
 * P0-5: turning "Allow Remote Access" OFF while connected from a remote
 * host locks this browser out of the management API at once (403 on the
 * next request). Confirm only in that case; a local client is never
 * locked out (the backend always allows loopback), so no dialog is
 * needed there. Turning remote access back ON is safe and needs no
 * dialog either.
 */
export function shouldConfirmAllowRemoteOff(
  current: boolean,
  next: boolean,
  isRemote: boolean
): boolean {
  return current && !next && isRemote;
}
