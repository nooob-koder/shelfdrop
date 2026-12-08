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

export const KINDROP_EINK_CSS = `html, body {
  font-family: "Bookerly", Georgia, "Times New Roman", serif;
  line-height: 1.54;
  margin: 1.1em;
  padding: 0;
  color: #111111;
  background: transparent;
}
.book-header {
  border-bottom: 2px solid #111111;
  padding-bottom: 0.8em;
  margin-bottom: 1.25em;
}
.book-kicker {
  font-family: sans-serif;
  font-size: 0.76em;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #555555;
  margin: 0 0 0.45em;
  text-align: left;
}
.book-byline {
  font-family: sans-serif;
  font-size: 0.85em;
  color: #444444;
  margin: 0;
  text-align: left;
}
h1, h2, h3, h4, .kd-chapter-title {
  font-family: "Bookerly", Georgia, "Times New Roman", serif;
  font-weight: bold;
  color: #111111;
  margin: 1.35em 0 0.65em;
  line-height: 1.25;
  text-align: left;
  page-break-after: avoid;
  break-after: avoid;
}
h1, .kd-chapter-title {
  font-size: 1.5em;
  border-bottom: 1.5px solid #222222;
  padding-bottom: 0.35em;
}
h2 {
  font-size: 1.3em;
}
h3 {
  font-size: 1.12em;
}
.kd-subtitle {
  font-size: 1.06em;
  font-style: italic;
  font-weight: normal;
  margin: 0.25em 0 1em;
  color: #333333;
  text-align: left;
}
.kd-center {
  text-align: center !important;
}
.kd-right {
  text-align: right !important;
}
.kd-bold {
  font-weight: bold;
}
.kd-italic {
  font-style: italic;
}
.kd-smallcaps {
  font-variant: small-caps;
}
p {
  margin: 0 0 0.85em;
  text-indent: 0;
  text-align: justify;
  line-height: 1.54;
}
blockquote {
  margin: 0.9em 1.2em;
  padding-left: 0.85em;
  border-left: 3px solid #999999;
  font-style: italic;
}
.verse {
  margin: 0 0 0.4em 1.2em;
  text-align: left;
  font-style: italic;
}
.scene-break {
  text-align: center;
  margin: 1.1em 0;
  color: #666666;
  letter-spacing: 0.25em;
}
.lead-img {
  margin: 0.8em 0 1em;
  text-align: center;
}
.caption {
  font-family: sans-serif;
  font-size: 0.78em;
  color: #555555;
  text-align: center;
  margin-top: -0.4em;
}
ul, ol {
  margin: 0.5em 0 0.9em 1.4em;
  padding: 0;
}
li {
  margin-bottom: 0.35em;
  line-height: 1.52;
}
img, svg {
  max-width: 100%;
  height: auto;
}
pre, code {
  font-family: monospace;
  font-size: 0.88em;
  white-space: pre-wrap;
}`;

const STRIPPED_STYLE_PROPS = new Set([
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'text-indent',
  'text-align',
  'color',
  'background',
  'background-color',
  'letter-spacing',
  'word-spacing'
]);

function filterInlineStyle(styleValue) {
  const kept = [];
  for (const decl of String(styleValue || '').split(';')) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx === -1) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!prop || !val || STRIPPED_STYLE_PROPS.has(prop)) continue;
    kept.push(`${prop}: ${val}`);
  }
  return kept.join('; ');
}

function computeRelativeHref(fromFilePath, toFilePath) {
  const fromParts = String(fromFilePath || '').split('/').slice(0, -1).filter(Boolean);
  const toParts = String(toFilePath || '').split('/').filter(Boolean);
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common++;
  }
  const ups = Array(fromParts.length - common).fill('..');
  return [...ups, ...toParts.slice(common)].join('/') || toParts[toParts.length - 1] || '';
}

function parseFontSizeEm(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return 0;
  if (s === 'large') return 1.2;
  if (s === 'x-large') return 1.5;
  if (s === 'xx-large') return 1.8;
  const num = Number.parseFloat(s);
  if (!Number.isFinite(num) || num <= 0) return 0;
  if (s.endsWith('em') || s.endsWith('rem')) return num;
  if (s.endsWith('%')) return num / 100;
  if (s.endsWith('pt')) return num / 11;
  if (s.endsWith('px')) return num / 15;
  return 0;
}

function extractDeclHints(declText) {
  const hint = {
    fontSizeEm: 0,
    isBold: false,
    isItalic: false,
    isCenter: false,
    isRight: false,
    isSmallCaps: false
  };
  for (const decl of String(declText || '').split(';')) {
    const idx = decl.indexOf(':');
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim().toLowerCase();
    if (!val) continue;
    if (prop === 'font-size') {
      const em = parseFontSizeEm(val);
      if (em > hint.fontSizeEm) hint.fontSizeEm = em;
    } else if (prop === 'font-weight') {
      if (val.includes('bold') || Number.parseInt(val, 10) >= 600) hint.isBold = true;
    } else if (prop === 'font-style') {
      if (val.includes('italic') || val.includes('oblique')) hint.isItalic = true;
    } else if (prop === 'text-align') {
      if (val.includes('center')) hint.isCenter = true;
      else if (val.includes('right')) hint.isRight = true;
    } else if (prop === 'font-variant') {
      if (val.includes('small-caps')) hint.isSmallCaps = true;
    }
  }
  return hint;
}

