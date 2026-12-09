// Local logic test for functions/routes.mjs with an in-memory fake db.
// Run: node dev/test-routes.mjs
import { application } from '../functions/routes.mjs';

const UNIQUE = {
  users: r => r.username,
  sessions: r => r.token,
  daily_usage: r => `${r.username}|${r.day}`,
  admin_config: r => String(r.id),
};

class FakeBuilder {
  constructor(store, table) {
    this.store = store; this.table = table;
    this.action = 'select'; this.payload = null; this.cols = null;
    this.filters = []; this.ordered = null; this.lim = null;
  }
  select(cols) { this.cols = cols; return this; }
  insert(obj) { this.action = 'insert'; this.payload = obj; return this; }
  update(obj) { this.action = 'update'; this.payload = obj; return this; }
  delete() { this.action = 'delete'; return this; }
  eq(col, val) { this.filters.push([col, val]); return this; }
  order(col, opts) { this.ordered = [col, opts?.ascending !== false]; return this; }
  limit(n) { this.lim = n; return this; }
  then(resolve, reject) { try { resolve(this.run()); } catch (e) { reject(e); } }
  match(row) { return this.filters.every(([c, v]) => row[c] === v); }
  project(row) {
    if (!this.cols || this.cols === '*') return { ...row };
    const out = {};
    for (const c of this.cols.split(',').map(s => s.trim())) out[c] = row[c];
    return out;
  }
  run() {
    const rows = this.store.tables[this.table];
    if (this.action === 'insert') {
      const keyer = UNIQUE[this.table];
      const row = { ...this.payload };
      if (keyer && rows.some(r => keyer(r) === keyer(row))) {
        return { data: null, error: { code: '23505', status: 409 } };
      }
      rows.push(row);
      return { data: [this.project(row)], error: null };
    }
    const hits = rows.filter(r => this.match(r));
    if (this.action === 'update') {
      for (const row of hits) Object.assign(row, this.payload);
      return { data: hits.map(r => this.project(r)), error: null };
    }
    if (this.action === 'delete') {
      this.store.tables[this.table] = rows.filter(r => !this.match(r));
      return { data: hits.map(r => this.project(r)), error: null };
    }
    let result = hits;
    if (this.ordered) {
      const [col, asc] = this.ordered;
      result = [...result].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
    }
    if (this.lim != null) result = result.slice(0, this.lim);
    return { data: result.map(r => this.project(r)), error: null };
  }
}

function makeDb() {
  const store = { tables: { users: [], sessions: [], daily_usage: [], admin_config: [] } };
  return { store, from: table => new FakeBuilder(store, table) };
}

class FakeBackendError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

const db = makeDb();
const handle = application({ db, BackendError: FakeBackendError });

async function call(path, { method = 'GET', body, token, xToken } = {}) {
  const headers = {};
  let payload;
  if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  if (token) headers.authorization = `Bearer ${token}`;
  if (xToken) headers['x-auth-token'] = xToken;
  const request = new Request(`https://site.test/functions/v1/app${path}`, { method, headers, body: payload });
  try {
    const res = await handle({ request, requestId: 'local-test' });
    return { status: res.status, body: await res.json() };
  } catch (error) {
    if (error instanceof FakeBackendError) return { status: error.status, body: { error: error.code } };
    throw error;
  }
}

let pass = 0, failCount = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { failCount++; console.log(`FAIL ${name}${detail ? ' -> ' + JSON.stringify(detail) : ''}`); }
}

// health
let r = await call('/api/health');
check('health 200 ok', r.status === 200 && r.body.ok === true, r);

// admin login before init
r = await call('/api/login', { method: 'POST', body: { username: 'admin', password: 'secret99' } });
check('admin login before init -> 409', r.status === 409 && r.body.error === 'admin_not_initialized', r);

// first-run init
r = await call('/api/admin/init', { method: 'POST', body: { password: 'secret99' } });
check('admin init 200 token', r.status === 200 && typeof r.body.token === 'string' && r.body.token.length === 64, r);
const adminToken = r.body.token;
r = await call('/api/admin/init', { method: 'POST', body: { password: 'another1' } });
check('admin re-init rejected', r.status === 409, r);

// admin login
r = await call('/api/login', { method: 'POST', body: { username: 'admin', password: 'secret99' } });
check('admin login ok', r.status === 200 && r.body.role === 'admin', r);
r = await call('/api/login', { method: 'POST', body: { username: 'admin', password: 'wrong12' } });
check('admin wrong password 401', r.status === 401, r);

