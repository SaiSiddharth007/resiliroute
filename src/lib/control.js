// Control-room sign-in. The PIN is checked on the server; the browser only holds an HttpOnly cookie.
async function call(method, body) {
  const res = await fetch('/api/ops', { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body && JSON.stringify(body), cache: 'no-store' })
    .catch(() => { throw new Error('No connection. Check your internet and try again.'); });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Could not reach the server. Try again.');
  return data;
}
export const control = { status: () => call('GET'), signIn: (pin) => call('POST', { pin }), signOut: () => call('DELETE') };
