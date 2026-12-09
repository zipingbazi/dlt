'use strict';

/* ---------------- utils ---------------- */
const $ = (s) => document.querySelector(s);
const pad2 = (n) => String(n).padStart(2, '0');
const COMBO_FRONT = 324632;   // C(35,5)
const COMBO_BACK = 66;        // C(12,2)

function comb(n, k) {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

function fmtTs(d) {
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/* ---------------- random source ---------------- */
function randInt(max) {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let x;
  do { crypto.getRandomValues(buf); x = buf[0]; } while (x >= limit);
  return x % max;
}

function shuffleTake(max, count) {
  const pool = Array.from({ length: max }, (_, i) => i + 1);
  for (let i = 0; i < count; i++) {
    const j = i + randInt(max - i);
    const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
  }
  return pool.slice(0, count).sort((a, b) => a - b);
}

function pickTicket() {
  return { f: shuffleTake(35, 5), b: shuffleTake(12, 2) };
}

async function fingerprint(str) {
  if (crypto.subtle) {
    try {
      const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
      const hex = Array.from(new Uint8Array(d).slice(0, 10)).map((x) => x.toString(16).padStart(2, '0')).join('');
      return 'sha256:' + hex;
    } catch (e) { /* fall through */ }
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'fnv1a:' + h.toString(16).padStart(8, '0');
}

/* ---------------- accounts & daily usage window ---------------- */
// 云端模式：账号存在服务器数据库，管理员在 /admin.html 增删改（推荐）。
// 回退模式：GitHub Pages 等没有云函数的静态环境，使用下面内置列表。
const ACCOUNTS = [
  { u: 'dlt1', p: '1234' },
  { u: 'dlt2', p: '1234' },
  { u: 'dlt3', p: '1234' },
  { u: 'dlt4', p: '1234' },
  { u: 'dlt5', p: '1234' },
  { u: 'dlt6', p: '1234' },
  { u: 'dlt7', p: '1234' },
  { u: 'dlt8', p: '1234' },
  { u: 'dlt9', p: '1234' },
  { u: 'dlt10', p: '1234' },
];
const USER_KEY = 'dlt_user_v2';
const ACCESS_KEY = 'dlt_access_v2';
const TOKEN_KEY = 'dlt_token_v1';
const WINDOW_MS = 5 * 60 * 1000;

const API_BASE = '/functions/v1/app';
let cloud = null;        // { name, role } 云端会话
let cloudDeadline = 0;   // 云端 5 分钟窗口结束时间戳
let backendDead = false; // 静态环境：云函数不可用

async function api(path, { method = 'GET', body, auth } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const useToken = auth !== undefined ? auth : localStorage.getItem(TOKEN_KEY);
  if (useToken) {
    headers.Authorization = 'Bearer ' + useToken;
    headers['X-Auth-Token'] = useToken;
  }
  let res;
  try {
    res = await fetch(API_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  } catch (e) {
    const err = new Error('network_error');
    err.code = 'network_error';
    throw err;
  }
  if (!res.headers.get('content-type')?.includes('application/json')) {
    const err = new Error('no_backend');
    err.code = 'no_backend';
    throw err;
  }
  let data = null;
  try { data = await res.json(); } catch (e) { /* handled below */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || 'request_failed');
    err.code = (data && data.error) || 'request_failed';
    err.status = res.status;
    throw err;
  }
  return data;
}

async function restoreCloud() {
  try {
    await api('/api/health', { auth: null });
  } catch (e) {
    backendDead = true;
    refreshAccountUI();
    refreshQuotaUI();
    return;
  }
  const tok = localStorage.getItem(TOKEN_KEY);
  if (!tok) return;
  try {
    const r = await api('/api/touch', { method: 'POST' });
    cloud = { name: r.name, role: r.role };
    cloudDeadline = r.role === 'user' ? Date.now() + r.remain_ms : 0;
  } catch (e) {
    if (e.status === 401) localStorage.removeItem(TOKEN_KEY);
  }
  refreshAccountUI();
  refreshQuotaUI();
}

setInterval(async () => {
  if (!cloud) return;
  try {
    const r = await api('/api/status');
    if (r.role === 'user') cloudDeadline = Date.now() + r.remain_ms;
    refreshQuotaUI();
  } catch (e) {
    if (e.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      cloud = null;
      cloudDeadline = 0;
      refreshAccountUI();
      refreshQuotaUI();
    }
  }
}, 30000);

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function currentUser() {
  if (cloud) return cloud.name;
  try {
    const o = JSON.parse(localStorage.getItem(USER_KEY));
    if (o && o.name) return o.name;
  } catch (e) { /* ignore */ }
  return null;
}

function loadAccess() {
  try {
    const o = JSON.parse(localStorage.getItem(ACCESS_KEY));
    if (o && typeof o === 'object') return o;
  } catch (e) { /* corrupted -> fresh */ }
  return {};
}

function accessState(name) {
  if (!name) return { state: 'guest', remain: 0 };
  if (cloud && name === cloud.name) {
    if (cloud.role === 'admin') return { state: 'active', remain: Infinity };
    const remain = Math.max(0, cloudDeadline - Date.now());
    return { state: remain > 0 ? 'active' : 'expired', remain };
  }
  const all = loadAccess();
  let rec = all[name];
  if (!rec || rec.d !== todayStr()) {
    rec = { d: todayStr(), t0: Date.now() };
    all[name] = rec;
    localStorage.setItem(ACCESS_KEY, JSON.stringify(all));
  }
  const remain = WINDOW_MS - (Date.now() - rec.t0);
  return { state: remain > 0 ? 'active' : 'expired', remain: Math.max(0, remain) };
}

function fmtMmSs(ms) {
  const s = Math.ceil(ms / 1000);
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

function refreshQuotaUI() {
  const name = currentUser();
  const st = accessState(name);
  const box = $('#quotaBox');
  const hint = $('#quotaHint');
  box.classList.remove('low', 'empty');
  if (cloud && cloud.role === 'admin') {
    $('#quotaNum').textContent = '—';
    $('#quotaMax').textContent = '/ ADMIN';
    hint.textContent = '管理员账号 · 不受每日时长限制';
    $('#quotaBar').style.width = '100%';
    setLockTip(null);
    return st;
  }
  if (st.state === 'guest') {
    $('#quotaNum').textContent = '—';
    $('#quotaMax').textContent = '';
    hint.textContent = '请登录后使用 · 游客不可生成';
    box.classList.add('empty');
    $('#quotaBar').style.width = '0%';
    setLockTip('请登录后使用');
    return st;
  }
  if (st.state === 'expired') {
    $('#quotaNum').textContent = '00:00';
    $('#quotaMax').textContent = '/ 05:00';
    hint.textContent = `账号 ${name} · 今日时间已用完，明天 0 点恢复`;
    box.classList.add('empty');
    $('#quotaBar').style.width = '0%';
    setLockTip('今日使用时间已用完，明天 0 点恢复');
    return st;
  }
  $('#quotaNum').textContent = fmtMmSs(st.remain);
  $('#quotaMax').textContent = '/ 05:00';
  hint.textContent = `账号 ${name} · 每日 5 分钟使用时间`;
  box.classList.toggle('low', st.remain <= 60000);
  $('#quotaBar').style.width = (st.remain / WINDOW_MS) * 100 + '%';
  setLockTip(null);
  return st;
}

/* 生成按钮锁定时的悬停提示 */
function setLockTip(msg) {
  for (const b of [$('#btnRandom'), $('#btnRandom5')]) {
    if (msg) b.dataset.locktip = msg;
    else delete b.dataset.locktip;
  }
  if (!msg) hideTip();
}
function showTipAt(el, msg) {
  const t = $('#tip');
  const r = el.getBoundingClientRect();
  t.textContent = msg;
  t.style.left = `${r.left + r.width / 2}px`;
  t.style.top = `${r.top - 10}px`;
  t.classList.add('show');
}
function hideTip() { $('#tip').classList.remove('show'); }

function refreshAccountUI() {
  const name = currentUser();
  const area = $('#accountArea');
  if (name) {
    area.innerHTML = `<div class="acc-chip"><span class="acc-avatar">${name.slice(0, 1).toUpperCase()}</span><span>${name}</span><button class="logout" id="btnLogout">退出</button></div>`;
    $('#btnLogout').addEventListener('click', logout);
  } else {
    area.innerHTML = '<button class="btn ghost tiny" id="btnLogin">登录</button>';
    $('#btnLogin').addEventListener('click', openAuthModal);
  }
  syncRecent();
}

function openAuthModal() {
  $('#authErr').textContent = '';
  $('#authUser').value = '';
  $('#authPass').value = '';
  $('#authModal').hidden = false;
  setTimeout(() => $('#authUser').focus(), 60);
}
function closeAuthModal() { $('#authModal').hidden = true; }

async function doLogin() {
  const u = $('#authUser').value.trim();
  const p = $('#authPass').value;
  const err = $('#authErr');
  if (!u || !p) { err.textContent = '请输入账号和密码'; return; }
  if (!backendDead) {
    $('#authLogin').disabled = true;
    try {
      const r = await api('/api/login', { method: 'POST', auth: null, body: { username: u, password: p } });
      localStorage.setItem(TOKEN_KEY, r.token);
      localStorage.removeItem(USER_KEY);
      cloud = { name: r.name, role: r.role };
      cloudDeadline = r.role === 'user' ? Date.now() + r.remain_ms : 0;
      closeAuthModal();
      refreshAccountUI();
      const st = refreshQuotaUI();
      showToast(r.role === 'admin' ? '管理员已登录' : st.state === 'active' ? `欢迎回来，${r.name}` : `账号 ${r.name} 今日时间已用完，明天再来`);
      return;
    } catch (e) {
      if (e.code === 'invalid_credentials') { err.textContent = '账号或密码不正确'; return; }
      if (e.code === 'account_disabled') { err.textContent = '该账号已被停用'; return; }
      if (e.code === 'admin_not_initialized') { err.textContent = '管理员尚未初始化，请先打开 /admin.html 完成设置'; return; }
      if (e.code === 'invalid_input') { err.textContent = '账号或密码格式不正确'; return; }
      if (e.code === 'no_backend') {
        backendDead = true; // 静态环境，走内置账号回退
      } else if (e.status === 401) {
        err.textContent = '账号或密码不正确'; return;
      } else if (e.status === 403) {
        err.textContent = '该账号已被停用'; return;
      } else if (e.code === 'network_error' || e.status === 503) {
        err.textContent = '云端暂时不可用，请稍后再试'; return;
      } else {
        err.textContent = '登录失败，请重试'; return;
      }
    } finally {
      $('#authLogin').disabled = false;
    }
  }
  const acc = ACCOUNTS.find((a) => a.u === u && a.p === p);
  if (!acc) { err.textContent = '账号或密码不正确'; return; }
  localStorage.setItem(USER_KEY, JSON.stringify({ name: acc.u }));
  closeAuthModal();
  refreshAccountUI();
  const st = refreshQuotaUI();
  showToast(st.state === 'active' ? `欢迎回来，${acc.u}` : `账号 ${acc.u} 今日时间已用完，明天再来`);
}

function logout() {
  if (cloud) {
    api('/api/logout', { method: 'POST' }).catch(() => {});
    localStorage.removeItem(TOKEN_KEY);
    cloud = null;
    cloudDeadline = 0;
    refreshAccountUI();
    refreshQuotaUI();
    showToast('已退出登录');
    return;
  }
  localStorage.removeItem(USER_KEY);
  refreshAccountUI();
  refreshQuotaUI();
  showToast('已退出登录');
}

/* ---------------- clock ---------------- */
function tickClock() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  $('#clock').textContent = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
setInterval(tickClock, 1000);
tickClock();

/* ---------------- background particles ---------------- */
(function bgCanvas() {
  const cv = document.getElementById('bg');
  const ctx = cv.getContext('2d');
  let W, H, pts = [];

  function resize() {
    W = cv.width = window.innerWidth;
    H = cv.height = window.innerHeight;
    const count = Math.min(80, Math.floor((W * H) / 24000));
    pts = Array.from({ length: count }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.22,
      vy: (Math.random() - 0.5) * 0.22,
      r: Math.random() * 1.4 + 0.5,
    }));
  }
  resize();
  window.addEventListener('resize', resize);

  function frame() {
    ctx.clearRect(0, 0, W, H);
    for (const p of pts) {
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > W) p.vx *= -1;
      if (p.y < 0 || p.y > H) p.vy *= -1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(90, 180, 255, 0.35)';
      ctx.fill();
    }
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const dx = pts[i].x - pts[j].x;
        const dy = pts[i].y - pts[j].y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 130 * 130) {
          const a = (1 - Math.sqrt(d2) / 130) * 0.1;
          ctx.strokeStyle = `rgba(70, 214, 255, ${a.toFixed(3)})`;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(pts[i].x, pts[i].y);
          ctx.lineTo(pts[j].x, pts[j].y);
          ctx.stroke();
        }
      }
    }
    requestAnimationFrame(frame);
  }
  frame();
})();

