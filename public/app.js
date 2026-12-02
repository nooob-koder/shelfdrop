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

  connectModal: document.getElementById('connect-modal'),
  btnCloseConnect: document.getElementById('btn-close-connect'),
  opdsUrlText: document.getElementById('opds-url-text'),
  btnCopyOpds: document.getElementById('btn-copy-opds'),
  connectAuthNote: document.getElementById('connect-auth-note'),

  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  settingsForm: document.getElementById('settings-form'),
  settingAutodelete: document.getElementById('setting-autodelete'),
  settingDelay: document.getElementById('setting-delay'),
  settingPasscode: document.getElementById('setting-passcode'),
  settingEnvNote: document.getElementById('setting-env-note'),

  toast: document.getElementById('toast')
};

const state = {
  books: [],
  health: null,
  activeDraft: null,
  selectedCoverUrl: '',
  removeCover: false,
  deferredPrompt: null,
  toastTimer: null
};

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 3200);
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

function setUploading(busy, title = 'Preparing your book…', sub = 'Converting & looking up cover art') {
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

function renderSuggestions(items) {
  els.suggestionsStrip.replaceChildren();
  if (!items || items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted-small';
    empty.textContent = 'No online cover matches found. Try editing the search above or upload your own cover.';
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
        state.removeCover = false;
        setPreviewCover(item.coverUrl);
      }
      showToast(`Applied info from ${item.source}`);
    });

    els.suggestionsStrip.appendChild(card);
  }
}

function openReviewModal(book) {
  state.activeDraft = book;
  state.selectedCoverUrl = '';
  state.removeCover = false;

  els.reviewTitle.textContent = book.status === 'draft' ? 'Review & Pick Cover' : 'Edit Queued Book';
  const parts = [book.originalFilename];
  if (book.converted) parts.push(`${book.originalExt} → EPUB`);
  if (book.epubSize) parts.push(formatBytes(book.epubSize));
  els.reviewSubtitle.textContent = parts.filter(Boolean).join(' · ');

  els.fieldTitle.value = book.title || '';
  els.fieldAuthors.value = book.authors || '';
  els.fieldPublisher.value = book.publisher || '';
  els.fieldDate.value = book.publishedDate || '';
  els.fieldSeries.value = book.series || '';
  els.fieldSeriesIdx.value = book.seriesIndex || '';
  els.fieldIsbn.value = book.isbn || '';
  els.fieldTags.value = book.tags || '';
  els.fieldComments.value = book.comments || '';

  els.metaSearchInput.value = [book.title, book.authors].filter(Boolean).join(' ');
  els.btnDiscardDraft.textContent = book.status === 'draft' ? 'Discard' : 'Close';
  els.btnFinalize.textContent = book.status === 'draft' ? 'Queue for Kindle' : 'Update Book';

  // Auto-select best cover suggestion if book doesn't already have an embedded cover
  const suggestions = book.suggestions || [];
  if (book.hasCover && book.coverUrl) {
    setPreviewCover(book.coverUrl);
  } else {
    const firstWithCover = suggestions.find((s) => s.coverUrl);
    if (firstWithCover) {
      state.selectedCoverUrl = firstWithCover.coverUrl;
      setPreviewCover(firstWithCover.coverUrl);
      if (!els.fieldComments.value && firstWithCover.description) {
        els.fieldComments.value = firstWithCover.description;
      }
    } else {
      setPreviewCover('');
    }
  }

  renderSuggestions(suggestions);
  if (suggestions.length === 0 && els.metaSearchInput.value.trim()) {
    runMetadataSearch(els.metaSearchInput.value.trim());
  }

  els.reviewModal.classList.remove('hidden');
}

