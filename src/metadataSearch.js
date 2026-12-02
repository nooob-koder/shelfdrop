import fs from 'node:fs/promises';

const FETCH_TIMEOUT_MS = 8000;
const MAX_COVER_BYTES = 10 * 1024 * 1024;

function normalizeGoogleCover(url) {
  if (!url) return '';
  return url
    .replace(/^http:\/\//i, 'https://')
    .replace('&edge=curl', '');
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'ShelfDrop/1.0 (KOReader OPDS Helper)'
      }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function searchGoogleBooks(query, isbn) {
  const q = isbn ? `isbn:${encodeURIComponent(isbn)}` : encodeURIComponent(query);
  const url = `https://www.googleapis.com/books/v1/volumes?q=${q}&maxResults=6`;
  const data = await fetchJson(url);
  if (!data?.items?.length) return [];

  return data.items.map((item) => {
    const info = item.volumeInfo || {};
    const links = info.imageLinks || {};
    const coverUrl = normalizeGoogleCover(
      links.extraLarge || links.large || links.medium || links.thumbnail || links.smallThumbnail || ''
    );
    const thumbnailUrl = normalizeGoogleCover(links.thumbnail || links.smallThumbnail || coverUrl);

    const identifiers = info.industryIdentifiers || [];
    const isbn13 = identifiers.find((i) => i.type === 'ISBN_13')?.identifier;
    const isbn10 = identifiers.find((i) => i.type === 'ISBN_10')?.identifier;

    return {
      id: `gb:${item.id}`,
      source: 'Google Books',
      title: info.title || '',
      authors: (info.authors || []).join(', '),
      description: info.description || '',
      publisher: info.publisher || '',
      publishedDate: info.publishedDate || '',
      language: info.language || '',
      tags: (info.categories || []).slice(0, 5).join(', '),
      isbn: isbn13 || isbn10 || isbn || '',
      coverUrl,
      thumbnailUrl
    };
  });
}

async function searchOpenLibrary(query, isbn) {
  const params = new URLSearchParams({
    limit: '6',
    fields: 'key,title,author_name,first_publish_year,publisher,isbn,cover_i,subject,language'
  });

  if (isbn) {
    params.set('isbn', isbn);
  } else {
    params.set('q', query);
  }

  const url = `https://openlibrary.org/search.json?${params.toString()}`;
  const data = await fetchJson(url);
  if (!data?.docs?.length) return [];

  return data.docs.map((doc) => {
    const coverId = doc.cover_i;
    const coverUrl = coverId ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg` : '';
    const thumbnailUrl = coverId ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : '';
    const firstIsbn = Array.isArray(doc.isbn) ? doc.isbn[0] : '';

    return {
      id: `ol:${doc.key || coverId || doc.title}`,
      source: 'Open Library',
      title: doc.title || '',
      authors: Array.isArray(doc.author_name) ? doc.author_name.slice(0, 3).join(', ') : '',
      description: '',
      publisher: Array.isArray(doc.publisher) ? doc.publisher[0] || '' : '',
      publishedDate: doc.first_publish_year ? String(doc.first_publish_year) : '',
      language: Array.isArray(doc.language) ? doc.language[0] || '' : '',
      tags: Array.isArray(doc.subject) ? doc.subject.slice(0, 5).join(', ') : '',
      isbn: firstIsbn || isbn || '',
      coverUrl,
      thumbnailUrl
    };
  });
}

/**
 * Search Google Books and Open Library in parallel and rank matches with covers first.
 */
export async function searchBookMetadata({ title = '', author = '', isbn = '', query = '' }) {
  const cleanIsbn = isbn.replace(/[^0-9Xx]/g, '');
  const combinedQuery = query.trim() || [title.trim(), author.trim()].filter(Boolean).join(' ');

  if (!combinedQuery && !cleanIsbn) {
    return [];
  }

  const [gbResults, olResults] = await Promise.all([
    searchGoogleBooks(combinedQuery, cleanIsbn),
    searchOpenLibrary(combinedQuery, cleanIsbn)
  ]);

  // If ISBN returned nothing, retry with title + author
  let merged = [...gbResults, ...olResults];
  if (merged.length === 0 && cleanIsbn && combinedQuery) {
    const [gbFallback, olFallback] = await Promise.all([
      searchGoogleBooks(combinedQuery, ''),
      searchOpenLibrary(combinedQuery, '')
    ]);
    merged = [...gbFallback, ...olFallback];
  }

  // Deduplicate loosely by normalized title+author+source and prefer entries with covers & descriptions
  const seen = new Set();
  const unique = [];
  for (const item of merged) {
    if (!item.title) continue;
    const sig = `${item.title.toLowerCase()}::${item.authors.toLowerCase()}::${item.coverUrl ? '1' : '0'}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    unique.push(item);
  }

  unique.sort((a, b) => {
    const scoreA = (a.coverUrl ? 3 : 0) + (a.description ? 2 : 0) + (a.source === 'Google Books' ? 1 : 0);
    const scoreB = (b.coverUrl ? 3 : 0) + (b.description ? 2 : 0) + (b.source === 'Google Books' ? 1 : 0);
    return scoreB - scoreA;
  });

  return unique.slice(0, 10);
}

/**
 * Download an image from an HTTPS URL and verify it's a valid image within size limits.
 */
export async function downloadCoverImage(imageUrl, destBasePath) {
  let parsedUrl;
  try {
    parsedUrl = new URL(imageUrl);
  } catch {
    throw new Error('Invalid cover URL');
  }

  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new Error('Unsupported cover URL protocol');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(parsedUrl.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'ShelfDrop/1.0'
      }
    });

    if (!res.ok) {
      throw new Error(`Cover download failed (${res.status})`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new Error('URL did not return an image');
    }

    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_COVER_BYTES) {
      throw new Error('Cover image is empty or too large');
    }

    const ext = contentType.includes('png') ? '.png' : '.jpg';
    const outPath = `${destBasePath}${ext}`;
    await fs.writeFile(outPath, Buffer.from(arrayBuf));
    return { path: outPath, contentType: ext === '.png' ? 'image/png' : 'image/jpeg' };
  } finally {
    clearTimeout(timer);
  }
}
