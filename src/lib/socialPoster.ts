import { withBase } from './paths';

export const DEFAULT_SCHEDULE_POSTER = '/images/muses_group_frame1.webp';

const SOCIAL_PLATFORMS: ReadonlyArray<{ label: string; hosts: readonly string[] }> = [
  { label: 'Instagram', hosts: ['instagram.com', 'instagr.am'] },
  { label: 'TikTok', hosts: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'] },
  { label: 'X', hosts: ['x.com', 'twitter.com', 't.co'] },
  { label: 'YouTube', hosts: ['youtube.com', 'youtu.be'] },
  { label: 'Threads', hosts: ['threads.net', 'threads.com'] },
  { label: 'Facebook', hosts: ['facebook.com', 'fb.com', 'fb.watch'] },
  { label: 'Bluesky', hosts: ['bsky.app'] },
];

const DIRECT_IMAGE_EXT = /\.(avif|bmp|gif|ico|jpe?g|png|svg|webp)(\?.*)?$/i;

function matchHost(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function normalizePosterUrl(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
    return trimmed;
  }
  const candidate = `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (SOCIAL_PLATFORMS.some((p) => p.hosts.some((h) => matchHost(parsed.hostname.toLowerCase(), h)))) {
      return candidate;
    }
  } catch {
    // keep raw value if not a recognizable domain
  }
  return trimmed;
}

export function getSocialPlatformLabel(rawUrl?: string): string | null {
  const normalized = normalizePosterUrl(rawUrl);
  if (!/^https?:\/\//i.test(normalized)) return null;
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    for (const platform of SOCIAL_PLATFORMS) {
      if (platform.hosts.some((h) => matchHost(host, h))) {
        if (DIRECT_IMAGE_EXT.test(parsed.pathname)) {
          return null;
        }
        return platform.label;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function isSocialMediaUrl(rawUrl?: string): boolean {
  return getSocialPlatformLabel(rawUrl) !== null;
}

export function getPosterClickUrl(rawUrl?: string): string | null {
  const normalized = normalizePosterUrl(rawUrl);
  if (!isSocialMediaUrl(normalized)) return null;
  return normalized;
}

export function resolvePosterImageSrc(rawUrl?: string): string {
  const normalized = normalizePosterUrl(rawUrl);
  if (!normalized) {
    return withBase(DEFAULT_SCHEDULE_POSTER);
  }
  if (isSocialMediaUrl(normalized)) {
    return withBase(`/api/social-poster?url=${encodeURIComponent(normalized)}`);
  }
  return withBase(normalized);
}
