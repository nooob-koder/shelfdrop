import crypto from 'node:crypto';
import { Readability } from '@mozilla/readability';
import { GoogleDecoder } from 'google-news-url-decoder';
import JSZip from 'jszip';
import { parseHTML } from 'linkedom';
import {
  assertSafePublicUrl,
  BROWSER_HEADERS,
  escapeXml,
  fetchImageAsset,
  generateEditorialCoverPng,
  resolveGoogleNewsUrl,
  sanitizeArticleXhtml,
  stripTags
} from './epubHelpers.js';

function cleanHostLabel(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, '');
  } catch {
    return 'Web Article';
  }
}

/**
 * Fetch a web article URL, extract clean readable content & images via Readability,
 * and package it into a well-formatted e-ink EPUB + cover image.
 */
export async function buildWebArticleEpub({ url, titleHint = '', includeImages = true }) {
  const initialParsed = assertSafePublicUrl(url);
  let targetUrl = initialParsed.toString();

  if (targetUrl.includes('news.google.com/')) {
    const decoder = new GoogleDecoder();
    targetUrl = await resolveGoogleNewsUrl(targetUrl, decoder);
    assertSafePublicUrl(targetUrl);
  }

  let res;
  try {
    res = await fetch(targetUrl, {
      headers: BROWSER_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(12000)
    });
  } catch (err) {
    const out = new Error(`Could not reach website: ${err.message}`);
    out.status = 502;
    throw out;
  }

  if (!res.ok) {
    const out = new Error(`Website returned HTTP ${res.status} (it may block automated readers or require login).`);
    out.status = 422;
    throw out;
  }

  const finalUrl = res.url || targetUrl;
  assertSafePublicUrl(finalUrl);

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('html') && !contentType.includes('xml') && !contentType.includes('text/plain')) {
    const out = new Error('That link does not appear to be a web article page.');
    out.status = 400;
    throw out;
  }

  const html = await res.text();
  if (!html || html.length < 150) {
    const out = new Error('The page returned empty content.');
    out.status = 422;
    throw out;
  }

  const { document } = parseHTML(html);

  // Extract metadata hints before Readability mutates DOM
  const ogTitle =
    document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
    document.querySelector('meta[name="twitter:title"]')?.getAttribute('content') ||
    '';
  const siteName =
    document.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ||
    cleanHostLabel(finalUrl);
  const ogDesc =
    document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
    document.querySelector('meta[name="description"]')?.getAttribute('content') ||
    '';
  const rawLeadImg =
    document.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
    document.querySelector('meta[name="twitter:image"]')?.getAttribute('content') ||
    '';

  let leadImageUrl = '';
  if (rawLeadImg) {
    try {
      const resolved = new URL(rawLeadImg, finalUrl);
      assertSafePublicUrl(resolved.toString());
      leadImageUrl = resolved.toString();
    } catch {
      leadImageUrl = '';
    }
  }

  const reader = new Readability(document);
  const parsed = reader.parse();

  if (!parsed?.content) {
    const out = new Error('Could not extract readable article text from this page (it may be paywalled or JS-only).');
    out.status = 422;
    throw out;
  }

  const { xhtml: rawBodyXhtml, imageRefs } = sanitizeArticleXhtml(parsed.content, finalUrl, {
    preserveImages: includeImages,
    maxImages: 8
  });

  const plainText = stripTags(rawBodyXhtml);
  if (plainText.length < 120) {
    const out = new Error('Extracted article text was too short (the site may require a subscription or JavaScript).');
    out.status = 422;
    throw out;
  }

  const title = (parsed.title || ogTitle || titleHint || cleanHostLabel(finalUrl)).trim();
  const byline = (parsed.byline || '').trim();
  const authorLabel = byline || siteName || cleanHostLabel(finalUrl);
  const wordCount = plainText.split(/\s+/).filter(Boolean).length;
  const readMinutes = Math.max(1, Math.round(wordCount / 220));
  const savedDate = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(new Date());

  // Fetch inline article images + optional cover image in parallel
  const fetchedInline = includeImages
    ? await Promise.all(
        imageRefs.map(async (ref) => ({
          ...ref,
          asset: await fetchImageAsset(ref.url)
        }))
      )
    : [];

  let coverAsset = null;
  if (includeImages && leadImageUrl) {
    coverAsset = await fetchImageAsset(leadImageUrl);
  }
  if (!coverAsset) {
    const firstInlineWithAsset = fetchedInline.find((i) => i.asset);
    if (firstInlineWithAsset) coverAsset = firstInlineWithAsset.asset;
  }

  const manifestImageItems = [];
  let bodyXhtml = rawBodyXhtml;
  let imgIdx = 0;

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

  for (const item of fetchedInline) {
    if (!item.asset) {
      // Remove empty image container cleanly
      bodyXhtml = bodyXhtml.replace(
        `<div class="lead-img"><img src="${item.token}" alt=""/></div>`,
        ''
      );
      continue;
    }
    imgIdx++;
    const imgHref = `images/img_${imgIdx}.${item.asset.ext}`;
    zip.file(`OEBPS/${imgHref}`, item.asset.bytes);
    manifestImageItems.push(
      `<item id="img-${imgIdx}" href="${imgHref}" media-type="${item.asset.mime}"/>`
    );
    bodyXhtml = bodyXhtml.replace(item.token, imgHref);
  }

  // If article body had no inline image at all, include lead cover photo nicely at top
  let topLeadMarkup = '';
  const hasInlineImageInBody = imgIdx > 0;
  const finalCover = coverAsset || {
    bytes: new Uint8Array(generateEditorialCoverPng()),
    mime: 'image/png',
    ext: 'png'
  };

  const coverHref = `cover.${finalCover.ext}`;
  zip.file(`OEBPS/${coverHref}`, finalCover.bytes);

  if (!hasInlineImageInBody && coverAsset) {
    topLeadMarkup = `<div class="lead-img"><img src="${coverHref}" alt=""/></div>`;
  }

  zip.file(
    'OEBPS/styles.css',
    `body {
  font-family: Georgia, "Times New Roman", serif;
  line-height: 1.58;
  margin: 1.15em;
  color: #111;
}
.article-header {
  border-bottom: 2px solid #111;
  padding-bottom: 0.8em;
  margin-bottom: 1.2em;
}
.kicker {
  font-family: sans-serif;
  font-size: 0.76em;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #555;
  margin: 0 0 0.45em;
}
h1 {
  margin: 0 0 0.4em;
  font-size: 1.55em;
  line-height: 1.22;
}
.byline {
  font-family: sans-serif;
  font-size: 0.82em;
  color: #444;
  margin: 0;
}
h2, h3, h4 {
  margin: 1.2em 0 0.45em;
  line-height: 1.25;
}
p {
  margin: 0 0 0.85em;
  text-align: justify;
}
.caption {
  font-family: sans-serif;
  font-size: 0.78em;
  color: #555;
  text-align: center;
  margin-top: -0.4em;
}
.lead-img {
  margin: 0.8em 0 1em;
  text-align: center;
}
.lead-img img {
  max-width: 100%;
  max-height: 420px;
  height: auto;
}
blockquote {
  margin: 0.9em 1.2em;
  padding-left: 0.85em;
  border-left: 3px solid #999;
  font-style: italic;
}
pre, code {
  font-family: monospace;
  font-size: 0.88em;
}
pre {
  background: #f4f4f4;
  padding: 0.7em;
  overflow-x: auto;
  white-space: pre-wrap;
}
.source-footer {
  margin-top: 2em;
  padding-top: 0.7em;
  border-top: 1px solid #ccc;
  font-family: sans-serif;
  font-size: 0.76em;
  color: #666;
}`
  );

  const metaLineParts = [];
  if (byline) metaLineParts.push(byline);
  metaLineParts.push(`${readMinutes} min read (${wordCount.toLocaleString('en-US')} words)`);
  metaLineParts.push(savedDate);

  zip.file(
    'OEBPS/article.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <header class="article-header">
    <p class="kicker">${escapeXml(siteName)}</p>
    <h1>${escapeXml(title)}</h1>
    <p class="byline">${escapeXml(metaLineParts.join(' · '))}</p>
  </header>
  ${topLeadMarkup}
  ${bodyXhtml}
  <p class="source-footer">Saved via KinDrop from ${escapeXml(cleanHostLabel(finalUrl))}</p>
</body>
</html>`
  );

  const bookUuid = `urn:uuid:${crypto.randomUUID()}`;
  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(bookUuid)}"/></head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
    <navPoint id="np-1" playOrder="1">
      <navLabel><text>${escapeXml(title)}</text></navLabel>
      <content src="article.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`
  );

  const summary = ogDesc ? `${ogDesc.trim()} (${siteName} · ${readMinutes} min read)` : `${siteName} · ${readMinutes} min read`;

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier id="bookid">${escapeXml(bookUuid)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(authorLabel)}</dc:creator>
    <dc:publisher>${escapeXml(siteName)}</dc:publisher>
    <dc:language>en</dc:language>
    <dc:description>${escapeXml(summary)}</dc:description>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles.css" media-type="text/css"/>
    <item id="cover-img" href="${coverHref}" media-type="${finalCover.mime}" properties="cover-image"/>
    <item id="article" href="article.xhtml" media-type="application/xhtml+xml"/>
    ${manifestImageItems.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    <itemref idref="article"/>
  </spine>
</package>`
  );

  const epubBytes = await zip.generateAsync({
    type: 'uint8array',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  return {
    title,
    authors: authorLabel,
    publisher: siteName,
    comments: summary,
    tags: 'Article, Web',
    epubBytes,
    coverAsset: finalCover,
    wordCount,
    readMinutes,
    sourceUrl: finalUrl
  };
}
