import {
  parseAndConvertFb2,
  parseAndConvertMobi,
  parseAndConvertTxt,
  parseEpub,
  parseFilenameFallback,
  updateEpub
} from '/ebook.js';

const els = {
  btnInstall: document.getElementById('btn-install'),
  btnConnect: document.getElementById('btn-connect'),
  btnSettings: document.getElementById('btn-settings'),
  calibreWarning: document.getElementById('calibre-warning'),
  dropZone: document.getElementById('drop-zone'),
  fileInput: document.getElementById('file-input'),
  dropIdle: document.getElementById('drop-idle'),
  dropBusy: document.getElementById('drop-busy'),
  uploadStatusTitle: document.getElementById('upload-status-title'),
  uploadStatusSub: document.getElementById('upload-status-sub'),
  queueCount: document.getElementById('queue-count'),
  btnClearHistory: document.getElementById('btn-clear-history'),
  bookList: document.getElementById('book-list'),
  emptyState: document.getElementById('empty-state'),

  reviewModal: document.getElementById('review-modal'),
  reviewTitle: document.getElementById('review-title'),
  reviewSubtitle: document.getElementById('review-subtitle'),
  btnCloseReview: document.getElementById('btn-close-review'),
  previewCoverImg: document.getElementById('preview-cover-img'),
  previewCoverEmpty: document.getElementById('preview-cover-empty'),
  customCoverInput: document.getElementById('custom-cover-input'),
  btnRemoveCover: document.getElementById('btn-remove-cover'),
  metaSearchInput: document.getElementById('meta-search-input'),
  btnMetaSearch: document.getElementById('btn-meta-search'),
  suggestionsStatus: document.getElementById('suggestions-status'),
  suggestionsStrip: document.getElementById('suggestions-strip'),
  reviewForm: document.getElementById('review-form'),
  btnDiscardDraft: document.getElementById('btn-discard-draft'),
  btnFinalize: document.getElementById('btn-finalize'),

  fieldTitle: document.getElementById('field-title'),
  fieldAuthors: document.getElementById('field-authors'),
  fieldPublisher: document.getElementById('field-publisher'),
  fieldDate: document.getElementById('field-date'),
  fieldSeries: document.getElementById('field-series'),
  fieldSeriesIdx: document.getElementById('field-series-idx'),
  fieldIsbn: document.getElementById('field-isbn'),
  fieldTags: document.getElementById('field-tags'),
  fieldComments: document.getElementById('field-comments'),
  reviewCleanWrap: document.getElementById('review-clean-wrap'),
  fieldCleanFormatting: document.getElementById('field-clean-formatting'),

  connectModal: document.getElementById('connect-modal'),
  btnCloseConnect: document.getElementById('btn-close-connect'),
  opdsUrlText: document.getElementById('opds-url-text'),
  btnCopyOpds: document.getElementById('btn-copy-opds'),
  connectAuthNote: document.getElementById('connect-auth-note'),

  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  settingsForm: document.getElementById('settings-form'),
  settingCleanFormatting: document.getElementById('setting-clean-formatting'),
  settingAutodelete: document.getElementById('setting-autodelete'),
  settingDelay: document.getElementById('setting-delay'),
  settingPasscode: document.getElementById('setting-passcode'),
  settingEnvNote: document.getElementById('setting-env-note'),

  newsSummaryText: document.getElementById('news-summary-text'),
  btnNewsConfig: document.getElementById('btn-news-config'),
  btnNewsGenerate: document.getElementById('btn-news-generate'),
  newsModal: document.getElementById('news-modal'),
  btnCloseNews: document.getElementById('btn-close-news'),
  newsForm: document.getElementById('news-form'),
  newsEnabled: document.getElementById('news-enabled'),
  newsTopicsGrid: document.getElementById('news-topics-grid'),
  newsCustomInput: document.getElementById('news-custom-input'),
  btnAddCustomTopic: document.getElementById('btn-add-custom-topic'),
  newsCustomList: document.getElementById('news-custom-list'),
  newsIncludeImages: document.getElementById('news-include-images'),
  newsMaxPerTopic: document.getElementById('news-max-per-topic'),

  articleForm: document.getElementById('article-form'),
  articleUrlInput: document.getElementById('article-url-input'),
  btnSendArticle: document.getElementById('btn-send-article'),

  toast: document.getElementById('toast')
};

const state = {
  books: [],
  health: null,
  newsTopicsCatalog: [],
  selectedNewsTopics: new Set(['india', 'delhi', 'world', 'tech', 'science', 'health', 'entertainment']),
  customNewsTopics: [],
  cleanBookFormatting: true,
  activeDraft: null, // either local draft or existing queued book being edited
  selectedCoverUrl: '',
  customCoverData: null, // { bytes: Uint8Array, mime: string, previewUrl: string }
  removeCover: false,
  deferredPrompt: null,
  toastTimer: null,
  previewObjectUrl: ''
};

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 3400);
}