/* ---------------- ticker ---------------- */
(function ticker() {
  const d = DRAWS[0];
  const latest = `第 ${d.n} 期 · ${d.d} 开奖 · 前区 ${d.f.map(pad2).join(' ')} · 后区 ${d.b.map(pad2).join(' ')}` + (d.pool ? ` · 奖池 ¥${d.pool}` : '');
  const text =
    `${latest} <span class="gap">///</span>` +
    `本站号码由浏览器密码学随机数在本地生成，仅供娱乐 <span class="gap">///</span>` +
    `随机选号与开奖结果无关，请理性购彩 <span class="gap">///</span>` +
    `数据覆盖最近 ${DRAWS.length} 期官方公开开奖记录 <span class="gap">///</span>`;
  $('#tickerInner').innerHTML = `<b>LATEST</b>&nbsp;&nbsp;${text}&nbsp;&nbsp;&nbsp;&nbsp;${text}`;
  $('#statLatest').textContent = d.n;
})();

/* ---------------- number grids ---------------- */
const selF = new Set();
const selB = new Set();

function buildGrid(el, max, set, zone) {
  el.innerHTML = '';
  for (let n = 1; n <= max; n++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cell ' + zone;
    b.dataset.n = n;
    b.textContent = pad2(n);
    b.addEventListener('click', () => {
      if (set.has(n)) set.delete(n); else set.add(n);
      b.classList.toggle('on');
      syncCalc();
    });
    el.appendChild(b);
  }
}

