import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from './types';
import { handleGoogleToken, handleGoogleRefresh } from './routes/google';
import { handleMicrosoftToken, handleMicrosoftRefresh } from './routes/microsoft';

const app = new Hono<{ Bindings: Env }>();

function parseSemver(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^v/i, '').split('-')[0];
  const parts = cleaned.split('.');
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => Number.isNaN(n))) return null;
  return [nums[0], nums[1], nums[2] ?? 0];
}

export function compareVersions(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

// Global CORS Middleware: allows any origin, POST and OPTIONS methods
app.use('*', cors({
  origin: '*',
  allowMethods: ['POST', 'OPTIONS', 'GET'],
  allowHeaders: ['Content-Type', 'X-FCR-Plugin-Version'],
  exposeHeaders: ['X-FCR-Notice'],
}));

// Optional version gate (426 Upgrade Required) and soft server notice (X-FCR-Notice).
// Zero overhead in normal operation when neither env var is configured.
app.use('/api/*', async (c, next) => {
  const minVersion = c.env.MIN_PLUGIN_VERSION?.trim();
  const serverNotice = c.env.SERVER_NOTICE?.trim();

  if (minVersion) {
    const clientVersion = c.req.header('x-fcr-plugin-version')?.trim();
    const requireHeader = c.env.REQUIRE_PLUGIN_VERSION_HEADER === 'true';

    const shouldBlock = clientVersion
      ? (compareVersions(clientVersion, minVersion) ?? 0) < 0
      : requireHeader;

    if (shouldBlock) {
      const message =
        c.env.UPGRADE_MESSAGE?.trim() ||
        `Please update Full Calendar Remastered to version ${minVersion} or newer in Obsidian Settings → Community plugins.`;
      return c.json(
        {
          error: 'upgrade_required',
          min_version: minVersion,
          message,
        },
        426
      );
    }
  }

  await next();

  if (serverNotice) {
    const safeHeader = serverNotice
      .replace(/[—–]/g, '-')
      .replace(/→/g, '->')
      .replace(/[^\x20-\x7E]/g, '')
      .trim();
    if (safeHeader) {
      try {
        c.header('X-FCR-Notice', safeHeader);
      } catch {
        // Never break OAuth flow due to a malformed notice header
      }
    }
  }
});

// Root health check endpoint
app.get('/', (c) => {
  return c.json({
    status: 'ok',
    service: 'gcal-proxy-server',
    runtime: 'Cloudflare Workers (Hono)',
  });
});

// Google OAuth endpoints
app.post('/api/google/token', handleGoogleToken);
app.post('/api/google/refresh', handleGoogleRefresh);

// Microsoft OAuth endpoints
app.post('/api/microsoft/token', handleMicrosoftToken);
app.post('/api/microsoft/refresh', handleMicrosoftRefresh);

// 404 Handler
app.notFound((c) => {
  return c.json({ error: 'Not Found' }, 404);
});

export default app;