function formatBytes(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function setBusy(busy, title = 'Preparing your book…', sub = 'Reading metadata & searching covers') {
  els.dropIdle.classList.toggle('hidden', busy);
  els.dropBusy.classList.toggle('hidden', !busy);
  els.uploadStatusTitle.textContent = title;
  els.uploadStatusSub.textContent = sub;
  els.fileInput.disabled = busy;
}

function setPreviewCover(url) {
  if (url) {
    els.previewCoverImg.src = url;
    els.previewCoverImg.classList.remove('hidden');
    els.previewCoverEmpty.classList.add('hidden');
  } else {
    els.previewCoverImg.removeAttribute('src');
    els.previewCoverImg.classList.add('hidden');
    els.previewCoverEmpty.classList.remove('hidden');
  }
}

function revokePreviewObjectUrl() {
  if (state.previewObjectUrl) {
    URL.revokeObjectURL(state.previewObjectUrl);
    state.previewObjectUrl = '';
  }
}

async function normalizeCoverToJpeg(bytes, mime) {
  try {
    const blob = new Blob([bytes], { type: mime || 'image/jpeg' });
    const bitmap = await createImageBitmap(blob);
    const maxW = 1200;
    const scale = bitmap.width > maxW ? maxW / bitmap.width : 1;
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const outBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!outBlob) return { bytes, mime };
    return {
      bytes: new Uint8Array(await outBlob.arrayBuffer()),
      mime: 'image/jpeg'
    };
  } catch {
    return { bytes, mime: mime || 'image/jpeg' };
  }
}

function renderSuggestions(items) {
  els.suggestionsStrip.replaceChildren();
  if (!items || items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted-small';
    empty.textContent = 'No online cover matches found. Edit the search above or upload your own image.';
    els.suggestionsStrip.appendChild(empty);
    return;
  }

  for (const item of items) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'suggestion-card';
    if (state.selectedCoverUrl && state.selectedCoverUrl === item.coverUrl) {
      card.classList.add('selected');
    }

    const coverWrap = document.createElement('div');
    coverWrap.className = 'suggestion-cover';
    if (item.thumbnailUrl || item.coverUrl) {
      const img = document.createElement('img');
      img.src = item.thumbnailUrl || item.coverUrl;
      img.alt = item.title;
      img.referrerPolicy = 'no-referrer';
      img.loading = 'lazy';
      coverWrap.appendChild(img);
    } else {
      const noImg = document.createElement('span');
      noImg.className = 'muted-small';
      noImg.textContent = 'No Art';
      coverWrap.appendChild(noImg);
    }

    const titleEl = document.createElement('div');
    titleEl.className = 'suggestion-title';
    titleEl.textContent = item.title || 'Untitled';

    const srcEl = document.createElement('div');
    srcEl.className = 'suggestion-source';
    srcEl.textContent = item.source;

    card.append(coverWrap, titleEl, srcEl);

    card.addEventListener('click', () => {
      for (const el of els.suggestionsStrip.querySelectorAll('.suggestion-card')) {
        el.classList.remove('selected');
      }
      card.classList.add('selected');

      if (item.title) els.fieldTitle.value = item.title;
      if (item.authors) els.fieldAuthors.value = item.authors;
      if (item.publisher && !els.fieldPublisher.value) els.fieldPublisher.value = item.publisher;
      if (item.publishedDate && !els.fieldDate.value) els.fieldDate.value = item.publishedDate;
      if (item.isbn && !els.fieldIsbn.value) els.fieldIsbn.value = item.isbn;
      if (item.tags && !els.fieldTags.value) els.fieldTags.value = item.tags;
      if (item.description && !els.fieldComments.value) els.fieldComments.value = item.description;

      if (item.coverUrl) {
        state.selectedCoverUrl = item.coverUrl;
        state.customCoverData = null;
        state.removeCover = false;
        setPreviewCover(item.coverUrl);
      }
      showToast(`Applied details from ${item.source}`);
    });

    els.suggestionsStrip.appendChild(card);
  }
}