function applyTicketToGrid(t) {
  selF.clear(); selB.clear();
  t.f.forEach((n) => selF.add(n));
  t.b.forEach((n) => selB.add(n));
  for (const cell of document.querySelectorAll('#frontGrid .cell')) {
    cell.classList.toggle('on', selF.has(Number(cell.dataset.n)));
  }
  for (const cell of document.querySelectorAll('#backGrid .cell')) {
    cell.classList.toggle('on', selB.has(Number(cell.dataset.n)));
  }
  syncCalc();
}

function clearGrid() {
  selF.clear(); selB.clear();
  document.querySelectorAll('.num-grid .cell.on').forEach((c) => c.classList.remove('on'));
  syncCalc();
}

function syncCalc() {
  const f = selF.size, b = selB.size;
  $('#fCount').textContent = `${f} / 5`;
  $('#bCount').textContent = `${b} / 2`;
  $('#fCount').classList.toggle('over', f > 5);
  $('#bCount').classList.toggle('over', b > 2);
  const line = $('#calcLine');
  line.classList.remove('hit', 'warn');
  if (f === 0 && b === 0) {
    line.textContent = '点击号码手动复选，或直接机选 — 复选后自动计算注数与金额';
  } else if (f < 5 || b < 2) {
    line.classList.add('warn');
    const tips = [];
    if (f < 5) tips.push(`前区还需 ${5 - f} 个`);
    if (b < 2) tips.push(`后区还需 ${2 - b} 个`);
    line.textContent = `复选未完成 — ${tips.join('，')}`;
  } else {
    const n = comb(f, 5) * comb(b, 2);
    line.classList.add('hit');
    line.textContent = `复式组合：前区 C(${f},5) × 后区 C(${b},2) = ${n.toLocaleString('en-US')} 注 · ${(n * 2).toLocaleString('en-US')} 元`;
  }
}

