/* PayLink operations console — shared runtime, navigation, auth & biller rendering. */
'use strict';

var $ = function (id) { return document.getElementById(id); };

var state = {
  walletPage: 1,
  auditPage: 1,
  catalog: [],
  activeRole: 'customer',
};

var DEMO_PHONES = {
  customer: '+201011111111',
  agent: '+201022222222',
  support: '+201033333333',
  admin: '+201044444444',
};

var NAV_ITEMS = {
  customer: [
    { id: 'cust-view-wallet', label: 'Wallet & History' },
    { id: 'cust-view-pay', label: 'Pay a Bill' },
    { id: 'cust-view-status', label: 'Status & Refunds' },
  ],
  agent: [
    { id: 'agent-view-float', label: 'Agent Float' },
    { id: 'agent-view-cash', label: 'Cash Top-Up' },
    { id: 'agent-view-pay', label: 'Pay for Customer' },
  ],
  support: [
    { id: 'support-view-search', label: 'Search Payment' },
    { id: 'support-view-refunds', label: 'Refund Queue' },
    { id: 'support-view-blocks', label: 'Account Blocks' },
    { id: 'support-view-audit', label: 'Audit Logs' },
  ],
  admin: [
    { id: 'admin-view-totals', label: 'Daily Totals' },
    { id: 'admin-view-billers', label: 'Billers' },
    { id: 'admin-view-config', label: 'Configuration' },
    { id: 'admin-view-verify', label: 'Verify Users' },
  ],
};

function token() { return localStorage.getItem('paylink.accessToken') || ''; }

function parseJwt(jwt) {
  try {
    var payload = jwt.split('.')[1];
    var b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64));
  } catch (e) { return null; }
}

function showToast(msg, isErr) {
  var el = $('toast');
  el.textContent = msg;
  el.className = isErr ? 'toast err' : 'toast';
  clearTimeout(showToast._t);
  showToast._t = setTimeout(function () { el.classList.add('hidden'); }, 3200);
}

function refreshAuthBadge() {
  var badge = $('authBadge');
  var t = token();
  if (!t) {
    badge.textContent = 'Not signed in';
    badge.className = 'pill warn';
    $('custUserId').textContent = '—';
    $('logoutBtn').classList.add('hidden');
    return;
  }
  var claims = parseJwt(t) || {};
  var role = localStorage.getItem('paylink.role') || claims.role || 'USER';
  var ver = localStorage.getItem('paylink.ver') || '';
  var sub = claims.sub || '';
  badge.textContent = role + (ver ? ' (' + ver + ')' : '');
  badge.className = 'pill ok';
  $('custUserId').textContent = sub || '—';
  $('logoutBtn').classList.remove('hidden');
  if (sub && !$('verifyUserId').value) $('verifyUserId').value = sub;
  if (sub && !$('blockUserId').value) $('blockUserId').value = sub;
}

function showResult(meta, data, isErr) {
  $('lastCallMeta').textContent = meta;
  $('lastCallMeta').className = isErr ? 'pill err' : 'pill ok';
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

async function run(fn, successMsg) {
  try {
    var res = await fn();
    if (res && res.meta) showResult(res.meta, res.data, false);
    else showResult('OK', res, false);
    if (successMsg) showToast(successMsg, false);
    return res;
  } catch (err) {
    var msg = (err && err.data && err.data.message) ? err.data.message : (err && err.message ? err.message : 'Request failed');
    if (err && err.status) showResult(err.meta || ('HTTP ' + err.status), err.data, true);
    else showResult('Network Error', String(msg), true);
    showToast(Array.isArray(msg) ? msg.join(', ') : String(msg), true);
  }
}

function requireLogin() {
  if (!token()) {
    showToast('Please sign in first (or click Demo Sign-In).', true);
    $('authModal').classList.remove('hidden');
    return false;
  }
  return true;
}

function switchSubview(role, viewId) {
  var panel = $('tab-' + role);
  if (!panel) return;
  panel.querySelectorAll('.subview').forEach(function (v) { v.classList.remove('active'); });
  var target = $(viewId);
  if (target) target.classList.add('active');
  document.querySelectorAll('#sidebarNav .nav-item').forEach(function (btn) {
    btn.classList.toggle('active', btn.getAttribute('data-view') === viewId);
  });
}

function switchRole(role) {
  state.activeRole = role;
  $('viewAsSelect').value = role;
  $('navRoleLabel').textContent = role;
  document.querySelectorAll('.tab-btn').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-tab') === role);
  });
  document.querySelectorAll('.panel').forEach(function (p) {
    p.classList.toggle('active', p.id === 'tab-' + role);
  });

  var nav = $('sidebarNav');
  nav.innerHTML = '';
  var items = NAV_ITEMS[role] || [];
  items.forEach(function (item, idx) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-item' + (idx === 0 ? ' active' : '');
    btn.setAttribute('data-view', item.id);
    btn.textContent = item.label;
    btn.addEventListener('click', function () { switchSubview(role, item.id); });
    nav.appendChild(btn);
  });
  if (items.length) switchSubview(role, items[0].id);
}

