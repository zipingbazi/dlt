// Dependency injection is only for local tests. index.ts retains Deno.serve.
// Account and usage data live in the site database; the browser calls the
// same-origin Function. Passwords are stored as salted SHA-256 digests.
const WINDOW_MS = 5 * 60 * 1000;
const SESSION_MS_USER = 7 * 24 * 3600 * 1000;
const SESSION_MS_ADMIN = 12 * 3600 * 1000;

export function application({ db, BackendError }) {
  const enc = new TextEncoder();
  const fail = (code, status) => { throw new BackendError(code, status); };
  const rows = result => { if (result.error) fail(result.error.code, result.error.status); return result.data; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const sha256Hex = async s => toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  const randHex = bytes => { const b = new Uint8Array(bytes); crypto.getRandomValues(b); return toHex(b.buffer); };
  const hashPassword = (salt, password) => sha256Hex(`${salt}:${password}`);
  const dayString = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const eqStr = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  };
  const validUsername = v => typeof v === 'string' && /^[A-Za-z0-9_\u4e00-\u9fa5]{2,16}$/.test(v);
  const validPassword = v => typeof v === 'string' && v.length >= 4 && v.length <= 64;

  async function input(request) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) fail('invalid_input', 400);
    const reader = request.body?.getReader(); if (!reader) fail('invalid_input', 400);
    let size = 0; const chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.length;
        if (size > 8192) { await reader.cancel(); fail('payload_too_large', 413); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { fail('invalid_input', 400); }
  }

  function windowState(rec) {
    const remain = WINDOW_MS - (Date.now() - new Date(rec.started_at).getTime());
    return { remainMs: Math.max(0, remain), locked: remain <= 0 };
  }

  // Starts today's 5-minute window for a user if it has not started yet.
  // Idempotent per (username, day); a duplicate insert re-reads the winner.
  async function ensureWindow(username) {
    const day = dayString();
    const found = rows(await db.from('daily_usage').select('username,day,started_at').eq('username', username).eq('day', day).limit(1));
    if (found?.length) return found[0];
    const startedAt = new Date().toISOString();
    const inserted = await db.from('daily_usage').insert({ username, day, started_at: startedAt }).select('username,day,started_at');
    if (!inserted.error && inserted.data?.length) return inserted.data[0];
    const again = rows(await db.from('daily_usage').select('username,day,started_at').eq('username', username).eq('day', day).limit(1));
    if (!again?.length) fail('usage_unavailable', 503);
    return again[0];
  }

  async function readWindow(username) {
    const day = dayString();
    const found = rows(await db.from('daily_usage').select('username,day,started_at').eq('username', username).eq('day', day).limit(1));
    if (!found?.length) return { remainMs: WINDOW_MS, locked: false, started: false };
    return { ...windowState(found[0]), started: true };
  }

  async function createSession(username, role) {
    const token = randHex(32);
    const ttl = role === 'admin' ? SESSION_MS_ADMIN : SESSION_MS_USER;
    const expiresAt = new Date(Date.now() + ttl).toISOString();
    rows(await db.from('sessions').insert({ token, username, role, expires_at: expiresAt }));
    try {
      const old = await db.from('sessions').select('token,expires_at').eq('username', username).limit(50);
      if (!old.error && old.data?.length) {
        for (const s of old.data) {
          if (s.token !== token && new Date(s.expires_at).getTime() <= Date.now()) {
            await db.from('sessions').delete().eq('token', s.token);
          }
        }
      }
    } catch { /* cleanup is best-effort */ }
    return { token, role, expiresAt };
  }

  // Custom header first: the platform gateway may consume Authorization for
  // its own identity, so the session token also travels in X-Auth-Token.
  function tokenFrom(request) {
    const custom = (request.headers.get('x-auth-token') || '').trim();
    if (/^[0-9a-f]{64}$/.test(custom)) return custom;
    const auth = request.headers.get('authorization') || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    return /^[0-9a-f]{64}$/.test(bearer) ? bearer : '';
  }

  async function sessionFrom(request) {
    const token = tokenFrom(request);
    if (!token) return null;
    const found = rows(await db.from('sessions').select('token,username,role,expires_at').eq('token', token).limit(1));
    if (!found?.length) return null;
    if (new Date(found[0].expires_at).getTime() <= Date.now()) return null;
    return found[0];
  }
  const requireSession = s => { if (!s) fail('unauthorized', 401); return s; };
  const requireAdmin = s => { requireSession(s); if (s.role !== 'admin') fail('forbidden', 403); return s; };

  async function adminRow() {
    const found = rows(await db.from('admin_config').select('id,salt,pass_hash').eq('id', 1).limit(1));
    return found?.length ? found[0] : null;
  }

  async function loginUser(name, password) {
    const found = rows(await db.from('users').select('username,salt,pass_hash,disabled').eq('username', name).limit(1));
    if (!found?.length) { await sleep(300); fail('invalid_credentials', 401); }
    const user = found[0];
    if (user.disabled) fail('account_disabled', 403);
    const hash = await hashPassword(user.salt, password);
    if (!eqStr(hash, user.pass_hash)) { await sleep(300); fail('invalid_credentials', 401); }
    const win = windowState(await ensureWindow(name));
    const session = await createSession(name, 'user');
    return { token: session.token, name, role: 'user', remain_ms: win.remainMs };
  }

  return async ctx => {
    const request = ctx.request;
    const pathname = new URL(request.url).pathname;
    const match = pathname.match(/^\/(?:functions\/v1\/)?(?:app|app-d[0-9a-f]{32})(\/.*)?$/);
    if (!match) fail('not_found', 404);
    const path = match[1] || '/';
    const method = request.method;

    if (path === '/api/health' && method === 'GET') return Response.json({ ok: true });

    if (path === '/api/login' && method === 'POST') {
      const body = await input(request);
      const name = typeof body?.username === 'string' ? body.username.trim() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!validUsername(name) || !validPassword(password)) fail('invalid_input', 400);
      if (name === 'admin') {
        const row = await adminRow();
        if (!row) fail('admin_not_initialized', 409);
        const hash = await hashPassword(row.salt, password);
        if (!eqStr(hash, row.pass_hash)) { await sleep(300); fail('invalid_credentials', 401); }
        const session = await createSession('admin', 'admin');
        return Response.json({ token: session.token, name: 'admin', role: 'admin' });
      }
      return Response.json(await loginUser(name, password));
    }

    // Pure read: reports today's window without starting it.
    if (path === '/api/status' && method === 'GET') {
      const session = requireSession(await sessionFrom(request));
      if (session.role === 'admin') return Response.json({ name: session.username, role: 'admin' });
      const win = await readWindow(session.username);
      return Response.json({ name: session.username, role: 'user', remain_ms: win.remainMs });
    }

    // Starts today's window for a restored session (POST on purpose).
    if (path === '/api/touch' && method === 'POST') {
      const session = requireSession(await sessionFrom(request));
      if (session.role === 'admin') return Response.json({ name: session.username, role: 'admin' });
      const win = windowState(await ensureWindow(session.username));
      return Response.json({ name: session.username, role: 'user', remain_ms: win.remainMs });
    }

    if (path === '/api/logout' && method === 'POST') {
      const token = tokenFrom(request);
      if (token) {
        try { await db.from('sessions').delete().eq('token', token); } catch { /* best-effort */ }
      }
      return Response.json({ ok: true });
    }

    // Presence flags only, for diagnosing which headers survive the gateway.
    if (path === '/api/debug/headers' && method === 'GET') {
      const h = request.headers;
      return Response.json({
        ok: true,
        has_authorization: Boolean(h.get('authorization')),
        has_x_auth_token: Boolean(h.get('x-auth-token')),
        has_cookie: Boolean(h.get('cookie')),
      });
    }

    if (path === '/api/admin/init' && method === 'POST') {
      const body = await input(request);
      if (!validPassword(body?.password)) fail('invalid_input', 400);
      if (await adminRow()) fail('admin_already_initialized', 409);
      const salt = randHex(8);
      const passHash = await hashPassword(salt, body.password);
      const inserted = await db.from('admin_config').insert({ id: 1, salt, pass_hash: passHash, updated_at: new Date().toISOString() });
      if (inserted.error) fail('admin_already_initialized', 409);
      const session = await createSession('admin', 'admin');
      return Response.json({ token: session.token, name: 'admin', role: 'admin' });
    }

    if (path === '/api/admin/password' && method === 'POST') {
      const body = await input(request);
      requireAdmin(await sessionFrom(request));
      if (!validPassword(body?.old_password) || !validPassword(body?.new_password)) fail('invalid_input', 400);
      const row = await adminRow();
      if (!row) fail('admin_not_initialized', 409);
      const oldHash = await hashPassword(row.salt, body.old_password);
      if (!eqStr(oldHash, row.pass_hash)) fail('invalid_credentials', 401);
      const salt = randHex(8);
      const passHash = await hashPassword(salt, body.new_password);
      rows(await db.from('admin_config').update({ salt, pass_hash: passHash, updated_at: new Date().toISOString() }).eq('id', 1));
      return Response.json({ ok: true });
    }

    if (path === '/api/admin/users' && method === 'GET') {
      requireAdmin(await sessionFrom(request));
      const users = rows(await db.from('users').select('username,disabled,created_at').order('created_at', { ascending: true }).limit(500));
      const day = dayString();
      const usages = rows(await db.from('daily_usage').select('username,started_at').eq('day', day).limit(500));
      const started = new Map((usages || []).map(u => [u.username, u.started_at]));
      return Response.json({
        users: (users || []).map(u => ({
          username: u.username,
          disabled: Boolean(u.disabled),
          created_at: u.created_at,
          today_started_at: started.get(u.username) || null,
        })),
      });
    }

    if (path === '/api/admin/users' && method === 'POST') {
      requireAdmin(await sessionFrom(request));
      const body = await input(request);
      const name = typeof body?.username === 'string' ? body.username.trim() : '';
      if (!validUsername(name) || name === 'admin') fail('invalid_input', 400);
      if (!validPassword(body?.password)) fail('invalid_input', 400);
      const salt = randHex(8);
      const passHash = await hashPassword(salt, body.password);
      const inserted = await db.from('users').insert({ username: name, salt, pass_hash: passHash, disabled: false, created_at: new Date().toISOString() });
      if (inserted.error) {
        if (inserted.error.code === '23505') fail('username_taken', 409);
        fail(inserted.error.code, inserted.error.status);
      }
      return Response.json({ ok: true, username: name }, { status: 201 });
    }

    if (path === '/api/admin/users/delete' && method === 'POST') {
      requireAdmin(await sessionFrom(request));
      const body = await input(request);
      const name = typeof body?.username === 'string' ? body.username.trim() : '';
      if (!validUsername(name)) fail('invalid_input', 400);
      const found = rows(await db.from('users').select('username').eq('username', name).limit(1));
      if (!found?.length) fail('not_found', 404);
      rows(await db.from('users').delete().eq('username', name));
      rows(await db.from('sessions').delete().eq('username', name));
      return Response.json({ ok: true });
    }

    if (path === '/api/admin/users/reset' && method === 'POST') {
      requireAdmin(await sessionFrom(request));
      const body = await input(request);
      const name = typeof body?.username === 'string' ? body.username.trim() : '';
      if (!validUsername(name) || !validPassword(body?.password)) fail('invalid_input', 400);
      const found = rows(await db.from('users').select('username').eq('username', name).limit(1));
      if (!found?.length) fail('not_found', 404);
      const salt = randHex(8);
      const passHash = await hashPassword(salt, body.password);
      rows(await db.from('users').update({ salt, pass_hash: passHash }).eq('username', name));
      return Response.json({ ok: true });
    }

    fail('not_found', 404);
  };
}
