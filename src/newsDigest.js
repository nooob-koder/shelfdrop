import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readability } from '@mozilla/readability';
import { XMLParser } from 'fast-xml-parser';
import { GoogleDecoder } from 'google-news-url-decoder';
import JSZip from 'jszip';
import { parseHTML } from 'linkedom';

export const NEWS_TOPICS = [
  {
    id: 'india',
    label: 'India News',
    description: 'National affairs & policy',
    feeds: [
      { source: 'The Hindu', url: 'https://www.thehindu.com/news/national/feeder/default.rss' },
      { source: 'Indian Express', url: 'https://indianexpress.com/section/india/feed/' },
      { source: 'Livemint', url: 'https://www.livemint.com/rss/news' }
    ]
  },
  {
    id: 'delhi',
    label: 'Delhi-NCR',
    description: 'Local Delhi, Noida & Gurugram',
    feeds: [
      { source: 'Hindustan Times', url: 'https://www.hindustantimes.com/feeds/rss/cities/delhi-news/rssfeed.xml' },
      { source: 'Indian Express Delhi', url: 'https://indianexpress.com/section/cities/delhi/feed/' },
      { source: 'Times of India Delhi', url: 'https://timesofindia.indiatimes.com/rssfeeds/-2128839596.cms' }
    ]
  },
  {
    id: 'world',
    label: 'World News',
    description: 'Global affairs & geopolitics',
    feeds: [
      { source: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
      { source: 'NPR World', url: 'https://feeds.npr.org/1004/rss.xml' },
      { source: 'The Hindu Intl', url: 'https://www.thehindu.com/news/international/feeder/default.rss' }
    ]
  },
  {
    id: 'tech',
    label: 'Technology',
    description: 'Tech, AI & software',
    feeds: [
      { source: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/technology-lab' },
      { source: 'The Verge', url: 'https://www.theverge.com/rss/index.xml' },
      { source: 'Indian Express Tech', url: 'https://indianexpress.com/section/technology/feed/' }
    ]
  },
  {
    id: 'science',
    label: 'Science',
    description: 'Discoveries, space & research',
    feeds: [
      { source: 'Quanta Magazine', url: 'https://api.quantamagazine.org/feed/' },
      { source: 'BBC Science', url: 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml' },
      { source: 'ScienceDaily', url: 'https://www.sciencedaily.com/rss/top/science.xml' }
    ]
  },
  {
    id: 'health',
    label: 'Health',
    description: 'Medicine, wellness & public health',
    feeds: [
      { source: 'BBC Health', url: 'https://feeds.bbci.co.uk/news/health/rss.xml' },
      { source: 'The Hindu Health', url: 'https://www.thehindu.com/sci-tech/health/feeder/default.rss' },
      { source: 'Indian Express Health', url: 'https://indianexpress.com/section/lifestyle/health/feed/' }
    ]
  },
  {
    id: 'entertainment',
    label: 'Entertainment',
    description: 'Cinema, culture & arts',
    feeds: [
      { source: 'The Hindu Arts', url: 'https://www.thehindu.com/entertainment/feeder/default.rss' },
      { source: 'Indian Express Ent', url: 'https://indianexpress.com/section/entertainment/feed/' },
      { source: 'Variety', url: 'https://variety.com/feed/' }
    ]
  }
];

const TOPIC_MAP = new Map(NEWS_TOPICS.map((t) => [t.id, t]));

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true
});

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
};

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function stripTags(html) {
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

function asArray(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function textOf(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node['#text'] != null) return String(node['#text']);
  return '';
}

function normalizeTitleKey(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 70);
}