// create users
r = await call('/api/admin/users', { method: 'POST', token: adminToken, body: { username: 'alice', password: 'pw1234' } });
check('create alice 201', r.status === 201 && r.body.ok === true, r);
r = await call('/api/admin/users', { method: 'POST', token: adminToken, body: { username: 'alice', password: 'pw5678' } });
check('duplicate alice 409', r.status === 409 && r.body.error === 'username_taken', r);
r = await call('/api/admin/users', { method: 'POST', token: adminToken, body: { username: 'admin', password: 'pw1234' } });
check('cannot create reserved admin name', r.status === 400, r);
r = await call('/api/admin/users', { method: 'POST', body: { username: 'bob', password: 'pw1234' } });
check('anonymous create denied 401', r.status === 401, r);
r = await call('/api/admin/users', { method: 'POST', token: adminToken, body: { username: 'bob', password: 'pw1234' } });
check('create bob 201', r.status === 201, r);

// user login and window
r = await call('/api/login', { method: 'POST', body: { username: 'alice', password: 'pw1234' } });
check('alice login ok', r.status === 200 && r.body.role === 'user' && r.body.remain_ms > 295000, r);
const aliceToken = r.body.token;
r = await call('/api/login', { method: 'POST', body: { username: 'alice', password: 'wrong12' } });
check('alice wrong password 401', r.status === 401, r);

r = await call('/api/status', { token: aliceToken });
check('status running', r.status === 200 && r.body.remain_ms > 0 && r.body.remain_ms <= 300000, r);

// custom auth header path (gateway strips Authorization on the live site)
r = await call('/api/status', { xToken: aliceToken });
check('status via x-auth-token', r.status === 200 && r.body.role === 'user', r);
r = await call('/api/admin/users', { xToken: adminToken });
check('admin list via x-auth-token', r.status === 200 && Array.isArray(r.body.users), r);
r = await call('/api/admin/users', { xToken: 'f'.repeat(64) });
check('bogus x-auth-token 401', r.status === 401, r);

// window expiry is server-side and survives re-login
db.store.tables.daily_usage[0].started_at = new Date(Date.now() - 6 * 60 * 1000).toISOString();
r = await call('/api/touch', { method: 'POST', token: aliceToken });
check('touch after expiry -> 0', r.status === 200 && r.body.remain_ms === 0, r);
r = await call('/api/login', { method: 'POST', body: { username: 'alice', password: 'pw1234' } });
check('re-login stays locked', r.status === 200 && r.body.remain_ms === 0, r);

// admin list shows usage
r = await call('/api/admin/users', { token: adminToken });
check('admin list users + usage', r.status === 200 && r.body.users.length === 2 && r.body.users.some(u => u.username === 'alice' && u.today_started_at), r);

// reset password
r = await call('/api/admin/users/reset', { method: 'POST', token: adminToken, body: { username: 'bob', password: 'newpw1' } });
check('reset bob ok', r.status === 200, r);
r = await call('/api/login', { method: 'POST', body: { username: 'bob', password: 'pw1234' } });
check('bob old password rejected', r.status === 401, r);
r = await call('/api/login', { method: 'POST', body: { username: 'bob', password: 'newpw1' } });
check('bob new password ok', r.status === 200, r);
const bobToken = r.body.token;

// delete user invalidates sessions
r = await call('/api/admin/users/delete', { method: 'POST', token: adminToken, body: { username: 'bob' } });
check('delete bob ok', r.status === 200, r);
r = await call('/api/status', { token: bobToken });
check('deleted bob session invalid', r.status === 401, r);
r = await call('/api/login', { method: 'POST', body: { username: 'bob', password: 'newpw1' } });
check('deleted bob login fails', r.status === 401, r);

// logout
r = await call('/api/logout', { method: 'POST', token: aliceToken });
check('logout ok', r.status === 200, r);
r = await call('/api/status', { token: aliceToken });
check('logged-out token invalid', r.status === 401, r);

// admin password change
r = await call('/api/admin/password', { method: 'POST', token: adminToken, body: { old_password: 'secret99', new_password: 'secret00' } });
check('admin password change ok', r.status === 200, r);
r = await call('/api/login', { method: 'POST', body: { username: 'admin', password: 'secret99' } });
check('admin old password rejected', r.status === 401, r);
r = await call('/api/login', { method: 'POST', body: { username: 'admin', password: 'secret00' } });
check('admin new password ok', r.status === 200, r);

console.log(`\n${pass} passed, ${failCount} failed`);
process.exit(failCount ? 1 : 0);
