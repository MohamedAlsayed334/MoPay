#!/usr/bin/env node
'use strict';

/**
 * PayLink CLI client (demo / manual exercising of the API).
 *
 * Zero runtime dependencies: only Node >= 18 built-ins (global fetch).
 * Endpoints, bodies and auth are taken from the controllers in src/:
 *   POST /auth/register | /auth/login   { phone, password } -> { accessToken, ... }
 *   GET  /wallet                        (Bearer JWT)
 *   POST /wallet/top-up                 { amount }          (Bearer JWT)
 *   GET  /billers                       (public catalog)
 *   POST /inquiries                     { billerServiceId, accountRef } (Bearer JWT)
 *   POST /payments                      { inquiryId } | { billerServiceId, accountRef, amount, fee }
 *                                         + Idempotency-Key header       (Bearer JWT)
 *   GET  /payments/:reference                                   (Bearer JWT)
 *   GET  /health
 *
 * The access token from register/login is stored in a local state file
 * (gitignored, mode 0600) so later commands do not need it re-typed.
 * It can always be overridden with --token or PAYLINK_ACCESS_TOKEN.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const DEFAULT_BASE_URL = 'http://localhost:3000';
const STATE_FILE =
  process.env.PAYLINK_CLI_STATE ||
  path.join(process.cwd(), '.paylink-cli-state.json');

const HELP = `PayLink CLI - exercise the bill-payment API from the terminal.

Usage:
  node scripts/paylink-cli.js <command> [arguments] [options]

Commands:
  --help                         Show this help.
  register <phone> <password>    Create a customer account and save its JWT locally.
  login <phone> <password>       Log in and save the JWT locally.
  logout                         Forget the locally saved JWT.
  health                         GET /health (no auth).
  wallet [--page N] [--size N]   Show balance + ledger history. (auth)
  topup <amount>                 Credit the wallet (simulated card). (auth)
                                   e.g. topup 1000.00
  billers                        List the public biller/service catalog (no auth).
  inquiry <billerServiceId> <accountRef>
                                 Ask a biller what is due; prints the inquiry
                                   { id, amount, fee, total, expiresAt, ... }. (auth)
  pay --inquiry <inquiryId> [--idempotency-key <key>]
                                 Pay an inquiry snapshot. (auth)
  pay --service <billerServiceId> --account <accountRef> --amount <amount> --fee <fee>
      [--idempotency-key <key>]  Pay directly without an inquiry. (auth)
  status <reference>             Read one payment by its PAY-... reference. (auth)

Options (accepted by every command):
  --base-url <url>   API base URL. Default: $API_BASE_URL or ${DEFAULT_BASE_URL}.
  --token <jwt>      Bearer token. Default: $PAYLINK_ACCESS_TOKEN or the
                     token saved by register/login in ${path.basename(STATE_FILE)}.

Notes:
  - Replaying pay with the SAME --idempotency-key and the SAME body returns
    the original payment instead of charging twice; reusing the key with a
    different body is rejected. When the key is omitted a random one is
    generated. Keys are scoped to the logged-in requester.
  - Passwords are sent only to the API; they are never stored. The state
    file holds only the JWT (and phone), is gitignored, and is written
    with mode 0600. Use 'logout' to delete it.
  - Success prints the API JSON on stdout. API errors print the error
    body on stderr and exit 1; usage errors exit 2.

Examples:
  node scripts/paylink-cli.js register +201012345678 correct-password
  node scripts/paylink-cli.js topup 1000.00
  node scripts/paylink-cli.js billers
  node scripts/paylink-cli.js inquiry <billerServiceId> METER-001
  node scripts/paylink-cli.js pay --inquiry <inquiryId> --idempotency-key demo-pay-0001
  node scripts/paylink-cli.js pay --inquiry <inquiryId> --idempotency-key demo-pay-0001   # replay: same result
  node scripts/paylink-cli.js status <reference>
`;

class UsageError extends Error {}
class ApiError extends Error {
  constructor(status, body) {
    super(`API responded with HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

/** Split argv into positionals and --flag value / --flag=value pairs. */
function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[arg.slice(2)] = argv[(i += 1)];
      } else {
        flags[arg.slice(2)] = 'true';
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function baseUrl(flags) {
  const raw =
    flags['base-url'] || process.env.API_BASE_URL || DEFAULT_BASE_URL;
  return String(raw).replace(/\/+$/, '');
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveToken(accessToken, phone) {
  const state = { accessToken };
  if (phone) state.phone = phone;
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, {
    mode: 0o600,
  });
  try {
    fs.chmodSync(STATE_FILE, 0o600);
  } catch {
    // Best effort (e.g. filesystems without POSIX modes).
  }
}

function resolveToken(flags) {
  if (flags.token) return flags.token;
  if (process.env.PAYLINK_ACCESS_TOKEN) return process.env.PAYLINK_ACCESS_TOKEN;
  return readState().accessToken || null;
}

function requireToken(flags) {
  const token = resolveToken(flags);
  if (!token) {
    throw new UsageError(
      'Not logged in: run `register` or `login` first, or pass --token / set PAYLINK_ACCESS_TOKEN.',
    );
  }
  return token;
}

async function api(flags, method, pathname, { body, auth = false, headers = {} } = {}) {
  const url = `${baseUrl(flags)}${pathname}`;
  const finalHeaders = { ...headers };
  let payload;
  if (body !== undefined) {
    finalHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (auth) {
    finalHeaders.Authorization = `Bearer ${requireToken(flags)}`;
  }

  let response;
  try {
    response = await fetch(url, { method, headers: finalHeaders, body: payload });
  } catch (err) {
    throw new Error(
      `Could not reach the API at ${url} (${err.message}). Is the stack running (docker compose up)?`,
    );
  }

  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    // Non-JSON response: keep the raw text.
  }
  if (!response.ok) {
    throw new ApiError(response.status, data);
  }
  return data;
}

function print(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

/** Print an auth response without leaking the JWT to the terminal. */
function printAuthResult(data) {
  print({
    ...data,
    accessToken: data.accessToken ? '<saved locally>' : data.accessToken,
  });
}

function need(condition, message) {
  if (!condition) throw new UsageError(message);
}

async function run(argv) {
  const [command, ...rest] = argv;
  const { positionals, flags } = parseArgs(rest);

  if (!command || command === '--help' || command === 'help' || command === '-h') {
    if (!command) {
      process.stderr.write(HELP);
      process.exitCode = 2;
      return;
    }
    process.stdout.write(HELP);
    return;
  }
  if (positionals.includes('--help') || flags.help !== undefined) {
    process.stdout.write(HELP);
    return;
  }

  switch (command) {
    case 'register': {
      const phone = positionals[0] || flags.phone;
      const password = positionals[1] || flags.password;
      need(phone && password, 'Usage: register <phone> <password>');
      const data = await api(flags, 'POST', '/auth/register', {
        body: { phone, password },
      });
      if (data.accessToken) saveToken(data.accessToken, phone);
      printAuthResult(data);
      return;
    }

    case 'login': {
      const phone = positionals[0] || flags.phone;
      const password = positionals[1] || flags.password;
      need(phone && password, 'Usage: login <phone> <password>');
      const data = await api(flags, 'POST', '/auth/login', {
        body: { phone, password },
      });
      if (data.accessToken) saveToken(data.accessToken, phone);
      printAuthResult(data);
      return;
    }

    case 'logout': {
      fs.rmSync(STATE_FILE, { force: true });
      print({ loggedOut: true, removed: STATE_FILE });
      return;
    }

    case 'health': {
      print(await api(flags, 'GET', '/health'));
      return;
    }

    case 'wallet': {
      const query = new URLSearchParams();
      if (flags.page) query.set('page', flags.page);
      if (flags.size) query.set('size', flags.size);
      const suffix = query.toString() ? `?${query}` : '';
      print(await api(flags, 'GET', `/wallet${suffix}`, { auth: true }));
      return;
    }

    case 'topup': {
      const amount = positionals[0] || flags.amount;
      need(amount, 'Usage: topup <amount>   (e.g. topup 1000.00)');
      print(
        await api(flags, 'POST', '/wallet/top-up', {
          auth: true,
          body: { amount },
        }),
      );
      return;
    }

    case 'billers': {
      print(await api(flags, 'GET', '/billers'));
      return;
    }

    case 'inquiry': {
      const billerServiceId =
        positionals[0] || flags.service || flags['biller-service-id'];
      const accountRef =
        positionals[1] || flags.account || flags.meter || flags['account-ref'];
      need(
        billerServiceId && accountRef,
        'Usage: inquiry <billerServiceId> <accountRef>   (see `billers` for service ids)',
      );
      print(
        await api(flags, 'POST', '/inquiries', {
          auth: true,
          body: { billerServiceId, accountRef },
        }),
      );
      return;
    }

    case 'pay': {
      const key =
        flags['idempotency-key'] || flags.key || randomUUID();
      const inquiryId = flags.inquiry || positionals[0];
      let body;
      if (inquiryId) {
        body = { inquiryId };
      } else {
        const billerServiceId = flags.service || flags['biller-service-id'];
        const accountRef = flags.account || flags['account-ref'];
        const amount = flags.amount;
        const fee = flags.fee;
        need(
          billerServiceId && accountRef && amount && fee,
          'Usage: pay --inquiry <inquiryId> [--idempotency-key <key>]\n' +
            '       pay --service <billerServiceId> --account <accountRef> --amount <amount> --fee <fee> [--idempotency-key <key>]',
        );
        body = { billerServiceId, accountRef, amount, fee };
      }
      print(
        await api(flags, 'POST', '/payments', {
          auth: true,
          body,
          headers: { 'Idempotency-Key': key },
        }),
      );
      return;
    }

    case 'status': {
      const reference = positionals[0] || flags.reference;
      need(reference, 'Usage: status <reference>   (the PAY-... reference from pay)');
      print(
        await api(flags, 'GET', `/payments/${encodeURIComponent(reference)}`, {
          auth: true,
        }),
      );
      return;
    }

    default:
      throw new UsageError(
        `Unknown command "${command}". Run with --help to see supported commands.`,
      );
  }
}

async function main() {
  try {
    await run(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n`);
      process.exitCode = 2;
      return;
    }
    if (err instanceof ApiError) {
      process.stderr.write(
        `error: HTTP ${err.status}\n${JSON.stringify(err.body, null, 2)}\n`,
      );
      process.exitCode = 1;
      return;
    }
    process.stderr.write(`error: ${err.message}\n`);
    process.exitCode = 1;
  }
}

void main();
