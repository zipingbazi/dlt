'use strict';

const API = '/functions/v1/app';
const TOKEN_KEY = 'dlt_admin_token_v1';
const WINDOW_MS = 5 * 60 * 1000;

const $ = (s) => document.querySelector(s);
const pad2 = (n) => String(n).padStart(2, '0');

let token = localStorage.getItem(TOKEN_KEY) || '';
let toastTimer = null;

function showToast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(path, { method = 'GET', body, auth } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const useToken = auth !== undefined ? auth : token;
  if (useToken) {
    headers.Authorization = 'Bearer ' + useToken;
    headers['X-Auth-Token'] = useToken;
  }
  let res;
  try {
    res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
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

function showCard(id) {
  for (const card of ['noticeCard', 'setupCard', 'loginCard', 'panelCard']) {
    $('#' + card).hidden = card !== id;
  }
}

function setMsg(id, text, ok) {
  const el = $('#' + id);
  el.textContent = text || '';
  el.classList.toggle('ok', Boolean(ok));
}

/* ---------------- boot ---------------- */
async function boot() {
  try {
    await api('/api/health');
  } catch (e) {
    showCard('noticeCard');
    return;
  }
  if (token) {
    try {
      const st = await api('/api/status');
      if (st.role === 'admin') { enterPanel(); return; }
    } catch (e) {
      if (e.status === 401) { token = ''; localStorage.removeItem(TOKEN_KEY); }
      else if (e.code === 'no_backend' || e.code === 'network_error') { showCard('noticeCard'); return; }
    }
  }
  try {
    await api('/api/login', { method: 'POST', auth: null, body: { username: 'admin', password: '__probe__' } });
    showCard('loginCard');
  } catch (e) {
    if (e.code === 'admin_not_initialized') showCard('setupCard');
    else if (e.code === 'no_backend') showCard('noticeCard');
    else showCard('loginCard');
  }
}

function enterPanel() {
  showCard('panelCard');
  loadUsers();
}

/* ---------------- auth ---------------- */
async function doLogin() {
  const pass = $('#loginPass').value;
  if (!pass) { setMsg('loginMsg', '请输入密码'); return; }
  $('#loginBtn').disabled = true;
  try {
    const r = await api('/api/login', { method: 'POST', auth: null, body: { username: 'admin', password: pass } });
    token = r.token;
    localStorage.setItem(TOKEN_KEY, token);
    $('#loginPass').value = '';
    setMsg('loginMsg', '');
    enterPanel();
  } catch (e) {
    if (e.code === 'admin_not_initialized') { showCard('setupCard'); return; }
    setMsg('loginMsg', e.code === 'invalid_credentials' ? '密码不正确' : '登录失败，请稍后再试');
  } finally {
    $('#loginBtn').disabled = false;
  }
}

async function doSetup() {
  const p1 = $('#setupPass').value;
  const p2 = $('#setupPass2').value;
  if (p1.length < 4) { setMsg('setupMsg', '密码至少 4 位'); return; }
  if (p1 !== p2) { setMsg('setupMsg', '两次输入的密码不一致'); return; }
  $('#setupBtn').disabled = true;
  try {
    const r = await api('/api/admin/init', { method: 'POST', auth: null, body: { password: p1 } });
    token = r.token;
    localStorage.setItem(TOKEN_KEY, token);
    setMsg('setupMsg', '');
    $('#setupPass').value = '';
    $('#setupPass2').value = '';
    enterPanel();
    showToast('管理员密码已设置');
  } catch (e) {
    setMsg('setupMsg', e.code === 'admin_already_initialized' ? '管理员已初始化，请直接登录' : '设置失败，请稍后再试');
    if (e.code === 'admin_already_initialized') showCard('loginCard');
  } finally {
    $('#setupBtn').disabled = false;
  }
}

async function doLogout() {
  try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* best-effort */ }
  token = '';
  localStorage.removeItem(TOKEN_KEY);
  showCard('loginCard');
  showToast('已退出管理员登录');
}

/* ---------------- users ---------------- */
function usageHTML(startedAt) {
  if (!startedAt) return '<span class="a-status idle">今日未使用</span>';
  const remain = WINDOW_MS - (Date.now() - new Date(startedAt).getTime());
  if (remain <= 0) return '<span class="a-status locked">已用完</span>';
  const s = Math.ceil(remain / 1000);
  return `<span class="a-status">剩余 ${pad2(Math.floor(s / 60))}:${pad2(s % 60)}</span>`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

async function loadUsers() {
  try {
    const r = await api('/api/admin/users');
    const users = r.users || [];
    $('#userCount').textContent = `${users.length} 个账号`;
    const tbody = $('#userRows');
    if (!users.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="a-empty">还没有账号，在上方添加</td></tr>';
      return;
    }
    tbody.innerHTML = users
      .map(
        (u) => `<tr>
          <td>${esc(u.username)}</td>
          <td>${usageHTML(u.today_started_at)}</td>
          <td class="mono">${fmtDate(u.created_at)}</td>
          <td style="text-align:right;white-space:nowrap;">
            <button class="a-op" data-act="reset" data-u="${esc(u.username)}">重置密码</button>
            <button class="a-op danger" data-act="del" data-u="${esc(u.username)}">删除</button>
          </td>
        </tr>`
      )
      .join('');
  } catch (e) {
    if (e.status === 401) { token = ''; localStorage.removeItem(TOKEN_KEY); showCard('loginCard'); return; }
    $('#userRows').innerHTML = '<tr><td colspan="4" class="a-empty">加载失败，点「刷新」重试</td></tr>';
  }
}

async function addUser() {
  const name = $('#addUser').value.trim();
  const pass = $('#addPass').value;
  if (name.length < 2) { setMsg('panelMsg', '账号至少 2 位'); return; }
  if (pass.length < 4) { setMsg('panelMsg', '密码至少 4 位'); return; }
  $('#addBtn').disabled = true;
  try {
    await api('/api/admin/users', { method: 'POST', body: { username: name, password: pass } });
    $('#addUser').value = '';
    $('#addPass').value = '';
    setMsg('panelMsg', `已添加账号 ${name}`, true);
    showToast('账号已添加');
    loadUsers();
  } catch (e) {
    setMsg('panelMsg', e.code === 'username_taken' ? '该账号已存在' : e.code === 'invalid_input' ? '账号或密码格式不符合要求' : '添加失败，请稍后再试');
  } finally {
    $('#addBtn').disabled = false;
  }
}

async function resetUser(name) {
  const pass = window.prompt(`为账号 ${name} 设置新密码（4–64 位）：`);
  if (pass === null) return;
  if (pass.length < 4 || pass.length > 64) { showToast('密码长度需 4–64 位'); return; }
  try {
    await api('/api/admin/users/reset', { method: 'POST', body: { username: name, password: pass } });
    showToast(`已重置 ${name} 的密码`);
    loadUsers();
  } catch (e) {
    showToast(e.code === 'not_found' ? '账号不存在' : '重置失败，请稍后再试');
  }
}

async function deleteUser(name) {
  if (!window.confirm(`确定删除账号 ${name} 吗？\n删除后该账号立即无法登录，今日使用记录保留。`)) return;
  try {
    await api('/api/admin/users/delete', { method: 'POST', body: { username: name } });
    showToast(`已删除账号 ${name}`);
    loadUsers();
  } catch (e) {
    showToast(e.code === 'not_found' ? '账号不存在' : '删除失败，请稍后再试');
  }
}

async function changeAdminPassword() {
  const oldPass = $('#oldPass').value;
  const newPass = $('#newPass').value;
  if (!oldPass || newPass.length < 4) { setMsg('chpassMsg', '请填写当前密码和新密码（至少 4 位）'); return; }
  $('#chpassBtn').disabled = true;
  try {
    await api('/api/admin/password', { method: 'POST', body: { old_password: oldPass, new_password: newPass } });
    $('#oldPass').value = '';
    $('#newPass').value = '';
    setMsg('chpassMsg', '管理员密码已更新', true);
    showToast('管理员密码已更新');
  } catch (e) {
    setMsg('chpassMsg', e.code === 'invalid_credentials' ? '当前密码不正确' : '修改失败，请稍后再试');
  } finally {
    $('#chpassBtn').disabled = false;
  }
}

/* ---------------- events ---------------- */
$('#setupBtn').addEventListener('click', doSetup);
$('#loginBtn').addEventListener('click', doLogin);
$('#loginPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('#addBtn').addEventListener('click', addUser);
$('#refreshBtn').addEventListener('click', () => { setMsg('panelMsg', ''); loadUsers(); showToast('已刷新'); });
$('#chpassBtn').addEventListener('click', changeAdminPassword);
$('#logoutBtn').addEventListener('click', doLogout);
$('#userRows').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const name = btn.dataset.u;
  if (btn.dataset.act === 'reset') resetUser(name);
  else if (btn.dataset.act === 'del') deleteUser(name);
});
setInterval(() => { if (!$('#panelCard').hidden) loadUsers(); }, 30000);

boot();
