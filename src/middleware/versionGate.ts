import type { MiddlewareHandler } from 'hono';
import type { Env } from '../types';

const MAX_NOTICE_HEADER_LENGTH = 300;
const MAX_VERSION_LENGTH = 128;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_VERSION_LENGTH) return null;

  const withoutBuild = trimmed.replace(/^v/i, '').split('+')[0];
  if (!withoutBuild) return null;

  const dashIdx = withoutBuild.indexOf('-');
  const corePart = dashIdx === -1 ? withoutBuild : withoutBuild.slice(0, dashIdx);
  const prePart = dashIdx === -1 ? '' : withoutBuild.slice(dashIdx + 1);

  const parts = corePart.split('.');
  if (parts.length < 2 || parts.length > 3) return null;

  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isSafeInteger(n))) return null;

  let prerelease: string[] = [];
  if (dashIdx !== -1) {
    if (!prePart) return null; // trailing dash like "0.14.0-" is invalid
    prerelease = prePart.split('.');
    if (prerelease.some((id) => !/^[0-9A-Za-z-]+$/.test(id))) return null;
  }

  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2] ?? 0,
    prerelease,
  };
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1; // stable > prerelease
  if (b.length === 0) return -1; // prerelease < stable

  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const idA = a[i];
    const idB = b[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;

    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const valA = Number(idA);
      const valB = Number(idB);
      if (Number.isSafeInteger(valA) && Number.isSafeInteger(valB)) {
        const diff = valA - valB;
        if (diff !== 0) return diff;
        continue;
      }
    }
    if (numA && !numB) return -1; // numeric identifiers have lower precedence than non-numeric
    if (!numA && numB) return 1;
    return idA < idB ? -1 : 1;
  }
  return 0;
}

export function compareVersions(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

export function sanitizeNoticeHeader(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[—–]/g, '-')
    .replace(/→/g, '->')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, MAX_NOTICE_HEADER_LENGTH)
    .trim();
}

/**
 * Optional version gate (426 Upgrade Required) and soft server notice (X-FCR-Notice).
 * Zero overhead in normal operation when neither env var is configured.
 */
export const versionGateMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  // Defensive guard so CORS preflights are never blocked even if middleware registration order changes.
  if (c.req.method === 'OPTIONS') {
    await next();
    return;
  }

  const minVersion = c.env.MIN_PLUGIN_VERSION?.trim();
  const serverNotice = c.env.SERVER_NOTICE?.trim();

  if (minVersion) {
    if (!parseSemver(minVersion)) {
      console.error(`Invalid MIN_PLUGIN_VERSION configured: "${minVersion}"`);
    } else {
      const clientVersion = c.req.header('x-fcr-plugin-version')?.trim();
      const requireHeader = c.env.REQUIRE_PLUGIN_VERSION_HEADER === 'true';

      let shouldBlock: boolean;
      if (!clientVersion) {
        shouldBlock = requireHeader;
      } else {
        const cmp = compareVersions(clientVersion, minVersion);
        shouldBlock = cmp === null ? requireHeader : cmp < 0;
      }

      if (shouldBlock) {
        const message =
          c.env.UPGRADE_MESSAGE?.trim() ||
          `Please update Full Calendar Remastered to version ${minVersion} or newer in Obsidian Settings -> Community plugins.`;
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
  }

  await next();

  if (serverNotice) {
    const safeHeader = sanitizeNoticeHeader(serverNotice);
    if (safeHeader) {
      try {
        c.header('X-FCR-Notice', safeHeader);
      } catch {
        // Never break OAuth flow due to a malformed notice header
      }
    }
  }
};
