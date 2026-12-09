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

/* ---------------- local accounts & daily quota ---------------- */
const AUTH_KEY = 'dlt_auth_v1';
const GUEST_KEY = 'dlt_guest_v1';
const GUEST_DAILY = 5;
const USER_DAILY = 20;

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function loadStore() {
  try {
    const s = JSON.parse(localStorage.getItem(AUTH_KEY));
    if (s && s.users) return s;
  } catch (e) { /* corrupted -> fresh */ }
  return { current: null, users: {} };
}
function saveStore(s) { localStorage.setItem(AUTH_KEY, JSON.stringify(s)); }

async function hashPass(salt, pass) {
  const str = 'dlt|' + salt + '|' + pass;
  if (crypto.subtle) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'fnv:' + h.toString(16) + ':' + str.length;
}

function quotaCtx() {
  const s = loadStore();
  if (s.current && s.users[s.current]) {
    const u = s.users[s.current];
    if (!u.quota || u.quota.date !== todayStr()) u.quota = { date: todayStr(), used: 0 };
    return {
      limit: USER_DAILY, used: u.quota.used, name: s.current,
      add(n) {
        const st = loadStore();
        const uu = st.users[st.current];
        if (!uu) return;
        if (!uu.quota || uu.quota.date !== todayStr()) uu.quota = { date: todayStr(), used: 0 };
        uu.quota.used += n;
        saveStore(st);
      },
    };
  }
  let g = null;
  try { g = JSON.parse(localStorage.getItem(GUEST_KEY)); } catch (e) {}
  if (!g || g.date !== todayStr()) g = { date: todayStr(), used: 0 };
  return {
    limit: GUEST_DAILY, used: g.used, name: null,
    add(n) { localStorage.setItem(GUEST_KEY, JSON.stringify({ date: g.date, used: g.used + n })); },
  };
}

function refreshQuotaUI() {
  const q = quotaCtx();
  const remain = Math.max(0, q.limit - q.used);
  $('#quotaNum').textContent = remain;
  $('#quotaMax').textContent = `/ ${q.limit} 注`;
  const box = $('#quotaBox');
  box.classList.toggle('low', remain > 0 && remain <= Math.ceil(q.limit * 0.25));
  box.classList.toggle('empty', remain <= 0);
  const hint = $('#quotaHint');
  if (remain <= 0) hint.textContent = '今日次数已用完，明天 0 点重置';
  else if (q.name) hint.textContent = `账号 ${q.name} · 每日 ${q.limit} 注`;
  else hint.textContent = `游客每日 ${q.limit} 注 · 登录后每日 ${USER_DAILY} 注`;
  $('#quotaBar').style.width = (remain / q.limit) * 100 + '%';
  $('#btnRandom').disabled = remain <= 0;
  $('#btnRandom5').disabled = remain <= 0;
}

function refreshAccountUI() {
  const s = loadStore();
  const area = $('#accountArea');
  if (s.current && s.users[s.current]) {
    area.innerHTML = `<div class="acc-chip"><span class="acc-avatar">${s.current.slice(0, 1).toUpperCase()}</span><span>${s.current}</span><button class="logout" id="btnLogout">退出</button></div>`;
    $('#btnLogout').addEventListener('click', logout);
  } else {
    area.innerHTML = '<button class="btn ghost tiny" id="btnLogin">登录 / 注册</button>';
    $('#btnLogin').addEventListener('click', openAuthModal);
  }
}

function openAuthModal() {
  $('#authErr').textContent = '';
  $('#authUser').value = '';
  $('#authPass').value = '';
  $('#authModal').hidden = false;
  setTimeout(() => $('#authUser').focus(), 60);
}
function closeAuthModal() { $('#authModal').hidden = true; }

async function doRegister() {
  const u = $('#authUser').value.trim();
  const p = $('#authPass').value;
  const err = $('#authErr');
  if (!/^[\w\u4e00-\u9fa5]{2,16}$/.test(u)) { err.textContent = '用户名需 2–16 位中文 / 字母 / 数字 / 下划线'; return; }
  if (p.length < 4) { err.textContent = '密码至少 4 位'; return; }
  const s = loadStore();
  if (s.users[u]) { err.textContent = '该用户名已存在，请直接登录'; return; }
  const salt = Array.from(crypto.getRandomValues(new Uint8Array(8))).map((x) => x.toString(16).padStart(2, '0')).join('');
  s.users[u] = { salt, hash: await hashPass(salt, p), quota: { date: todayStr(), used: 0 }, created: Date.now() };
  s.current = u;
  saveStore(s);
  closeAuthModal();
  refreshAccountUI();
  refreshQuotaUI();
  showToast('注册成功，已登录');
}

async function doLogin() {
  const u = $('#authUser').value.trim();
  const p = $('#authPass').value;
  const err = $('#authErr');
  const s = loadStore();
  const rec = s.users[u];
  if (!rec) { err.textContent = '用户不存在，请先注册'; return; }
  const h = await hashPass(rec.salt, p);
  if (h !== rec.hash) { err.textContent = '密码错误'; return; }
  s.current = u;
  saveStore(s);
  closeAuthModal();
  refreshAccountUI();
  refreshQuotaUI();
  showToast(`欢迎回来，${u}`);
}

function logout() {
  const s = loadStore();
  s.current = null;
  saveStore(s);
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
const recent = [];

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
  const d = new Date();
  recent.unshift({ time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`, t });
  if (recent.length > 8) recent.pop();
  renderRecent();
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
        `<li data-text="${ticketText(r.t)}"><span class="t">${r.time}</span><span class="nums"><b>${r.t.f.map(pad2).join(' ')}</b> + <i>${r.t.b.map(pad2).join(' ')}</i></span></li>`
    )
    .join('');
  ul.querySelectorAll('li').forEach((li) => {
    li.addEventListener('click', () => copyText(li.dataset.text));
  });
}

let busy = false;

async function generate(count) {
  if (busy) return;
  const q = quotaCtx();
  const remain = Math.max(0, q.limit - q.used);
  if (remain <= 0) { showToast('今日次数已用完，明天再来'); return; }
  const n = Math.min(count, remain);
  if (n < count) showToast(`今日仅剩 ${remain} 注，已生成 ${n} 注`);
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

  q.add(n);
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

$('#btnRandom').addEventListener('click', () => generate(1));
$('#btnRandom5').addEventListener('click', () => generate(5));
$('#btnClear').addEventListener('click', () => {
  clearGrid();
  $('#outRows').innerHTML = '<div class="out-placeholder">等待生成 — 点击「机选一注」</div>';
});

$('#authClose').addEventListener('click', closeAuthModal);
$('#authModal').addEventListener('click', (e) => { if (e.target === $('#authModal')) closeAuthModal(); });
$('#authLogin').addEventListener('click', doLogin);
$('#authRegister').addEventListener('click', doRegister);
$('#authPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('#authUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#authPass').focus(); });
