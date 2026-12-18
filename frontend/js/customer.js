/* PayLink operations console — Customer actions. Loaded by index.html. */
'use strict';

$('refreshWalletBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadWallet(1); }, 'Wallet refreshed');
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
  }, 'Wallet topped up');
});

$('loadBillersBtn').addEventListener('click', function () { run(loadBillers, 'Billers loaded'); });
$('newKeyBtn').addEventListener('click', function () {
  $('idempotencyKey').value = genKey();
  showToast('Generated new payment key', false);
});

$('inquiryBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/inquiries', {
      billerServiceId: $('serviceSelect').value,
      accountRef: $('accountRef').value.trim(),
    });
    $('inquiryId').value = res.data.id;
    $('sumAmount').textContent = 'EGP ' + res.data.amount;
    $('sumFee').textContent = 'EGP ' + res.data.fee;
    $('sumTotal').textContent = 'EGP ' + res.data.total;
    $('custBillSummary').classList.remove('hidden');
    $('inquiryLine').textContent =
      'Due: ' + res.data.amount + ' + Fee: ' + res.data.fee + ' = Total: ' + res.data.total + ' EGP';
    return res;
  }, 'Bill checked');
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
      $('rcptRef').textContent = res.data.reference;
      $('rcptState').textContent = res.data.state || 'Completed';
      $('custReceipt').classList.remove('hidden');
    }
    return res;
  }, 'Payment processed');
});

$('statusBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('GET', '/payments/' + encodeURIComponent($('reference').value.trim()));
    $('custStatusState').textContent = res.data.state || '—';
    $('custStatusTotal').textContent = 'EGP ' + (res.data.total || res.data.amount || '—');
    $('custStatusBox').classList.remove('hidden');
    return res;
  }, 'Status loaded');
});

$('requestRefundBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var ref = encodeURIComponent($('reference').value.trim());
    var reason = $('refundReason').value.trim();
    var res = await api('POST', '/payments/' + ref + '/refunds', reason ? { reason: reason } : {});
    if (res.data.id) $('refundId').value = res.data.id;
    return res;
  }, 'Refund requested');
});