function normalizeWords(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function findBestSuggestion(draft, suggestions) {
  if (!suggestions || suggestions.length === 0) return null;
  const targetTitle = normalizeWords(draft.title);
  const targetAuthor = normalizeWords(draft.authors);

  let best = null;
  let bestScore = -1;
  for (const item of suggestions) {
    let score = 0;
    const itemTitle = normalizeWords(item.title);
    const itemAuthor = normalizeWords(item.authors);
    if (targetTitle && itemTitle === targetTitle) score += 6;
    else if (targetTitle && (itemTitle.includes(targetTitle) || targetTitle.includes(itemTitle))) score += 3;
    if (targetAuthor && itemAuthor && (itemAuthor.includes(targetAuthor) || targetAuthor.includes(itemAuthor))) {
      score += 4;
    }
    if (item.coverUrl) score += 2;
    if (item.description) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore >= 3 ? best : suggestions.find((s) => s.coverUrl) || suggestions[0];
}

function openReviewModal(draft) {
  revokePreviewObjectUrl();
  state.activeDraft = draft;
  state.selectedCoverUrl = '';
  state.customCoverData = null;
  state.removeCover = false;

  const isLocalDraft = Boolean(draft.isLocalDraft);
  els.reviewTitle.textContent = isLocalDraft ? 'Review & Pick Cover' : 'Edit Queued Book';

  els.fieldTitle.value = draft.title || '';
  els.fieldAuthors.value = draft.authors || '';
  els.fieldPublisher.value = draft.publisher || '';
  els.fieldDate.value = draft.publishedDate || '';
  els.fieldSeries.value = draft.series || '';
  els.fieldSeriesIdx.value = draft.seriesIndex || '';
  els.fieldIsbn.value = draft.isbn || '';
  els.fieldTags.value = draft.tags || '';
  els.fieldComments.value = draft.comments || '';

  const showCleanToggle = isLocalDraft && draft.originalExt === 'EPUB';
  els.reviewCleanWrap.classList.toggle('hidden', !showCleanToggle);
  if (showCleanToggle) {
    els.fieldCleanFormatting.checked = state.cleanBookFormatting;
  }

  const suggestions = draft.suggestions || [];
  let autoEnriched = false;

  if (isLocalDraft && suggestions.length > 0) {
    const match = findBestSuggestion(draft, suggestions);
    if (match) {
      if (match.title && normalizeWords(match.title) === normalizeWords(els.fieldTitle.value)) {
        els.fieldTitle.value = match.title;
      }
      if (!els.fieldAuthors.value && match.authors) {
        els.fieldAuthors.value = match.authors;
        autoEnriched = true;
      }
      if (!els.fieldPublisher.value && match.publisher) {
        els.fieldPublisher.value = match.publisher;
        autoEnriched = true;
      }
      if (!els.fieldDate.value && match.publishedDate) {
        els.fieldDate.value = match.publishedDate;
        autoEnriched = true;
      }
      if (!els.fieldIsbn.value && match.isbn) {
        els.fieldIsbn.value = match.isbn;
        autoEnriched = true;
      }
      if (!els.fieldTags.value && match.tags) {
        els.fieldTags.value = match.tags;
        autoEnriched = true;
      }
      if (!els.fieldComments.value && match.description) {
        els.fieldComments.value = match.description;
        autoEnriched = true;
      }
      if (!draft.embeddedCoverBytes && match.coverUrl) {
        state.selectedCoverUrl = match.coverUrl;
        autoEnriched = true;
      }
    }
  }

  const parts = [els.fieldTitle.value || draft.originalFilename];
  if (draft.converted) parts.push(`${draft.originalExt} → EPUB`);
  else if (draft.originalExt) parts.push(draft.originalExt);
  if (draft.fileSize) parts.push(formatBytes(draft.fileSize));
  if (autoEnriched) parts.push('Auto-formatted');
  els.reviewSubtitle.textContent = parts.filter(Boolean).join(' · ');

  els.metaSearchInput.value = [els.fieldTitle.value, els.fieldAuthors.value].filter(Boolean).join(' ');
  els.btnDiscardDraft.textContent = isLocalDraft ? 'Cancel' : 'Close';
  els.btnFinalize.textContent = isLocalDraft ? 'Queue for Kindle' : 'Save Changes';

  if (draft.embeddedCoverBytes) {
    const blob = new Blob([draft.embeddedCoverBytes], { type: draft.embeddedCoverMime || 'image/jpeg' });
    state.previewObjectUrl = URL.createObjectURL(blob);
    setPreviewCover(state.previewObjectUrl);
  } else if (state.selectedCoverUrl) {
    setPreviewCover(state.selectedCoverUrl);
  } else if (draft.hasCover && draft.coverUrl) {
    setPreviewCover(draft.coverUrl);
  } else {
    setPreviewCover('');
  }

  renderSuggestions(suggestions);
  if (suggestions.length === 0 && els.metaSearchInput.value.trim()) {
    runMetadataSearch(els.metaSearchInput.value.trim());
  }

  els.reviewModal.classList.remove('hidden');
}

function closeReviewModal() {
  els.reviewModal.classList.add('hidden');
  revokePreviewObjectUrl();
  state.activeDraft = null;
}

async function runMetadataSearch(query) {
  if (!query) return;
  els.suggestionsStatus.classList.remove('hidden');
  try {
    const data = await apiJson(`/api/metadata/search?q=${encodeURIComponent(query)}`);
    renderSuggestions(data.results || []);
  } catch (err) {
    showToast(err.message);
  } finally {
    els.suggestionsStatus.classList.add('hidden');
  }
}

async function handleFileSelected(file) {
  if (!file) return;
  const filename = file.name || 'book.epub';
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.')).toLowerCase() : '';
  const allowed = new Set(['.epub', '.mobi', '.azw', '.azw3', '.txt', '.fb2']);

  if (!allowed.has(ext)) {
    showToast('Please select an EPUB, MOBI, AZW3, FB2, or TXT file.');
    return;
  }

  setBusy(true, 'Reading ebook…', filename);
  try {
    const buffer = await file.arrayBuffer();
    let parsed;
    let fileExt = 'epub';
    let converted = false;
    let workingBytes = new Uint8Array(buffer);

    if (ext === '.epub') {
      parsed = await parseEpub(buffer, filename);
    } else if (ext === '.txt') {
      setBusy(true, 'Formatting TXT → EPUB…', filename);
      const txtRes = await parseAndConvertTxt(buffer, filename);
      converted = true;
      workingBytes = txtRes.epubBytes;
      parsed = {
        metadata: txtRes.metadata,
        coverBytes: null,
        coverMime: ''
      };
    } else if (ext === '.fb2') {
      setBusy(true, 'Converting FB2 → EPUB…', filename);
      const fb2Res = await parseAndConvertFb2(buffer, filename);
      converted = true;
      workingBytes = fb2Res.epubBytes;
      parsed = {
        metadata: fb2Res.metadata,
        coverBytes: fb2Res.coverBytes,
        coverMime: fb2Res.coverMime
      };
    } else {
      setBusy(true, 'Converting MOBI → EPUB…', filename);
      const mobiRes = await parseAndConvertMobi(buffer, filename);
      if (mobiRes.passthroughMobi) {
        fileExt = 'mobi';
        parsed = {
          metadata: mobiRes.metadata,
          coverBytes: mobiRes.coverBytes,
          coverMime: mobiRes.coverMime
        };
      } else {
        converted = true;
        workingBytes = mobiRes.epubBytes;
        parsed = {
          metadata: mobiRes.metadata,
          coverBytes: mobiRes.coverBytes,
          coverMime: mobiRes.coverMime
        };
      }
    }

    setBusy(true, 'Searching book covers…', parsed.metadata.title || filename);
    const searchParams = new URLSearchParams({
      title: parsed.metadata.title || '',
      author: parsed.metadata.authors || '',
      isbn: parsed.metadata.isbn || ''
    });
    const searchRes = await apiJson(`/api/metadata/search?${searchParams.toString()}`).catch(() => ({
      results: []
    }));

    openReviewModal({
      isLocalDraft: true,
      originalFilename: filename,
      originalExt: ext.replace('.', '').toUpperCase(),
      converted,
      fileExt,
      mimeType: fileExt === 'mobi' ? 'application/x-mobipocket-ebook' : 'application/epub+zip',
      workingBytes,
      fileSize: workingBytes.byteLength,
      embeddedCoverBytes: parsed.coverBytes,
      embeddedCoverMime: parsed.coverMime,
      ...parsed.metadata,
      suggestions: searchRes.results || []
    });
  } catch (err) {
    showToast(err.message || 'Could not read ebook');
  } finally {
    setBusy(false);
    els.fileInput.value = '';
  }
}

async function uploadToSignedUrl(signedUrl, bytes, contentType) {
  const res = await fetch(signedUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType
    },
    body: bytes
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Storage upload failed (${res.status}) ${text}`.trim());
  }
}

function createActionIcon(svgPath) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.innerHTML = svgPath;
  return svg;
}

function renderBooks() {
  const books = state.books;
  const activeCount = books.filter((b) => b.status === 'queued').length;
  const hasCompleted = books.some((b) => b.fileDeleted || b.status === 'delivered' || b.status === 'deleted');

  els.queueCount.textContent = String(activeCount);
  els.btnClearHistory.classList.toggle('hidden', !hasCompleted);
  els.emptyState.classList.toggle('hidden', books.length > 0);
  els.bookList.replaceChildren();

  for (const book of books) {
    const card = document.createElement('article');
    card.className = `book-card${book.fileDeleted ? ' is-deleted' : ''}`;

    const thumb = document.createElement('div');
    thumb.className = 'book-thumb';
    if (book.hasCover && book.coverUrl && !book.fileDeleted) {
      const img = document.createElement('img');
      img.src = book.coverUrl;
      img.alt = book.title;
      thumb.appendChild(img);
    } else {
      const fb = document.createElement('div');
      fb.className = 'book-thumb-fallback';
      fb.textContent = (book.title || 'Book').slice(0, 28);
      thumb.appendChild(fb);
    }

    const info = document.createElement('div');
    info.className = 'book-info';

    const top = document.createElement('div');
    const titleEl = document.createElement('h3');
    titleEl.className = 'book-title';
    titleEl.textContent = book.title || 'Untitled Book';

    const authorEl = document.createElement('p');
    authorEl.className = 'book-author';
    authorEl.textContent = book.authors || 'Unknown Author';
    top.append(titleEl, authorEl);

    const metaRow = document.createElement('div');
    metaRow.className = 'book-meta-row';

    const statusBadge = document.createElement('span');
    if (book.status === 'queued') {
      statusBadge.className = 'badge badge-queued';
      const dot = document.createElement('span');
      dot.className = 'dot';
      statusBadge.append(dot, document.createTextNode('Waiting for Kindle'));
    } else if (book.status === 'delivered' && !book.fileDeleted) {
      statusBadge.className = 'badge badge-delivered';
      let label = 'Delivered ✓';
      if (book.deleteAfter) {
        const secs = Math.max(0, Math.ceil((new Date(book.deleteAfter).getTime() - Date.now()) / 1000));
        if (secs <= 0) {
          label = 'Delivered ✓ · Cleaning…';
        } else if (secs < 60) {
          label = `Delivered ✓ · Cleaning in ${secs}s`;
        } else if (secs < 3600) {
          const mins = Math.floor(secs / 60);
          const rem = secs % 60;
          label = `Delivered ✓ · Cleaning in ${mins}m${rem ? ` ${rem}s` : ''}`;
        } else if (secs < 86400) {
          const hrs = Math.floor(secs / 3600);
          const mins = Math.floor((secs % 3600) / 60);
          label = `Delivered ✓ · Cleaning in ${hrs}h${mins ? ` ${mins}m` : ''}`;
        } else {
          const days = Math.floor(secs / 86400);
          const hrs = Math.floor((secs % 86400) / 3600);
          label = `Delivered ✓ · Cleaning in ${days}d${hrs ? ` ${hrs}h` : ''}`;
        }
      }
      statusBadge.textContent = label;
    } else {
      statusBadge.className = 'badge badge-delivered';
      statusBadge.textContent = 'Delivered & cleaned ✓';
    }
    metaRow.appendChild(statusBadge);

    if (book.isNews || book.itemType === 'news') {
      const newsBadge = document.createElement('span');
      newsBadge.className = 'badge badge-news';
      newsBadge.textContent = 'Morning Paper';
      metaRow.appendChild(newsBadge);
    } else if (book.itemType === 'article') {
      const artBadge = document.createElement('span');
      artBadge.className = 'badge badge-news';
      artBadge.textContent = 'Web Article';
      metaRow.appendChild(artBadge);
    }

    if (book.converted) {
      const convBadge = document.createElement('span');
      convBadge.className = 'badge';
      convBadge.textContent = `${book.originalExt} → EPUB`;
      metaRow.appendChild(convBadge);
    }

    if (book.fileSize && !book.fileDeleted) {
      const sizeBadge = document.createElement('span');
      sizeBadge.className = 'badge';
      sizeBadge.textContent = formatBytes(book.fileSize);
      metaRow.appendChild(sizeBadge);
    }

    info.append(top, metaRow);

    const actions = document.createElement('div');
    actions.className = 'book-actions';

    if (!book.fileDeleted) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mini-btn';
      editBtn.title = 'Edit metadata & cover';
      editBtn.appendChild(
        createActionIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>')
      );
      editBtn.addEventListener('click', () => openReviewModal(book));
      actions.appendChild(editBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn';
    delBtn.title = 'Remove';
    delBtn.appendChild(
      createActionIcon('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>')
    );
    delBtn.addEventListener('click', async () => {
      try {
        await apiJson(`/api/books/${book.id}`, { method: 'DELETE' });
        await refreshBooks();
        showToast('Removed from queue');
      } catch (err) {
        showToast(err.message);
      }
    });
    actions.appendChild(delBtn);

    card.append(thumb, info, actions);
    els.bookList.appendChild(card);
  }
}

async function refreshBooks() {
  try {
    const data = await apiJson('/api/books');
    state.books = data.books || [];
    renderBooks();
  } catch {
    // quiet retry
  }
}

async function loadHealth() {
  try {
    const data = await apiJson('/api/health');
    state.health = data;
    els.opdsUrlText.textContent = data.opdsUrl;

    if (!data.supabaseConfigured) {
      els.calibreWarning.textContent =
        'Supabase service key is not configured yet (running in temporary memory mode).';
      els.calibreWarning.classList.remove('hidden');
    } else {
      els.calibreWarning.classList.add('hidden');
    }

    const s = data.settings || {};
    state.cleanBookFormatting = s.cleanBookFormatting !== false;
    els.settingCleanFormatting.checked = state.cleanBookFormatting;
    els.settingAutodelete.checked = s.autoDeleteAfterTransfer !== false;
    const savedDelay = String(s.autoDeleteDelaySeconds ?? 600);
    const hasDelayOption = [...els.settingDelay.options].some((o) => o.value === savedDelay);
    els.settingDelay.value = hasDelayOption ? savedDelay : '600';
    els.settingPasscode.value = s.opdsPasscode || '';
    if (s.envAuthActive) {
      els.settingPasscode.disabled = true;
      els.settingEnvNote.textContent = 'OPDS credentials are locked via server environment variables.';
    }

    els.connectAuthNote.textContent = s.authEnabled
      ? 'Enter any username (e.g. "kindle") and your OPDS passcode when KOReader asks.'
      : 'Leave username & password blank (or set an optional passcode in Settings).';

    updateNewsSummary(s);
  } catch {
    // ignore
  }
}

function updateNewsSummary(s) {
  if (!s) return;
  const topicCount = (s.newsTopics?.length || 0) + (s.newsCustomQueries?.length || 0);
  const scheduleText = s.newsEnabled !== false ? 'Daily at 7:00 AM IST' : 'Manual only';
  els.newsSummaryText.textContent = `${scheduleText} · ${topicCount} ${topicCount === 1 ? 'topic' : 'topics'} active`;
}

function renderNewsTopicChips() {
  els.newsTopicsGrid.replaceChildren();
  for (const t of state.newsTopicsCatalog) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `topic-chip${state.selectedNewsTopics.has(t.id) ? ' active' : ''}`;
    btn.textContent = t.label;
    btn.title = t.description;
    btn.addEventListener('click', () => {
      if (state.selectedNewsTopics.has(t.id)) {
        state.selectedNewsTopics.delete(t.id);
      } else {
        state.selectedNewsTopics.add(t.id);
      }
      renderNewsTopicChips();
    });
    els.newsTopicsGrid.appendChild(btn);
  }
}

function renderCustomNewsChips() {
  els.newsCustomList.replaceChildren();
  for (const q of state.customNewsTopics) {
    const chip = document.createElement('span');
    chip.className = 'custom-chip';
    chip.appendChild(document.createTextNode(q));
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.textContent = '×';
    rm.setAttribute('aria-label', `Remove ${q}`);
    rm.addEventListener('click', () => {
      state.customNewsTopics = state.customNewsTopics.filter((item) => item !== q);
      renderCustomNewsChips();
    });
    chip.appendChild(rm);
    els.newsCustomList.appendChild(chip);
  }
}

async function openNewsModal() {
  try {
    const data = await apiJson('/api/news/config');
    state.newsTopicsCatalog = data.topics || [];
    const s = data.settings || {};
    state.selectedNewsTopics = new Set(s.newsTopics || []);
    state.customNewsTopics = [...(s.newsCustomQueries || [])];
    els.newsEnabled.checked = s.newsEnabled !== false;
    els.newsIncludeImages.checked = s.newsIncludeImages !== false;
    els.newsMaxPerTopic.value = String(s.newsMaxPerTopic || 4);
    renderNewsTopicChips();
    renderCustomNewsChips();
    els.newsModal.classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
  }
}

// Share-target IndexedDB retrieval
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

async function popPendingSharedFile() {
  const db = await openShareDb();
  const item = await new Promise((resolve, reject) => {
    const tx = db.transaction('shared', 'readwrite');
    const store = tx.objectStore('shared');
    const getReq = store.get('pending');
    getReq.onsuccess = () => {
      store.delete('pending');
      resolve(getReq.result || null);
    };
    getReq.onerror = () => reject(getReq.error);
  });
  return item?.file || null;
}

// Event Listeners
els.fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) handleFileSelected(file);
});

els.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropZone.classList.add('dragover');
});

els.dropZone.addEventListener('dragleave', () => {
  els.dropZone.classList.remove('dragover');
});

els.dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropZone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFileSelected(file);
});

els.btnMetaSearch.addEventListener('click', () => {
  runMetadataSearch(els.metaSearchInput.value.trim());
});

els.metaSearchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    runMetadataSearch(els.metaSearchInput.value.trim());
  }
});

els.customCoverInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file || !state.activeDraft) return;
  try {
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const normalized = await normalizeCoverToJpeg(rawBytes, file.type);
    revokePreviewObjectUrl();
    state.previewObjectUrl = URL.createObjectURL(new Blob([normalized.bytes], { type: normalized.mime }));
    state.customCoverData = normalized;
    state.selectedCoverUrl = '';
    state.removeCover = false;
    setPreviewCover(state.previewObjectUrl);
    showToast('Custom cover selected');
  } catch {
    showToast('Could not read image');
  } finally {
    els.customCoverInput.value = '';
  }
});

els.btnRemoveCover.addEventListener('click', () => {
  state.selectedCoverUrl = '';
  state.customCoverData = null;
  state.removeCover = true;
  setPreviewCover('');
  for (const el of els.suggestionsStrip.querySelectorAll('.suggestion-card')) {
    el.classList.remove('selected');
  }
});

els.reviewForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const draft = state.activeDraft;
  if (!draft) return;

  els.btnFinalize.disabled = true;
  els.btnFinalize.textContent = 'Preparing & uploading…';

  try {
    const metadata = {
      title: els.fieldTitle.value.trim() || draft.title || 'Untitled Book',
      authors: els.fieldAuthors.value.trim(),
      publisher: els.fieldPublisher.value.trim(),
      publishedDate: els.fieldDate.value.trim(),
      series: els.fieldSeries.value.trim(),
      seriesIndex: els.fieldSeriesIdx.value.trim(),
      isbn: els.fieldIsbn.value.trim(),
      tags: els.fieldTags.value.trim(),
      comments: els.fieldComments.value.trim()
    };

    // Resolve cover bytes if a remote cover URL or custom image was chosen
    let finalCover = null; // undefined = keep existing, null = none, { bytes, mime } = new cover
    if (state.customCoverData) {
      finalCover = state.customCoverData;
    } else if (state.selectedCoverUrl) {
      const coverRes = await fetch(`/api/fetch-cover?url=${encodeURIComponent(state.selectedCoverUrl)}`);
      if (!coverRes.ok) throw new Error('Could not fetch selected cover image');
      const rawBytes = new Uint8Array(await coverRes.arrayBuffer());
      const mime = coverRes.headers.get('content-type') || 'image/jpeg';
      finalCover = await normalizeCoverToJpeg(rawBytes, mime);
    } else if (state.removeCover) {
      finalCover = { removed: true };
    } else if (draft.embeddedCoverBytes) {
      finalCover = {
        bytes: draft.embeddedCoverBytes,
        mime: draft.embeddedCoverMime || 'image/jpeg'
      };
    }

    if (draft.isLocalDraft) {
      let uploadBytes = draft.workingBytes;
      if (draft.fileExt === 'epub') {
        const coverAction =
          finalCover?.removed ? null : finalCover?.bytes ? finalCover : undefined;
        const cleanFormatting =
          draft.originalExt === 'EPUB' ? els.fieldCleanFormatting.checked : false;
        uploadBytes = await updateEpub(draft.workingBytes.buffer, metadata, coverAction, undefined, {
          cleanFormatting
        });
      }

      const coverExt = finalCover?.bytes
        ? finalCover.mime === 'image/png'
          ? 'png'
          : 'jpg'
        : '';

      const prep = await apiJson('/api/books/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileExt: draft.fileExt,
          coverExt
        })
      });

      await uploadToSignedUrl(prep.fileUpload.signedUrl, uploadBytes, draft.mimeType);

      if (prep.coverUpload && finalCover?.bytes) {
        await uploadToSignedUrl(prep.coverUpload.signedUrl, finalCover.bytes, finalCover.mime);
      }

      await apiJson('/api/books/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: prep.bookId,
          originalFilename: draft.originalFilename,
          originalExt: draft.originalExt,
          converted: draft.converted,
          fileExt: draft.fileExt,
          mimeType: draft.mimeType,
          storagePath: prep.fileUpload.path,
          coverPath: prep.coverUpload && finalCover?.bytes ? prep.coverUpload.path : '',
          coverMime: finalCover?.bytes ? finalCover.mime : '',
          fileSize: uploadBytes.byteLength,
          ...metadata
        })
      });

      closeReviewModal();
      await refreshBooks();
      showToast('Ready in your Kindle OPDS queue!');
    } else {
      // Editing already-queued book metadata/cover
      const patch = { ...metadata };
      if (finalCover?.removed) {
        patch.replaceCoverPath = '__clear__';
        patch.coverPath = '';
        patch.coverMime = '';
      } else if (finalCover?.bytes) {
        const coverExt = finalCover.mime === 'image/png' ? 'png' : 'jpg';
        const prep = await apiJson('/api/books/prepare', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookId: `${draft.id}-${Date.now()}`,
            fileExt: draft.fileExt,
            coverExt
          })
        });
        await uploadToSignedUrl(prep.coverUpload.signedUrl, finalCover.bytes, finalCover.mime);
        patch.replaceCoverPath = prep.coverUpload.path;
        patch.coverPath = prep.coverUpload.path;
        patch.coverMime = finalCover.mime;
      }

      await apiJson(`/api/books/${draft.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });

      closeReviewModal();
      await refreshBooks();
      showToast('Book updated');
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    els.btnFinalize.disabled = false;
    els.btnFinalize.textContent = draft.isLocalDraft ? 'Queue for Kindle' : 'Save Changes';
  }
});

