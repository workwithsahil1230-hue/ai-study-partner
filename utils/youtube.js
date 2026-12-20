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

function parseIsoDuration(iso = '') {
  const match = String(iso).match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return 0;
  const h = Number(match[1] || 0);
  const m = Number(match[2] || 0);
  const s = Number(match[3] || 0);
  return h * 3600 + m * 60 + s;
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

function sampleLinesEvenly(lines, maxChars = 10000) {
  const joined = lines.join('\n');
  if (joined.length <= maxChars) return joined;

  const step = Math.ceil(lines.length / 180);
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

async function fetchTranscriptFromTracks(tracks = []) {
  if (!Array.isArray(tracks) || tracks.length === 0) return '';
  const chosen =
    tracks.find((t) => /^en/i.test(t.languageCode || '') && !t.kind) ||
    tracks.find((t) => /^en/i.test(t.languageCode || '')) ||
    tracks[0];

  if (!chosen?.baseUrl) return '';
  try {
    const capRes = await fetch(chosen.baseUrl);
    if (!capRes.ok) return '';
    const xml = await capRes.text();
    const lines = [];
    const tagRegex = /<text start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
    let m;
    while ((m = tagRegex.exec(xml)) !== null) {
      const startSec = Math.floor(Number(m[1]) || 0);
      const clean = decodeHtmlEntities(m[2]);
      if (clean) lines.push(`[${formatSeconds(startSec)}] ${clean}`);
    }
    return lines.length > 0 ? sampleLinesEvenly(lines) : '';
  } catch {
    return '';
  }
}

export async function fetchYouTubeVideoInfo(rawUrl) {
  const videoId = extractVideoId(rawUrl);
  if (!videoId) {
    throw new Error('Please paste a valid YouTube video URL (e.g. youtube.com/watch?v=... or youtu.be/...).');
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let title = 'YouTube Study Course';
  let channel = 'YouTube';
  let durationSeconds = 0;
  let chapters = [];
  let transcript = '';

  // 1. Reliable Title & Channel via oEmbed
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

  // 2. Innertube Player API (Most reliable for exact duration, chapters & captions)
  try {
    const itRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip'
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: '19.09.37',
            hl: 'en',
            gl: 'US'
          }
        }
      })
    });

    if (itRes.ok) {
      const data = await itRes.json();
      const details = data?.videoDetails || {};
      if (details.title) title = details.title;
      if (details.author) channel = details.author;
      if (Number(details.lengthSeconds) > 0) {
        durationSeconds = Math.floor(Number(details.lengthSeconds));
      }
      if (details.shortDescription) {
        chapters = extractChaptersFromText(details.shortDescription);
      }
      const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      if (tracks.length > 0) {
        transcript = await fetchTranscriptFromTracks(tracks);
      }
    }
  } catch (err) {
    console.log('Innertube fetch skipped:', err.message);
  }

  // 3. Fallback: Watch page HTML scraping (if duration or captions still missing)
  if (!durationSeconds || !transcript) {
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

        if (!durationSeconds) {
          const durMatch = html.match(/"lengthSeconds":"(\d+)"/);
          const approxMatch = html.match(/"approxDurationMs":"(\d+)"/);
          const metaMatch = html.match(/itemprop="duration"\s+content="(PT[^"]+)"/i);

          if (durMatch && Number(durMatch[1]) > 0) {
            durationSeconds = Math.floor(Number(durMatch[1]));
          } else if (approxMatch && Number(approxMatch[1]) > 0) {
            durationSeconds = Math.floor(Number(approxMatch[1]) / 1000);
          } else if (metaMatch) {
            durationSeconds = parseIsoDuration(metaMatch[1]);
          }
        }

        if (chapters.length === 0) {
          const descMatch = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
          if (descMatch) {
            try {
              chapters = extractChaptersFromText(JSON.parse(`"${descMatch[1]}"`));
            } catch {}
          }
        }

        if (!transcript) {
          const tracksMatch = html.match(
            /"captionTracks":(\[.*?\])(?=,"audioTracks"|,"translationLanguages"|\})/
          );
          if (tracksMatch) {
            try {
              transcript = await fetchTranscriptFromTracks(JSON.parse(tracksMatch[1]));
            } catch {}
          }
        }
      }
    } catch (err) {
      console.log('Watch page fetch skipped:', err.message);
    }
  }

  if (!durationSeconds || durationSeconds < 60) {
    durationSeconds = 1800; // Final fallback only if YouTube blocked every check
  }

  console.log(`YouTube metadata: "${title}" (${formatSeconds(durationSeconds)}, ${chapters.length} chapters)`);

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