function mergeStyleHints(target, src) {
  if (!src) return target;
  if (src.fontSizeEm > target.fontSizeEm) target.fontSizeEm = src.fontSizeEm;
  if (src.isBold) target.isBold = true;
  if (src.isItalic) target.isItalic = true;
  if (src.isCenter) target.isCenter = true;
  if (src.isRight) target.isRight = true;
  if (src.isSmallCaps) target.isSmallCaps = true;
  return target;
}

function parseCssStyleHints(cssText) {
  const map = new Map();
  const cleanCss = String(cssText || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
  let m;
  while ((m = ruleRe.exec(cleanCss)) !== null) {
    const selectorGroup = m[1].trim();
    if (!selectorGroup || selectorGroup.startsWith('@')) continue;
    const declHints = extractDeclHints(m[2]);
    if (
      !declHints.fontSizeEm &&
      !declHints.isBold &&
      !declHints.isItalic &&
      !declHints.isCenter &&
      !declHints.isRight &&
      !declHints.isSmallCaps
    ) {
      continue;
    }
    for (const sel of selectorGroup.split(',')) {
      const cleanSel = sel.trim().replace(/:{1,2}[a-z-]+(?:\([^)]*\))?/gi, '');
      const lastPart = cleanSel.split(/[\s>+~]+/).pop() || '';
      const clsMatch = lastPart.match(/(?:([a-z0-9]+))?\.([A-Za-z0-9_-]+)/i);
      if (clsMatch) {
        const keys = [`.${clsMatch[2].toLowerCase()}`];
        if (clsMatch[1]) keys.push(`${clsMatch[1].toLowerCase()}.${clsMatch[2].toLowerCase()}`);
        for (const k of keys) {
          const prev = map.get(k) || {
            fontSizeEm: 0,
            isBold: false,
            isItalic: false,
            isCenter: false,
            isRight: false,
            isSmallCaps: false
          };
          map.set(k, mergeStyleHints(prev, declHints));
        }
      }
    }
  }
  return map;
}

function normalizeTocTitle(str) {
  return stripHtml(str).toLowerCase().replace(/\s+/g, ' ').trim();
}

async function collectTocHints(zip, opfDir, manifestItems) {
  const globalTitles = new Set();
  const byFile = new Map();

  const addHint = (zipPath, anchor, title) => {
    const normTitle = normalizeTocTitle(title);
    if (normTitle && normTitle.length <= 140) globalTitles.add(normTitle);
    if (!zipPath) return;
    let entry = byFile.get(zipPath);
    if (!entry) {
      entry = { titles: new Set(), anchors: new Set() };
      byFile.set(zipPath, entry);
    }
    if (normTitle && normTitle.length <= 140) entry.titles.add(normTitle);
    if (anchor) entry.anchors.add(anchor);
  };

  // EPUB 2 NCX
  const ncxItem =
    manifestItems.find((it) => (it['media-type'] || '').toLowerCase() === 'application/x-dtbncx+xml') ||
    manifestItems.find((it) => /\.ncx$/i.test(it.href || ''));
  if (ncxItem?.href) {
    const ncxPath = resolveZipPath(opfDir, ncxItem.href);
    const ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/') + 1) : '';
    const ncxFile = zip.file(ncxPath);
    if (ncxFile) {
      const ncxXml = await ncxFile.async('string');
      const npRe = /<navPoint\b[^>]*>[\s\S]*?<navLabel[^>]*>\s*<text[^>]*>([\s\S]*?)<\/text>[\s\S]*?<content\b[^>]*src\s*=\s*["']([^"']+)["'][^>]*\/?>/gi;
      let m;
      while ((m = npRe.exec(ncxXml)) !== null) {
        const [hrefFile, anchor] = m[2].split('#');
        const targetPath = hrefFile ? resolveZipPath(ncxDir, hrefFile) : '';
        addHint(targetPath, anchor || '', m[1]);
      }
    }
  }

  // EPUB 3 Nav
  const navItem = manifestItems.find((it) =>
    (it.properties || '').toLowerCase().split(/\s+/).includes('nav')
  );
  if (navItem?.href) {
    const navPath = resolveZipPath(opfDir, navItem.href);
    const navDir = navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/') + 1) : '';
    const navFile = zip.file(navPath);
    if (navFile) {
      const navXml = await navFile.async('string');
      const aRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = aRe.exec(navXml)) !== null) {
        const [hrefFile, anchor] = m[1].split('#');
        const targetPath = hrefFile ? resolveZipPath(navDir, hrefFile) : '';
        addHint(targetPath, anchor || '', m[2]);
      }
    }
  }

  return { globalTitles, byFile };
}

