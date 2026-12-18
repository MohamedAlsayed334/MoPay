import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Smoke tests for the demo clients (issue #68): the CLI must document every
 * command via --help with zero installed dependencies, and the static demo
 * console must stay split into sectioned assets that call the real API.
 * No API/stack is required.
 */
describe('paylink-cli smoke (#68)', () => {
  const cliPath = join(__dirname, '..', 'scripts', 'paylink-cli.js');
  const frontendDir = join(__dirname, '..', 'frontend');
  const assets = [
    'css/layout.css',
    'css/components.css',
    'js/core.js',
    'js/customer.js',
    'js/agent.js',
    'js/support.js',
    'js/admin.js',
    'js/boot.js',
  ];

  function readFrontend(file: string): string {
    return readFileSync(join(frontendDir, file), 'utf8');
  }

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

  it('the demo console is split into linked CSS and role sections', () => {
    const html = readFrontend('index.html');

    expect(html).toContain('<title>PayLink');
    for (const asset of assets) {
      expect(html).toContain(asset);
    }
    expect(html).not.toMatch(/<script\s*>/);
    expect(html).not.toMatch(/<style\b/);

    const scriptOrder = Array.from(
      html.matchAll(/<script src="([^"]+)"><\/script>/g),
      (match) => match[1],
    );
    expect(scriptOrder).toEqual(assets.filter((asset) => asset.startsWith('js/')));

    for (const role of ['customer', 'agent', 'support', 'admin']) {
      expect(html).toContain(`data-tab="${role}"`);
      expect(html).toContain(`id="tab-${role}"`);
      expect(readFrontend(`js/${role}.js`)).toContain('addEventListener');
    }
    expect(readFrontend('js/core.js')).toContain('async function api(');
  });

  it('the demo console calls the real endpoints', () => {
    const sources = ['index.html', ...assets].map(readFrontend).join('\n');
    for (const endpoint of [
      '/auth/login',
      '/auth/register',
      '/wallet/top-up',
      '/billers',
      '/inquiries',
      '/payments',
      'Idempotency-Key',
    ]) {
      expect(sources).toContain(endpoint);
    }
  });
});
