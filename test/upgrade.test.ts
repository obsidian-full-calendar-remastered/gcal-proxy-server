import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import app, { compareVersions } from '../src/index';
import { mockEnv, createMockExecutionContext } from './helper';

describe('Version Gate (426 Upgrade Required) & Server Notice', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = async (url: string | URL | Request) => {
      if (url.toString().includes('oauth2.googleapis.com')) {
        return new Response(
          JSON.stringify({ access_token: 'ok-token', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(null, { status: 200 });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('compareVersions compares semver strings accurately', () => {
    assert.ok((compareVersions('0.13.8', '0.13.9') ?? 0) < 0);
    assert.equal(compareVersions('0.13.9', '0.13.9'), 0);
    assert.ok((compareVersions('0.14.0', '0.13.9') ?? 0) > 0);
    assert.ok((compareVersions('v0.13.8', '0.13.9') ?? 0) < 0);
    assert.equal(compareVersions('invalid', '0.13.9'), null);
  });

  test('returns 426 Upgrade Required when X-FCR-Plugin-Version is below MIN_PLUGIN_VERSION', async () => {
    const env = { ...mockEnv, MIN_PLUGIN_VERSION: '0.14.0' };
    const res = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FCR-Plugin-Version': '0.13.9',
      },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, env, createMockExecutionContext());

    assert.equal(res.status, 426);
    const data: any = await res.json();
    assert.equal(data.error, 'upgrade_required');
    assert.equal(data.min_version, '0.14.0');
    assert.match(data.message, /0\.14\.0/);
  });

  test('uses custom UPGRADE_MESSAGE in 426 response when configured', async () => {
    const env = {
      ...mockEnv,
      MIN_PLUGIN_VERSION: '0.14.0',
      UPGRADE_MESSAGE: 'Custom update message for users.',
    };
    const res = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FCR-Plugin-Version': '0.13.9',
      },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, env, createMockExecutionContext());

    assert.equal(res.status, 426);
    const data: any = await res.json();
    assert.equal(data.message, 'Custom update message for users.');
  });

  test('allows requests meeting or exceeding MIN_PLUGIN_VERSION', async () => {
    const env = { ...mockEnv, MIN_PLUGIN_VERSION: '0.13.9' };
    const res = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FCR-Plugin-Version': '0.13.9',
      },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, env, createMockExecutionContext());

    assert.equal(res.status, 200);
  });

  test('allows missing version header by default, blocks when REQUIRE_PLUGIN_VERSION_HEADER is true', async () => {
    const envAllow = { ...mockEnv, MIN_PLUGIN_VERSION: '0.14.0' };
    const resAllow = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, envAllow, createMockExecutionContext());
    assert.equal(resAllow.status, 200);

    const envRequire = {
      ...mockEnv,
      MIN_PLUGIN_VERSION: '0.14.0',
      REQUIRE_PLUGIN_VERSION_HEADER: 'true',
    };
    const resBlock = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, envRequire, createMockExecutionContext());
    assert.equal(resBlock.status, 426);
  });

  test('attaches sanitized X-FCR-Notice header when SERVER_NOTICE is set (even with non-ASCII chars)', async () => {
    const env = {
      ...mockEnv,
      SERVER_NOTICE: 'Planned maintenance tonight — check GitHub Issues for status.',
    };
    const res = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, env, createMockExecutionContext());

    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get('x-fcr-notice'),
      'Planned maintenance tonight - check GitHub Issues for status.'
    );
  });

  test('CORS preflight allows X-FCR-Plugin-Version and exposes X-FCR-Notice', async () => {
    const res = await app.request('/api/google/refresh', {
      method: 'OPTIONS',
      headers: {
        Origin: 'app://obsidian.md',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, X-FCR-Plugin-Version',
      },
    }, mockEnv, createMockExecutionContext());

    assert.equal(res.status, 204);
    assert.ok(
      res.headers.get('access-control-allow-headers')?.toLowerCase().includes('x-fcr-plugin-version')
    );
    assert.ok(
      res.headers.get('access-control-expose-headers')?.toLowerCase().includes('x-fcr-notice')
    );
  });
});
