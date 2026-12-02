import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';

const execFileAsync = promisify(execFile);

const CALIBRE_ENV = {
  ...process.env,
  PYTHONIOENCODING: 'utf-8',
  LANG: 'C.UTF-8'
};

/**
 * Derive fallback title/author from a cleaned ebook filename.
 */
export function parseFilenameFallback(originalName) {
  const base = path.basename(originalName, path.extname(originalName));
  const cleaned = base
    .replace(/[_]+/g, ' ')
    .replace(/\[[^\]]*\]|\([^)]*(?:z-lib|libgen|anna|epub|mobi|retail|v\d)[^)]*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.includes(' - ')) {
    const parts = cleaned.split(' - ').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return {
        author: parts[0],
        title: parts.slice(1).join(' - ')
      };
    }
  }

  return {
    title: cleaned || 'Untitled Book',
    author: ''
  };
}

function parseEbookMetaOutput(stdout) {
  const result = {
    title: '',
    authors: '',
    publisher: '',
    publishedDate: '',
    language: '',
    tags: '',
    isbn: '',
    series: '',
    seriesIndex: '',
    comments: ''
  };

  let inComments = false;
  const commentLines = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const match = line.match(/^([A-Za-z0-9 ()_-]+?)\s*:\s*(.*)$/);
    if (match) {
      inComments = false;
      const key = match[1].trim().toLowerCase();
      const val = match[2].trim();

      if (key === 'title') result.title = val;
      else if (key === 'author(s)') result.authors = val.replace(/\s*\[[^\]]+\]/g, '').trim();
      else if (key === 'publisher') result.publisher = val;
      else if (key === 'published') result.publishedDate = val.slice(0, 10);
      else if (key === 'languages' || key === 'language') result.language = val;
      else if (key === 'tags') result.tags = val;
      else if (key === 'series') {
        const seriesMatch = val.match(/^(.*)\s+#([0-9.]+)$/);
        if (seriesMatch) {
          result.series = seriesMatch[1].trim();
          result.seriesIndex = seriesMatch[2];
        } else {
          result.series = val;
        }
      } else if (key === 'identifiers') {
        const isbnMatch = val.match(/isbn:([0-9Xx-]+)/i);
        if (isbnMatch) result.isbn = isbnMatch[1].replace(/-/g, '');
      } else if (key === 'comments') {
        inComments = true;
        if (val) commentLines.push(val);
      }
    } else if (inComments) {
      commentLines.push(line.trim());
    }
  }

  if (commentLines.length > 0) {
    result.comments = commentLines
      .join('\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return result;
}

/**
 * Check if Calibre CLI binaries are reachable.
 */
export async function checkCalibreAvailable() {
  try {
    const { stdout } = await execFileAsync(config.ebookConvertBin, ['--version'], {
      env: CALIBRE_ENV,
      timeout: 10000
    });
    return { available: true, version: stdout.trim().split(/\r?\n/)[0] };
  } catch (err) {
    return { available: false, error: err.message };
  }
}

/**
 * Extract embedded metadata and optional cover image from an ebook file.
 */
export async function extractMetadata(filePath, coverOutPath, originalName = '') {
  const fallback = parseFilenameFallback(originalName || filePath);
  const args = [filePath, '--disallow-rendered-cover'];
  if (coverOutPath) {
    args.push('--get-cover', coverOutPath);
  }

  try {
    const { stdout } = await execFileAsync(config.ebookMetaBin, args, {
      env: CALIBRE_ENV,
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });

    const parsed = parseEbookMetaOutput(stdout);
    let hasCover = false;
    if (coverOutPath) {
      try {
        const stat = await fs.stat(coverOutPath);
        hasCover = stat.size > 0;
      } catch {
        hasCover = false;
      }
    }

    const titleIsUnknown = !parsed.title || /^unknown$/i.test(parsed.title);
    const authorIsUnknown = !parsed.authors || /^unknown$/i.test(parsed.authors);

    return {
      ...parsed,
      title: titleIsUnknown ? fallback.title : parsed.title,
      authors: authorIsUnknown ? fallback.author : parsed.authors,
      hasCover
    };
  } catch {
    return {
      title: fallback.title,
      authors: fallback.author,
      publisher: '',
      publishedDate: '',
      language: '',
      tags: '',
      isbn: '',
      series: '',
      seriesIndex: '',
      comments: '',
      hasCover: false
    };
  }
}

/**
 * Convert an ebook (MOBI, AZW3, FB2, etc.) into a clean EPUB using Calibre.
 */
export async function convertToEpub(inputPath, outputPath) {
  await execFileAsync(
    config.ebookConvertBin,
    [
      inputPath,
      outputPath,
      '--pretty-print',
      '--output-profile=tablet'
    ],
    {
      env: CALIBRE_ENV,
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024
    }
  );
}

/**
 * Write final metadata and cover image into an EPUB file in place.
 */
export async function applyMetadataAndCover(epubPath, metadata, coverPath) {
  const args = [epubPath];

  if (metadata.title?.trim()) args.push('--title', metadata.title.trim());
  if (metadata.authors?.trim()) {
    // Calibre uses " & " as multiple author separator
    const normalizedAuthors = metadata.authors
      .split(/[,;&]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' & ');
    if (normalizedAuthors) args.push('--authors', normalizedAuthors);
  }
  if (metadata.comments?.trim()) args.push('--comments', metadata.comments.trim());
  if (metadata.publisher?.trim()) args.push('--publisher', metadata.publisher.trim());
  if (metadata.tags?.trim()) args.push('--tags', metadata.tags.trim());
  if (metadata.isbn?.trim()) args.push('--isbn', metadata.isbn.trim());
  if (metadata.publishedDate?.trim()) args.push('--date', metadata.publishedDate.trim());
  if (metadata.language?.trim()) args.push('--language', metadata.language.trim());
  if (metadata.series?.trim()) args.push('--series', metadata.series.trim());
  if (metadata.seriesIndex?.trim()) args.push('--index', metadata.seriesIndex.trim());
  if (coverPath) args.push('--cover', coverPath);

  if (args.length === 1) return;

  await execFileAsync(config.ebookMetaBin, args, {
    env: CALIBRE_ENV,
    timeout: 60000,
    maxBuffer: 4 * 1024 * 1024
  });
}
