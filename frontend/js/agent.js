/* PayLink demo console — Agent section: float wallet, cash top-up and commission payment. Loaded by index.html. */
'use strict';

$('agentLoadBillersBtn').addEventListener('click', function () { run(loadBillers); });


// Agent actions
$('agentRefreshWalletBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return loadWallet(1); });
});
$('agentTopupBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/wallet/top-up', { amount: $('agentTopupAmount').value.trim() });
    renderWallet(res.data);
    return res;
  });
});
$('agentCashTopupBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    return api('POST', '/wallet/top-up/agent-cash', {
      phone: $('agentCustPhone').value.trim(),
      amount: $('agentCashAmount').value.trim(),
    });
  });
});
$('agentInquireBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/inquiries', {
      billerServiceId: $('agentServiceSelect').value,
      accountRef: $('agentAccountRef').value.trim(),
    });
    $('agentInquiryId').value = res.data.id;
    return res;
  });
});
$('agentPayBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/payments', {
      inquiryId: $('agentInquiryId').value.trim(),
    }, { 'Idempotency-Key': $('agentIdemKey').value.trim() });
    $('agentIdemKey').value = genKey();
    if (res.data.reference) $('supportPayRef').value = res.data.reference;
    return res;
  });
});
