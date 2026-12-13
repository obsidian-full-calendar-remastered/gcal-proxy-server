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

  test('compareVersions compares semver strings accurately including pre-releases and build metadata', () => {
    assert.ok((compareVersions('0.13.8', '0.13.9') ?? 0) < 0);
    assert.equal(compareVersions('0.13.9', '0.13.9'), 0);
    assert.ok((compareVersions('0.14.0', '0.13.9') ?? 0) > 0);
    assert.ok((compareVersions('v0.13.8', '0.13.9') ?? 0) < 0);
    assert.ok((compareVersions('0.14.0-beta.1', '0.14.0') ?? 0) < 0);
    assert.ok((compareVersions('0.14.0-beta.1', '0.14.0-beta.2') ?? 0) < 0);
    assert.ok((compareVersions('0.14.0-beta.2', '0.14.0-beta.10') ?? 0) < 0);
    assert.ok((compareVersions('0.14.0-beta.1.2', '0.14.0-beta.01.3') ?? 0) < 0);
    assert.equal(compareVersions('0.14.0+build.123', '0.14.0'), 0);
    assert.equal(compareVersions('9'.repeat(310) + '.0.0', '0.14.0'), null);
    assert.equal(compareVersions('0.14.0-', '0.14.0'), null);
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

  test('blocks malformed X-FCR-Plugin-Version when REQUIRE_PLUGIN_VERSION_HEADER is true and blocks pre-releases below stable MIN_PLUGIN_VERSION', async () => {
    const envRequire = {
      ...mockEnv,
      MIN_PLUGIN_VERSION: '0.14.0',
      REQUIRE_PLUGIN_VERSION_HEADER: 'true',
      SERVER_NOTICE: 'Should not attach to 426',
    };

    const resMalformed = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FCR-Plugin-Version': 'garbage',
      },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, envRequire, createMockExecutionContext());
    assert.equal(resMalformed.status, 426);
    assert.equal(resMalformed.headers.get('access-control-allow-origin'), '*');
    assert.equal(resMalformed.headers.get('x-fcr-notice'), null);

    const resPrerelease = await app.request('/api/google/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FCR-Plugin-Version': '0.14.0-beta.1',
      },
      body: JSON.stringify({ code: 'c', code_verifier: 'v' }),
    }, envRequire, createMockExecutionContext());
    assert.equal(resPrerelease.status, 426);

    // Also verify Microsoft endpoints pass through version gate
    for (const endpoint of ['/api/microsoft/token', '/api/microsoft/refresh']) {
      const msRes = await app.request(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-FCR-Plugin-Version': '0.13.9',
        },
        body: JSON.stringify({}),
      }, envRequire, createMockExecutionContext());
      assert.equal(msRes.status, 426);
    }
  });

  test('normalizes curly quotes/ellipses, caps length, and omits empty sanitized SERVER_NOTICE', async () => {
    const envQuotes = {
      ...mockEnv,
      SERVER_NOTICE: 'Don’t panic…\n“maintenance” — soon! ' + 'x'.repeat(350),
    };
    const resQuotes = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, envQuotes, createMockExecutionContext());
    assert.equal(resQuotes.status, 200);
    const notice = resQuotes.headers.get('x-fcr-notice') ?? '';
    assert.ok(notice.startsWith(`Don't panic... "maintenance" - soon!`));
    assert.equal(notice.length, 300);

    const envEmojiOnly = { ...mockEnv, SERVER_NOTICE: '🚧🔥' };
    const resEmoji = await app.request('/api/google/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: 'rt' }),
    }, envEmojiOnly, createMockExecutionContext());
    assert.equal(resEmoji.status, 200);
    assert.equal(resEmoji.headers.get('x-fcr-notice'), null);
  });

  test('CORS preflight allows X-FCR-Plugin-Version and exposes X-FCR-Notice even with strict MIN_PLUGIN_VERSION', async () => {
    const strictEnv = {
      ...mockEnv,
      MIN_PLUGIN_VERSION: '0.14.0',
      REQUIRE_PLUGIN_VERSION_HEADER: 'true',
    };
    const res = await app.request('/api/google/refresh', {
      method: 'OPTIONS',
      headers: {
        Origin: 'app://obsidian.md',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, X-FCR-Plugin-Version',
      },
    }, strictEnv, createMockExecutionContext());

    assert.equal(res.status, 204);
    assert.ok(
      res.headers.get('access-control-allow-headers')?.toLowerCase().includes('x-fcr-plugin-version')
    );
    assert.ok(
      res.headers.get('access-control-expose-headers')?.toLowerCase().includes('x-fcr-notice')
    );
  });
});
