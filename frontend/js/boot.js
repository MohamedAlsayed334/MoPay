/* PayLink demo console — startup: defaults, badge and first health check. Loaded by index.html. */
'use strict';

var defaultBase = window.location.protocol.indexOf('http') === 0
  ? window.location.origin
  : 'http://localhost:3000';
$('baseUrl').value = localStorage.getItem('paylink.baseUrl') || defaultBase;
$('baseUrl').addEventListener('change', function () {
  localStorage.setItem('paylink.baseUrl', $('baseUrl').value.trim());
});

$('reportDate').value = new Date().toISOString().slice(0, 10);

$('idempotencyKey').value = genKey();
$('agentIdemKey').value = genKey();

refreshAuthBadge();

checkHealth().catch(function () {});
