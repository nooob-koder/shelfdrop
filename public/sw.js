const CACHE_NAME = 'kindrop-shell-v11';
const SHELL_ASSETS = [
  '/',
  '/styles.css',
  '/app.js',
  '/ebook.js',
  '/vendor/jszip.min.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('kindrop-share', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('shared');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSharedFile(file) {
  const db = await openShareDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('shared', 'readwrite');
    tx.objectStore('shared').put(
      { name: file.name || 'shared-book.epub', type: file.type || '', file },
      'pending'
    );
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (event.request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const file = formData.get('file');
          if (file && file.size > 0) {
            await saveSharedFile(file);
            return Response.redirect('/?shared=1', 303);
          }
          const rawUrl = String(formData.get('url') || '');
          const rawText = String(formData.get('text') || '');
          const rawTitle = String(formData.get('title') || '');
          const match = (rawUrl || rawText).match(/https?:\/\/[^\s<>"')\]}]+/i);
          if (match) {
            const cleanUrl = match[0].replace(/[.,;!?]+$/, '');
            return Response.redirect(
              `/?articleUrl=${encodeURIComponent(cleanUrl)}&articleTitle=${encodeURIComponent(rawTitle)}`,
              303
            );
          }
        } catch {
          // fallback redirect
        }
        return Response.redirect('/?error=Could+not+read+shared+item', 303);
      })()
    );
    return;
  }

  if (
    event.request.method !== 'GET' ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/opds') ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => (await caches.match(event.request)) || Response.error())
  );
});