els.btnCloseReview.addEventListener('click', closeReviewModal);
els.btnDiscardDraft.addEventListener('click', closeReviewModal);

els.btnClearHistory.addEventListener('click', async () => {
  await apiJson('/api/books/clear-history', { method: 'POST' });
  await refreshBooks();
  showToast('Completed items cleared');
});

els.btnConnect.addEventListener('click', () => {
  loadHealth();
  els.connectModal.classList.remove('hidden');
});

els.btnCloseConnect.addEventListener('click', () => {
  els.connectModal.classList.add('hidden');
});

els.btnCopyOpds.addEventListener('click', async () => {
  const url = els.opdsUrlText.textContent;
  try {
    await navigator.clipboard.writeText(url);
    showToast('OPDS URL copied');
  } catch {
    showToast('Select and copy the URL manually');
  }
});

els.btnSettings.addEventListener('click', () => {
  loadHealth();
  els.settingsModal.classList.remove('hidden');
});

els.btnCloseSettings.addEventListener('click', () => {
  els.settingsModal.classList.add('hidden');
});

els.settingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await apiJson('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cleanBookFormatting: els.settingCleanFormatting.checked,
        autoDeleteAfterTransfer: els.settingAutodelete.checked,
        autoDeleteDelaySeconds: Number(els.settingDelay.value),
        opdsPasscode: els.settingPasscode.value
      })
    });
    await loadHealth();
    els.settingsModal.classList.add('hidden');
    showToast('Preferences saved');
  } catch (err) {
    showToast(err.message);
  }
});

