/* PayLink demo console — shared runtime and helpers. Loaded by index.html. */
'use strict';

var $ = function (id) { return document.getElementById(id); };

var state = {
  walletPage: 1,
  auditPage: 1,
  catalog: [],
};

function token() { return localStorage.getItem('paylink.accessToken') || ''; }

function parseJwt(jwt) {
  try {
    var payload = jwt.split('.')[1];
    var b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64));
  } catch (e) { return null; }
}

function refreshAuthBadge() {
  var badge = $('authBadge');
  var t = token();
  if (!t) {
    badge.textContent = 'Not logged in';
    badge.className = 'pill warn';
    $('custUserId').textContent = '—';
    return;
  }
  var claims = parseJwt(t) || {};
  var role = localStorage.getItem('paylink.role') || claims.role || 'USER';
  var ver = localStorage.getItem('paylink.ver') || '';
  var sub = claims.sub || '';
  badge.textContent = role + (ver ? ' (' + ver + ')' : '');
  badge.className = 'pill ok';
  $('custUserId').textContent = sub || '—';
  if (sub && !$('verifyUserId').value) $('verifyUserId').value = sub;
  if (sub && !$('blockUserId').value) $('blockUserId').value = sub;
}

function showResult(meta, data, isErr) {
  $('lastCallMeta').textContent = meta;
  var out = $('output');
  out.textContent = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  if (isErr) out.classList.add('error');
  else out.classList.remove('error');
}

