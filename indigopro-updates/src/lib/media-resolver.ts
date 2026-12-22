// Resolves TikTok / Instagram Reel / YouTube links to a media URL that
// AssemblyAI can fetch and transcribe.
//
// Strategy waterfall:
//   1. The dedicated resolver service (yt-dlp on Railway) when configured —
//      the most reliable path; see resolver-service/README.md
//   2. Free public HTTP resolvers (tikwm for TikTok, embed scrape for IG)
//   3. yt-dlp binary — local dev only; cannot run on Vercel

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// The resolver service budgets 240 s for a download; this leaves it room to
// answer while staying inside the route's 300 s limit.
const SERVICE_TIMEOUT_MS = 270000;

export interface ResolvedMedia {
  mediaUrl: string;
  title?: string;
}

function detectPlatform(url: string): 'tiktok' | 'instagram' | 'youtube' | 'other' {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 'other';
  }
  const isSite = (site: string) => host === site || host.endsWith(`.${site}`);
  if (isSite('tiktok.com')) return 'tiktok';
  if (isSite('instagram.com')) return 'instagram';
  if (isSite('youtube.com') || isSite('youtu.be')) return 'youtube';
  return 'other';
}

function decodeJsonUrl(raw: string): string {
  return raw
    .replace(/\\u0026/g, '&')
    .replace(/\\u0025/g, '%')
    .replace(/\\\//g, '/');
}

// ── 1. Dedicated resolver service (yt-dlp microservice) ─────────────────────

async function resolveViaService(sourceUrl: string): Promise<ResolvedMedia> {
  const base = process.env.RESOLVER_SERVICE_URL?.trim();
  if (!base) throw new Error('Resolver service not configured');

  const withScheme = /^https?:\/\//i.test(base) ? base : `https://${base}`;
  const token = process.env.RESOLVER_SERVICE_TOKEN?.trim();

  let res: Response;
  try {
    res = await fetch(`${withScheme.replace(/\/+$/, '')}/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ url: sourceUrl }),
      signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    throw new Error(
      timedOut
        ? 'The resolver service took too long. Try a shorter video.'
        : 'The resolver service could not be reached. Check RESOLVER_SERVICE_URL and that the service is running.'
    );
  }

  const json = (await res.json().catch(() => null)) as {
    uploadUrl?: string;
    title?: string;
    detail?: unknown;
  } | null;

  if (res.ok && json?.uploadUrl) {
    return { mediaUrl: json.uploadUrl, title: json.title };
  }

  if (res.status === 401) {
    throw new Error(
      'The resolver service rejected the token. RESOLVER_SERVICE_TOKEN here must match RESOLVER_TOKEN on the service.'
    );
  }
  if (res.status === 502 && !json) {
    throw new Error(
      'The resolver service is not responding (HTTP 502). Check that it deployed and that its domain points at the port it listens on.'
    );
  }
  const detail = typeof json?.detail === 'string' ? json.detail : `HTTP ${res.status}`;
  throw new Error(detail);
}

// ── 2. Free public resolvers ─────────────────────────────────────────────────

/** TikTok via tikwm.com — free public API, no key required. */
async function resolveTikTokTikwm(sourceUrl: string): Promise<ResolvedMedia> {
  const res = await fetch(
    `https://www.tikwm.com/api/?url=${encodeURIComponent(sourceUrl)}&hd=0`,
    {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    }
  );
  const json = (await res.json().catch(() => null)) as {
    code?: number;
    msg?: string;
    data?: { play?: string; wmplay?: string; music?: string; title?: string };
  } | null;

  if (!json || json.code !== 0 || !json.data) {
    throw new Error(`tikwm: ${json?.msg ?? `HTTP ${res.status}`}`);
  }
  const media = json.data.play || json.data.wmplay || json.data.music;
  if (!media) throw new Error('tikwm returned no media URL');
  return {
    mediaUrl: media.startsWith('http') ? media : `https://www.tikwm.com${media}`,
    title: json.data.title,
  };
}

/** Instagram public embed page — tries several known field formats. */
async function resolveInstagramEmbed(sourceUrl: string): Promise<ResolvedMedia> {
  const match = sourceUrl.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
  if (!match) throw new Error('Could not parse the Instagram URL');
  const code = match[1];

  for (const path of [
    `https://www.instagram.com/p/${code}/embed/`,
    `https://www.instagram.com/reel/${code}/embed/captioned/`,
  ]) {
    const res = await fetch(path, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    if (!res?.ok) continue;

    const html = await res.text();
    const patterns = [
      /"video_url"\s*:\s*"([^"]+)"/,
      /video_url&quot;:&quot;(https:[^&]+)&quot;/,
      /https:\/\/[^\s"'<>]*scontent[^\s"'<>]*\.mp4[^\s"'<>]*/,
    ];
    for (const pat of patterns) {
      const m = html.match(pat);
      if (m) return { mediaUrl: decodeJsonUrl(m[1] ?? m[0]) };
    }
  }
  throw new Error('Instagram embed pages did not contain a video URL');
}

// ── 3. yt-dlp binary (local dev only) ────────────────────────────────────────

async function resolveWithYtDlp(sourceUrl: string): Promise<ResolvedMedia> {
  const { default: ytdlp } = await import('yt-dlp-exec');
  let raw: string;
  try {
    const result = await (
      ytdlp as unknown as (url: string, opts: Record<string, unknown>) => Promise<string>
    )(sourceUrl, {
      getUrl: true,
      format: 'bestaudio[ext=m4a]/bestaudio/best',
      noPlaylist: true,
      preferFreeFormats: true,
    });
    raw = typeof result === 'string' ? result : String(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('ENOENT')) {
      throw new Error('yt-dlp is not installed on this machine');
    }
    throw err;
  }
  const url = raw
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('http'));
  if (!url) throw new Error('yt-dlp could not resolve a media URL for this link');
  return { mediaUrl: url };
}

// ── Public entry points ──────────────────────────────────────────────────────

export async function resolveMedia(sourceUrl: string): Promise<ResolvedMedia> {
  const platform = detectPlatform(sourceUrl);
  const serviceConfigured = Boolean(process.env.RESOLVER_SERVICE_URL?.trim());
  // Serverless hosts cannot spawn the yt-dlp binary, so trying it there only
  // replaces a useful error with a confusing one.
  const canSpawnBinary = !process.env.VERCEL && !process.env.AWS_LAMBDA_FUNCTION_NAME;

  const resolvers: ((url: string) => Promise<ResolvedMedia>)[] = [];
  if (serviceConfigured) resolvers.push(resolveViaService);
  if (platform === 'tiktok') resolvers.push(resolveTikTokTikwm);
  if (platform === 'instagram') resolvers.push(resolveInstagramEmbed);
  if (canSpawnBinary) resolvers.push(resolveWithYtDlp);

  const errors: string[] = [];
  for (const resolver of resolvers) {
    try {
      return await resolver(sourceUrl);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  // The first resolver is the most capable one configured, so its error is
  // the one worth showing.
  const detail = errors[0] ?? 'No way to fetch this kind of link is set up';
  throw new Error(
    serviceConfigured
      ? `Could not fetch this video. ${detail}`
      : `Could not fetch this video automatically (${detail}). ` +
        `Deploy the resolver service (see resolver-service/README.md in the repo) for reliable ` +
        `TikTok/Reels/YouTube support, or use "Paste transcript manually" on the card.`
  );
}

/** Back-compat: returns only the media URL. */
export async function resolveMediaUrl(sourceUrl: string): Promise<string> {
  return (await resolveMedia(sourceUrl)).mediaUrl;
}
