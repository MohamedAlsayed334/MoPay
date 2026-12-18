/* PayLink demo console — Customer section: wallet, billers, inquiry, pay, status, refund. Loaded by index.html. */
'use strict';

$('refreshWalletBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadWallet(1); });
});
$('walletPrevBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadWallet(Math.max(1, state.walletPage - 1)); });
});
$('walletNextBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadWallet(state.walletPage + 1); });
});
$('topupBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/wallet/top-up', { amount: $('topupAmount').value.trim() });
    renderWallet(res.data);
    return res;
  });
});

$('loadBillersBtn').addEventListener('click', function () { run(loadBillers); });

$('newKeyBtn').addEventListener('click', function () { $('idempotencyKey').value = genKey(); });

// Customer Inquiry, Pay, Status, Refund
$('inquiryBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/inquiries', {
      billerServiceId: $('serviceSelect').value,
      accountRef: $('accountRef').value.trim(),
    });
    $('inquiryId').value = res.data.id;
    $('inquiryLine').textContent =
      'Due: ' + res.data.amount + ' + Fee: ' + res.data.fee + ' = Total: ' + res.data.total +
      ' EGP (expires ' + res.data.expiresAt + ')';
    return res;
  });
});

$('payBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/payments', {
      inquiryId: $('inquiryId').value.trim(),
    }, { 'Idempotency-Key': $('idempotencyKey').value.trim() });
    if (res.data.reference) {
      $('reference').value = res.data.reference;
      $('supportPayRef').value = res.data.reference;
    }
    return res;
  });
});

$('statusBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    return api('GET', '/payments/' + encodeURIComponent($('reference').value.trim()));
  });
});

$('requestRefundBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var ref = encodeURIComponent($('reference').value.trim());
    var reason = $('refundReason').value.trim();
    var res = await api('POST', '/payments/' + ref + '/refunds', reason ? { reason: reason } : {});
    if (res.data.id) $('refundId').value = res.data.id;
    return res;
  });
});
