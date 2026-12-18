/* PayLink demo console — Admin section: reports, catalog, fee rules, config and verification. Loaded by index.html. */
'use strict';

$('adminLoadCatalogBtn').addEventListener('click', function () { run(loadBillers); });

$('adminBillerSelect').addEventListener('change', function () {
  if (!this.value) return;
  try {
    var parsed = JSON.parse(this.value);
    if (parsed.biller) {
      $('billerIdInput').value = parsed.biller.id || '';
      $('billerNameInput').value = parsed.biller.name || '';
      $('billerCodeInput').value = parsed.biller.code || '';
    }
    if (parsed.service) {
      $('serviceIdInput').value = parsed.service.id || '';
      $('svcNameInput').value = parsed.service.name || '';
      $('svcCodeInput').value = parsed.service.code || '';
      $('svcCategoryInput').value = parsed.service.category || 'ELECTRICITY';
    }
  } catch (e) {}
});


// Admin actions
$('adminPingBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return api('GET', '/admin/ping'); });
});
$('dailyTotalsBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var d = $('reportDate').value.trim();
    var res = await api('GET', '/admin/reports/daily-totals?date=' + encodeURIComponent(d));
    $('kpiCount').textContent = res.data.paymentCount;
    $('kpiAmount').textContent = res.data.paymentAmount;
    $('kpiFees').textContent = res.data.feesEarned;
    $('kpiComm').textContent = res.data.commissionsPaid;
    return res;
  });
});

$('createBillerBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/admin/billers', {
      name: $('billerNameInput').value.trim(),
      code: $('billerCodeInput').value.trim(),
    });
    if (res.data.id) $('billerIdInput').value = res.data.id;
    return res;
  });
});
$('updateBillerBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var id = encodeURIComponent($('billerIdInput').value.trim());
    return api('PATCH', '/admin/billers/' + id, {
      name: $('billerNameInput').value.trim() || undefined,
      code: $('billerCodeInput').value.trim() || undefined,
      isActive: $('billerActiveInput').value === 'true',
    });
  });
});
$('disableBillerBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var id = encodeURIComponent($('billerIdInput').value.trim());
    return api('POST', '/admin/billers/' + id + '/disable', {});
  });
});

function parseFields(str) {
  return str.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
}
$('createServiceBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var bid = encodeURIComponent($('billerIdInput').value.trim());
    var res = await api('POST', '/admin/billers/' + bid + '/services', {
      name: $('svcNameInput').value.trim(),
      code: $('svcCodeInput').value.trim(),
      category: $('svcCategoryInput').value,
      requiredFields: parseFields($('svcFieldsInput').value),
      minAmount: $('svcMinInput').value.trim() || undefined,
      maxAmount: $('svcMaxInput').value.trim() || undefined,
    });
    if (res.data.id) $('serviceIdInput').value = res.data.id;
    return res;
  });
});
$('updateServiceBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var bid = encodeURIComponent($('billerIdInput').value.trim());
    var sid = encodeURIComponent($('serviceIdInput').value.trim());
    return api('PATCH', '/admin/billers/' + bid + '/services/' + sid, {
      name: $('svcNameInput').value.trim() || undefined,
      code: $('svcCodeInput').value.trim() || undefined,
      category: $('svcCategoryInput').value,
      requiredFields: parseFields($('svcFieldsInput').value),
      minAmount: $('svcMinInput').value.trim() || undefined,
      maxAmount: $('svcMaxInput').value.trim() || undefined,
    });
  });
});
$('disableServiceBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var bid = encodeURIComponent($('billerIdInput').value.trim());
    var sid = encodeURIComponent($('serviceIdInput').value.trim());
    return api('POST', '/admin/billers/' + bid + '/services/' + sid + '/disable', {});
  });
});

$('feeRulePreset').addEventListener('change', function () {
  $('feeRuleId').value = this.value;
});
$('updateFeeRuleBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var body = {};
    if ($('feeFixed').value.trim()) body.fixedFee = $('feeFixed').value.trim();
    if ($('feePercent').value.trim()) body.percent = $('feePercent').value.trim();
    if ($('feeMin').value.trim()) body.minFee = $('feeMin').value.trim();
    if ($('promoStart').value.trim()) body.promotionStart = $('promoStart').value.trim();
    if ($('promoEnd').value.trim()) body.promotionEnd = $('promoEnd').value.trim();
    if ($('feeActive').value !== '') body.active = $('feeActive').value === 'true';
    var id = encodeURIComponent($('feeRuleId').value.trim());
    return api('PATCH', '/admin/fee-rules/' + id, body);
  });
});

$('updateConfigBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var key = encodeURIComponent($('configKey').value);
    return api('PATCH', '/admin/config/' + key, { value: $('configValue').value.trim() });
  });
});
$('verifyUserBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var uid = encodeURIComponent($('verifyUserId').value.trim());
    return api('POST', '/admin/users/' + uid + '/verify', {});
  });
});
