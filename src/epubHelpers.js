import zlib from 'node:zlib';
import { parseHTML } from 'linkedom';

export const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
};

export function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function stripTags(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function isBlockedHostname(hostname) {
  const lower = String(hostname || '').toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = lower.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }
  return false;
}

export function assertSafePublicUrl(rawUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(String(rawUrl || '').trim());
  } catch {
    const err = new Error('Please enter a valid web article URL.');
    err.status = 400;
    throw err;
  }

  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    const err = new Error('Only http:// and https:// URLs are supported.');
    err.status = 400;
    throw err;
  }

  if (isBlockedHostname(parsedUrl.hostname)) {
    const err = new Error('Private or local network URLs cannot be fetched.');
    err.status = 400;
    throw err;
  }

  return parsedUrl;
}

/**
 * Extract the first http/https URL from share-sheet text or URL input.
 */
export function extractFirstHttpUrl(input) {
  const str = String(input || '').trim();
  const match = str.match(/https?:\/\/[^\s<>"')\]}]+/i);
  if (!match) return '';
  return match[0].replace(/[.,;!?]+$/, '');
}

export async function resolveGoogleNewsUrl(rawUrl, googleDecoder) {
  if (!rawUrl) return '';
  if (rawUrl.includes('news.google.com/') && googleDecoder) {
    try {
      const decoded = await Promise.race([
        googleDecoder.decode(rawUrl),
        new Promise((resolve) => setTimeout(() => resolve({ status: false }), 4500))
      ]);
      if (decoded?.status && decoded.decoded_url) {
        return decoded.decoded_url;
      }
    } catch {
      // fall through
    }
  }
  return rawUrl;
}

/**
 * Fetch an image safely and return { bytes, mime, ext } or null if invalid/oversized.
 */
export async function fetchImageAsset(imageUrl, { minBytes = 3000, maxBytes = 900 * 1024 } = {}) {
  if (!imageUrl) return null;
  let parsed;
  try {
    parsed = assertSafePublicUrl(imageUrl);
  } catch {
    return null;
  }

  try {
    const imgRes = await fetch(parsed.toString(), {
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'] },
      signal: AbortSignal.timeout(4500)
    });
    if (!imgRes.ok) return null;
    const ct = (imgRes.headers.get('content-type') || '').toLowerCase().split(';')[0];
    if (ct !== 'image/jpeg' && ct !== 'image/jpg' && ct !== 'image/png' && ct !== 'image/webp') {
      return null;
    }
    const buf = Buffer.from(await imgRes.arrayBuffer());
    if (buf.length < minBytes || buf.length > maxBytes) {
      return null;
    }
    const ext = ct === 'image/png' ? 'png' : ct === 'image/webp' ? 'webp' : 'jpg';
    return {
      bytes: new Uint8Array(buf),
      mime: ct === 'image/jpg' ? 'image/jpeg' : ct,
      ext
    };
  } catch {
    return null;
  }
}

/**
 * Convert Readability HTML content into clean XHTML for KOReader.
 * When preserveImages is true, extracts up to maxImages URLs and emits placeholder markers.
 */
export function sanitizeArticleXhtml(
  htmlContent,
  baseUrl,
  { preserveImages = false, maxImages = 8 } = {}
) {
  const imageRefs = [];
  const seenImgUrls = new Set();

  function resolveImgSrc(rawSrc) {
    if (!rawSrc || rawSrc.startsWith('data:')) return '';
    try {
      const resolved = new URL(rawSrc, baseUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
      if (isBlockedHostname(resolved.hostname)) return '';
      return resolved.toString();
    } catch {
      return '';
    }
  }

  try {
    const { document } = parseHTML(`<!DOCTYPE html><html><body>${htmlContent}</body></html>`);
    for (const bad of document.querySelectorAll(
      'script,style,iframe,svg,form,button,input,video,audio,noscript,aside'
    )) {
      bad.remove();
    }

    const blocks = [];
    const allowedTags = new Set([
      'p',
      'h2',
      'h3',
      'h4',
      'blockquote',
      'ul',
      'ol',
      'li',
      'strong',
      'b',
      'em',
      'i',
      'pre',
      'code',
      'br',
      'a'
    ]);

    function handleImageEl(imgNode) {
      if (!preserveImages || imageRefs.length >= maxImages) return '';
      const rawSrc =
        imgNode.getAttribute('src') ||
        imgNode.getAttribute('data-src') ||
        imgNode.getAttribute('data-lazy-src') ||
        '';
      const url = resolveImgSrc(rawSrc);
      if (!url || seenImgUrls.has(url)) return '';
      seenImgUrls.add(url);
      const token = `__KINDROP_IMG_${imageRefs.length}__`;
      imageRefs.push({ token, url });
      return `<div class="lead-img"><img src="${token}" alt=""/></div>`;
    }

    function serializeNode(node) {
      if (node.nodeType === 3) {
        return escapeXml(node.textContent || '');
      }
      if (node.nodeType !== 1) return '';
      const tag = node.tagName.toLowerCase();

      if (tag === 'img') {
        return handleImageEl(node);
      }
      if (tag === 'figure' || tag === 'picture') {
        if (!preserveImages) return '';
        const img = node.querySelector('img');
        const imgMarkup = img ? handleImageEl(img) : '';
        const caption = node.querySelector('figcaption')?.textContent?.trim();
        if (imgMarkup && caption) {
          return `${imgMarkup}\n<p class="caption"><em>${escapeXml(caption)}</em></p>`;
        }
        return imgMarkup;
      }
      if (tag === 'br') return '<br/>';
      if (tag === 'a') {
        return [...node.childNodes].map(serializeNode).join('');
      }

      const inner = [...node.childNodes].map(serializeNode).join('');
      if (!inner.trim()) return '';

      if (allowedTags.has(tag)) {
        const mapped = tag === 'b' ? 'strong' : tag === 'i' ? 'em' : tag;
        return `<${mapped}>${inner}</${mapped}>`;
      }
      if (tag === 'h1') return `<h2>${inner}</h2>`;
      if (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'figcaption') {
        return `<p>${inner}</p>`;
      }
      return inner;
    }

    for (const child of document.body.childNodes) {
      const serialized = serializeNode(child).trim();
      if (serialized) blocks.push(serialized);
    }

    const joined = blocks.join('\n').replace(/<p>\s*<\/p>/g, '').trim();
    if (joined) {
      return preserveImages ? { xhtml: joined, imageRefs } : joined;
    }
  } catch {
    // fallback below
  }

  const plain = stripTags(htmlContent);
  const fallbackXhtml = plain ? `<p>${escapeXml(plain)}</p>` : '';
  return preserveImages ? { xhtml: fallbackXhtml, imageRefs } : fallbackXhtml;
}

/**
 * Generate a crisp editorial KinDrop PNG cover (no native graphics libs required).
 */
export function generateEditorialCoverPng() {
  const w = 600;
  const h = 900;
  const raw = Buffer.alloc(h * (1 + w * 4));

  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      let r = 246;
      let g = 241;
      let b = 232;

      const inOuter = x >= 28 && x <= w - 28 && y >= 28 && y <= h - 28;
      const onOuterBorder = inOuter && (x < 32 || x > w - 32 || y < 32 || y > h - 32);
      if (onOuterBorder) {
        r = 31;
        g = 26;
        b = 21;
      }

      if (x >= 52 && x <= w - 52 && y >= 72 && y <= 216) {
        r = 200;
        g = 93;
        b = 55;
      }

      if (x >= 52 && x <= w - 52 && y >= 244 && y <= 250) {
        r = 31;
        g = 26;
        b = 21;
      }
      if (x >= 52 && x <= w - 52 && y >= 258 && y <= 261) {
        r = 120;
        g = 110;
        b = 98;
      }

      const inLeftCol = x >= 52 && x <= 284;
      const inRightCol = x >= 316 && x <= w - 52;
      if ((inLeftCol || inRightCol) && y >= 310 && y <= 780) {
        const lineY = (y - 310) % 28;
        if (y <= 470 && inLeftCol) {
          r = 228;
          g = 220;
          b = 206;
        } else if (lineY >= 0 && lineY <= 9) {
          const isShort = lineY === 0 && y % 84 === 0;
          if (!isShort || x < 230 || (inRightCol && x < 500)) {
            r = 58;
            g = 50;
            b = 42;
          }
        }
      }

      if (x >= 52 && x <= w - 52 && y >= 820 && y <= 824) {
        r = 200;
        g = 93;
        b = 55;
      }

      const idx = row + 1 + x * 4;
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = 255;
    }
  }

  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
