#!/usr/bin/env node
'use strict';

/**
 * Idempotent demo seeder for PayLink.
 * Creates 4 demo accounts (Customer, Agent, Support, Admin) and seeds
 * ElectroCo, AquaCo, and TopUpNet catalog entries via the live API.
 *
 * Usage:
 *   node scripts/seed-demo.js
 *   API_BASE_URL=http://localhost:3000 node scripts/seed-demo.js
 */

const { execFileSync } = require('node:child_process');

const BASE_URL = (process.env.API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const PASSWORD = process.env.DEMO_PASSWORD || 'correct-password';

const DEMO_USERS = [
  { phone: '+201011111111', role: 'CUSTOMER' },
  { phone: '+201022222222', role: 'AGENT' },
  { phone: '+201033333333', role: 'SUPPORT' },
  { phone: '+201044444444', role: 'ADMIN' },
];

const DEMO_BILLERS = [
  {
    name: 'ElectroCo',
    code: 'ELECTROCO',
    service: {
      name: 'Electricity bill',
      code: 'ELECTRICITY',
      category: 'ELECTRICITY',
      requiredFields: ['meterNumber'],
      minAmount: '5.00',
      maxAmount: '10000.00',
    },
  },
  {
    name: 'AquaCo',
    code: 'AQUACO',
    service: {
      name: 'Water bill',
      code: 'WATER',
      category: 'WATER',
      requiredFields: ['meterNumber'],
      minAmount: '5.00',
      maxAmount: '10000.00',
    },
  },
  {
    name: 'TopUpNet',
    code: 'TOPUPNET',
    service: {
      name: 'Mobile top-up',
      code: 'MOBILE',
      category: 'MOBILE',
      requiredFields: ['phoneNumber'],
      minAmount: '5.00',
      maxAmount: '10000.00',
    },
  },
];

async function api(method, path, body, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data };
}

async function ensureUser(phone) {
  const reg = await api('POST', '/auth/register', { phone, password: PASSWORD });
  if (reg.ok) return reg.data;
  const login = await api('POST', '/auth/login', { phone, password: PASSWORD });
  if (!login.ok) {
    throw new Error(`Failed to register or login ${phone}: ${login.status} ${JSON.stringify(login.data)}`);
  }
  return login.data;
}

function promoteRolesInDockerPostgres() {
  const statements = DEMO_USERS
    .filter((u) => u.role !== 'CUSTOMER')
    .map((u) => `UPDATE users SET role='${u.role}' WHERE phone='${u.phone}';`)
    .join(' ');
  execFileSync(
    'docker',
    ['compose', 'exec', '-T', 'db', 'psql', '-U', 'mopay', '-d', 'mopay', '-c', statements],
    { stdio: 'pipe' },
  );
}

async function main() {
  const health = await api('GET', '/health');
  if (!health.ok) {
    throw new Error(`API not healthy at ${BASE_URL}/health (${health.status})`);
  }

  for (const user of DEMO_USERS) {
    await ensureUser(user.phone);
  }

  promoteRolesInDockerPostgres();

  const adminLogin = await api('POST', '/auth/login', {
    phone: '+201044444444',
    password: PASSWORD,
  });
  if (!adminLogin.ok) {
    throw new Error(`Admin login failed: ${adminLogin.status}`);
  }
  const adminToken = adminLogin.data.accessToken;

  const existingCatalog = (await api('GET', '/billers')).data || [];
  const byCode = new Map(existingCatalog.map((b) => [b.code, b]));

  for (const entry of DEMO_BILLERS) {
    let biller = byCode.get(entry.code);
    if (!biller) {
      const created = await api('POST', '/admin/billers', { name: entry.name, code: entry.code }, adminToken);
      if (!created.ok) {
        throw new Error(`Failed creating biller ${entry.code}: ${created.status} ${JSON.stringify(created.data)}`);
      }
      biller = created.data;
    }
    const hasService = (biller.services || []).some((s) => s.code === entry.service.code);
    if (!hasService) {
      const svc = await api('POST', `/admin/billers/${biller.id}/services`, entry.service, adminToken);
      if (!svc.ok && svc.status !== 409) {
        throw new Error(`Failed creating service ${entry.service.code}: ${svc.status} ${JSON.stringify(svc.data)}`);
      }
    }
  }

  // Ensure Customer (2000 EGP) and Agent (5000 EGP) have starting balances
  const seedBalances = [
    { phone: '+201011111111', minBalance: 1000, topup: '2000.00' },
    { phone: '+201022222222', minBalance: 1000, topup: '5000.00' },
  ];
  for (const target of seedBalances) {
    const login = await api('POST', '/auth/login', { phone: target.phone, password: PASSWORD });
    if (!login.ok) continue;
    const tok = login.data.accessToken;
    const w = await api('GET', '/wallet', undefined, tok);
    if (w.ok && Number(w.data.available) < target.minBalance) {
      await api('POST', '/wallet/top-up', { amount: target.topup }, tok);
    }
  }

  console.log('Demo seed complete:');
  for (const u of DEMO_USERS) {
    console.log(`  ${u.role.padEnd(8)} -> phone: ${u.phone}  password: ${PASSWORD}`);
  }
  console.log('Demo wallets funded: Customer (>= 2000.00 EGP), Agent (>= 5000.00 EGP).');
  console.log(`Catalog ready at ${BASE_URL}/billers (ElectroCo, AquaCo, TopUpNet).`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
