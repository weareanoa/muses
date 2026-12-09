import type { APIRoute } from 'astro';
import { isSocialMediaUrl, normalizePosterUrl } from '../../lib/socialPoster';

export const prerender = false;

const CRAWLER_UA = 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)';
const FETCH_TIMEOUT_MS = 8000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (host.includes(':')) {
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

function isSafePublicUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    return !isPrivateOrBlockedHost(parsed.hostname);
  } catch {
    return false;
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      redirect: 'follow',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/&#x3D;/gi, '=')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function extractMetaImage(html: string): string | null {
  const patterns = [
    /<meta[^>]+property=["']og:image:secure_url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image:secure_url["']/i,
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i,
    /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/i,
    /<img[^>]+class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]+src=["']([^"']+)["']/i,
  ];
  for (const re of patterns) {
    const match = html.match(re);
    if (match?.[1]) {
      const candidate = decodeHtmlEntities(match[1].trim());
      if (isSafePublicUrl(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
  }
  if (host.endsWith('youtube.com')) {
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return v;
    const parts = url.pathname.split('/').filter(Boolean);
    if ((parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed') && parts[1]) {
      return /^[a-zA-Z0-9_-]{6,20}$/.test(parts[1]) ? parts[1] : null;
    }
  }
  return null;
}

async function fetchHtmlMetaImage(pageUrl: string): Promise<string | null> {
  if (!isSafePublicUrl(pageUrl)) return null;
  const res = await fetchWithTimeout(pageUrl, {
    headers: {
      'user-agent': CRAWLER_UA,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });
  if (!res.ok) return null;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.startsWith('image/')) {
    return pageUrl;
  }
  if (!ct.includes('text/html') && !ct.includes('application/xhtml')) {
    return null;
  }
  const html = await res.text();
  return extractMetaImage(html);
}

async function resolveInstagramImage(parsed: URL): Promise<string | null> {
  const directOg = await fetchHtmlMetaImage(parsed.toString()).catch(() => null);
  if (directOg) return directOg;

  const match = parsed.pathname.match(/^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
  const shortcode = match?.[1];
  if (!shortcode) return null;

  const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
  const embedOg = await fetchHtmlMetaImage(embedUrl).catch(() => null);
  if (embedOg) return embedOg;

  return `https://www.instagram.com/p/${shortcode}/media/?size=l`;
}

async function resolveTikTokImage(parsed: URL): Promise<string | null> {
  try {
    const oembedRes = await fetchWithTimeout(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(parsed.toString())}`
    );
    if (oembedRes.ok) {
      const json = (await oembedRes.json()) as { thumbnail_url?: string };
      if (json.thumbnail_url && isSafePublicUrl(json.thumbnail_url)) {
        return json.thumbnail_url;
      }
    }
  } catch {}
  return fetchHtmlMetaImage(parsed.toString()).catch(() => null);
}

async function resolveTwitterImage(parsed: URL): Promise<string | null> {
  const statusMatch = parsed.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
  if (statusMatch) {
    const [, user, id] = statusMatch;
    try {
      const fxRes = await fetchWithTimeout(`https://api.fxtwitter.com/${user}/status/${id}`);
      if (fxRes.ok) {
        const json = (await fxRes.json()) as {
          tweet?: {
            media?: {
              photos?: Array<{ url?: string }>;
              videos?: Array<{ thumbnail_url?: string }>;
            };
            author?: { avatar_url?: string };
          };
        };
        const candidate =
          json.tweet?.media?.photos?.[0]?.url ||
          json.tweet?.media?.videos?.[0]?.thumbnail_url ||
          json.tweet?.author?.avatar_url;
        if (candidate && isSafePublicUrl(candidate)) {
          return candidate;
        }
      }
    } catch {}
  }
  return fetchHtmlMetaImage(parsed.toString()).catch(() => null);
}

async function resolveYouTubeImage(parsed: URL): Promise<string | null> {
  const videoId = extractYouTubeVideoId(parsed);
  if (videoId) {
    const maxRes = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
    try {
      const probe = await fetchWithTimeout(maxRes, { method: 'HEAD' });
      if (probe.ok) return maxRes;
    } catch {}
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }
  try {
    const oembedRes = await fetchWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.toString())}&format=json`
    );
    if (oembedRes.ok) {
      const json = (await oembedRes.json()) as { thumbnail_url?: string };
      if (json.thumbnail_url && isSafePublicUrl(json.thumbnail_url)) {
        return json.thumbnail_url;
      }
    }
  } catch {}
  return fetchHtmlMetaImage(parsed.toString()).catch(() => null);
}

async function resolveImageUrl(targetUrl: string): Promise<string | null> {
  const parsed = new URL(targetUrl);
  const host = parsed.hostname.toLowerCase();

  if (host.endsWith('youtube.com') || host === 'youtu.be') {
    return resolveYouTubeImage(parsed);
  }
  if (host.endsWith('tiktok.com')) {
    return resolveTikTokImage(parsed);
  }
  if (host.endsWith('x.com') || host.endsWith('twitter.com')) {
    return resolveTwitterImage(parsed);
  }
  if (host.endsWith('instagram.com') || host === 'instagr.am') {
    return resolveInstagramImage(parsed);
  }
  return fetchHtmlMetaImage(targetUrl).catch(() => null);
}

export const GET: APIRoute = async ({ url }) => {
  const raw = url.searchParams.get('url');
  const normalized = normalizePosterUrl(raw || '');

  if (!normalized || !isSafePublicUrl(normalized) || !isSocialMediaUrl(normalized)) {
    return new Response('Invalid or unsupported social media URL', { status: 400 });
  }

  try {
    const imageUrl = await resolveImageUrl(normalized);
    if (!imageUrl || !isSafePublicUrl(imageUrl)) {
      return new Response('Poster preview unavailable', { status: 404 });
    }

    const imageRes = await fetchWithTimeout(imageUrl, {
      headers: {
        'user-agent': CRAWLER_UA,
        accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });

    if (!imageRes.ok) {
      return new Response('Failed to fetch poster image', { status: 502 });
    }

    const contentType = (imageRes.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      return new Response('Resolved resource is not an image', { status: 415 });
    }

    const contentLength = Number(imageRes.headers.get('content-length') || 0);
    if (contentLength > MAX_IMAGE_BYTES) {
      return new Response('Image too large', { status: 413 });
    }

    const bytes = await imageRes.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
      return new Response('Invalid image payload', { status: 502 });
    }

    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': contentType.split(';')[0],
        'Cache-Control': 'public, max-age=3600, s-maxage=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response('Failed to resolve social media poster', { status: 502 });
  }
};
