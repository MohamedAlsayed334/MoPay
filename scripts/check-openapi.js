#!/usr/bin/env node
'use strict';

const fs = require('node:fs');

const MIN_ENDPOINTS = 20;
const HTTP_METHODS = new Set([
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function main() {
  const raw = fs.readFileSync(0, 'utf8');
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    fail('OpenAPI check failed: input is not valid JSON');
  }

  if (!isPlainObject(doc)) {
    fail('OpenAPI check failed: document must be a JSON object');
  }

  if (typeof doc.openapi !== 'string' || !/^3\./.test(doc.openapi)) {
    fail(
      `OpenAPI check failed: expected OpenAPI 3.x version, got ${String(doc.openapi)}`,
    );
  }

  if (!isPlainObject(doc.paths)) {
    fail('OpenAPI check failed: missing paths object');
  }

  const pathKeys = Object.keys(doc.paths);
  if (!isPlainObject(doc.paths['/health'])) {
    fail('OpenAPI check failed: missing /health path');
  }

  const internalPaths = pathKeys.filter((p) => p.startsWith('/internal/'));
  if (internalPaths.length > 0) {
    fail(
      `OpenAPI check failed: internal paths exposed (${internalPaths.join(', ')})`,
    );
  }

  let endpointCount = 0;
  for (const pathKey of pathKeys) {
    const item = doc.paths[pathKey];
    if (!isPlainObject(item)) {
      continue;
    }
    for (const [key, value] of Object.entries(item)) {
      if (HTTP_METHODS.has(key.toLowerCase()) && isPlainObject(value)) {
        endpointCount += 1;
      }
    }
  }

  if (endpointCount < MIN_ENDPOINTS) {
    fail(
      `OpenAPI check failed: expected at least ${MIN_ENDPOINTS} endpoints, found ${endpointCount}`,
    );
  }

  process.stdout.write(`OpenAPI OK ${doc.openapi} (${endpointCount} endpoints)\n`);
}

main();