/* ---------------- output ---------------- */
const RECENT_KEY = 'dlt_recent_v1';
const RECENT_MAX = 50;
let recent = [];

function loadRecent(name) {
  if (!name) return [];
  try {
    const all = JSON.parse(localStorage.getItem(RECENT_KEY));
    if (all && Array.isArray(all[name])) return all[name];
  } catch (e) { /* corrupted -> fresh */ }
  return [];
}
function saveRecent(name, list) {
  if (!name) return;
  let all = {};
  try { all = JSON.parse(localStorage.getItem(RECENT_KEY)) || {}; } catch (e) { /* ignore */ }
  all[name] = list.slice(0, RECENT_MAX);
  localStorage.setItem(RECENT_KEY, JSON.stringify(all));
}
function syncRecent() {
  recent = loadRecent(currentUser());
  renderRecent();
}

function ballHTML(num, zone) {
  return `<span class="ball ${zone}">${pad2(num)}</span>`;
}

function ticketRowHTML(t) {
  return `<div class="balls-line">${t.f.map((n) => ballHTML(n, 'f')).join('')}<span class="plus">+</span>${t.b.map((n) => ballHTML(n, 'b')).join('')}</div>`;
}

function ticketText(t) {
  return `前区 ${t.f.map(pad2).join(' ')}  后区 ${t.b.map(pad2).join(' ')}`;
}