$('viewAsSelect').addEventListener('change', function () {
  switchRole(this.value);
});

$('themeToggle').addEventListener('change', function () {
  document.body.classList.toggle('light', !this.checked);
});

$('toggleDrawerBtn').addEventListener('click', function () {
  var out = $('output');
  var hidden = out.classList.toggle('hidden');
  this.textContent = hidden ? 'Show Response' : 'Hide Response';
});

$('openAuthBtn').addEventListener('click', function () { $('authModal').classList.remove('hidden'); });
$('closeAuthBtn').addEventListener('click', function () { $('authModal').classList.add('hidden'); });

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
    $('authModal').classList.add('hidden');
    return { meta: res.meta, data: Object.assign({}, res.data, { accessToken: '<saved>' }) };
  }, 'Registered and signed in');
});

$('loginBtn').addEventListener('click', function () {
  run(async function () {
    var res = await api('POST', '/auth/login', {
      phone: $('phone').value.trim(),
      password: $('password').value,
    });
    saveSession(res.data);
    $('authModal').classList.add('hidden');
    return { meta: res.meta, data: Object.assign({}, res.data, { accessToken: '<saved>' }) };
  }, 'Signed in');
});

$('demoSignInBtn').addEventListener('click', function () {
  var role = $('viewAsSelect').value;
  var phone = DEMO_PHONES[role] || DEMO_PHONES.customer;
  $('phone').value = phone;
  run(async function () {
    var res = await api('POST', '/auth/login', {
      phone: phone,
      password: $('password').value || 'correct-password',
    });
    saveSession(res.data);
    if (role === 'customer' || role === 'agent') await loadWallet(1).catch(function () {});
    if (role === 'admin') $('dailyTotalsBtn').click();
    return { meta: res.meta, data: Object.assign({}, res.data, { accessToken: '<saved>' }) };
  }, 'Signed in as demo ' + role);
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
  showResult('Logout', 'Signed out.', false);
  showToast('Signed out', false);
});

function renderWallet(w) {
  $('custAvailable').textContent = 'EGP ' + w.available;
  $('custHeld').textContent = 'EGP ' + w.held;
  $('agentAvailable').textContent = 'EGP ' + w.available;
  $('agentHeld').textContent = 'EGP ' + w.held;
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

function renderBillerCards(gridEl, selectEl, billers, onSelect) {
  gridEl.innerHTML = '';
  selectEl.innerHTML = '';
  var count = 0;
  billers.forEach(function (b) {
    (b.services || []).forEach(function (s) {
      var opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = b.name + ' — ' + s.name + ' (' + s.category + ')';
      selectEl.appendChild(opt);

      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'biller-card' + (count === 0 ? ' selected' : '');
      card.innerHTML =
        '<div class="biller-name">' + b.name + ' &bull; ' + s.name + '</div>' +
        '<div class="biller-meta">' + s.category + ' &bull; Min ' + (s.minAmount || '5.00') + ' EGP</div>';
      card.addEventListener('click', function () {
        gridEl.querySelectorAll('.biller-card').forEach(function (c) { c.classList.remove('selected'); });
        card.classList.add('selected');
        selectEl.value = s.id;
        if (onSelect) onSelect(b, s);
      });
      gridEl.appendChild(card);
      if (count === 0 && onSelect) onSelect(b, s);
      count++;
    });
  });
  if (!count) {
    gridEl.innerHTML = '<div class="hint">No active billers found. Run <code>npm run seed:demo</code> or create one in Admin.</div>';
  }
}

async function loadBillers() {
  var res = await api('GET', '/billers');
  state.catalog = res.data || [];
  renderBillerCards($('custBillerGrid'), $('serviceSelect'), state.catalog, function (b, s) {
    var field = (s.requiredFields && s.requiredFields[0] && (s.requiredFields[0].label || s.requiredFields[0].name)) || 'Account / Meter Number';
    $('accountRefLabel').textContent = field;
  });
  renderBillerCards($('agentBillerGrid'), $('agentServiceSelect'), state.catalog);

  var adminSel = $('adminBillerSelect');
  adminSel.innerHTML = '<option value="">-- Select biller or service --</option>';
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

function genKey() {
  return window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'demo-pay-' + Date.now();
}
