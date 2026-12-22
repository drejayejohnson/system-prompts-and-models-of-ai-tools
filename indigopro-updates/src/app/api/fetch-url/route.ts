import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { NextRequest, NextResponse } from 'next/server';
import { YoutubeTranscript } from 'youtube-transcript';
import { resolveMedia } from '@/lib/media-resolver';
import {
  getAssemblyAIKey,
  transcribeFromUrl,
  TRANSCRIPTION_NOT_CONFIGURED,
} from '@/lib/assemblyai';

export const runtime = 'nodejs';
export const maxDuration = 300;

const MAX_CONTENT_CHARS = 80000;
const MAX_URL_LENGTH = 2048;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const YOUTUBE_ID_PATTERN =
  /(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|embed\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/;

function hostMatches(url: string, ...sites: string[]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

function isYouTubeUrl(url: string): boolean {
  return hostMatches(url, 'youtube.com', 'youtu.be');
}

function extractYouTubeId(url: string): string | null {
  return url.match(YOUTUBE_ID_PATTERN)?.[1] ?? null;
}

function detectShortVideo(url: string): 'tiktok' | 'instagram' | null {
  if (hostMatches(url, 'tiktok.com')) return 'tiktok';
  if (hostMatches(url, 'instagram.com') && /\/(reel|reels|p|tv)\//.test(url)) return 'instagram';
  return null;
}

async function fetchShortVideo(url: string, platform: 'tiktok' | 'instagram') {
  const apiKey = getAssemblyAIKey();
  if (!apiKey) throw new Error(TRANSCRIPTION_NOT_CONFIGURED);

  // TikTok has a public oEmbed for titles; Instagram's requires an app token
  let title = url;
  if (platform === 'tiktok') {
    try {
      const oembed = await fetch(
        `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`,
        { signal: AbortSignal.timeout(10000) }
      );
      if (oembed.ok) {
        const meta = (await oembed.json()) as { title?: string; author_name?: string };
        if (meta.title) {
          title = meta.author_name ? `${meta.author_name}: ${meta.title}` : meta.title;
        }
      }
    } catch {
      // title stays as the URL
    }
  }

  const resolved = await resolveMedia(url);
  if (resolved.title && title === url) title = resolved.title;
  const transcript = await transcribeFromUrl(apiKey, resolved.mediaUrl);
  if (!transcript.trim()) {
    throw new Error('The video appears to have no speech to transcribe');
  }

  return { sourceType: platform, title, content: transcript };
}

function decodeEntities(text: string): string {
  const fromCode = (code: number) =>
    code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  // &amp; goes last so "&amp;lt;" decodes to "&lt;", not "<".
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => fromCode(Number(code)))
    .replace(/&amp;/g, '&');
}

function htmlToText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : '';

  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(nav|footer|header|aside)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const cleaned = decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

  return { title, text: cleaned };
}

async function fetchYouTube(url: string, videoId: string | null) {
  let title = url;
  try {
    const oembed = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
      { signal: AbortSignal.timeout(10000) }
    );
    if (oembed.ok) {
      const meta = (await oembed.json()) as { title?: string };
      if (meta.title) title = meta.title;
    }
  } catch {
    // title stays as the URL
  }

  // Captions first — free and fast. Fall back to the resolver + AssemblyAI
  // for videos with no captions (or when the caption fetch is blocked).
  if (videoId) {
    try {
      const segments = await YoutubeTranscript.fetchTranscript(videoId);
      // Caption text arrives entity-encoded twice ("&amp;#39;").
      const transcript = decodeEntities(decodeEntities(segments.map((s) => s.text).join(' ')))
        .replace(/\s+/g, ' ')
        .trim();
      if (transcript) return { sourceType: 'youtube' as const, title, content: transcript };
    } catch {
      // fall through to audio transcription
    }
  }

  const apiKey = getAssemblyAIKey();
  if (!apiKey) {
    throw new Error(
      'This video has no captions. Add an ASSEMBLYAI_API_KEY to transcribe its audio instead.'
    );
  }
  const resolved = await resolveMedia(url);
  if (resolved.title && title === url) title = resolved.title;
  const transcript = await transcribeFromUrl(apiKey, resolved.mediaUrl);
  if (!transcript.trim()) throw new Error('The video appears to have no speech to transcribe');

  return { sourceType: 'youtube' as const, title, content: transcript };
}

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return isPrivateIPv4(ip);
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return (
    lower === '::' ||
    lower === '::1' ||
    lower.startsWith('::ffff:') ||
    /^f[cd]/.test(lower) ||
    /^fe[89ab]/.test(lower)
  );
}

// The server fetches whatever link a visitor pastes, so without this check
// it could be pointed at localhost or a cloud metadata address.
async function assertPublicUrl(raw: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('That does not look like a valid link');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https links are supported');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true }).catch(() => [])).map((entry) => entry.address);
  if (addresses.length === 0) throw new Error('Could not find that site');
  if (addresses.some(isPrivateAddress)) throw new Error('That address is not reachable from here');
  return parsed;
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
}

async function fetchWebsite(url: string) {
  let current = url;
  let res: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = await assertPublicUrl(current);
    res = await fetch(target, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
    });
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) break;
    current = new URL(location, target).toString();
    res = null;
  }
  if (!res) throw new Error('This link redirects too many times');
  if (!res.ok) throw new Error(`Site returned ${res.status}`);

  const contentType = res.headers.get('content-type') ?? '';
  if (contentType && !/text\/|html|xml/i.test(contentType)) {
    throw new Error('This link is not a web page. Upload the file to the canvas instead.');
  }

  const html = await readCapped(res, MAX_PAGE_BYTES);
  const { title, text } = htmlToText(html);
  if (!text || text.length < 50) throw new Error('Could not extract readable text from this page');

  return { sourceType: 'website' as const, title: title || url, content: text };
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as { url?: unknown } | null;
    const input = typeof body?.url === 'string' ? body.url.trim() : '';
    if (!input) {
      return NextResponse.json({ error: 'No URL provided' }, { status: 400 });
    }
    if (input.length > MAX_URL_LENGTH) {
      return NextResponse.json({ error: 'That link is too long' }, { status: 400 });
    }

    const normalized = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    const shortVideo = detectShortVideo(normalized);

    const result = isYouTubeUrl(normalized)
      ? await fetchYouTube(normalized, extractYouTubeId(normalized))
      : shortVideo
        ? await fetchShortVideo(normalized, shortVideo)
        : await fetchWebsite(normalized);

    const content = result.content.slice(0, MAX_CONTENT_CHARS);
    const wordCount = content.split(/\s+/).filter(Boolean).length;

    return NextResponse.json({
      sourceType: result.sourceType,
      title: result.title,
      url: normalized,
      content,
      wordCount,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch URL';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
