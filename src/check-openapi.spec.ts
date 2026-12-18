import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * CLI tests for the OpenAPI readiness check (issue #41): CI pipes
 * GET /api-json into scripts/check-openapi.js and expects a non-zero exit when
 * the document is invalid, missing /health, leaks /internal/* routes, or
 * documents fewer than 20 HTTP operations.
 */
describe('check-openapi script (#41)', () => {
  const scriptPath = join(__dirname, '..', 'scripts', 'check-openapi.js');

  function runCheck(input: string) {
    return spawnSync(process.execPath, [scriptPath], {
      input,
      encoding: 'utf8',
    });
  }

  function makeOpenApiDoc(operationCount: number, extraPaths: Record<string, unknown> = {}) {
    const paths: Record<string, Record<string, unknown>> = {
      '/health': { get: { responses: { '200': { description: 'ok' } } } },
    };

    for (let i = 1; i < operationCount; i += 1) {
      const resource = `/resource-${Math.ceil(i / 2)}`;
      const method = i % 2 === 1 ? 'get' : 'post';
      paths[resource] = {
        ...(paths[resource] ?? {}),
        [method]: { responses: { '200': { description: 'ok' } } },
      };
    }

    return {
      openapi: '3.0.0',
      paths: { ...paths, ...extraPaths },
    };
  }

  it('exits 0 for a valid OpenAPI 3.x document with at least 20 operations', () => {
    const doc = makeOpenApiDoc(20, {
      '/meta': {
        summary: 'Not an HTTP operation',
        parameters: [],
      },
    });

    const result = runCheck(JSON.stringify(doc));

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('OpenAPI OK 3.0.0 (20 endpoints)');
  });

  it('exits non-zero when input is not valid JSON', () => {
    const result = runCheck('not-json');

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/valid json/i);
  });

  it('exits non-zero when openapi version is missing or not 3.x', () => {
    const doc = { ...makeOpenApiDoc(20), openapi: '2.0' };

    const result = runCheck(JSON.stringify(doc));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/openapi 3\.x/i);
  });

  it('exits non-zero when /health is missing', () => {
    const doc = makeOpenApiDoc(21);
    delete doc.paths['/health'];

    const result = runCheck(JSON.stringify(doc));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/\/health/);
  });

  it('exits non-zero when an /internal/ path is exposed in OpenAPI', () => {
    const doc = makeOpenApiDoc(20, {
      '/internal/payments/{reference}/biller-result': {
        post: { responses: { '200': { description: 'ok' } } },
      },
    });

    const result = runCheck(JSON.stringify(doc));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/\/internal\//);
  });

  it('exits non-zero when fewer than 20 HTTP operations are documented', () => {
    const doc = makeOpenApiDoc(19);

    const result = runCheck(JSON.stringify(doc));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/19/);
    expect(result.stderr).toMatch(/20/);
  });
});