for (const backdrop of [els.reviewModal, els.connectModal, els.settingsModal, els.newsModal]) {
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      backdrop.classList.add('hidden');
    }
  });
}

els.btnNewsConfig.addEventListener('click', openNewsModal);

els.btnCloseNews.addEventListener('click', () => {
  els.newsModal.classList.add('hidden');
});

els.btnAddCustomTopic.addEventListener('click', () => {
  const val = els.newsCustomInput.value.trim();
  if (!val) return;
  if (!state.customNewsTopics.includes(val)) {
    state.customNewsTopics.push(val);
    renderCustomNewsChips();
  }
  els.newsCustomInput.value = '';
});

els.newsCustomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    els.btnAddCustomTopic.click();
  }
});

els.newsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await apiJson('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        newsEnabled: els.newsEnabled.checked,
        newsTopics: [...state.selectedNewsTopics],
        newsCustomQueries: state.customNewsTopics,
        newsIncludeImages: els.newsIncludeImages.checked,
        newsMaxPerTopic: Number(els.newsMaxPerTopic.value)
      })
    });
    updateNewsSummary(res.settings);
    els.newsModal.classList.add('hidden');
    showToast('Morning Paper topics saved');
  } catch (err) {
    showToast(err.message);
  }
});

els.btnNewsGenerate.addEventListener('click', async () => {
  els.btnNewsGenerate.disabled = true;
  const origText = els.btnNewsGenerate.textContent;
  els.btnNewsGenerate.textContent = 'Building…';
  try {
    const res = await apiJson('/api/news/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await refreshBooks();
    showToast(`Morning Paper ready (${res.totalArticles} stories)!`);
  } catch (err) {
    showToast(err.message);
  } finally {
    els.btnNewsGenerate.disabled = false;
    els.btnNewsGenerate.textContent = origText;
  }
});

async function sendArticleUrl(url, titleHint = '') {
  const trimmed = String(url || '').trim();
  if (!trimmed) return;
  els.btnSendArticle.disabled = true;
  const orig = els.btnSendArticle.textContent;
  els.btnSendArticle.textContent = 'Formatting…';
  els.articleUrlInput.value = trimmed;

  try {
    const res = await apiJson('/api/articles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: trimmed, titleHint })
    });
    els.articleUrlInput.value = '';
    await refreshBooks();
    showToast(`Article queued (${res.readMinutes} min read)!`);
  } catch (err) {
    showToast(err.message);
  } finally {
    els.btnSendArticle.disabled = false;
    els.btnSendArticle.textContent = orig;
  }
}

