const TEXT_DECODER_UTF8 = new TextDecoder('utf-8');
const TEXT_DECODER_WIN1252 = new TextDecoder('windows-1252');

const JUNK_SEGMENT_RE =
  /anna['’`]?s\s*archive|z-?lib(?:rary)?|libgen|library\s*genesis|oceanofpdf|welib|chenjin5|epub\s*bud|ebook3000|pdfdrive|calibre\s+library|\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+(?:\.|_)(?:com|org|net|io|cc|me|info|xyz|cn|ru)\b/i;
const HASH_RE = /^[a-f0-9]{24,}$/i;
const EMBEDDED_HASH_RE = /\b[a-f0-9]{24,}\b/i;
const YEAR_ONLY_RE = /^(1[5-9]\d{2}|20\d{2})$/;
const TRAILING_YEAR_RE = /[,(\s]+(1[5-9]\d{2}|20\d{2})\)?$/;

function cleanSegmentText(str) {
  return String(str || '')
    .replace(/[_]+/g, ' ')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\([^)]*(?:z-?lib|libgen|anna|epub|mobi|azw3|retail|convert|calibre|v\d)[^)]*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isJunkMetadataValue(val) {
  const s = String(val || '').trim();
  if (!s) return true;
  if (/^(?:unknown|anonymous|n\/a|none|calibre)$/i.test(s)) return true;
  if (HASH_RE.test(s) || EMBEDDED_HASH_RE.test(s)) return true;
  if (JUNK_SEGMENT_RE.test(s)) return true;
  return false;
}

function normalizeIsbnCandidate(str) {
  const compact = String(str || '').replace(/^isbn[:\s-]*/i, '').replace(/[-\s]/g, '');
  if (/^(?:97[89])?\d{9}[\dXx]$/.test(compact)) {
    return compact.toUpperCase();
  }
  return '';
}

/**
 * Parse messy filenames (including Anna's Archive / Z-Lib `--`-separated patterns)
 * into clean title, author, year, publisher, and ISBN.
 */
export function parseFilenameFallback(originalName) {
  const raw = String(originalName || '');
  const lastDot = raw.lastIndexOf('.');
  const hasKnownExt =
    lastDot > 0 && /\.(?:epub|mobi|azw3?|fb2|txt|pdf)$/i.test(raw.slice(lastDot));
  const base = hasKnownExt ? raw.slice(0, lastDot) : raw;

  let publishedDate = '';
  let isbn = '';

  // Extract year/ISBN hints from brackets before stripping them
  for (const m of base.matchAll(/[[(]([^\]()]+)[\])]/g)) {
    const inner = m[1].trim();
    if (!publishedDate && YEAR_ONLY_RE.test(inner)) {
      publishedDate = inner;
    } else if (!isbn) {
      const maybeIsbn = normalizeIsbnCandidate(inner);
      if (maybeIsbn) isbn = maybeIsbn;
    }
  }

  // Handle `--` delimited filenames (e.g. "Title -- Author -- 2006 -- site -- hash -- Anna’s Archive")
  if (/\s--\s/.test(base)) {
    const rawParts = base.split(/\s+--\s+/).map((p) => p.trim()).filter(Boolean);
    const cleanParts = [];

    for (const part of rawParts) {
      if (HASH_RE.test(part) || EMBEDDED_HASH_RE.test(part)) continue;
      if (JUNK_SEGMENT_RE.test(part)) continue;

      if (YEAR_ONLY_RE.test(part)) {
        if (!publishedDate) publishedDate = part;
        continue;
      }

      const maybeIsbn = normalizeIsbnCandidate(part);
      if (maybeIsbn) {
        if (!isbn) isbn = maybeIsbn;
        continue;
      }

      let cleanedPart = cleanSegmentText(part);
      if (!cleanedPart || JUNK_SEGMENT_RE.test(cleanedPart)) continue;

      const trailingYear = cleanedPart.match(TRAILING_YEAR_RE);
      if (trailingYear) {
        if (!publishedDate) publishedDate = trailingYear[1];
        cleanedPart = cleanedPart.replace(TRAILING_YEAR_RE, '').trim();
      }

      if (cleanedPart) cleanParts.push(cleanedPart);
    }

    return {
      title: cleanParts[0] || 'Untitled Book',
      author: cleanParts[1] || '',
      publisher: cleanParts[2] || '',
      publishedDate,
      isbn
    };
  }

  const cleaned = cleanSegmentText(base);
  if (cleaned.includes(' - ')) {
    const parts = cleaned.split(' - ').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return {
        author: parts[0],
        title: parts.slice(1).join(' - '),
        publisher: '',
        publishedDate,
        isbn
      };
    }
  }

  return {
    title: cleaned || 'Untitled Book',
    author: '',
    publisher: '',
    publishedDate,
    isbn
  };
}

