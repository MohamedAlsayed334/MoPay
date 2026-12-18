/* PayLink operations console — Admin actions. Loaded by index.html. */
'use strict';

$('adminLoadCatalogBtn').addEventListener('click', function () { run(loadBillers, 'Catalog refreshed'); });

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

$('adminPingBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () { return api('GET', '/admin/ping'); }, 'Admin API reachable');
});

$('dailyTotalsBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var d = $('reportDate').value.trim();
    var res = await api('GET', '/admin/reports/daily-totals?date=' + encodeURIComponent(d));
    $('kpiDate').textContent = res.data.date || d;
    $('kpiCount').textContent = res.data.paymentCount;
    $('kpiAmount').textContent = 'EGP ' + res.data.paymentAmount;
    $('kpiFees').textContent = 'EGP ' + res.data.feesEarned;
    $('kpiComm').textContent = 'EGP ' + res.data.commissionsPaid;
    var fails = res.data.failuresPerBiller || [];
    var totalFails = fails.reduce(function (acc, f) { return acc + (f.failedPayments || 0); }, 0);
    $('kpiFailCount').textContent = totalFails;
    var fb = $('failuresBody');
    fb.innerHTML = '';
    if (!fails.length) {
      fb.innerHTML = '<tr><td colspan="3" class="hint">No failures recorded.</td></tr>';
    } else {
      fails.forEach(function (f) {
        var tr = document.createElement('tr');
        tr.innerHTML = '<td>' + f.billerName + '</td><td class="mono">' + f.billerCode + '</td><td>' + f.failedPayments + '</td>';
        fb.appendChild(tr);
      });
    }
    return res;
  }, 'Daily totals loaded');
});

$('createBillerBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(async function () {
    var res = await api('POST', '/admin/billers', {
      name: $('billerNameInput').value.trim(),
      code: $('billerCodeInput').value.trim(),
    });
    if (res.data.id) $('billerIdInput').value = res.data.id;
    await loadBillers().catch(function () {});
    return res;
  }, 'Biller created');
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
  }, 'Biller updated');
});

$('disableBillerBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var id = encodeURIComponent($('billerIdInput').value.trim());
    return api('POST', '/admin/billers/' + id + '/disable', {});
  }, 'Biller disabled');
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
    await loadBillers().catch(function () {});
    return res;
  }, 'Service created');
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
  }, 'Service updated');
});

$('disableServiceBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var bid = encodeURIComponent($('billerIdInput').value.trim());
    var sid = encodeURIComponent($('serviceIdInput').value.trim());
    return api('POST', '/admin/billers/' + bid + '/services/' + sid + '/disable', {});
  }, 'Service disabled');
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
  }, 'Fee rule saved');
});

$('updateConfigBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var key = encodeURIComponent($('configKey').value);
    return api('PATCH', '/admin/config/' + key, { value: $('configValue').value.trim() });
  }, 'Limit updated');
});

$('verifyUserBtn').addEventListener('click', function () {
  if (!requireLogin()) return;
  run(function () {
    var uid = encodeURIComponent($('verifyUserId').value.trim());
    return api('POST', '/admin/users/' + uid + '/verify', {});
  }, 'User verified');
});