const HEADING_CLASS_RE =
  /(?:^|[-_])(?:chap|chapter|title|head|heading|part|preface|prologue|epilogue|intro|foreword|afterword|subhead|subtitle|section|cn|ct|cht|chtitle|chaptertitle|fmh|bmh|toc[-_]?title)(?:$|[-_\d])/i;
const TITLE_TEXT_RE =
  /^(?:preface|prologue|epilogue|foreword|introduction|afterword|acknowledg(?:e)?ments?|dedication|contents|table of contents|conclusion|appendix(?:\s+[\w.-]+)?|chapter\s+[\w.-]+(?:\s*[:.\-\u2014].*)?|part\s+[\w.-]+(?:\s*[:.\-\u2014].*)?|book\s+[\w.-]+(?:\s*[:.\-\u2014].*)?|section\s+[\w.-]+(?:\s*[:.\-\u2014].*)?)$/i;

function resolveElementHints(tag, attrs, cssMap) {
  const hint = {
    fontSizeEm: 0,
    isBold: false,
    isItalic: false,
    isCenter: false,
    isRight: false,
    isSmallCaps: false
  };
  const classNames = String(attrs.class || '')
    .split(/\s+/)
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
  for (const cls of classNames) {
    mergeStyleHints(hint, cssMap.get(`${tag}.${cls}`));
    mergeStyleHints(hint, cssMap.get(`.${cls}`));
  }
  if (attrs.align) {
    const al = attrs.align.toLowerCase();
    if (al === 'center') hint.isCenter = true;
    else if (al === 'right') hint.isRight = true;
  }
  if (attrs.style) {
    mergeStyleHints(hint, extractDeclHints(attrs.style));
  }
  return hint;
}

function buildSemanticClassList(existingClass, hint, extraClasses = []) {
  const kept = [];
  for (const cls of String(existingClass || '').split(/\s+/).filter(Boolean)) {
    if (cls.startsWith('kd-')) kept.push(cls);
  }
  if (hint.isCenter) kept.push('kd-center');
  else if (hint.isRight) kept.push('kd-right');
  if (hint.isBold) kept.push('kd-bold');
  if (hint.isItalic) kept.push('kd-italic');
  if (hint.isSmallCaps) kept.push('kd-smallcaps');
  for (const c of extraClasses) {
    if (c) kept.push(c);
  }
  return [...new Set(kept)];
}