function sanitizeExtractedMetadata(rawMeta, filename) {
  const fallback = parseFilenameFallback(filename);
  let title = String(rawMeta.title || '').trim();
  let authors = String(rawMeta.authors || '').trim();
  let publisher = String(rawMeta.publisher || '').trim();
  let publishedDate = String(rawMeta.publishedDate || '').trim();
  let isbn = String(rawMeta.isbn || '').trim();

  if (/\s--\s/.test(title)) {
    const fromTitle = parseFilenameFallback(title);
    title = fromTitle.title;
    if (!authors || isJunkMetadataValue(authors)) authors = fromTitle.author;
    if (!publisher || isJunkMetadataValue(publisher)) publisher = fromTitle.publisher;
    if (!publishedDate) publishedDate = fromTitle.publishedDate;
    if (!isbn) isbn = fromTitle.isbn;
  } else if (isJunkMetadataValue(title)) {
    title = fallback.title;
  } else {
    title = cleanSegmentText(title) || fallback.title;
  }

  if (isJunkMetadataValue(authors)) {
    authors = fallback.author;
  } else {
    authors = cleanSegmentText(authors);
  }

  if (isJunkMetadataValue(publisher)) {
    publisher = fallback.publisher;
  } else {
    publisher = cleanSegmentText(publisher);
  }

  if (!publishedDate) publishedDate = fallback.publishedDate;
  if (!isbn) isbn = fallback.isbn;

  return {
    ...rawMeta,
    title: title || 'Untitled Book',
    authors,
    publisher,
    publishedDate,
    isbn
  };
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripHtml(str) {
  return unescapeXml(str)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function resolveZipPath(baseDir, href) {
  const decoded = decodeURIComponent(href.split('#')[0]);
  if (!baseDir) return decoded.replace(/^\/+/, '');
  const stack = baseDir.split('/').filter(Boolean);
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

function detectImageMime(bytes) {
  if (!bytes || bytes.length < 4) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return 'image/webp';
  }
  return 'image/jpeg';
}

function getAllTagMatches(xml, tagName) {
  const escaped = tagName.replace(':', '\\:');
  const re = new RegExp(`<${escaped}(?:\\s+([^>]*))?>([\\s\\S]*?)</${escaped}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    out.push({ attrs: parseAttrs(m[1] || ''), text: m[2] || '' });
  }
  return out;
}

async function locateOpf(zip) {
  const containerFile = zip.file('META-INF/container.xml');
  if (containerFile) {
    const xml = await containerFile.async('string');
    const match = xml.match(/<rootfile[^>]*full-path\s*=\s*["']([^"']+)["']/i);
    if (match) {
      const opfPath = match[1];
      const opfFile = zip.file(opfPath);
      if (opfFile) return { opfPath, opfXml: await opfFile.async('string') };
    }
  }

  for (const key of Object.keys(zip.files)) {
    if (key.toLowerCase().endsWith('.opf')) {
      return { opfPath: key, opfXml: await zip.file(key).async('string') };
    }
  }
  throw new Error('Invalid EPUB: could not locate package OPF file.');
}

/**
 * Parse metadata and embedded cover image from an EPUB ArrayBuffer.
 */
export async function parseEpub(arrayBuffer, filename, JSZipLib) {
  const JSZipImpl = JSZipLib || globalThis.JSZip;
  const zip = await JSZipImpl.loadAsync(arrayBuffer);
  const { opfPath, opfXml } = await locateOpf(zip);
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const fallback = parseFilenameFallback(filename);

  const titles = getAllTagMatches(opfXml, 'dc:title').map((t) => unescapeXml(t.text).trim()).filter(Boolean);
  const creators = getAllTagMatches(opfXml, 'dc:creator').map((t) => unescapeXml(t.text).trim()).filter(Boolean);
  const descriptions = getAllTagMatches(opfXml, 'dc:description').map((t) => stripHtml(t.text)).filter(Boolean);
  const publishers = getAllTagMatches(opfXml, 'dc:publisher').map((t) => unescapeXml(t.text).trim()).filter(Boolean);
  const dates = getAllTagMatches(opfXml, 'dc:date').map((t) => unescapeXml(t.text).trim()).filter(Boolean);
  const languages = getAllTagMatches(opfXml, 'dc:language').map((t) => unescapeXml(t.text).trim()).filter(Boolean);
  const subjects = getAllTagMatches(opfXml, 'dc:subject').map((t) => unescapeXml(t.text).trim()).filter(Boolean);

  let isbn = '';
  for (const idTag of getAllTagMatches(opfXml, 'dc:identifier')) {
    const val = unescapeXml(idTag.text).trim();
    const scheme = (idTag.attrs['opf:scheme'] || idTag.attrs.scheme || '').toLowerCase();
    if (scheme === 'isbn' || /^(?:urn:)?isbn:/i.test(val) || /^(97[89])?\d{9}[\dXx]$/.test(val.replace(/-/g, ''))) {
      isbn = val.replace(/^(?:urn:)?isbn:/i, '').replace(/-/g, '');
      break;
    }
  }

  let series = '';
  let seriesIndex = '';
  const metaRe = /<meta\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/meta>)/gi;
  let metaMatch;
  let coverId = '';
  while ((metaMatch = metaRe.exec(opfXml)) !== null) {
    const attrs = parseAttrs(metaMatch[1] || '');
    const inner = unescapeXml(metaMatch[2] || '').trim();
    if (attrs.name === 'cover' && attrs.content) {
      coverId = attrs.content;
    } else if (attrs.name === 'calibre:series' && attrs.content) {
      series = attrs.content;
    } else if (attrs.name === 'calibre:series_index' && attrs.content) {
      seriesIndex = attrs.content;
    } else if (attrs.property === 'belongs-to-collection' && inner && !series) {
      series = inner;
    } else if (attrs.property === 'group-position' && inner && !seriesIndex) {
      seriesIndex = inner;
    }
  }

  // Locate cover image in manifest
  const items = [];
  const itemRe = /<item\s+([^>]*?)\/?>/gi;
  let itemMatch;
  while ((itemMatch = itemRe.exec(opfXml)) !== null) {
    items.push(parseAttrs(itemMatch[1] || ''));
  }

  let coverItem =
    items.find((it) => coverId && it.id === coverId && (it['media-type'] || '').startsWith('image/')) ||
    items.find((it) => (it.properties || '').split(/\s+/).includes('cover-image')) ||
    items.find((it) => /cover/i.test(it.id || '') && (it['media-type'] || '').startsWith('image/')) ||
    items.find((it) => /cover/i.test(it.href || '') && (it['media-type'] || '').startsWith('image/'));

  let coverBytes = null;
  let coverMime = '';
  if (coverItem?.href) {
    const fullCoverPath = resolveZipPath(opfDir, coverItem.href);
    const coverFile = zip.file(fullCoverPath);
    if (coverFile) {
      coverBytes = await coverFile.async('uint8array');
      coverMime = coverItem['media-type'] || detectImageMime(coverBytes);
    }
  }

  const rawTitle = titles[0] || '';
  const rawAuthor = creators.join(', ');

  return {
    metadata: sanitizeExtractedMetadata(
      {
        title: rawTitle,
        authors: rawAuthor,
        comments: descriptions[0] || '',
        publisher: publishers[0] || '',
        publishedDate: dates[0] ? dates[0].slice(0, 10) : '',
        language: languages[0] || '',
        tags: subjects.slice(0, 8).join(', '),
        isbn,
        series,
        seriesIndex
      },
      filename
    ),
    coverBytes,
    coverMime
  };
}

/**
 * Rewrite metadata and optionally embed/replace/clear the cover inside an EPUB.
 * coverAction: undefined (keep existing), null (remove cover), or { bytes: Uint8Array, mime: string }.
 */
export async function updateEpub(arrayBuffer, metadata, coverAction, JSZipLib) {
  const JSZipImpl = JSZipLib || globalThis.JSZip;
  const zip = await JSZipImpl.loadAsync(arrayBuffer);
  const { opfPath, opfXml } = await locateOpf(zip);
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';

  const metaOpenMatch = opfXml.match(/<metadata\b[^>]*>/i);
  const metaCloseIdx = opfXml.search(/<\/metadata>/i);
  if (!metaOpenMatch || metaCloseIdx === -1) {
    throw new Error('Invalid EPUB: missing <metadata> block in OPF.');
  }

  const metaStartIdx = metaOpenMatch.index + metaOpenMatch[0].length;
  let metaInner = opfXml.slice(metaStartIdx, metaCloseIdx);

  // Strip fields we are replacing while keeping unique-identifier and unrelated meta tags intact
  const stripTag = (str, tag) =>
    str.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>\\s*`, 'gi'), '');

  metaInner = stripTag(metaInner, 'dc:title');
  metaInner = stripTag(metaInner, 'dc:creator');
  metaInner = stripTag(metaInner, 'dc:description');
  metaInner = stripTag(metaInner, 'dc:publisher');
  metaInner = stripTag(metaInner, 'dc:date');
  metaInner = stripTag(metaInner, 'dc:language');
  metaInner = stripTag(metaInner, 'dc:subject');
  metaInner = metaInner.replace(/<meta\b[^>]*name\s*=\s*["']calibre:series(?:_index)?["'][^>]*\/?>\s*/gi, '');

  if (coverAction === null || coverAction?.bytes) {
    metaInner = metaInner.replace(/<meta\b[^>]*name\s*=\s*["']cover["'][^>]*\/?>\s*/gi, '');
  }

  const additions = [];
  additions.push(`    <dc:title>${escapeXml(metadata.title || 'Untitled Book')}</dc:title>`);

  const authorsList = String(metadata.authors || '')
    .split(/[,;&]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const author of authorsList) {
    additions.push(`    <dc:creator>${escapeXml(author)}</dc:creator>`);
  }

  if (metadata.comments?.trim()) {
    additions.push(`    <dc:description>${escapeXml(metadata.comments.trim())}</dc:description>`);
  }
  if (metadata.publisher?.trim()) {
    additions.push(`    <dc:publisher>${escapeXml(metadata.publisher.trim())}</dc:publisher>`);
  }
  if (metadata.publishedDate?.trim()) {
    additions.push(`    <dc:date>${escapeXml(metadata.publishedDate.trim())}</dc:date>`);
  }
  if (metadata.language?.trim()) {
    additions.push(`    <dc:language>${escapeXml(metadata.language.trim())}</dc:language>`);
  }
  if (metadata.tags?.trim()) {
    for (const tag of metadata.tags.split(',').map((s) => s.trim()).filter(Boolean)) {
      additions.push(`    <dc:subject>${escapeXml(tag)}</dc:subject>`);
    }
  }
  if (metadata.isbn?.trim() && !new RegExp(metadata.isbn.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(metaInner)) {
    additions.push(`    <dc:identifier>${escapeXml(`urn:isbn:${metadata.isbn.trim()}`)}</dc:identifier>`);
  }
  if (metadata.series?.trim()) {
    additions.push(`    <meta name="calibre:series" content="${escapeXml(metadata.series.trim())}"/>`);
    if (metadata.seriesIndex?.trim()) {
      additions.push(`    <meta name="calibre:series_index" content="${escapeXml(metadata.seriesIndex.trim())}"/>`);
    }
  }

  let updatedOpf =
    opfXml.slice(0, metaStartIdx) +
    '\n' +
    additions.join('\n') +
    '\n' +
    metaInner.trim() +
    '\n  ' +
    opfXml.slice(metaCloseIdx);

  // Update manifest cover item if replacing or clearing cover
  if (coverAction === null || coverAction?.bytes) {
    updatedOpf = updatedOpf.replace(/\s*properties\s*=\s*["']cover-image["']/gi, '');
    updatedOpf = updatedOpf.replace(/<item\b[^>]*id\s*=\s*["'](?:shelfdrop|kindrop)-cover["'][^>]*\/?>\s*/gi, '');
  }

  if (coverAction?.bytes) {
    const ext = coverAction.mime === 'image/png' ? 'png' : 'jpg';
    const coverHref = `kindrop-cover.${ext}`;
    const coverZipPath = `${opfDir}${coverHref}`;
    zip.file(coverZipPath, coverAction.bytes);

    updatedOpf = updatedOpf.replace(
      /<\/metadata>/i,
      `    <meta name="cover" content="kindrop-cover"/>\n  </metadata>`
    );
    updatedOpf = updatedOpf.replace(
      /<\/manifest>/i,
      `    <item id="kindrop-cover" href="${coverHref}" media-type="${coverAction.mime || 'image/jpeg'}" properties="cover-image"/>\n  </manifest>`
    );
  }

  zip.file(opfPath, updatedOpf);
  return await zip.generateAsync({
    type: 'uint8array',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
}

function decompressPalmDoc(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    const c = bytes[i++];
    if (c === 0) {
      out.push(0);
    } else if (c >= 1 && c <= 8) {
      for (let k = 0; k < c && i < bytes.length; k++) {
        out.push(bytes[i++]);
      }
    } else if (c >= 0x09 && c <= 0x7f) {
      out.push(c);
    } else if (c >= 0x80 && c <= 0xbf) {
      if (i >= bytes.length) break;
      const next = bytes[i++];
      const combined = (c << 8) | next;
      const dist = (combined >> 3) & 0x07ff;
      const len = (combined & 0x07) + 3;
      if (dist === 0 || dist > out.length) continue;
      for (let k = 0; k < len; k++) {
        out.push(out[out.length - dist]);
      }
    } else {
      out.push(0x20, c ^ 0x80);
    }
  }
  return new Uint8Array(out);
}

function decodeText(bytes, encodingCode) {
  if (encodingCode === 1252) return TEXT_DECODER_WIN1252.decode(bytes);
  return TEXT_DECODER_UTF8.decode(bytes);
}

/**
 * Parse a MOBI file and attempt pure-JS conversion to EPUB.
 * Falls back to passthroughMobi=true for Huff/CDIC or DRM-protected files (KOReader reads MOBI natively).
 */
export async function parseAndConvertMobi(arrayBuffer, filename, JSZipLib) {
  const JSZipImpl = JSZipLib || globalThis.JSZip;
  const fallback = parseFilenameFallback(filename);
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);

  if (bytes.length < 96) {
    throw new Error('File is too small to be a valid MOBI.');
  }

  const numRecords = view.getUint16(76, false);
  const recordOffsets = [];
  for (let i = 0; i < numRecords; i++) {
    recordOffsets.push(view.getUint32(78 + i * 8, false));
  }
  recordOffsets.push(bytes.length);

  const rec0Start = recordOffsets[0];
  const rec0End = recordOffsets[1];
  const rec0 = bytes.subarray(rec0Start, rec0End);
  const rec0View = new DataView(arrayBuffer, rec0Start, rec0End - rec0Start);

  const compression = rec0View.getUint16(0, false);
  const recordCount = rec0View.getUint16(8, false);
  const encryption = rec0View.getUint16(12, false);

  const mobiMagic = TEXT_DECODER_UTF8.decode(rec0.subarray(16, 20));
  const metadata = {
    title: fallback.title,
    authors: fallback.author,
    comments: '',
    publisher: '',
    publishedDate: '',
    language: 'en',
    tags: '',
    isbn: '',
    series: '',
    seriesIndex: ''
  };

  let encoding = 65001;
  let firstImageIndex = numRecords;
  let coverOffset = -1;

  if (mobiMagic === 'MOBI') {
    const mobiHeaderLen = rec0View.getUint32(20, false);
    encoding = rec0View.getUint32(28, false);
    const fullNameOffset = rec0View.getUint32(84, false);
    const fullNameLen = rec0View.getUint32(88, false);
    if (fullNameOffset > 0 && fullNameOffset + fullNameLen <= rec0.length) {
      const fn = decodeText(rec0.subarray(fullNameOffset, fullNameOffset + fullNameLen), encoding).trim();
      if (fn) metadata.title = fn;
    }

    if (mobiHeaderLen >= 96) {
      firstImageIndex = rec0View.getUint32(108, false);
    }

    const exthFlags = mobiHeaderLen >= 116 ? rec0View.getUint32(128, false) : 0;
    const exthStart = 16 + mobiHeaderLen;
    if ((exthFlags & 0x40) && exthStart + 12 <= rec0.length) {
      const exthMagic = TEXT_DECODER_UTF8.decode(rec0.subarray(exthStart, exthStart + 4));
      if (exthMagic === 'EXTH') {
        const exthCount = rec0View.getUint32(exthStart + 8, false);
        let pos = exthStart + 12;
        const authors = [];
        const tags = [];
        for (let i = 0; i < exthCount && pos + 8 <= rec0.length; i++) {
          const type = rec0View.getUint32(pos, false);
          const len = rec0View.getUint32(pos + 4, false);
          if (len < 8 || pos + len > rec0.length) break;
          const payload = rec0.subarray(pos + 8, pos + len);
          if (type === 100) authors.push(decodeText(payload, encoding).trim());
          else if (type === 101) metadata.publisher = decodeText(payload, encoding).trim();
          else if (type === 103) metadata.comments = stripHtml(decodeText(payload, encoding));
          else if (type === 104) metadata.isbn = decodeText(payload, encoding).replace(/-/g, '').trim();
          else if (type === 105) tags.push(decodeText(payload, encoding).trim());
          else if (type === 106) metadata.publishedDate = decodeText(payload, encoding).trim().slice(0, 10);
          else if (type === 201 && payload.length >= 4) {
            coverOffset = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, false);
          } else if (type === 503) {
            const t503 = decodeText(payload, encoding).trim();
            if (t503) metadata.title = t503;
          }
          pos += len;
        }
        if (authors.length) metadata.authors = authors.join(', ');
        if (tags.length) metadata.tags = tags.slice(0, 6).join(', ');
      }
    }
  }

  // Extract cover & embedded images
  const cleanMetadata = sanitizeExtractedMetadata(metadata, filename);

  const images = [];
  for (let idx = firstImageIndex; idx < numRecords; idx++) {
    const imgBytes = bytes.subarray(recordOffsets[idx], recordOffsets[idx + 1]);
    if (imgBytes.length < 4) continue;
    const isImg =
      (imgBytes[0] === 0xff && imgBytes[1] === 0xd8) ||
      (imgBytes[0] === 0x89 && imgBytes[1] === 0x50) ||
      (imgBytes[0] === 0x47 && imgBytes[1] === 0x49);
    if (!isImg) continue;
    const mime = detectImageMime(imgBytes);
    const ext = mime === 'image/png' ? 'png' : mime === 'image/gif' ? 'gif' : 'jpg';
    images.push({
      relIndex: idx - firstImageIndex,
      bytes: imgBytes,
      mime,
      href: `images/img_${String(idx - firstImageIndex + 1).padStart(5, '0')}.${ext}`
    });
  }

  const coverImg =
    (coverOffset >= 0 ? images.find((im) => im.relIndex === coverOffset) : null) || images[0] || null;

  // Encrypted or Huff/CDIC MOBI -> passthrough as .mobi (KOReader opens MOBI natively)
  if (encryption !== 0 || (compression !== 1 && compression !== 2)) {
    return {
      passthroughMobi: true,
      metadata: cleanMetadata,
      coverBytes: coverImg?.bytes || null,
      coverMime: coverImg?.mime || '',
      epubBytes: null
    };
  }

  // Decompress PalmDOC text records
  const textChunks = [];
  const maxTextRec = Math.min(recordCount, numRecords - 1);
  for (let i = 1; i <= maxTextRec; i++) {
    const rawRec = bytes.subarray(recordOffsets[i], recordOffsets[i + 1]);
    textChunks.push(compression === 2 ? decompressPalmDoc(rawRec) : rawRec);
  }

  const totalLen = textChunks.reduce((acc, c) => acc + c.length, 0);
  const fullTextBytes = new Uint8Array(totalLen);
  let cursor = 0;
  for (const chunk of textChunks) {
    fullTextBytes.set(chunk, cursor);
    cursor += chunk.length;
  }

  let htmlContent = decodeText(fullTextBytes, encoding);
  // Strip trailing MOBI metadata markers if present & rewrite recindex image links
  htmlContent = htmlContent
    .replace(/<img\b([^>]*?)recindex\s*=\s*["']?(\d+)["']?([^>]*)>/gi, (_m, pre, recStr, post) => {
      const idx = Number.parseInt(recStr, 10) - 1;
      const found = images[idx];
      if (!found) return '';
      return `<img${pre}src="${found.href}"${post}/>`;
    })
    .replace(/<mbp:pagebreak\s*\/?>/gi, '<div style="page-break-before:always;"></div>');

  const bodyMatch = htmlContent.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const bodyInner = bodyMatch ? bodyMatch[1] : htmlContent;

  const zip = new JSZipImpl();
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

  const imageManifest = images
    .map(
      (im, i) =>
        `    <item id="img-${i}" href="${im.href}" media-type="${im.mime}"/>`
    )
    .join('\n');

  for (const im of images) {
    zip.file(`OEBPS/${im.href}`, im.bytes);
  }

  const bookId = `urn:uuid:${globalThis.crypto?.randomUUID?.() || Date.now()}`;
  const contentXhtml = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>${escapeXml(cleanMetadata.title)}</title>
  <style>
    body { font-family: serif; line-height: 1.5; margin: 1em; }
    img { max-width: 100%; height: auto; }
  </style>
</head>
<body>
${bodyInner}
</body>
</html>`;

  zip.file('OEBPS/book.xhtml', contentXhtml);

  const ncxXml = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(bookId)}"/></head>
  <docTitle><text>${escapeXml(cleanMetadata.title)}</text></docTitle>
  <navMap>
    <navPoint id="nav-1" playOrder="1">
      <navLabel><text>${escapeXml(cleanMetadata.title)}</text></navLabel>
      <content src="book.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`;
  zip.file('OEBPS/toc.ncx', ncxXml);

  const opfXml = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier id="bookid">${escapeXml(bookId)}</dc:identifier>
    <dc:title>${escapeXml(cleanMetadata.title)}</dc:title>
    <dc:creator>${escapeXml(cleanMetadata.authors || 'Unknown Author')}</dc:creator>
    <dc:language>${escapeXml(cleanMetadata.language || 'en')}</dc:language>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="book" href="book.xhtml" media-type="application/xhtml+xml"/>
${imageManifest}
  </manifest>
  <spine toc="ncx">
    <itemref idref="book"/>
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
    passthroughMobi: false,
    metadata: cleanMetadata,
    coverBytes: coverImg?.bytes || null,
    coverMime: coverImg?.mime || '',
    epubBytes
  };
}