function scrambleRow(lineEl, ticket, duration) {
  return new Promise((resolve) => {
    const balls = lineEl.querySelectorAll('.ball');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      balls.forEach((b, i) => {
        const real = i < 5 ? ticket.f[i] : ticket.b[i - 5];
        b.textContent = pad2(real);
      });
      lineEl.classList.remove('pop');
      void lineEl.offsetWidth;
      lineEl.classList.add('pop');
      resolve();
    };
    // rAF is paused in background tabs; the timer guarantees completion
    const guard = setTimeout(finish, duration + 120);
    if (document.visibilityState === 'hidden') { clearTimeout(guard); finish(); return; }
    const t0 = performance.now();
    function frame(now) {
      if (done) return;
      const p = Math.min(1, (now - t0) / duration);
      balls.forEach((b, i) => {
        const isBack = i >= 5;
        const max = isBack ? 12 : 35;
        b.textContent = pad2(1 + Math.floor(Math.random() * max));
      });
      if (p < 1) requestAnimationFrame(frame);
      else { clearTimeout(guard); finish(); }
    }
    requestAnimationFrame(frame);
  });
}

function copyText(text) {
  const done = () => showToast('已复制号码');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); done(); } catch (e) {}
  ta.remove();
}

let toastTimer = null;
function showToast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1400);
}