els.articleForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await sendArticleUrl(els.articleUrlInput.value);
});

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredPrompt = e;
  els.btnInstall.classList.remove('hidden');
});

els.btnInstall.addEventListener('click', async () => {
  if (!state.deferredPrompt) return;
  state.deferredPrompt.prompt();
  await state.deferredPrompt.userChoice;
  state.deferredPrompt = null;
  els.btnInstall.classList.add('hidden');
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

async function init() {
  await Promise.all([loadHealth(), refreshBooks()]);

  const params = new URLSearchParams(window.location.search);
  const shared = params.get('shared');
  const articleUrl = params.get('articleUrl');
  const articleTitle = params.get('articleTitle') || '';
  const errParam = params.get('error');

  if (shared) {
    window.history.replaceState({}, '', '/');
    try {
      const file = await popPendingSharedFile();
      if (file) await handleFileSelected(file);
    } catch {
      showToast('Could not open shared file');
    }
  } else if (articleUrl) {
    window.history.replaceState({}, '', '/');
    await sendArticleUrl(articleUrl, articleTitle);
  } else if (errParam) {
    window.history.replaceState({}, '', '/');
    showToast(errParam);
  }

  setInterval(() => {
    const hasPending = state.books.some((b) => !b.fileDeleted && (b.status === 'queued' || b.status === 'delivered'));
    if (hasPending) refreshBooks();
  }, 5000);

  setInterval(() => {
    const hasCountdown = state.books.some((b) => b.status === 'delivered' && !b.fileDeleted && b.deleteAfter);
    if (hasCountdown) renderBooks();
  }, 1000);
}

init();
