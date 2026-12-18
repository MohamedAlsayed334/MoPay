/* PayLink demo console — Support section: payment search, refund queue, blocks and audit log. Loaded by index.html. */
'use strict';


// Support actions
$('supportPingBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return api('GET', '/admin/ping'); });
});
$('supportSearchBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    return api('GET', '/support/payments/' + encodeURIComponent($('supportPayRef').value.trim()));
  });
});
$('approveRefundBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    return api('POST', '/support/refunds/' + encodeURIComponent($('refundId').value.trim()) + '/approve', {});
  });
});
$('rejectRefundBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var reason = $('rejectReason').value.trim();
    return api('POST', '/support/refunds/' + encodeURIComponent($('refundId').value.trim()) + '/reject', reason ? { reason: reason } : {});
  });
});
$('blockUserBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var reason = $('blockReason').value.trim();
    return api('POST', '/support/accounts/' + encodeURIComponent($('blockUserId').value.trim()) + '/block', reason ? { reason: reason } : {});
  });
});
$('unblockUserBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    return api('POST', '/support/accounts/' + encodeURIComponent($('blockUserId').value.trim()) + '/unblock', {});
  });
});

async function loadAuditLogs(page) {
  state.auditPage = Math.max(1, page || 1);
  var res = await api('GET', '/support/audit-logs?page=' + state.auditPage + '&size=10');
  $('auditPageLabel').textContent = 'Page ' + (res.data.page || 1) + ' (total ' + (res.data.total || 0) + ')';
  var tbody = $('auditBody');
  tbody.innerHTML = '';
  var items = res.data.items || [];
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="hint">No audit logs found.</td></tr>';
    return res;
  }
  items.forEach(function (a) {
    var tr = document.createElement('tr');
    tr.innerHTML =
      '<td><strong>' + a.action + '</strong></td>' +
      '<td class="mono">' + (a.entityType || '') + ':' + (a.entityId || '') + '</td>' +
      '<td class="mono">' + (a.actorUserId || 'system') + '</td>' +
      '<td class="hint">' + (a.createdAt ? new Date(a.createdAt).toLocaleString() : '') + '</td>';
    tbody.appendChild(tr);
  });
  return res;
}
$('loadAuditBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadAuditLogs(1); });
});
$('auditPrevBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadAuditLogs(Math.max(1, state.auditPage - 1)); });
});
$('auditNextBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadAuditLogs(state.auditPage + 1); });
});