function pushRecent(t) {
  recent.unshift({ ts: Date.now(), t });
  if (recent.length > RECENT_MAX) recent.length = RECENT_MAX;
  saveRecent(currentUser(), recent);
  renderRecent();
}

function recentTimeLabel(ts) {
  const d = new Date(ts);
  const day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return day === todayStr() ? `${hm}:${pad2(d.getSeconds())}` : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
}

function renderRecent() {
  const ul = $('#recentList');
  if (!recent.length) {
    ul.innerHTML = '<li class="recent-empty">暂无记录</li>';
    return;
  }
  ul.innerHTML = recent
    .map(
      (r) =>
        `<li data-text="${ticketText(r.t)}"><span class="t">${recentTimeLabel(r.ts)}</span><span class="nums"><b>${r.t.f.map(pad2).join(' ')}</b> + <i>${r.t.b.map(pad2).join(' ')}</i></span></li>`
    )
    .join('');
  ul.querySelectorAll('li').forEach((li) => {
    li.addEventListener('click', () => copyText(li.dataset.text));
  });
}

let busy = false;

async function generate(count) {
  if (busy) return;
  const name = currentUser();
  if (!name) { showToast('请登录后使用'); openAuthModal(); return; }
  if (accessState(name).state !== 'active') { showToast('今日使用时间已用完，明天再来'); refreshQuotaUI(); return; }
  const n = count;
  busy = true;

  const t0 = performance.now();
  const tickets = Array.from({ length: n }, () => pickTicket());
  const latency = performance.now() - t0;

  const wrap = $('#outRows');
  wrap.innerHTML = tickets
    .map((t, i) => `<div class="out-row" data-row="${i}" title="点击复制">${ticketRowHTML(t)}</div>`)
    .join('');
  wrap.querySelectorAll('.out-row').forEach((row, i) => {
    row.addEventListener('click', () => copyText(ticketText(tickets[i])));
  });

  await scrambleRow(wrap.querySelector('[data-row="0"] .balls-line'), tickets[0], 720);

  const first = tickets[0];
  const fp = await fingerprint(JSON.stringify(n === 1 ? first : tickets));
  $('#mLatency').textContent = `${latency.toFixed(2)} ms`;
  $('#mHash').textContent = fp;
  $('#mTime').textContent = fmtTs(new Date());
  $('#mEntropy').textContent = crypto.subtle ? 'crypto.getRandomValues · 128-bit' : 'crypto.getRandomValues';

  tickets.forEach((t) => pushRecent(t));
  applyTicketToGrid(first);

  refreshQuotaUI();

  busy = false;
}