async function api(method, path, body, extraHeaders) {
  var headers = Object.assign({}, extraHeaders || {});
  if (token()) headers.Authorization = 'Bearer ' + token();
  var options = { method: method, headers: headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  var base = $('baseUrl').value.trim().replace(/\/+$/, '');
  var meta = method + ' ' + path;
  var response = await fetch(base + path, options);
  var text = await response.text();
  var data;
  try { data = JSON.parse(text); } catch (e) { data = text; }
  if (!response.ok) {
    var err = new Error('HTTP ' + response.status);
    err.status = response.status;
    err.meta = meta + ' -> ' + response.status;
    err.data = data;
    throw err;
  }
  return { meta: meta + ' -> ' + response.status, data: data };
}

async function run(fn) {
  try {
    var res = await fn();
    if (res && res.meta) showResult(res.meta, res.data, false);
    else showResult('OK', res, false);
    return res;
  } catch (err) {
    if (err && err.status) showResult(err.meta || ('HTTP ' + err.status), err.data, true);
    else showResult('Network Error', String(err && err.message ? err.message : err), true);
  }
}

function requireLogin() {
  if (!token()) {
    showResult('Auth Required', 'Please Register or Log In at the top bar first.', true);
    return false;
  }
  return true;
}

// Tabs
document.querySelectorAll('.tab-btn').forEach(function (btn) {
  btn.addEventListener('click', function () {
    document.querySelectorAll('.tab-btn').forEach(function (b) { b.classList.remove('active'); });
    document.querySelectorAll('.panel').forEach(function (p) { p.classList.remove('active'); });
    btn.classList.add('active');
    $('tab-' + btn.getAttribute('data-tab')).classList.add('active');
  });
});

// Health
async function checkHealth() {
  try {
    var res = await api('GET', '/health');
    $('healthBadge').textContent = 'Health: ' + (res.data.status || 'ok');
    $('healthBadge').className = 'pill ok';
    return res;
  } catch (err) {
    $('healthBadge').textContent = 'Health: offline';
    $('healthBadge').className = 'pill err';
    throw err;
  }
}
$('healthBtn').addEventListener('click', function () { run(checkHealth); });

// Auth
function saveSession(data) {
  localStorage.setItem('paylink.accessToken', data.accessToken);
  if (data.role) localStorage.setItem('paylink.role', data.role);
  if (data.verificationLevel) localStorage.setItem('paylink.ver', data.verificationLevel);
  refreshAuthBadge();
}

$('registerBtn').addEventListener('click', function () {
  run(async function () {
    var res = await api('POST', '/auth/register', {
      phone: $('phone').value.trim(),
      password: $('password').value,
    });
    saveSession(res.data);
    return {
      meta: res.meta,
      data: Object.assign({}, res.data, { accessToken: '<saved>' }),
    };
  });
});

$('loginBtn').addEventListener('click', function () {
  run(async function () {
    var res = await api('POST', '/auth/login', {
      phone: $('phone').value.trim(),
      password: $('password').value,
    });
    saveSession(res.data);
    return {
      meta: res.meta,
      data: Object.assign({}, res.data, { accessToken: '<saved>' }),
    };
  });
});

$('logoutBtn').addEventListener('click', function () {
  localStorage.removeItem('paylink.accessToken');
  localStorage.removeItem('paylink.role');
  localStorage.removeItem('paylink.ver');
  refreshAuthBadge();
  $('custAvailable').textContent = '—';
  $('custHeld').textContent = '—';
  $('agentAvailable').textContent = '—';
  $('agentHeld').textContent = '—';
  showResult('Logout', 'Token cleared from localStorage.', false);
});

// Wallet helpers
function renderWallet(w) {
  $('custAvailable').textContent = w.available + ' ' + w.currency;
  $('custHeld').textContent = w.held + ' ' + w.currency;
  $('agentAvailable').textContent = w.available + ' ' + w.currency;
  $('agentHeld').textContent = w.held + ' ' + w.currency;
  $('walletPageLabel').textContent = 'Page ' + (w.page || 1) + ' (total ' + (w.total || 0) + ')';
  var tbody = $('walletHistoryBody');
  tbody.innerHTML = '';
  var rows = w.history || [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="hint">No ledger entries yet.</td></tr>';
    return;
  }
  rows.forEach(function (e) {
    var tr = document.createElement('tr');
    tr.innerHTML =
      '<td><strong>' + e.type + '</strong></td>' +
      '<td>' + e.bucket + '</td>' +
      '<td class="mono">' + e.amount + '</td>' +
      '<td class="hint">' + (e.createdAt ? new Date(e.createdAt).toLocaleString() : '') + '</td>';
    tbody.appendChild(tr);
  });
}

async function loadWallet(page) {
  state.walletPage = Math.max(1, page || 1);
  var res = await api('GET', '/wallet?page=' + state.walletPage + '&size=10');
  renderWallet(res.data);
  return res;
}

// Billers & Services shared loader
function populateServiceSelect(selectEl, billers) {
  selectEl.innerHTML = '';
  billers.forEach(function (b) {
    (b.services || []).forEach(function (s) {
      var opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = b.name + ' — ' + s.name + ' (' + s.category + ')';
      selectEl.appendChild(opt);
    });
  });
  if (!selectEl.options.length) {
    var empty = document.createElement('option');
    empty.value = '';
    empty.textContent = 'No active services (create via Admin tab)';
    selectEl.appendChild(empty);
  }
}

async function loadBillers() {
  var res = await api('GET', '/billers');
  state.catalog = res.data || [];
  populateServiceSelect($('serviceSelect'), state.catalog);
  populateServiceSelect($('agentServiceSelect'), state.catalog);
  var adminSel = $('adminBillerSelect');
  adminSel.innerHTML = '<option value="">-- Select biller/service to auto-fill --</option>';
  state.catalog.forEach(function (b) {
    var optB = document.createElement('option');
    optB.value = JSON.stringify({ biller: b });
    optB.textContent = '[Biller] ' + b.name + ' (' + b.code + ')';
    adminSel.appendChild(optB);
    (b.services || []).forEach(function (s) {
      var optS = document.createElement('option');
      optS.value = JSON.stringify({ biller: b, service: s });
      optS.textContent = '  └ [Service] ' + s.name + ' (' + s.code + ')';
      adminSel.appendChild(optS);
    });
  });
  return res;
}

// Idempotency keys
function genKey() {
  return window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'demo-pay-' + Date.now();
}