function closeReviewModal() {
  els.reviewModal.classList.add('hidden');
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

async function handleFileUpload(file) {
  if (!file) return;
  setUploading(true, 'Uploading & converting…', file.name);
  try {
    const form = new FormData();
    form.append('file', file);
    const data = await apiJson('/api/upload', { method: 'POST', body: form });
    openReviewModal(data.book);
    await refreshBooks();
  } catch (err) {
    showToast(err.message);
  } finally {
    setUploading(false);
    els.fileInput.value = '';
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
      if (book.deleteScheduledAt) {
        const secs = Math.max(0, Math.ceil((new Date(book.deleteScheduledAt).getTime() - Date.now()) / 1000));
        label = secs > 0 ? `Delivered ✓ · Cleaning in ${secs}s` : 'Delivered ✓ · Cleaning…';
      }
      statusBadge.textContent = label;
    } else {
      statusBadge.className = 'badge badge-delivered';
      statusBadge.textContent = 'Delivered & cleaned ✓';
    }
    metaRow.appendChild(statusBadge);

    if (book.converted) {
      const convBadge = document.createElement('span');
      convBadge.className = 'badge';
      convBadge.textContent = `${book.originalExt} → EPUB`;
      metaRow.appendChild(convBadge);
    }

    if (book.epubSize && !book.fileDeleted) {
      const sizeBadge = document.createElement('span');
      sizeBadge.className = 'badge';
      sizeBadge.textContent = formatBytes(book.epubSize);
      metaRow.appendChild(sizeBadge);
    }

    info.append(top, metaRow);

    const actions = document.createElement('div');
    actions.className = 'book-actions';

    if (!book.fileDeleted) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mini-btn';
      editBtn.title = 'Edit cover & metadata';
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

    if (data.calibre && !data.calibre.available) {
      els.calibreWarning.textContent =
        'Calibre CLI (ebook-convert) was not detected on this host. MOBI conversion & EPUB metadata embedding require Calibre.';
      els.calibreWarning.classList.remove('hidden');
    } else {
      els.calibreWarning.classList.add('hidden');
    }

    const s = data.settings || {};
    els.settingAutodelete.checked = s.autoDeleteAfterTransfer !== false;
    els.settingDelay.value = String(s.autoDeleteDelaySeconds || 60);
    els.settingPasscode.value = s.opdsPasscode || '';
    if (s.envAuthActive) {
      els.settingPasscode.disabled = true;
      els.settingEnvNote.textContent = 'OPDS credentials are locked via server environment variables.';
    }

    els.connectAuthNote.textContent = s.authEnabled
      ? 'Enter any username (e.g. "kindle") and your OPDS passcode when KOReader asks.'
      : 'Leave username & password blank (or set an optional passcode in Settings).';
  } catch {
    // ignore
  }
}

// Event Listeners
els.fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) handleFileUpload(file);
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
  if (file) handleFileUpload(file);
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
    const form = new FormData();
    form.append('cover', file);
    const data = await apiJson(`/api/books/${state.activeDraft.id}/cover`, {
      method: 'POST',
      body: form
    });
    state.selectedCoverUrl = '';
    state.removeCover = false;
    state.activeDraft = data.book;
    setPreviewCover(data.book.coverUrl);
    showToast('Custom cover uploaded');
  } catch (err) {
    showToast(err.message);
  } finally {
    els.customCoverInput.value = '';
  }
});

els.btnRemoveCover.addEventListener('click', () => {
  state.selectedCoverUrl = '';
  state.removeCover = true;
  setPreviewCover('');
  for (const el of els.suggestionsStrip.querySelectorAll('.suggestion-card')) {
    el.classList.remove('selected');
  }
});

els.reviewForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.activeDraft) return;

  els.btnFinalize.disabled = true;
  els.btnFinalize.textContent = 'Embedding metadata…';

  try {
    await apiJson(`/api/books/${state.activeDraft.id}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: els.fieldTitle.value,
        authors: els.fieldAuthors.value,
        publisher: els.fieldPublisher.value,
        publishedDate: els.fieldDate.value,
        series: els.fieldSeries.value,
        seriesIndex: els.fieldSeriesIdx.value,
        isbn: els.fieldIsbn.value,
        tags: els.fieldTags.value,
        comments: els.fieldComments.value,
        selectedCoverUrl: state.selectedCoverUrl,
        removeCover: state.removeCover
      })
    });

    closeReviewModal();
    await refreshBooks();
    showToast('Ready in your Kindle OPDS queue!');
  } catch (err) {
    showToast(err.message);
  } finally {
    els.btnFinalize.disabled = false;
    els.btnFinalize.textContent = 'Queue for Kindle';
  }
});

els.btnCloseReview.addEventListener('click', closeReviewModal);

els.btnDiscardDraft.addEventListener('click', async () => {
  const draft = state.activeDraft;
  closeReviewModal();
  if (draft && draft.status === 'draft') {
    await apiJson(`/api/books/${draft.id}`, { method: 'DELETE' }).catch(() => {});
    await refreshBooks();
  }
});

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

// Close modals when tapping backdrop
for (const backdrop of [els.reviewModal, els.connectModal, els.settingsModal]) {
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      backdrop.classList.add('hidden');
    }
  });
}

// PWA Install prompt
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

// Boot
async function init() {
  await Promise.all([loadHealth(), refreshBooks()]);

  const params = new URLSearchParams(window.location.search);
  const draftId = params.get('draft');
  const errParam = params.get('error');

  if (draftId) {
    window.history.replaceState({}, '', '/');
    try {
      const data = await apiJson(`/api/books/${encodeURIComponent(draftId)}`);
      if (data.book) openReviewModal(data.book);
    } catch {
      showToast('Could not open shared book');
    }
  } else if (errParam) {
    window.history.replaceState({}, '', '/');
    showToast(errParam);
  }

  // Keep queue countdowns & KOReader delivery status live
  setInterval(() => {
    const hasPending = state.books.some((b) => !b.fileDeleted && (b.status === 'queued' || b.status === 'delivered'));
    if (hasPending) refreshBooks();
  }, 5000);

  setInterval(() => {
    const hasCountdown = state.books.some((b) => b.status === 'delivered' && !b.fileDeleted && b.deleteScheduledAt);
    if (hasCountdown) renderBooks();
  }, 1000);
}

init();
