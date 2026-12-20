export function extractVideoId(input = '') {
  const trimmed = String(input).trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;

  try {
    const url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = url.pathname.slice(1).split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }

    if (host.endsWith('youtube.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;

      const match = url.pathname.match(/\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/);
      if (match) return match[1];
    }
  } catch {
    return null;
  }
  return null;
}

export function formatSeconds(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function decodeHtmlEntities(str = '') {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTimestampToSeconds(ts) {
  const parts = ts.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function extractChaptersFromText(text = '') {
  const chapters = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const match = line.trim().match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—|]?\s*(.{2,100})$/);
    if (match) {
      chapters.push({
        time: parseTimestampToSeconds(match[1]),
        label: match[1],
        title: match[2].trim()
      });
    }
  }
  return chapters.length >= 2 ? chapters : [];
}

function sampleLinesEvenly(lines, maxChars = 13500) {
  const joined = lines.join('\n');
  if (joined.length <= maxChars) return joined;

  const step = Math.ceil(lines.length / 220);
  const sampled = [];
  let charCount = 0;

  for (let i = 0; i < lines.length; i += step) {
    const line = lines[i];
    if (charCount + line.length + 1 > maxChars) break;
    sampled.push(line);
    charCount += line.length + 1;
  }
  return sampled.join('\n');
}

export async function fetchYouTubeVideoInfo(rawUrl) {
  const videoId = extractVideoId(rawUrl);
  if (!videoId) {
    throw new Error('Please paste a valid YouTube video URL (e.g. youtube.com/watch?v=... or youtu.be/...).');
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let title = 'YouTube Study Course';
  let channel = 'YouTube';
  let durationSeconds = 1800; // Default 30m if metadata blocked
  let chapters = [];
  let transcript = '';

  // 1. Reliable Metadata via YouTube oEmbed (no API key required)
  try {
    const oembedRes = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`
    );
    if (oembedRes.ok) {
      const oembed = await oembedRes.json();
      if (oembed.title) title = oembed.title;
      if (oembed.author_name) channel = oembed.author_name;
    }
  } catch {}

  // 2. Fetch watch page to extract exact duration, chapters, and caption track
  try {
    const pageRes = await fetch(`${canonicalUrl}&hl=en`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });

    if (pageRes.ok) {
      const html = await pageRes.text();

      const durMatch = html.match(/"lengthSeconds":"(\d+)"/);
      if (durMatch) {
        const parsedDur = Number(durMatch[1]);
        if (parsedDur > 0) durationSeconds = parsedDur;
      }

      const descMatch = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
      if (descMatch) {
        try {
          const decodedDesc = JSON.parse(`"${descMatch[1]}"`);
          chapters = extractChaptersFromText(decodedDesc);
        } catch {}
      }

      const tracksMatch = html.match(/"captionTracks":(\[.*?\])(?=,"audioTracks"|,"translationLanguages"|\})/);
      if (tracksMatch) {
        try {
          const tracks = JSON.parse(tracksMatch[1]);
          const chosen =
            tracks.find((t) => /^en/i.test(t.languageCode || '') && !t.kind) ||
            tracks.find((t) => /^en/i.test(t.languageCode || '')) ||
            tracks[0];

          if (chosen?.baseUrl) {
            const capRes = await fetch(chosen.baseUrl);
            if (capRes.ok) {
              const xml = await capRes.text();
              const lines = [];
              const tagRegex = /<text start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
              let m;
              while ((m = tagRegex.exec(xml)) !== null) {
                const startSec = Math.floor(Number(m[1]) || 0);
                const clean = decodeHtmlEntities(m[2]);
                if (clean) {
                  lines.push(`[${formatSeconds(startSec)}] ${clean}`);
                }
              }
              if (lines.length > 0) {
                transcript = sampleLinesEvenly(lines);
              }
            }
          }
        } catch {}
      }
    }
  } catch (err) {
    console.log('YouTube watch page fetch skipped:', err.message);
  }

  return {
    videoId,
    videoUrl: canonicalUrl,
    title,
    channel,
    durationSeconds,
    chapters,
    transcript
  };
}