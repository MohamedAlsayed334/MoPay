import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Smoke tests for the demo clients (issue #68): the CLI must document every
 * command via --help with zero installed dependencies, and the static demo
 * page must exercise the same real endpoints. No API/stack is required.
 */
describe('paylink-cli smoke (#68)', () => {
  const cliPath = join(__dirname, '..', 'scripts', 'paylink-cli.js');
  const frontendPath = join(__dirname, '..', 'frontend', 'index.html');

  function runCli(args: string[]) {
    return spawnSync(process.execPath, [cliPath, ...args], {
      encoding: 'utf8',
    });
  }

  it('--help exits 0 and documents every command and argument', () => {
    const result = runCli(['--help']);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    for (const documented of [
      'register <phone> <password>',
      'login <phone> <password>',
      'topup <amount>',
      'billers',
      'inquiry <billerServiceId> <accountRef>',
      'pay --inquiry <inquiryId>',
      '--idempotency-key',
      'status <reference>',
      'API_BASE_URL',
      'wallet',
    ]) {
      expect(result.stdout).toContain(documented);
    }
  });

  it('an unknown command exits non-zero instead of hanging', () => {
    const result = runCli(['no-such-command']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Unknown command');
  });

  it('a command missing its arguments exits non-zero with usage', () => {
    const result = runCli(['pay']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Usage:');
  });

  it('the demo frontend exists and calls the real endpoints', () => {
    expect(existsSync(frontendPath)).toBe(true);
    const html = readFileSync(frontendPath, 'utf8');
    for (const endpoint of [
      '/auth/login',
      '/auth/register',
      '/wallet/top-up',
      '/billers',
      '/inquiries',
      '/payments',
      'Idempotency-Key',
    ]) {
      expect(html).toContain(endpoint);
    }
  });
});
