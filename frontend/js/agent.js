/* PayLink operations console — Agent actions. Loaded by index.html. */
'use strict';

$('agentRefreshWalletBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadWallet(1); }, 'Agent float refreshed');
});
$('agentTopupBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/wallet/top-up', { amount: $('agentTopupAmount').value.trim() });
    renderWallet(res.data);
    return res;
  }, 'Agent float topped up');
});
$('agentCashTopupBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    return api('POST', '/wallet/top-up/agent-cash', {
      phone: $('agentCustPhone').value.trim(),
      amount: $('agentCashAmount').value.trim(),
    });
  }, 'Customer wallet credited');
});
$('agentLoadBillersBtn').addEventListener('click', function () { run(loadBillers, 'Billers loaded'); });
$('agentInquireBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/inquiries', {
      billerServiceId: $('agentServiceSelect').value,
      accountRef: $('agentAccountRef').value.trim(),
    });
    $('agentInquiryId').value = res.data.id;
    return res;
  }, 'Bill checked');
});
$('agentPayBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/payments', {
      inquiryId: $('agentInquiryId').value.trim(),
    }, { 'Idempotency-Key': $('agentIdemKey').value.trim() });
    $('agentIdemKey').value = genKey();
    if (res.data.reference) $('supportPayRef').value = res.data.reference;
    await loadWallet(1).catch(function () {});
    return res;
  }, 'Agent payment completed');
});
