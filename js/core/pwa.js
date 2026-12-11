// When may the service worker be registered? https or localhost only (never on file:// or plain
// http LAN), and never during ?test=1 runs unless ?sw=1 asks for it (a cache-first worker would
// serve stale code to the test suite and to development).
export function shouldRegisterSW({ protocol, hostname, search }) {
  const secure = protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1';
  if (!secure) return false;
  const q = new URLSearchParams(search || '');
  if (q.get('test') === '1' && q.get('sw') !== '1') return false;
  return true;
}