function extractFeedImage(item) {
  const mediaContent = asArray(item['media:content']);
  for (const mc of mediaContent) {
    const url = mc?.['@_url'];
    if (url && /^https?:\/\//i.test(url)) return url;
  }
  const mediaThumb = asArray(item['media:thumbnail']);
  for (const mt of mediaThumb) {
    const url = mt?.['@_url'];
    if (url && /^https?:\/\//i.test(url)) return url;
  }
  const enc = asArray(item.enclosure);
  for (const e of enc) {
    if ((e?.['@_type'] || '').startsWith('image/') && e?.['@_url']) {
      return e['@_url'];
    }
  }
  const desc = textOf(item['content:encoded']) || textOf(item.description) || textOf(item.content);
  const imgMatch = desc.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (imgMatch && /^https?:\/\//i.test(imgMatch[1])) return imgMatch[1];
  return '';
}

async function fetchRssItems(feed) {
  try {
    const res = await fetch(feed.url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; KinDrop/2.0)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml'
      },
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const parsed = xmlParser.parse(xml);

    // RSS 2.0
    if (parsed?.rss?.channel) {
      const items = asArray(parsed.rss.channel.item);
      return items.slice(0, 8).map((item) => {
        const title = stripTags(textOf(item.title));
        const link = textOf(item.link).trim();
        const pubDate = textOf(item.pubDate || item['dc:date']);
        const rawBody = textOf(item['content:encoded']) || textOf(item.description);
        const sourceName = textOf(item.source) || feed.source;
        return {
          title,
          link,
          pubDate,
          source: stripTags(sourceName) || feed.source,
          fallbackHtml: rawBody,
          imageUrl: extractFeedImage(item)
        };
      });
    }

    // Atom
    if (parsed?.feed) {
      const entries = asArray(parsed.feed.entry);
      return entries.slice(0, 8).map((entry) => {
        const title = stripTags(textOf(entry.title));
        const links = asArray(entry.link);
        const alt = links.find((l) => !l?.['@_rel'] || l?.['@_rel'] === 'alternate') || links[0];
        const link = alt?.['@_href'] || textOf(alt);
        const pubDate = textOf(entry.published || entry.updated);
        const rawBody = textOf(entry.content) || textOf(entry.summary);
        return {
          title,
          link: String(link || '').trim(),
          pubDate,
          source: feed.source,
          fallbackHtml: rawBody,
          imageUrl: extractFeedImage(entry)
        };
      });
    }
  } catch {
    return [];
  }
  return [];
}

/**
 * Interleave items across feeds so every source gets fair representation.
 */
function interleaveFeedLists(lists) {
  const out = [];
  const maxLen = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < maxLen; i++) {
    for (const list of lists) {
      if (list[i]) out.push(list[i]);
    }
  }
  return out;
}

/**
 * Convert arbitrary HTML fragment from Readability into clean, valid XHTML paragraphs/headings/lists.
 */
function sanitizeArticleXhtml(htmlContent, baseUrl) {
  try {
    const { document } = parseHTML(`<!DOCTYPE html><html><body>${htmlContent}</body></html>`);
    for (const bad of document.querySelectorAll('script,style,iframe,svg,form,button,input,video,audio,noscript,aside')) {
      bad.remove();
    }

    const blocks = [];
    const allowedTags = new Set(['p', 'h2', 'h3', 'h4', 'blockquote', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'br', 'a']);

    function serializeNode(node) {
      if (node.nodeType === 3) {
        return escapeXml(node.textContent || '');
      }
      if (node.nodeType !== 1) return '';
      const tag = node.tagName.toLowerCase();
      if (tag === 'img' || tag === 'figure' || tag === 'picture') {
        // Lead image is embedded separately cleanly at top of article
        return '';
      }
      if (tag === 'br') return '<br/>';
      if (tag === 'a') {
        const inner = [...node.childNodes].map(serializeNode).join('');
        return inner; // avoid noisy external hyperlinks on e-ink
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

    // Collapse empty paragraphs
    const joined = blocks.join('\n').replace(/<p>\s*<\/p>/g, '').trim();
    if (joined) return joined;
  } catch {
    // fallback below
  }

  const plain = stripTags(htmlContent);
  if (!plain) return '';
  return `<p>${escapeXml(plain)}</p>`;
}

async function resolveArticleUrl(rawUrl, googleDecoder) {
  if (!rawUrl) return '';
  if (rawUrl.includes('news.google.com/') && googleDecoder) {
    try {
      const decoded = await Promise.race([
        googleDecoder.decode(rawUrl),
        new Promise((resolve) => setTimeout(() => resolve({ status: false }), 4000))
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

async function fetchFullArticle(item, googleDecoder, includeImages) {
  const targetUrl = await resolveArticleUrl(item.link, googleDecoder);
  let title = item.title;
  let bodyXhtml = '';
  let leadImageUrl = item.imageUrl || '';
  let byline = '';

  if (targetUrl && /^https?:\/\//i.test(targetUrl)) {
    try {
      const res = await fetch(targetUrl, {
        headers: BROWSER_HEADERS,
        redirect: 'follow',
        signal: AbortSignal.timeout(5500)
      });
      if (res.ok) {
        const html = await res.text();
        if (html && html.length > 400) {
          const { document } = parseHTML(html);
          if (!leadImageUrl) {
            const ogImg =
              document.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
              document.querySelector('meta[name="twitter:image"]')?.getAttribute('content') ||
              '';
            if (ogImg && /^https?:\/\//i.test(ogImg)) {
              leadImageUrl = ogImg;
            }
          }

          const reader = new Readability(document);
          const parsed = reader.parse();
          if (parsed?.content) {
            const cleaned = sanitizeArticleXhtml(parsed.content, targetUrl);
            const textLen = stripTags(cleaned).length;
            if (textLen >= 180) {
              bodyXhtml = cleaned;
              if (parsed.title && parsed.title.length > 10 && !title) {
                title = parsed.title.trim();
              }
              byline = (parsed.byline || '').trim();
              if (!leadImageUrl) {
                const m = parsed.content.match(/<img[^>]+src=["']([^"']+)["']/i);
                if (m && /^https?:\/\//i.test(m[1])) leadImageUrl = m[1];
              }
            }
          }
        }
      }
    } catch {
      // fall back to RSS snippet below
    }
  }

  if (!bodyXhtml && item.fallbackHtml) {
    const cleanedFallback = sanitizeArticleXhtml(item.fallbackHtml, targetUrl);
    if (stripTags(cleanedFallback).length >= 60) {
      bodyXhtml = cleanedFallback;
    }
  }

  if (!bodyXhtml) {
    return null;
  }

  const wordCount = stripTags(bodyXhtml).split(/\s+/).filter(Boolean).length;
  const readMinutes = Math.max(1, Math.round(wordCount / 220));

  let imageAsset = null;
  if (includeImages && leadImageUrl && /^https?:\/\//i.test(leadImageUrl)) {
    try {
      const imgRes = await fetch(leadImageUrl, {
        headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'] },
        signal: AbortSignal.timeout(4000)
      });
      if (imgRes.ok) {
        const ct = (imgRes.headers.get('content-type') || '').toLowerCase().split(';')[0];
        if (ct === 'image/jpeg' || ct === 'image/jpg' || ct === 'image/png' || ct === 'image/webp') {
          const buf = Buffer.from(await imgRes.arrayBuffer());
          if (buf.length >= 3000 && buf.length <= 900 * 1024) {
            const ext = ct === 'image/png' ? 'png' : ct === 'image/webp' ? 'webp' : 'jpg';
            imageAsset = {
              bytes: new Uint8Array(buf),
              mime: ct === 'image/jpg' ? 'image/jpeg' : ct,
              ext
            };
          }
        }
      }
    } catch {
      // skip broken image cleanly
    }
  }

  return {
    title: title || 'Untitled Article',
    source: item.source,
    byline,
    pubDate: item.pubDate,
    readMinutes,
    bodyXhtml,
    imageAsset
  };
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx).catch(() => null);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

/**
 * Generate a crisp editorial KinDrop Daily PNG cover (no native graphics libs required).
 */
export function generateNewspaperCoverPng() {
  const w = 600;
  const h = 900;
  const raw = Buffer.alloc(h * (1 + w * 4));

  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      // Warm newsprint cream background
      let r = 246;
      let g = 241;
      let b = 232;

      // Outer editorial border
      const inOuter = x >= 28 && x <= w - 28 && y >= 28 && y <= h - 28;
      const onOuterBorder =
        inOuter && (x < 32 || x > w - 32 || y < 32 || y > h - 32);
      if (onOuterBorder) {
        r = 31; g = 26; b = 21;
      }

      // Top terracotta masthead band
      if (x >= 52 && x <= w - 52 && y >= 72 && y <= 216) {
        r = 200; g = 93; b = 55;
      }

      // Editorial horizontal rules & column blocks (clean minimalist newspaper graphic)
      if (x >= 52 && x <= w - 52 && y >= 244 && y <= 250) {
        r = 31; g = 26; b = 21;
      }
      if (x >= 52 && x <= w - 52 && y >= 258 && y <= 261) {
        r = 120; g = 110; b = 98;
      }

      // Two-column abstract article silhouette
      const inLeftCol = x >= 52 && x <= 284;
      const inRightCol = x >= 316 && x <= w - 52;
      if ((inLeftCol || inRightCol) && y >= 310 && y <= 780) {
        const lineY = (y - 310) % 28;
        if (y <= 470 && inLeftCol) {
          // Featured photo block
          r = 228; g = 220; b = 206;
        } else if (lineY >= 0 && lineY <= 9) {
          const isShort = lineY === 0 && (y % 84 === 0);
          if (!isShort || x < 230 || (inRightCol && x < 500)) {
            r = 58; g = 50; b = 42;
          }
        }
      }

      // Bottom rule
      if (x >= 52 && x <= w - 52 && y >= 820 && y <= 824) {
        r = 200; g = 93; b = 55;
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

function formatIstDate(date = new Date()) {
  const full = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(date);
  const short = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short'
  }).format(date);
  return { full, short };
}

/**
 * Fetch configured topics + custom Google News queries, extract articles, and build an EPUB edition.
 */
export async function buildMorningPaperEpub({
  topics = ['india', 'delhi', 'world', 'tech', 'science', 'health', 'entertainment'],
  customQueries = [],
  includeImages = true,
  maxPerTopic = 4
} = {}) {
  const selectedTopics = [];
  for (const tid of topics) {
    const found = TOPIC_MAP.get(tid);
    if (found) selectedTopics.push(found);
  }
  for (const rawQuery of customQueries) {
    const q = String(rawQuery || '').trim();
    if (!q) continue;
    selectedTopics.push({
      id: `custom-${crypto.createHash('md5').update(q).digest('hex').slice(0, 8)}`,
      label: q,
      description: 'Custom topic',
      isGoogleNews: true,
      feeds: [
        {
          source: 'Google News',
          url: `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`
        }
      ]
    });
  }

  if (selectedTopics.length === 0) {
    throw new Error('Select at least one news topic before generating the Morning Paper.');
  }

  const perTopicCandidates = await Promise.all(
    selectedTopics.map(async (topic) => {
      const feedResults = await Promise.all(topic.feeds.map(fetchRssItems));
      return {
        topic,
        candidates: interleaveFeedLists(feedResults)
      };
    })
  );

  // Globally deduplicate and pick up to maxPerTopic * 2 candidates per topic to scrape
  const seenTitles = new Set();
  const seenUrls = new Set();
  const tasks = [];

  for (const { topic, candidates } of perTopicCandidates) {
    let picked = 0;
    const cap = maxPerTopic + 1;
    for (const item of candidates) {
      if (picked >= cap) break;
      const tKey = normalizeTitleKey(item.title);
      if (!tKey || seenTitles.has(tKey) || (item.link && seenUrls.has(item.link))) continue;
      seenTitles.add(tKey);
      if (item.link) seenUrls.add(item.link);
      tasks.push({ topicId: topic.id, item });
      picked++;
    }
  }

  const hasGoogle = selectedTopics.some((t) => t.isGoogleNews);
  const googleDecoder = hasGoogle ? new GoogleDecoder() : null;

  const extracted = await runPool(tasks, 14, async (task) => {
    const article = await fetchFullArticle(task.item, googleDecoder, includeImages);
    return article ? { topicId: task.topicId, article } : null;
  });

  const sections = [];
  for (const topic of selectedTopics) {
    const articles = extracted
      .filter((r) => r && r.topicId === topic.id)
      .slice(0, maxPerTopic)
      .map((r) => r.article);
    if (articles.length > 0) {
      sections.push({ topic, articles });
    }
  }

  if (sections.length === 0) {
    throw new Error('Could not fetch articles right now. Please try again in a moment.');
  }

  const { full: fullDate, short: shortDate } = formatIstDate(new Date());
  const editionTitle = `KinDrop Daily — ${shortDate}`;
  const totalArticles = sections.reduce((sum, s) => sum + s.articles.length, 0);

  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  const coverPng = generateNewspaperCoverPng();
  zip.file('OEBPS/cover.png', coverPng);

  zip.file(
    'OEBPS/styles.css',
    `body {
  font-family: Georgia, "Times New Roman", serif;
  line-height: 1.55;
  margin: 1.1em;
  color: #111;
}
.masthead {
  border-top: 3px solid #111;
  border-bottom: 2px solid #111;
  padding: 0.7em 0;
  margin-bottom: 1.2em;
  text-align: center;
}
.masthead h1 {
  margin: 0;
  font-size: 1.75em;
  letter-spacing: -0.02em;
}
.masthead .date {
  margin: 0.3em 0 0;
  font-size: 0.9em;
  color: #555;
}
.index-section {
  margin-bottom: 1.2em;
  padding-bottom: 0.7em;
  border-bottom: 1px solid #ddd;
}
.index-sec-title {
  margin: 0 0 0.45em;
  font-size: 1.08em;
}
.index-sec-title a {
  text-decoration: none;
  color: #111;
  font-weight: bold;
}
.headline-list {
  margin: 0;
  padding-left: 1.25em;
}
.headline-list li {
  margin: 0.35em 0;
  line-height: 1.3;
}
.headline-list a {
  text-decoration: none;
  color: #111;
}
.headline-src {
  font-family: sans-serif;
  font-size: 0.74em;
  color: #555;
}
.back-link {
  font-family: sans-serif;
  font-size: 0.8em;
  margin-top: 0.8em;
  text-align: right;
}
.back-link a {
  color: #444;
  text-decoration: none;
  font-weight: bold;
}
.section-banner {
  border-bottom: 2px solid #111;
  padding-bottom: 0.35em;
  margin-bottom: 1.2em;
}
.section-banner h1 {
  margin: 0;
  font-size: 1.5em;
}
article.story {
  margin-bottom: 2em;
  padding-bottom: 1.4em;
  border-bottom: 1px solid #ccc;
}
article.story h2 {
  margin: 0 0 0.3em;
  font-size: 1.25em;
  line-height: 1.25;
}
.meta {
  font-family: sans-serif;
  font-size: 0.78em;
  color: #555;
  margin-bottom: 0.9em;
}
.lead-img {
  margin: 0.6em 0 1em;
  text-align: center;
}
.lead-img img {
  max-width: 100%;
  max-height: 360px;
  height: auto;
}
p {
  margin: 0 0 0.8em;
  text-align: justify;
}
blockquote {
  margin: 0.8em 1.2em;
  padding-left: 0.8em;
  border-left: 3px solid #999;
  font-style: italic;
}`
  );

  // Build Front Page with clickable section + article headlines for quick e-ink skimming
  const indexSections = sections
    .map((s) => {
      const secFile = `sec_${escapeXml(s.topic.id)}.xhtml`;
      const headlineItems = s.articles
        .map((art, i) => {
          const anchor = `art_${escapeXml(s.topic.id)}_${i + 1}`;
          return `      <li><a href="${secFile}#${anchor}">${escapeXml(art.title)}</a> <span class="headline-src">(${escapeXml(art.source)} · ${art.readMinutes}m)</span></li>`;
        })
        .join('\n');

      return `  <div class="index-section" id="idx_${escapeXml(s.topic.id)}">
    <h2 class="index-sec-title"><a href="${secFile}">${escapeXml(s.topic.label)}</a> <span class="meta">(${s.articles.length})</span></h2>
    <ol class="headline-list">
${headlineItems}
    </ol>
  </div>`;
    })
    .join('\n');

  zip.file(
    'OEBPS/frontpage.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>${escapeXml(editionTitle)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <div class="masthead">
    <h1>KinDrop Daily</h1>
    <p class="date">${escapeXml(fullDate)} · ${totalArticles} stories across ${sections.length} sections</p>
  </div>
${indexSections}
</body>
</html>`
  );

  const manifestItems = [
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `<item id="css" href="styles.css" media-type="text/css"/>`,
    `<item id="cover-img" href="cover.png" media-type="image/png" properties="cover-image"/>`,
    `<item id="frontpage" href="frontpage.xhtml" media-type="application/xhtml+xml"/>`
  ];
  const spineItems = [`<itemref idref="frontpage"/>`];
  const navPoints = [];
  let playOrder = 1;

  navPoints.push(`    <navPoint id="np-front" playOrder="${playOrder++}">
      <navLabel><text>Front Page</text></navLabel>
      <content src="frontpage.xhtml"/>
    </navPoint>`);

  let imgCounter = 0;

  for (const section of sections) {
    const secFilename = `sec_${section.topic.id}.xhtml`;
    const articleBlocks = [];
    const childNavs = [];

    for (let i = 0; i < section.articles.length; i++) {
      const art = section.articles[i];
      const anchor = `art_${section.topic.id}_${i + 1}`;
      let imgTag = '';

      if (art.imageAsset) {
        imgCounter++;
        const imgHref = `images/img_${imgCounter}.${art.imageAsset.ext}`;
        zip.file(`OEBPS/${imgHref}`, art.imageAsset.bytes);
        manifestItems.push(
          `<item id="img-${imgCounter}" href="${imgHref}" media-type="${art.imageAsset.mime}"/>`
        );
        imgTag = `<div class="lead-img"><img src="${imgHref}" alt=""/></div>`;
      }

      const metaParts = [art.source, `${art.readMinutes} min read`];
      if (art.byline) metaParts.push(art.byline);

      articleBlocks.push(`  <article class="story" id="${anchor}">
    <h2>${escapeXml(art.title)}</h2>
    <div class="meta">${escapeXml(metaParts.join(' · '))}</div>
    ${imgTag}
    ${art.bodyXhtml}
    <p class="back-link"><a href="frontpage.xhtml#idx_${escapeXml(section.topic.id)}">↑ Back to Headlines</a></p>
  </article>`);

      childNavs.push(`      <navPoint id="np-${anchor}" playOrder="${playOrder++}">
        <navLabel><text>${escapeXml(art.title)}</text></navLabel>
        <content src="${secFilename}#${anchor}"/>
      </navPoint>`);
    }

    zip.file(
      `OEBPS/${secFilename}`,
      `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>${escapeXml(section.topic.label)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <div class="section-banner">
    <h1>${escapeXml(section.topic.label)}</h1>
    <p class="back-link"><a href="frontpage.xhtml#idx_${escapeXml(section.topic.id)}">↑ All Headlines</a></p>
  </div>
${articleBlocks.join('\n')}
</body>
</html>`
    );

    const secId = `sec_${section.topic.id}`;
    manifestItems.push(`<item id="${secId}" href="${secFilename}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${secId}"/>`);

    navPoints.push(`    <navPoint id="np-${secId}" playOrder="${playOrder++}">
      <navLabel><text>${escapeXml(section.topic.label)}</text></navLabel>
      <content src="${secFilename}"/>
${childNavs.join('\n')}
    </navPoint>`);
  }

  const bookUuid = `urn:uuid:${crypto.randomUUID()}`;
  const ncxXml = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(bookUuid)}"/></head>
  <docTitle><text>${escapeXml(editionTitle)}</text></docTitle>
  <navMap>
${navPoints.join('\n')}
  </navMap>
</ncx>`;
  zip.file('OEBPS/toc.ncx', ncxXml);

  const sectionLabels = sections.map((s) => s.topic.label).join(', ');
  const summary = `${totalArticles} articles across ${sectionLabels} — generated for ${fullDate}.`;

  const opfXml = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier id="bookid">${escapeXml(bookUuid)}</dc:identifier>
    <dc:title>${escapeXml(editionTitle)}</dc:title>
    <dc:creator>KinDrop Daily</dc:creator>
    <dc:language>en</dc:language>
    <dc:description>${escapeXml(summary)}</dc:description>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${spineItems.join('\n    ')}
  </spine>
</package>`;
  zip.file('OEBPS/content.opf', opfXml);

  const epubBytes = await zip.generateAsync({
    type: 'uint8array',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  return {
    title: editionTitle,
    authors: 'KinDrop Daily',
    comments: summary,
    tags: 'News, Digest',
    epubBytes,
    coverPng: new Uint8Array(coverPng),
    totalArticles,
    sectionCount: sections.length
  };
}