/* ---------------- history table ---------------- */
(function renderTable() {
  const tbody = $('#drawRows');
  const frag = document.createDocumentFragment();
  for (const d of DRAWS) {
    const tr = document.createElement('tr');
    const prize = d.h ? (d.h[0] > 0 ? `${d.h[0]} 注 / ${Number(d.h[1]).toLocaleString('en-US')} 元` : '无人中出') : '—';
    const pool = d.pool ? (parseFloat(d.pool.replace(/,/g, '')) / 1e8).toFixed(2) + ' 亿' : '—';
    tr.innerHTML =
      `<td>${d.n}</td>` +
      `<td class="muted">${d.d}</td>` +
      `<td>${d.f.map((n) => `<span class="num-chip f">${pad2(n)}</span>`).join('')}</td>` +
      `<td>${d.b.map((n) => `<span class="num-chip b">${pad2(n)}</span>`).join('')}</td>` +
      `<td>${prize}</td>` +
      `<td class="pool">${pool}</td>`;
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
  $('#arcBadge').textContent = `${DRAWS.length} RECORDS`;
})();

/* ---------------- heat stats ---------------- */
(function renderHeat() {
  const cf = new Map();
  const cb = new Map();
  for (let n = 1; n <= 35; n++) cf.set(n, { c: 0, gap: 0, found: false });
  for (let n = 1; n <= 12; n++) cb.set(n, { c: 0, gap: 0, found: false });

  DRAWS.forEach((d, idx) => {
    d.f.forEach((n) => { const o = cf.get(n); o.c++; if (!o.found) { o.found = true; } });
    d.b.forEach((n) => { const o = cb.get(n); o.c++; if (!o.found) { o.found = true; } });
  });
  function omission(map, list, key) {
    for (let i = 0; i < list.length; i++) if (list[i][key].includes(map)) return i;
    return list.length;
  }

  function paint(gridEl, map, maxN, zone, noteEl) {
    gridEl.innerHTML = '';
    const counts = [...map.values()].map((o) => o.c);
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    for (let n = 1; n <= maxN; n++) {
      const o = map.get(n);
      const gap = omission(n, DRAWS, zone === 'f' ? 'f' : 'b');
      const t = max === min ? 0.5 : (o.c - min) / (max - min);
      const cell = document.createElement('div');
      cell.className = 'heat-cell' + (zone === 'b' ? ' back' : '');
      if (o.c >= max - 0.5) cell.classList.add('hot');
      const alpha = 0.05 + t * 0.5;
      cell.style.background = zone === 'f'
        ? `linear-gradient(180deg, rgba(70,214,255,${(alpha * 0.85).toFixed(3)}), rgba(30,90,180,${(alpha * 0.55).toFixed(3)}))`
        : `linear-gradient(180deg, rgba(255,194,71,${(alpha * 0.8).toFixed(3)}), rgba(150,90,0,${(alpha * 0.5).toFixed(3)}))`;
      cell.title = `号码 ${pad2(n)} · 60期出现 ${o.c} 次 · 当前遗漏 ${gap} 期`;
      cell.innerHTML = `<span class="hn">${pad2(n)}</span><span class="hc">${o.c} 次</span>`;
      gridEl.appendChild(cell);
    }
    const hottest = [...map.entries()].sort((a, b) => b[1].c - a[1].c).slice(0, 3).map(([n, o]) => `${pad2(n)}(${o.c})`).join(' ');
    noteEl.textContent = `出现最多：${hottest}`;
  }

  paint($('#heatFront'), cf, 35, 'f', $('#heatFrontNote'));
  paint($('#heatBack'), cb, 12, 'b', $('#heatBackNote'));
})();

/* ---------------- init events ---------------- */
buildGrid($('#frontGrid'), 35, selF, 'front');
buildGrid($('#backGrid'), 12, selB, 'back');
syncCalc();
refreshAccountUI();
refreshQuotaUI();
restoreCloud();

$('#btnRandom').addEventListener('click', () => generate(1));
$('#btnRandom5').addEventListener('click', () => generate(5));
$('#btnClear').addEventListener('click', () => {
  clearGrid();
  $('#outRows').innerHTML = '<div class="out-placeholder">等待生成 — 点击「机选一注」</div>';
});

$('#authClose').addEventListener('click', closeAuthModal);
$('#authModal').addEventListener('click', (e) => { if (e.target === $('#authModal')) closeAuthModal(); });
$('#authLogin').addEventListener('click', doLogin);
$('#authPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('#authUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#authPass').focus(); });

for (const id of ['#btnRandom', '#btnRandom5']) {
  const b = $(id);
  b.addEventListener('mouseenter', () => { if (b.dataset.locktip) showTipAt(b, b.dataset.locktip); });
  b.addEventListener('mouseleave', hideTip);
}
setInterval(() => { if (currentUser()) refreshQuotaUI(); }, 1000);
window.addEventListener('scroll', hideTip, { passive: true });

$('#recentClear').addEventListener('click', () => {
  const name = currentUser();
  if (!name) { showToast('请登录后使用'); return; }
  recent = [];
  saveRecent(name, []);
  renderRecent();
  showToast('已清空生成记录');
});