function cleanChapterXhtml(xhtml, cssRelativeHref, cssMap = new Map(), fileToc = null, globalTocTitles = new Set()) {
  const bodyMatch = xhtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const innerBody = bodyMatch ? bodyMatch[1] : xhtml;
  const textOnly = innerBody
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Preserve cover / SVG full-bleed image wrapper pages untouched
  if ((/<svg\b/i.test(innerBody) || /<img\b/i.test(innerBody)) && textOnly.length < 40) {
    return xhtml;
  }

  // Merge any inline <style> rules inside this chapter before stripping <style>
  const localCssMap = new Map(cssMap);
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm;
  while ((sm = styleRe.exec(xhtml)) !== null) {
    for (const [k, v] of parseCssStyleHints(sm[1]).entries()) {
      const prev = localCssMap.get(k) || {
        fontSizeEm: 0,
        isBold: false,
        isItalic: false,
        isCenter: false,
        isRight: false,
        isSmallCaps: false
      };
      localCssMap.set(k, mergeStyleHints(prev, v));
    }
  }

  let out = xhtml
    .replace(/<link\b[^>]*rel\s*=\s*["'][^"']*stylesheet[^"']*["'][^>]*\/?>\s*/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>\s*/gi, '')
    .replace(/<\/?font\b[^>]*>/gi, '');

  // Preserve bold/italic/small-caps from CSS classes or inline styles on <span> elements before stripping inline styles
  out = out.replace(/<span\b([^>]*)>/gi, (_m, attrStr) => {
    const attrs = parseAttrs(attrStr || '');
    const hint = resolveElementHints('span', attrs, localCssMap);
    const classes = buildSemanticClassList(attrs.class, {
      ...hint,
      isCenter: false,
      isRight: false
    });
    const cleanedStyle = filterInlineStyle(attrs.style || '');
    const newAttrs = [];
    if (attrs.id) newAttrs.push(`id="${escapeXml(attrs.id)}"`);
    if (classes.length) newAttrs.push(`class="${classes.join(' ')}"`);
    if (cleanedStyle) newAttrs.push(`style="${escapeXml(cleanedStyle)}"`);
    return `<span${newAttrs.length ? ` ${newAttrs.join(' ')}` : ''}>`;
  });

  // Preserve / promote headings & aligned blocks on leaf <p>, <div>, and <h1>..<h4> tags
  out = out.replace(
    /<(p|div|h1|h2|h3|h4)\b([^>]*)>((?:(?!<(?:p|div|h[1-4])\b)[\s\S])*)<\/\1>/gi,
    (_full, rawTag, attrStr, innerHtml) => {
      const tag = rawTag.toLowerCase();
      const attrs = parseAttrs(attrStr || '');
      const hint = resolveElementHints(tag, attrs, localCssMap);
      const plainText = stripHtml(innerHtml).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
      const normText = plainText.toLowerCase();

      const cleanedStyle = filterInlineStyle(attrs.style || '');

      if (tag.startsWith('h')) {
        const classes = buildSemanticClassList(attrs.class, {
          ...hint,
          isBold: false
        });
        const newAttrs = [];
        if (attrs.id) newAttrs.push(`id="${escapeXml(attrs.id)}"`);
        if (classes.length) newAttrs.push(`class="${classes.join(' ')}"`);
        if (cleanedStyle) newAttrs.push(`style="${escapeXml(cleanedStyle)}"`);
        return `<${tag}${newAttrs.length ? ` ${newAttrs.join(' ')}` : ''}>${innerHtml}</${tag}>`;
      }

      const id = attrs.id || '';
      const clsStr = attrs.class || '';
      const matchesTocAnchor = Boolean(id && fileToc?.anchors?.has(id));
      const matchesTocText =
        Boolean(normText && normText.length <= 130) &&
        Boolean(fileToc?.titles?.has(normText) || globalTocTitles.has(normText));
      const hasHeadingClass = HEADING_CLASS_RE.test(clsStr) || HEADING_CLASS_RE.test(id);
      const hasSubClass = /(?:^|[-_])(?:sub|subtitle|subhead|deck)(?:$|[-_\d])/i.test(clsStr);
      const looksLikeTitleWord = plainText.length > 0 && plainText.length <= 95 && TITLE_TEXT_RE.test(plainText);
      const isShortBlock = plainText.length > 0 && plainText.length <= 130;

      const isPromotedHeading =
        isShortBlock &&
        (matchesTocAnchor ||
          matchesTocText ||
          hint.fontSizeEm >= 1.18 ||
          (hasHeadingClass && !hasSubClass) ||
          looksLikeTitleWord ||
          (hint.isBold && hint.isCenter && plainText.length <= 80));

      if (isPromotedHeading) {
        const classes = ['kd-chapter-title'];
        if (hint.isCenter) classes.push('kd-center');
        const newAttrs = [];
        if (id) newAttrs.push(`id="${escapeXml(id)}"`);
        newAttrs.push(`class="${classes.join(' ')}"`);
        if (cleanedStyle) newAttrs.push(`style="${escapeXml(cleanedStyle)}"`);
        return `<h2 ${newAttrs.join(' ')}>${innerHtml}</h2>`;
      }

      if (isShortBlock && (hasSubClass || (hint.fontSizeEm >= 1.08 && hint.isItalic))) {
        const classes = ['kd-subtitle'];
        if (hint.isCenter) classes.push('kd-center');
        const newAttrs = [];
        if (id) newAttrs.push(`id="${escapeXml(id)}"`);
        newAttrs.push(`class="${classes.join(' ')}"`);
        if (cleanedStyle) newAttrs.push(`style="${escapeXml(cleanedStyle)}"`);
        return `<p ${newAttrs.join(' ')}>${innerHtml}</p>`;
      }

      const classes = buildSemanticClassList(clsStr, hint);
      const newAttrs = [];
      if (id) newAttrs.push(`id="${escapeXml(id)}"`);
      if (classes.length) newAttrs.push(`class="${classes.join(' ')}"`);
      if (cleanedStyle) newAttrs.push(`style="${escapeXml(cleanedStyle)}"`);
      return `<${tag}${newAttrs.length ? ` ${newAttrs.join(' ')}` : ''}>${innerHtml}</${tag}>`;
    }
  );

  // Strip any remaining inline presentation properties on wrapper containers (body, section, blockquote, etc.)
  out = out
    .replace(/\s+(?:bgcolor|text|align)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_m, dq, sq) => {
      const cleaned = filterInlineStyle(dq ?? sq ?? '');
      return cleaned ? ` style="${cleaned}"` : '';
    })
    .replace(
      /(?:<p\b[^>]*>\s*(?:&nbsp;|&#160;|&#xa0;|\u00a0|<br\s*\/?>)*\s*<\/p>\s*){2,}/gi,
      '<div class="scene-break">* * *</div>\n'
    )
    .replace(/<p\b[^>]*>\s*(?:&nbsp;|&#160;|&#xa0;|\u00a0)\s*<\/p>\s*/gi, '');

  const linkTag = `  <link rel="stylesheet" type="text/css" href="${escapeXml(cssRelativeHref)}"/>\n`;
  if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `${linkTag}</head>`);
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>\n${linkTag}</head>`);
  }
  return out;
}

function makeBookHeaderHtml(metadata) {
  const title = escapeXml(metadata?.title || 'Untitled Book');
  const authors = metadata?.authors ? `<p class="book-byline">${escapeXml(metadata.authors)}</p>` : '';
  return `<div class="book-header">
  <p class="book-kicker">KinDrop Edition</p>
  <h1>${title}</h1>
  ${authors}
</div>`;
}

async function buildFormattedEpub({ JSZipImpl, metadata, chapters, images = [], cover = null }) {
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

  zip.file('OEBPS/styles.css', KINDROP_EINK_CSS);

  const safeChapters =
    chapters.length > 0
      ? chapters
      : [{ id: 'chap-1', filename: 'chapter_001.xhtml', title: metadata.title || 'Book', bodyHtml: '<p></p>' }];

  for (const chap of safeChapters) {
    const xhtml = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>${escapeXml(chap.title || metadata.title || 'Book')}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${chap.bodyHtml}
</body>
</html>`;
    zip.file(`OEBPS/${chap.filename}`, xhtml);
  }

  for (const im of images) {
    zip.file(`OEBPS/${im.href}`, im.bytes);
  }

  let coverManifest = '';
  let coverMeta = '';
  if (cover?.bytes) {
    const coverExt = cover.mime === 'image/png' ? 'png' : cover.mime === 'image/gif' ? 'gif' : 'jpg';
    const coverHref = `kindrop-cover.${coverExt}`;
    zip.file(`OEBPS/${coverHref}`, cover.bytes);
    coverMeta = `\n    <meta name="cover" content="kindrop-cover"/>`;
    coverManifest = `\n    <item id="kindrop-cover" href="${coverHref}" media-type="${escapeXml(cover.mime || 'image/jpeg')}" properties="cover-image"/>`;
  }

  const bookId = `urn:uuid:${globalThis.crypto?.randomUUID?.() || Date.now()}`;
  const navPoints = safeChapters
    .map(
      (chap, idx) => `    <navPoint id="nav-${idx + 1}" playOrder="${idx + 1}">
      <navLabel><text>${escapeXml(chap.title || `Chapter ${idx + 1}`)}</text></navLabel>
      <content src="${chap.filename}"/>
    </navPoint>`
    )
    .join('\n');

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(bookId)}"/></head>
  <docTitle><text>${escapeXml(metadata.title || 'Untitled Book')}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>`
  );

  const chapterManifest = safeChapters
    .map(
      (chap) =>
        `    <item id="${escapeXml(chap.id)}" href="${chap.filename}" media-type="application/xhtml+xml"/>`
    )
    .join('\n');
  const imageManifest = images
    .map(
      (im, i) => `    <item id="img-${i + 1}" href="${im.href}" media-type="${escapeXml(im.mime)}"/>`
    )
    .join('\n');
  const spineItems = safeChapters
    .map((chap) => `    <itemref idref="${escapeXml(chap.id)}"/>`)
    .join('\n');

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier id="bookid">${escapeXml(bookId)}</dc:identifier>
    <dc:title>${escapeXml(metadata.title || 'Untitled Book')}</dc:title>
    <dc:creator>${escapeXml(metadata.authors || 'Unknown Author')}</dc:creator>
    <dc:language>${escapeXml(metadata.language || 'en')}</dc:language>${coverMeta}
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles.css" media-type="text/css"/>
${chapterManifest}${imageManifest ? `\n${imageManifest}` : ''}${coverManifest}
  </manifest>
  <spine toc="ncx">
${spineItems}
  </spine>
</package>`
  );

  return await zip.generateAsync({
    type: 'uint8array',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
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
export async function updateEpub(arrayBuffer, metadata, coverAction, JSZipLib, options = {}) {
  const JSZipImpl = JSZipLib || globalThis.JSZip;
  const zip = await JSZipImpl.loadAsync(arrayBuffer);
  const { opfPath, opfXml } = await locateOpf(zip);
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const cleanFormatting = options?.cleanFormatting === true;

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

  if (cleanFormatting) {
    const cleanCssHref = 'kindrop-clean.css';
    const cleanCssZipPath = `${opfDir}${cleanCssHref}`;
    zip.file(cleanCssZipPath, KINDROP_EINK_CSS);

    updatedOpf = updatedOpf.replace(
      /<item\b[^>]*id\s*=\s*["']kindrop-clean-css["'][^>]*\/?>\s*/gi,
      ''
    );
    updatedOpf = updatedOpf.replace(
      /<\/manifest>/i,
      `    <item id="kindrop-clean-css" href="${cleanCssHref}" media-type="text/css"/>\n  </manifest>`
    );

    const itemRe = /<item\s+([^>]*?)\/?>/gi;
    let m;
    const manifestItems = [];
    const htmlItems = [];
    const cssItems = [];
    while ((m = itemRe.exec(updatedOpf)) !== null) {
      const attrs = parseAttrs(m[1] || '');
      manifestItems.push(attrs);
      const mt = (attrs['media-type'] || '').toLowerCase();
      const href = attrs.href || '';
      if (href === cleanCssHref) continue;
      if (mt === 'text/css' || /\.css$/i.test(href)) {
        cssItems.push(href);
      } else if (
        mt === 'application/xhtml+xml' ||
        mt === 'text/html' ||
        /\.(?:xhtml|html?)$/i.test(href)
      ) {
        htmlItems.push(href);
      }
    }

    const cssParts = [];
    for (const cssHref of cssItems) {
      const cssZipPath = resolveZipPath(opfDir, cssHref);
      const cssFile = zip.file(cssZipPath);
      if (cssFile) cssParts.push(await cssFile.async('string'));
    }
    const bookCssHints = parseCssStyleHints(cssParts.join('\n'));
    const tocHints = await collectTocHints(zip, opfDir, manifestItems);

    for (const href of htmlItems) {
      const zipPath = resolveZipPath(opfDir, href);
      const entry = zip.file(zipPath);
      if (!entry) continue;
      const rawHtml = await entry.async('string');
      const relCss = computeRelativeHref(zipPath, cleanCssZipPath);
      const cleanedHtml = cleanChapterXhtml(
        rawHtml,
        relCss,
        bookCssHints,
        tocHints.byFile.get(zipPath) || null,
        tocHints.globalTitles
      );
      zip.file(zipPath, cleanedHtml);
    }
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
  const rawBody = bodyMatch ? bodyMatch[1] : htmlContent;
  const cleanedBody = rawBody
    .replace(/<\/?font\b[^>]*>/gi, '')
    .replace(/\s+(?:bgcolor|text|align)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_m, dq, sq) => {
      const kept = filterInlineStyle(dq ?? sq ?? '');
      return kept ? ` style="${kept}"` : '';
    });

  const epubBytes = await buildFormattedEpub({
    JSZipImpl,
    metadata: cleanMetadata,
    chapters: [
      {
        id: 'book',
        filename: 'book.xhtml',
        title: cleanMetadata.title,
        bodyHtml: `${makeBookHeaderHtml(cleanMetadata)}\n${cleanedBody}`
      }
    ],
    images,
    cover: coverImg
  });

  return {
    passthroughMobi: false,
    metadata: cleanMetadata,
    coverBytes: coverImg?.bytes || null,
    coverMime: coverImg?.mime || '',
    epubBytes
  };
}

function decodeBase64Bytes(b64) {
  const cleaned = String(b64 || '').replace(/\s+/g, '');
  if (!cleaned) return new Uint8Array(0);
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(cleaned);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(cleaned, 'base64'));
}

function decodeXmlBytes(bytes) {
  const head = TEXT_DECODER_UTF8.decode(bytes.subarray(0, Math.min(256, bytes.length)));
  const encMatch = head.match(/encoding\s*=\s*["']([^"']+)["']/i);
  const encoding = (encMatch?.[1] || 'utf-8').toLowerCase();
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return TEXT_DECODER_UTF8.decode(bytes);
  }
}

function extractTopLevelBlocks(xml, tagName) {
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?>`, 'gi');
  const closeRe = new RegExp(`</${tagName}>`, 'gi');
  const tokenRe = new RegExp(`<(/?)${tagName}(?:\\s[^>]*)?>`, 'gi');
  const blocks = [];
  let depth = 0;
  let startInner = -1;
  let m;

  while ((m = tokenRe.exec(xml)) !== null) {
    const isClose = m[1] === '/';
    const isSelfClose = !isClose && m[0].endsWith('/>');
    if (isSelfClose) continue;

    if (!isClose) {
      if (depth === 0) startInner = m.index + m[0].length;
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0 && startInner >= 0) {
        blocks.push(xml.slice(startInner, m.index));
        startInner = -1;
      }
    }
  }
  void openRe;
  void closeRe;
  return blocks;
}

const TXT_HEADING_RE =
  /^(?:chapter\s+(?:\d+|[ivxlcdm]+|[a-z]+)(?:[:.\s-].*)?|part\s+(?:\d+|[ivxlcdm]+|[a-z]+)(?:[:.\s-].*)?|book\s+(?:\d+|[ivxlcdm]+)(?:[:.\s-].*)?|prologue|epilogue|introduction|preface)$/i;

/**
 * Convert a plain .txt book into a multi-chapter e-ink formatted EPUB.
 */
export async function parseAndConvertTxt(arrayBuffer, filename, JSZipLib) {
  const JSZipImpl = JSZipLib || globalThis.JSZip;
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 2) {
    throw new Error('The selected text file is empty.');
  }

  let text = TEXT_DECODER_UTF8.decode(bytes);
  if (text.includes('\uFFFD')) {
    text = TEXT_DECODER_WIN1252.decode(bytes);
  }
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  const fallback = parseFilenameFallback(filename);
  const metadata = sanitizeExtractedMetadata(
    {
      title: fallback.title,
      authors: fallback.author,
      comments: '',
      publisher: fallback.publisher,
      publishedDate: fallback.publishedDate,
      language: 'en',
      tags: '',
      isbn: fallback.isbn,
      series: '',
      seriesIndex: ''
    },
    filename
  );

  let rawBlocks = text.split(/\n\s*\n+/).map((b) => b.trim()).filter(Boolean);
  if (rawBlocks.length < 3 && text.length > 1500 && text.includes('\n')) {
    rawBlocks = text.split('\n').map((b) => b.trim()).filter(Boolean);
  }

  const chapters = [];
  let currentTitle = metadata.title || 'Chapter 1';
  let currentParts = [makeBookHeaderHtml(metadata)];
  let currentChars = 0;

  const flushChapter = () => {
    if (currentParts.length === 0) return;
    const idx = chapters.length + 1;
    chapters.push({
      id: `chap-${idx}`,
      filename: `chapter_${String(idx).padStart(3, '0')}.xhtml`,
      title: currentTitle,
      bodyHtml: currentParts.join('\n')
    });
    currentParts = [];
    currentChars = 0;
  };

  for (const block of rawBlocks) {
    const joined = block.replace(/\s*\n+\s*/g, ' ').replace(/\s+/g, ' ').trim();
    if (!joined) continue;

    if (/^(?:\*\s*){3,}$|^[-_=]{3,}$/.test(joined)) {
      currentParts.push('<div class="scene-break">* * *</div>');
      continue;
    }

    if (joined.length <= 90 && TXT_HEADING_RE.test(joined)) {
      if (currentChars > 0) {
        flushChapter();
      }
      currentTitle = joined;
      currentParts.push(`<h2>${escapeXml(joined)}</h2>`);
      continue;
    }

    if (currentChars > 35000) {
      flushChapter();
      currentTitle = `Section ${chapters.length + 1}`;
      currentParts.push(`<h2>${escapeXml(currentTitle)}</h2>`);
    }

    currentParts.push(`<p>${escapeXml(joined)}</p>`);
    currentChars += joined.length;
  }

  flushChapter();

  const epubBytes = await buildFormattedEpub({
    JSZipImpl,
    metadata,
    chapters
  });

  return {
    passthroughMobi: false,
    metadata,
    coverBytes: null,
    coverMime: '',
    epubBytes
  };
}

/**
 * Convert a FictionBook (.fb2) file into a clean e-ink formatted EPUB with embedded images & cover.
 */
export async function parseAndConvertFb2(arrayBuffer, filename, JSZipLib) {
  const JSZipImpl = JSZipLib || globalThis.JSZip;
  const bytes = new Uint8Array(arrayBuffer);
  const xml = decodeXmlBytes(bytes);

  if (!/<FictionBook\b/i.test(xml)) {
    throw new Error('Invalid FB2 file: missing <FictionBook> root element.');
  }

  const titleInfoMatch = xml.match(/<title-info\b[^>]*>([\s\S]*?)<\/title-info>/i);
  const titleInfo = titleInfoMatch ? titleInfoMatch[1] : '';
  const pubInfoMatch = xml.match(/<publish-info\b[^>]*>([\s\S]*?)<\/publish-info>/i);
  const pubInfo = pubInfoMatch ? pubInfoMatch[1] : '';

  const fb2Title = stripHtml(titleInfo.match(/<book-title\b[^>]*>([\s\S]*?)<\/book-title>/i)?.[1] || '');
  const authorMatches = [...titleInfo.matchAll(/<author\b[^>]*>([\s\S]*?)<\/author>/gi)].map((m) => {
    const block = m[1];
    const first = stripHtml(block.match(/<first-name\b[^>]*>([\s\S]*?)<\/first-name>/i)?.[1] || '');
    const mid = stripHtml(block.match(/<middle-name\b[^>]*>([\s\S]*?)<\/middle-name>/i)?.[1] || '');
    const last = stripHtml(block.match(/<last-name\b[^>]*>([\s\S]*?)<\/last-name>/i)?.[1] || '');
    return [first, mid, last].filter(Boolean).join(' ');
  });
  const fb2Annotation = stripHtml(titleInfo.match(/<annotation\b[^>]*>([\s\S]*?)<\/annotation>/i)?.[1] || '');
  const fb2Lang = stripHtml(titleInfo.match(/<lang\b[^>]*>([\s\S]*?)<\/lang>/i)?.[1] || '') || 'en';
  const fb2Genres = [...titleInfo.matchAll(/<genre\b[^>]*>([\s\S]*?)<\/genre>/gi)]
    .map((m) => stripHtml(m[1]))
    .filter(Boolean)
    .slice(0, 6);
  const seqAttrStr = titleInfo.match(/<sequence\s+([^>]*?)\/?>/i)?.[1] || '';
  const seqAttrs = parseAttrs(seqAttrStr);

  const fb2Publisher = stripHtml(pubInfo.match(/<publisher\b[^>]*>([\s\S]*?)<\/publisher>/i)?.[1] || '');
  const fb2Year = stripHtml(pubInfo.match(/<year\b[^>]*>([\s\S]*?)<\/year>/i)?.[1] || '');
  const fb2Isbn = stripHtml(pubInfo.match(/<isbn\b[^>]*>([\s\S]*?)<\/isbn>/i)?.[1] || '')
    .replace(/-/g, '')
    .trim();

  // Extract all <binary id="..." content-type="...">base64</binary> images
  const binaryMap = new Map();
  const images = [];
  const binRe = /<binary\b([^>]*)>([\s\S]*?)<\/binary>/gi;
  let binMatch;
  while ((binMatch = binRe.exec(xml)) !== null) {
    const attrs = parseAttrs(binMatch[1] || '');
    const id = attrs.id || '';
    if (!id) continue;
    const rawBytes = decodeBase64Bytes(binMatch[2]);
    if (rawBytes.length < 4) continue;
    const mime = attrs['content-type'] || detectImageMime(rawBytes);
    const ext = mime === 'image/png' ? 'png' : mime === 'image/gif' ? 'gif' : 'jpg';
    const href = `images/fb2_${images.length + 1}.${ext}`;
    const imgObj = { id, bytes: rawBytes, mime, href };
    binaryMap.set(id, imgObj);
    images.push(imgObj);
  }

  const coverpageMatch = titleInfo.match(/<coverpage\b[^>]*>([\s\S]*?)<\/coverpage>/i);
  const coverHrefAttr =
    coverpageMatch?.[1]?.match(/(?:l:|xlink:)?href\s*=\s*["']#?([^"']+)["']/i)?.[1] || '';
  const coverImg = (coverHrefAttr && binaryMap.get(coverHrefAttr)) || images[0] || null;

  const metadata = sanitizeExtractedMetadata(
    {
      title: fb2Title,
      authors: authorMatches.filter(Boolean).join(', '),
      comments: fb2Annotation,
      publisher: fb2Publisher,
      publishedDate: fb2Year,
      language: fb2Lang,
      tags: fb2Genres.join(', '),
      isbn: fb2Isbn,
      series: seqAttrs.name || '',
      seriesIndex: seqAttrs.number || ''
    },
    filename
  );

  const transformFb2BodyFragment = (frag) =>
    frag
      .replace(/<title\b[^>]*>([\s\S]*?)<\/title>/gi, (_m, inner) => {
        const clean = inner.replace(/<\/?p\b[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim();
        return clean ? `<h2>${clean}</h2>` : '';
      })
      .replace(/<subtitle\b[^>]*>([\s\S]*?)<\/subtitle>/gi, (_m, inner) => `<h3>${inner.trim()}</h3>`)
      .replace(/<epigraph\b[^>]*>([\s\S]*?)<\/epigraph>/gi, (_m, inner) => `<blockquote>${inner}</blockquote>`)
      .replace(/<cite\b[^>]*>([\s\S]*?)<\/cite>/gi, (_m, inner) => `<blockquote>${inner}</blockquote>`)
      .replace(/<poem\b[^>]*>([\s\S]*?)<\/poem>/gi, (_m, inner) => `<blockquote>${inner}</blockquote>`)
      .replace(/<\/?stanza\b[^>]*>/gi, '')
      .replace(/<v\b[^>]*>([\s\S]*?)<\/v>/gi, (_m, inner) => `<p class="verse">${inner}</p>`)
      .replace(/<text-author\b[^>]*>([\s\S]*?)<\/text-author>/gi, (_m, inner) => `<p class="book-byline">${inner}</p>`)
      .replace(/<emphasis\b[^>]*>/gi, '<em>')
      .replace(/<\/emphasis>/gi, '</em>')
      .replace(/<strikethrough\b[^>]*>/gi, '<del>')
      .replace(/<\/strikethrough>/gi, '</del>')
      .replace(/<empty-line\s*\/?>/gi, '<div class="scene-break">* * *</div>')
      .replace(/<image\b([^>]*?)\/?>/gi, (_m, attrStr) => {
        const attrs = parseAttrs(attrStr || '');
        const rawHref = attrs['l:href'] || attrs['xlink:href'] || attrs.href || '';
        const id = rawHref.replace(/^#/, '');
        const found = binaryMap.get(id);
        return found ? `<div class="lead-img"><img src="${found.href}" alt=""/></div>` : '';
      })
      .replace(/<\/?a\b[^>]*>/gi, '');

  const bodyBlocks = extractTopLevelBlocks(xml, 'body');
  const primaryBody = bodyBlocks[0] || xml;
  const topSections = extractTopLevelBlocks(primaryBody, 'section');

  const chapters = [];
  if (topSections.length > 0) {
    topSections.forEach((secXml, idx) => {
      const secTitleMatch = secXml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
      const secTitle = stripHtml(secTitleMatch?.[1] || '') || `Chapter ${idx + 1}`;
      const prefix = idx === 0 ? `${makeBookHeaderHtml(metadata)}\n` : '';
      const bodyHtml = `${prefix}${transformFb2BodyFragment(secXml)}`;
      chapters.push({
        id: `chap-${idx + 1}`,
        filename: `chapter_${String(idx + 1).padStart(3, '0')}.xhtml`,
        title: secTitle,
        bodyHtml
      });
    });
  } else {
    chapters.push({
      id: 'chap-1',
      filename: 'chapter_001.xhtml',
      title: metadata.title,
      bodyHtml: `${makeBookHeaderHtml(metadata)}\n${transformFb2BodyFragment(primaryBody)}`
    });
  }

  const epubBytes = await buildFormattedEpub({
    JSZipImpl,
    metadata,
    chapters,
    images,
    cover: coverImg
  });

  return {
    passthroughMobi: false,
    metadata,
    coverBytes: coverImg?.bytes || null,
    coverMime: coverImg?.mime || '',
    epubBytes
  };
}
