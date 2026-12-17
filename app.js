(() => {
  'use strict';

  const STORAGE_KEYS = {
    THEME: 'chsl_mock_theme',
    HISTORY: 'chsl_attempt_history_v1',
    ACTIVE_ATTEMPT: 'chsl_active_attempt_v1',
    HF_REPO: 'chsl_hf_dataset_repo',
    AUTO_NEXT: 'chsl_auto_next',
  };

  // Default Hugging Face dataset repo slug
  const DEFAULT_HF_REPO = 'ramdaemon/ssc-chsl-mock-papers';

  const IDB_NAME = 'chsl_mock_portal_db';
  const IDB_VERSION = 1;
  const IDB_STORE = 'papers';

  const MARKS_CORRECT = 2;
  const MARKS_WRONG = 0.5;

  const SECTION_SHORT_NAMES = {
    'English Language (Basic Knowledge)': 'English Language',
    'General Intelligence': 'General Intelligence',
    'Quantitative Aptitude (Basic Arithmetic Skill)': 'Quantitative Aptitude',
    'General Awareness': 'General Awareness',
  };

  // ==================== APPLICATION STATE ====================
  const state = {
    library: [], // Array of stored paper records (metadata + raw + asset Blobs)
    paperCache: {}, // Normalized paper objects keyed by paper.id
    blobUrlsByPaper: {}, // Map<paperId, string[]> for revoking object URLs
    hfRepo: '',
    hfCatalog: [],
    catalogLoading: false,
    paperSearch: '',
    autoNext: false,
    autoNextTimer: null,
    importIdleTimer: null,
    importHovering: false,
    selectedMode: 'exam', // 'exam' | 'practice'
    selectedScope: 'ALL',
    exam: null,
    timerInterval: null,
    lastReviewedResult: null,
    reviewFilterStatus: 'all',
    reviewFilterSection: 'ALL',
  };

  // ==================== DOM & FORMAT HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatPassageHtml(text) {
    const escaped = escapeHtml(text);
    return escaped.replace(/(\(\d+\)_+|_+)/g, '<span class="blank-token">$1</span>');
  }

  function formatClock(totalSeconds) {
    const sec = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}`;
    return `${pad(m)}:${pad(s)}`;
  }

  function shortSection(name) {
    return SECTION_SHORT_NAMES[name] || name;
  }

  function switchView(viewId) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(viewId).classList.add('active');
    window.scrollTo(0, 0);
  }

  const IMPORT_IDLE_MS = 10000;

  function openImportDrawer() {
    const drawer = $('import-drawer');
    if (!drawer) return;
    drawer.classList.remove('hidden');
    scheduleImportDrawerAutoHide(IMPORT_IDLE_MS);
  }

  function closeImportDrawer() {
    const drawer = $('import-drawer');
    if (!drawer) return;
    drawer.classList.add('hidden');
    if (state.importIdleTimer) {
      clearTimeout(state.importIdleTimer);
      state.importIdleTimer = null;
    }
    const toast = $('import-status');
    if (toast) {
      toast.classList.add('hidden');
      toast.textContent = '';
    }
  }

  function scheduleImportDrawerAutoHide(delayMs = IMPORT_IDLE_MS) {
    if (state.importIdleTimer) {
      clearTimeout(state.importIdleTimer);
      state.importIdleTimer = null;
    }
    const drawer = $('import-drawer');
    if (!drawer || drawer.classList.contains('hidden')) return;

    state.importIdleTimer = setTimeout(() => {
      state.importIdleTimer = null;
      if (drawer.classList.contains('hidden')) return;
      const activeEl = document.activeElement;
      const inputFocused = Boolean(activeEl && typeof drawer.contains === 'function' && drawer.contains(activeEl));
      if (state.importHovering || inputFocused) {
        scheduleImportDrawerAutoHide(IMPORT_IDLE_MS);
        return;
      }
      closeImportDrawer();
    }, delayMs);
  }

  function showToast(message, type = 'info') {
    const toast = $('import-status');
    if (!toast) return;
    toast.textContent = message;
    toast.className = `import-status status-${type}`;
    toast.classList.remove('hidden');
    scheduleImportDrawerAutoHide(type === 'success' ? 3500 : IMPORT_IDLE_MS);
  }

  function toFiniteNumber(val, fallback) {
    if (val === null || val === undefined || val === '') return fallback;
    const num = Number(val);
    return Number.isFinite(num) ? num : fallback;
  }

  function toPositiveInt(val, fallback) {
    const num = toFiniteNumber(val, NaN);
    if (!Number.isFinite(num) || num < 1) return fallback;
    return Math.floor(num);
  }

  function toNonNegInt(val, fallback) {
    const num = toFiniteNumber(val, NaN);
    if (!Number.isFinite(num) || num < 0) return fallback;
    return Math.floor(num);
  }

  const ALLOWED_RASTER_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
  const ALLOWED_RASTER_MIME_RE = /^image\/(png|jpeg|webp|gif|bmp)$/i;
  const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif|bmp);base64,[a-z0-9+/=]+$/i;
  const HF_SLUG_RE = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;

  function sanitizeRelativeAssetPath(rawPath) {
    if (typeof rawPath !== 'string' && typeof rawPath !== 'number') return '';
    const norm = String(rawPath).trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!norm || /[\x00-\x1f?#]/.test(norm) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(norm)) {
      return '';
    }
    const parts = norm.split('/').filter(Boolean);
    if (!parts.length || parts.some((seg) => seg === '.' || seg === '..')) {
      return '';
    }
    return parts.join('/');
  }

  function isAllowedDiagramBlob(path, blob) {
    if (!blob || !ALLOWED_RASTER_EXT_RE.test(path || '')) return false;
    if (!blob.type || blob.type === 'application/octet-stream') return true;
    return ALLOWED_RASTER_MIME_RE.test(blob.type);
  }

  function guessMimeType(path) {
    const lower = (path || '').toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.bmp')) return 'image/bmp';
    if (lower.endsWith('.json')) return 'application/json';
    return 'application/octet-stream';
  }

  function slugify(str) {
    return String(str || 'paper')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || `paper_${Date.now()}`;
  }

  // ==================== THEME ====================
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME) || 'light';
    applyTheme(saved);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEYS.THEME, theme);
    const isDark = theme === 'dark';
    document.querySelectorAll('.theme-icon').forEach((el) => {
      el.textContent = isDark ? '☀️' : '🌙';
    });
    document.querySelectorAll('.theme-text').forEach((el) => {
      el.textContent = isDark ? 'Light' : 'Dark';
    });
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark');
  }

  // ==================== INDEXEDDB PAPER LIBRARY ====================
  function openLibraryDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB is not supported in this browser.'));
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('IndexedDB open timed out.'));
        }
      }, 1500);

      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(req.result);
        }
      };
      req.onerror = () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(req.error || new Error('Failed to open IndexedDB'));
        }
      };
      req.onblocked = () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error('IndexedDB open blocked.'));
        }
      };
    });
  }

  async function dbGetAllPapers() {
    try {
      const db = await openLibraryDb();
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve([]), 1500);
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = () => {
          clearTimeout(timer);
          resolve(req.result || []);
        };
        req.onerror = () => {
          clearTimeout(timer);
          reject(req.error);
        };
      });
    } catch (_) {
      return [];
    }
  }

  async function dbSavePaper(record) {
    try {
      const db = await openLibraryDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {
      // Fallback: paper remains in state.library for the current session
    }
  }

  async function dbDeletePaper(paperId) {
    try {
      const db = await openLibraryDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(paperId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  async function dbClearPapers() {
    try {
      const db = await openLibraryDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  // ==================== PURE CLIENT-SIDE ZIP EXTRACTOR ====================
  const MAX_ZIP_FILE_BYTES = 50 * 1024 * 1024;
  const MAX_ZIP_ENTRIES = 500;
  const MAX_ZIP_ENTRY_BYTES = 20 * 1024 * 1024;
  const MAX_ZIP_TOTAL_BYTES = 100 * 1024 * 1024;

  async function inflateRawBytes(compressedBytes, maxBytes = MAX_ZIP_ENTRY_BYTES) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser does not support DecompressionStream for .zip extraction. Please unzip the folder first and load the folder.');
    }
    const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('ZIP entry exceeds maximum allowed uncompressed size.');
        }
        chunks.push(value);
      }
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }

  async function extractZipEntries(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength > MAX_ZIP_FILE_BYTES) {
      throw new Error('ZIP archive is too large (max 50 MB).');
    }

    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);

    // Locate End of Central Directory (0x06054b50) from the tail
    let eocdOffset = -1;
    const minOffset = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) {
      throw new Error('Invalid or unsupported ZIP archive.');
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    if (totalEntries > MAX_ZIP_ENTRIES) {
      throw new Error(`ZIP archive contains too many entries (max ${MAX_ZIP_ENTRIES}).`);
    }
    if (cdOffset >= bytes.length) {
      throw new Error('Corrupted ZIP central directory offset.');
    }

    const decoder = new TextDecoder('utf-8');
    const extracted = [];
    let cursor = cdOffset;
    let totalUncompressed = 0;

    for (let idx = 0; idx < totalEntries; idx += 1) {
      if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
        break;
      }

      const method = view.getUint16(cursor + 10, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const uncompressedSize = view.getUint32(cursor + 24, true);
      const nameLen = view.getUint16(cursor + 28, true);
      const extraLen = view.getUint16(cursor + 30, true);
      const commentLen = view.getUint16(cursor + 32, true);
      const localHeaderOffset = view.getUint32(cursor + 42, true);

      if (cursor + 46 + nameLen + extraLen + commentLen > bytes.length) {
        throw new Error('Corrupted ZIP central directory record.');
      }

      const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
      cursor += 46 + nameLen + extraLen + commentLen;

      const trimmedRaw = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!trimmedRaw || trimmedRaw.endsWith('/') || trimmedRaw.startsWith('__MACOSX/')) {
        continue;
      }

      const cleanPath = sanitizeRelativeAssetPath(trimmedRaw);
      if (!cleanPath) {
        throw new Error(`Unsafe file path in ZIP archive: ${trimmedRaw}`);
      }

      if (localHeaderOffset + 30 > bytes.length) {
        throw new Error(`Invalid ZIP local header offset for ${cleanPath}.`);
      }
      if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
        continue;
      }

      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      if (dataStart > bytes.length || compressedSize > bytes.length - dataStart) {
        throw new Error(`Truncated or out-of-bounds ZIP payload for ${cleanPath}.`);
      }
      if (uncompressedSize > MAX_ZIP_ENTRY_BYTES || totalUncompressed + uncompressedSize > MAX_ZIP_TOTAL_BYTES) {
        throw new Error('ZIP contents exceed maximum allowed uncompressed size.');
      }

      const compressedSlice = bytes.subarray(dataStart, dataStart + compressedSize);

      let contentBytes;
      if (method === 0) {
        if (compressedSlice.byteLength > MAX_ZIP_ENTRY_BYTES) {
          throw new Error(`ZIP entry exceeds max size: ${cleanPath}`);
        }
        contentBytes = compressedSlice;
      } else if (method === 8) {
        const remainingBudget = Math.min(MAX_ZIP_ENTRY_BYTES, MAX_ZIP_TOTAL_BYTES - totalUncompressed);
        contentBytes = await inflateRawBytes(compressedSlice, remainingBudget);
      } else {
        throw new Error(`Unsupported ZIP compression method (${method}) for ${cleanPath}.`);
      }

      totalUncompressed += contentBytes.byteLength;
      if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
        throw new Error('ZIP contents exceed total allowed uncompressed size.');
      }

      extracted.push({
        path: cleanPath,
        blob: new Blob([contentBytes], { type: guessMimeType(cleanPath) }),
      });
    }

    return extracted;
  }

  // ==================== CLIENT-SIDE PAPER IMPORTER ====================
  function sanitizeSectionDurations(rawDurations) {
    if (!rawDurations || typeof rawDurations !== 'object' || Array.isArray(rawDurations)) {
      return null;
    }
    const clean = {};
    for (const [k, v] of Object.entries(rawDurations)) {
      const mins = toFiniteNumber(v, NaN);
      if (Number.isFinite(mins) && mins > 0) {
        clean[String(k)] = mins;
      }
    }
    return Object.keys(clean).length ? clean : null;
  }

  function buildPaperRecord(raw, paperId, assetBlobs, baseRemoteUrl = null) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.questions) || raw.questions.length === 0) {
      throw new Error('Invalid paper JSON: missing a non-empty "questions" array.');
    }
    if (raw.questions.length > 2000) {
      throw new Error('Paper exceeds maximum supported question count (2000).');
    }

    const meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};
    const questions = raw.questions;
    const sections =
      Array.isArray(meta.sections) && meta.sections.length
        ? meta.sections.map((s) => String(s))
        : Array.from(new Set(questions.map((q) => (q && q.section ? String(q.section) : '')).filter(Boolean)));

    const title = String(
      meta.title ||
        (meta.exam_name && meta.exam_date ? `${meta.exam_name} — ${meta.exam_date}` : paperId)
    );

    const examDate = meta.exam_date ? String(meta.exam_date).trim() : '';
    const examTime = meta.exam_time ? String(meta.exam_time).trim() : '';
    const shiftNum = meta.shift != null ? toPositiveInt(meta.shift, null) : null;
    const examYear = meta.exam_year != null ? toPositiveInt(meta.exam_year, null) : null;
    const tier = meta.tier ? String(meta.tier).trim() : '';
    const paperType = meta.paper_type ? String(meta.paper_type).trim().toLowerCase() : 'official';
    const timeOrShift = examTime || (shiftNum ? `Shift ${shiftNum}` : '');

    return {
      id: String(paperId),
      title,
      shortTitle: examDate ? `${examDate}${timeOrShift ? ` • ${timeOrShift}` : ''}` : title,
      examDate,
      examTime,
      examYear,
      tier,
      shift: shiftNum,
      paperType,
      totalQuestions: questions.length,
      sectionCount: sections.length,
      durationMinutes: toPositiveInt(meta.duration_minutes, 60),
      sectionDurations: sanitizeSectionDurations(meta.section_durations),
      marksCorrect: toFiniteNumber(meta.marks_correct, MARKS_CORRECT),
      marksWrong: toFiniteNumber(meta.marks_wrong, MARKS_WRONG),
      baseRemoteUrl,
      addedAt: Date.now(),
      raw,
      assets: assetBlobs, // Plain object { 'diagrams/fig.png': Blob }
    };
  }

  async function importVirtualEntries(virtualEntries, fallbackLabel) {
    // Normalize & reject unsafe traversal paths
    const normalized = virtualEntries
      .map((item) => ({
        path: sanitizeRelativeAssetPath(item.path),
        blob: item.blob,
      }))
      .filter((item) => Boolean(item.path));

    const jsonEntries = normalized.filter((item) => {
      const lower = item.path.toLowerCase();
      return lower === 'questions.json' || lower.endsWith('/questions.json');
    });

    // Fallback if user dropped a single differently-named .json file
    if (!jsonEntries.length) {
      const singleJson = normalized.filter((item) => item.path.toLowerCase().endsWith('.json'));
      if (singleJson.length === 1) {
        jsonEntries.push(singleJson[0]);
      }
    }

    if (!jsonEntries.length) {
      throw new Error('No "questions.json" found in the selected folder or archive.');
    }

    const importedPapers = [];

    for (const qEntry of jsonEntries) {
      if (qEntry.blob && qEntry.blob.size > MAX_ZIP_ENTRY_BYTES) {
        throw new Error('questions.json exceeds maximum allowed size (20 MB).');
      }
      const text = await qEntry.blob.text();
      const raw = JSON.parse(text);
      const slashIdx = qEntry.path.lastIndexOf('/');
      const dirPrefix = slashIdx >= 0 ? qEntry.path.slice(0, slashIdx + 1) : '';

      // Derive paper ID from folder name or metadata
      const folderParts = dirPrefix.replace(/\/+$/, '').split('/').filter(Boolean);
      const folderName = folderParts.length ? folderParts[folderParts.length - 1] : '';
      const meta = raw.metadata || {};
      const derivedId =
        folderName ||
        (meta.paper_id ? slugify(meta.paper_id) : '') ||
        slugify(meta.title || `${meta.exam_name || fallbackLabel}_${meta.exam_date || ''}`);

      // Collect all assets under this paper's folder
      const assetBlobs = {};
      const assetLookupLower = {};
      for (const entry of normalized) {
        if (entry === qEntry) continue;
        if (dirPrefix && !entry.path.startsWith(dirPrefix)) continue;
        const rel = dirPrefix ? entry.path.slice(dirPrefix.length) : entry.path;
        if (!rel || rel.endsWith('.json')) continue;
        assetBlobs[rel] = entry.blob;
        assetLookupLower[rel.toLowerCase()] = rel;
      }

      // Normalize case differences if any diagram path differs in casing
      for (const q of raw.questions || []) {
        if (q.diagram && !assetBlobs[q.diagram]) {
          const match = assetLookupLower[String(q.diagram).toLowerCase()];
          if (match) q.diagram = match;
        }
        for (const opt of q.options || []) {
          if (opt && opt.diagram && !assetBlobs[opt.diagram]) {
            const match = assetLookupLower[String(opt.diagram).toLowerCase()];
            if (match) opt.diagram = match;
          }
        }
      }

      const record = buildPaperRecord(raw, derivedId, assetBlobs);
      await saveOrUpdateLibraryRecord(record);
      importedPapers.push(record);
    }

    return importedPapers;
  }

  function comparePaperEntries(a, b) {
    const dateCmp = (a.examDate || '9999-99-99').localeCompare(b.examDate || '9999-99-99');
    if (dateCmp !== 0) return dateCmp;
    const shiftA = a.shift != null ? Number(a.shift) : 99;
    const shiftB = b.shift != null ? Number(b.shift) : 99;
    if (shiftA !== shiftB) return shiftA - shiftB;
    return String(a.id || '').localeCompare(String(b.id || ''));
  }

  async function saveOrUpdateLibraryRecord(record) {
    // Revoke old blob URLs & invalidate normalized cache for this paper
    revokePaperBlobUrls(record.id);
    delete state.paperCache[record.id];

    const existingIdx = state.library.findIndex((p) => p.id === record.id);
    if (existingIdx >= 0) {
      state.library[existingIdx] = record;
    } else {
      state.library.push(record);
    }
    state.library.sort(comparePaperEntries);
    await dbSavePaper(record);
  }

  async function handleFileListImport(fileList, sourceLabel) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    showToast('Processing paper files in your browser...', 'info');

    try {
      const zipFiles = files.filter((f) => f.name.toLowerCase().endsWith('.zip'));
      const nonZipFiles = files.filter((f) => !f.name.toLowerCase().endsWith('.zip'));

      let totalImported = 0;

      for (const zf of zipFiles) {
        const buf = await zf.arrayBuffer();
        const entries = await extractZipEntries(buf);
        const added = await importVirtualEntries(entries, zf.name.replace(/\.zip$/i, ''));
        totalImported += added.length;
      }

      if (nonZipFiles.length) {
        const virtualEntries = nonZipFiles.map((f) => ({
          path: f.webkitRelativePath || f.name,
          blob: f,
        }));
        const added = await importVirtualEntries(virtualEntries, sourceLabel || 'paper');
        totalImported += added.length;
      }

      renderPapersGrid();
      renderScopeOptions();
      renderHfCatalog();
      renderHistoryTable();
      showToast(`Imported ${totalImported} paper${totalImported === 1 ? '' : 's'} into your browser library.`, 'success');
    } catch (err) {
      showToast(`Import failed: ${err.message}`, 'error');
    }
  }

  async function readDroppedEntry(entry, prefix = '') {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      return [{ path: `${prefix}${entry.name}`, file }];
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const children = [];
      // readEntries may return batches of 100
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        children.push(...batch);
      }
      const nested = [];
      for (const child of children) {
        nested.push(...(await readDroppedEntry(child, `${prefix}${entry.name}/`)));
      }
      return nested;
    }
    return [];
  }

  async function handleDropEvent(e) {
    e.preventDefault();
    const dt = e.dataTransfer;
    if (!dt) return;

    const items = Array.from(dt.items || []);
    const hasEntryApi = items.some((it) => typeof it.webkitGetAsEntry === 'function');

    if (hasEntryApi) {
      showToast('Reading dropped folder / archive...', 'info');
      try {
        const collected = [];
        for (const item of items) {
          const entry = item.webkitGetAsEntry();
          if (entry) {
            collected.push(...(await readDroppedEntry(entry, '')));
          }
        }
        const zipItems = collected.filter((c) => c.file.name.toLowerCase().endsWith('.zip') && !c.path.includes('/'));
        const otherItems = collected.filter((c) => !(c.file.name.toLowerCase().endsWith('.zip') && !c.path.includes('/')));

        let totalImported = 0;
        for (const zc of zipItems) {
          const entries = await extractZipEntries(await zc.file.arrayBuffer());
          const added = await importVirtualEntries(entries, zc.file.name.replace(/\.zip$/i, ''));
          totalImported += added.length;
        }
        if (otherItems.length) {
          const virtualEntries = otherItems.map((c) => ({ path: c.path, blob: c.file }));
          const added = await importVirtualEntries(virtualEntries, 'dropped_paper');
          totalImported += added.length;
        }
        renderPapersGrid();
        renderScopeOptions();
        renderHfCatalog();
        renderHistoryTable();
        showToast(`Imported ${totalImported} paper${totalImported === 1 ? '' : 's'} into your browser library.`, 'success');
      } catch (err) {
        showToast(`Import failed: ${err.message}`, 'error');
      }
      return;
    }

    if (dt.files && dt.files.length) {
      await handleFileListImport(dt.files, 'dropped_paper');
    }
  }

  function normalizeRemoteUrl(rawUrl) {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) return '';
    // Convert Hugging Face /blob/<rev>/ web URLs to /resolve/<rev>/ file URLs
    return trimmed.replace(
      /^(https:\/\/huggingface\.co\/(?:datasets\/)?[^/]+\/[^/]+)\/blob\/([^/]+\/.+)$/i,
      '$1/resolve/$2'
    );
  }

  function parseHfRepoSlug(input) {
    const val = (input || '').trim();
    if (!val) return '';
    let candidate = val;
    const urlMatch = val.match(/huggingface\.co\/datasets\/([^/]+\/[^/?#]+)/i);
    if (urlMatch) {
      candidate = urlMatch[1];
    }
    if (!HF_SLUG_RE.test(candidate)) return '';
    const [owner, repo] = candidate.split('/');
    if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return '';
    return candidate;
  }

  function showCatalogStatus(message, type = 'info', htmlLink = null) {
    const el = $('catalog-status');
    if (!el) return;
    if (!message) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.className = `import-status status-${type}`;
    el.innerHTML = htmlLink
      ? `${escapeHtml(message)} <a href="${escapeHtml(htmlLink.href)}" target="_blank" rel="noopener noreferrer" style="text-decoration:underline;font-weight:700;margin-left:6px;color:inherit;">${escapeHtml(htmlLink.label)}</a>`
      : escapeHtml(message);
    el.classList.remove('hidden');
  }

  async function fetchWithTimeout(url, timeoutMs = 10000) {
    if (typeof AbortController === 'undefined') {
      return fetch(url);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadHfCatalog(repoInput) {
    const slug = parseHfRepoSlug(repoInput);
    if (!slug) {
      showCatalogStatus('Enter a valid Hugging Face dataset repo (e.g. ramdaemon/ssc-chsl-mock-papers).', 'error');
      return;
    }

    state.hfRepo = slug;
    state.catalogLoading = true;
    localStorage.setItem(STORAGE_KEYS.HF_REPO, slug);
    $('hf-repo-input').value = slug;
    const openLink = $('hf-open-repo-link');
    openLink.href = `https://huggingface.co/datasets/${slug}`;
    openLink.classList.remove('hidden');

    renderPapersGrid();

    try {
      let papers = null;

      // 1. Try catalog.json via plain GET (resolve/main then raw/main)
      const catalogUrls = [
        `https://huggingface.co/datasets/${slug}/resolve/main/catalog.json`,
        `https://huggingface.co/datasets/${slug}/raw/main/catalog.json`,
      ];
      for (const catUrl of catalogUrls) {
        try {
          const catRes = await fetchWithTimeout(catUrl, 8000);
          if (catRes.ok) {
            const catData = await catRes.json();
            if (catData && Array.isArray(catData.papers)) {
              papers = catData.papers
                .filter((p) => p && typeof p === 'object' && p.id)
                .map((p) => {
                  const id = String(p.id);
                  const rawZipPath = p.zip_path ? String(p.zip_path) : `papers/${id}.zip`;
                  const safeZipPath = sanitizeRelativeAssetPath(rawZipPath);
                  if (!safeZipPath || !safeZipPath.toLowerCase().endsWith('.zip')) {
                    return null;
                  }
                  return {
                    id,
                    title: String(p.title || id),
                    exam_date: p.exam_date ? String(p.exam_date).trim() : '',
                    exam_time: p.exam_time ? String(p.exam_time).trim() : '',
                    exam_year: p.exam_year != null ? toPositiveInt(p.exam_year, null) : null,
                    tier: p.tier ? String(p.tier).trim() : '',
                    shift: p.shift != null ? toPositiveInt(p.shift, null) : null,
                    paper_type: p.paper_type ? String(p.paper_type).trim().toLowerCase() : 'official',
                    total_questions: toPositiveInt(p.total_questions, 100),
                    section_count: toPositiveInt(p.section_count, 4),
                    duration_minutes: toPositiveInt(p.duration_minutes, 60),
                    marks_correct: toFiniteNumber(p.marks_correct, MARKS_CORRECT),
                    marks_wrong: toFiniteNumber(p.marks_wrong, MARKS_WRONG),
                    size_bytes: toNonNegInt(p.size_bytes, 0),
                    zip_path: safeZipPath,
                  };
                })
                .filter(Boolean);
              break;
            }
          }
        } catch (_) {}
      }

      // 2. Fallback: query Hub tree API for .zip files under papers/ or root
      if (!papers) {
        const treePaths = ['papers', ''];
        for (const sub of treePaths) {
          const apiUrl = sub
            ? `https://huggingface.co/api/datasets/${slug}/tree/main/${sub}`
            : `https://huggingface.co/api/datasets/${slug}/tree/main`;
          try {
            const treeRes = await fetchWithTimeout(apiUrl, 8000);
            if (treeRes.ok) {
              const items = await treeRes.json();
              const zips = (items || []).filter(
                (it) => it.type === 'file' && String(it.path || '').toLowerCase().endsWith('.zip')
              );
              if (zips.length) {
                papers = zips
                  .map((it) => {
                    const safeZipPath = sanitizeRelativeAssetPath(it.path);
                    if (!safeZipPath) return null;
                    const fileName = safeZipPath.split('/').pop();
                    const id = fileName.replace(/\.zip$/i, '');
                    return {
                      id,
                      title: id.replace(/_/g, ' '),
                      exam_date: '',
                      exam_time: '',
                      total_questions: 100,
                      section_count: 4,
                      duration_minutes: 60,
                      marks_correct: MARKS_CORRECT,
                      marks_wrong: MARKS_WRONG,
                      size_bytes: toNonNegInt(it.size, 0),
                      zip_path: safeZipPath,
                    };
                  })
                  .filter(Boolean);
                break;
              }
            }
          } catch (_) {}
        }
      }

      state.catalogLoading = false;
      if (!papers || !papers.length) {
        state.hfCatalog = [];
        renderPapersGrid();
        showCatalogStatus('No paper packs found in this Hugging Face dataset.', 'error');
        return;
      }

      state.hfCatalog = papers;
      showCatalogStatus('');
      renderPapersGrid();
    } catch (err) {
      state.catalogLoading = false;
      renderPapersGrid();
      if (!state.library.length) {
        showCatalogStatus(
          'Could not reach Hugging Face catalog right now. You can open the dataset page or import a .zip manually.',
          'error',
          { href: `https://huggingface.co/datasets/${slug}`, label: 'Open Dataset ↗' }
        );
      }
    }
  }

  async function ensurePaperCached(paperId, btnEl) {
    if (state.library.some((p) => p.id === paperId)) {
      return true;
    }

    const remote = state.hfCatalog.find((p) => p.id === paperId);
    if (!remote || !state.hfRepo || !HF_SLUG_RE.test(state.hfRepo)) return false;

    const safeZipPath = sanitizeRelativeAssetPath(remote.zip_path);
    if (!safeZipPath || !safeZipPath.toLowerCase().endsWith('.zip')) {
      showCatalogStatus(`Invalid package path for "${remote.title}".`, 'error');
      return false;
    }

    const encodedZipPath = safeZipPath.split('/').map(encodeURIComponent).join('/');
    const zipUrl = `https://huggingface.co/datasets/${state.hfRepo}/resolve/main/${encodedZipPath}`;
    const downloadUrl = `${zipUrl}?download=true`;
    const origText = btnEl ? btnEl.textContent : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = 'Loading shift...';
    }

    showCatalogStatus('');
    try {
      const res = await fetchWithTimeout(zipUrl, 30000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const contentLen = Number(res.headers.get('content-length') || 0);
      if (Number.isFinite(contentLen) && contentLen > MAX_ZIP_FILE_BYTES) {
        throw new Error('Remote archive exceeds maximum allowed size (50 MB).');
      }
      const buf = await res.arrayBuffer();
      const entries = await extractZipEntries(buf);
      await importVirtualEntries(entries, remote.id);
      renderScopeOptions();
      renderHistoryTable();
      return true;
    } catch (err) {
      showCatalogStatus(
        `Couldn't auto-download "${remote.title}" (${err.message}).`,
        'error',
        { href: downloadUrl, label: 'Download .ZIP & drop in + Import ↗' }
      );
      openImportDrawer();
      return false;
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origText;
      }
    }
  }

  function renderHfCatalog() {
    // Unified grid renders both cached papers and remote catalog entries together
    renderPapersGrid();
  }

  async function handleUrlImport(rawUrl) {
    const trimmed = normalizeRemoteUrl(rawUrl);
    if (!trimmed) {
      showToast('Please paste a direct URL to a .zip or questions.json file.', 'error');
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(trimmed);
    } catch (_) {
      showToast('Invalid URL format.', 'error');
      return;
    }

    const isLocalHttp =
      parsedUrl.protocol === 'http:' &&
      (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1');
    if (parsedUrl.protocol !== 'https:' && !isLocalHttp) {
      showToast('Only HTTPS URLs (or localhost for local testing) are supported.', 'error');
      return;
    }

    showToast('Downloading paper from URL...', 'info');
    try {
      const res = await fetchWithTimeout(parsedUrl.href, 30000);
      if (!res.ok) throw new Error(`HTTP ${res.status} while fetching URL`);

      const contentLen = Number(res.headers.get('content-length') || 0);
      if (Number.isFinite(contentLen) && contentLen > MAX_ZIP_FILE_BYTES) {
        throw new Error('Remote file exceeds maximum allowed size (50 MB).');
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const isZip = parsedUrl.pathname.toLowerCase().endsWith('.zip') || contentType.includes('zip');

      if (isZip) {
        const buf = await res.arrayBuffer();
        const entries = await extractZipEntries(buf);
        const nameHint = parsedUrl.pathname.split('/').pop().replace(/\.zip$/i, '') || 'remote_paper';
        const added = await importVirtualEntries(entries, nameHint);
        renderPapersGrid();
        renderScopeOptions();
        renderHfCatalog();
        renderHistoryTable();
        showToast(`Imported ${added.length} paper${added.length === 1 ? '' : 's'} from ZIP URL.`, 'success');
      } else {
        const raw = await res.json();
        const folderHint = parsedUrl.pathname.split('/').slice(-2, -1)[0] || '';
        const meta = raw.metadata || {};
        const paperId =
          folderHint ||
          (meta.paper_id ? slugify(meta.paper_id) : '') ||
          slugify(meta.title || `${meta.exam_name || 'remote'}_${meta.exam_date || ''}`);
        const record = buildPaperRecord(raw, paperId, {}, parsedUrl.href);
        await saveOrUpdateLibraryRecord(record);
        renderPapersGrid();
        renderScopeOptions();
        renderHfCatalog();
        renderHistoryTable();
        showToast(`Imported "${record.title}" from URL.`, 'success');
      }
      $('url-import-input').value = '';
    } catch (err) {
      showToast(
        `Could not load from URL (${err.message}). If the host blocks browser CORS, download the file first and drop it here.`,
        'error'
      );
    }
  }

  // ==================== NORMALIZATION & BLOB URL RESOLUTION ====================
  function revokePaperBlobUrls(paperId) {
    const urls = state.blobUrlsByPaper[paperId];
    if (urls && urls.length) {
      urls.forEach((u) => URL.revokeObjectURL(u));
    }
    delete state.blobUrlsByPaper[paperId];
  }

  function resolveDiagramSource(record, relPath, urlBucket) {
    if (!relPath || typeof relPath !== 'string') return null;
    const trimmed = relPath.trim();
    if (!trimmed) return null;

    if (/^data:/i.test(trimmed)) {
      return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
    }

    if (/^https:\/\//i.test(trimmed)) {
      if (record.baseRemoteUrl) {
        try {
          if (new URL(trimmed).origin === new URL(record.baseRemoteUrl).origin) {
            return trimmed;
          }
        } catch (_) {}
      }
      return null;
    }

    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      return null;
    }

    const cleanRel = sanitizeRelativeAssetPath(trimmed);
    if (!cleanRel) return null;

    const blob = record.assets && record.assets[cleanRel];
    if (blob) {
      if (!isAllowedDiagramBlob(cleanRel, blob)) return null;
      const objUrl = URL.createObjectURL(blob);
      urlBucket.push(objUrl);
      return objUrl;
    }

    if (record.baseRemoteUrl && ALLOWED_RASTER_EXT_RE.test(cleanRel)) {
      try {
        const base = new URL(record.baseRemoteUrl);
        const resolved = new URL(cleanRel, base);
        if (resolved.origin === base.origin && (resolved.protocol === 'https:' || base.hostname === 'localhost' || base.hostname === '127.0.0.1')) {
          return resolved.href;
        }
      } catch (_) {}
    }

    return null;
  }

  function getNormalizedPaper(paperId) {
    if (state.paperCache[paperId]) {
      return state.paperCache[paperId];
    }

    const record = state.library.find((p) => p.id === paperId);
    if (!record) return null;

    const raw = record.raw;
    const meta = raw.metadata || {};
    const urlBucket = [];

    const questions = (raw.questions || []).map((q, idx) => {
      const normalizedOptions = (Array.isArray(q.options) ? q.options : []).map((opt, optIdx) => ({
        index: toPositiveInt(opt && opt.index, optIdx + 1),
        text: opt && opt.text != null ? String(opt.text) : null,
        diagram: resolveDiagramSource(record, opt && opt.diagram, urlBucket),
      }));

      const rawCorrect = toPositiveInt(q.correct_option, 1);
      const safeCorrect = [1, 2, 3, 4].includes(rawCorrect) ? rawCorrect : 1;

      return {
        uid: idx,
        sourceId: q.id != null ? String(q.id) : `q_${idx + 1}`,
        section: q.section ? String(q.section) : 'General',
        questionNumber: toPositiveInt(q.question_number, idx + 1),
        globalNumber: idx + 1,
        questionText: q.question_text != null ? String(q.question_text) : '',
        passage: q.passage != null ? String(q.passage) : null,
        diagram: resolveDiagramSource(record, q.diagram, urlBucket),
        diagramDescription: q.diagram_description != null ? String(q.diagram_description) : null,
        explanation: q.explanation != null ? String(q.explanation) : null,
        options: normalizedOptions,
        correctOption: safeCorrect,
      };
    });

    const sections = [];
    questions.forEach((q) => {
      if (!sections.includes(q.section)) sections.push(q.section);
    });

    state.blobUrlsByPaper[paperId] = urlBucket;

    const normalized = {
      id: String(record.id),
      title: String(record.title),
      shortTitle: String(record.shortTitle),
      examName: meta.exam_name ? String(meta.exam_name) : 'SSC CHSL Tier I',
      examDate: meta.exam_date ? String(meta.exam_date).trim() : 'N/A',
      examTime: meta.exam_time ? String(meta.exam_time).trim() : '',
      shift: meta.shift != null ? toPositiveInt(meta.shift, null) : null,
      tier: meta.tier ? String(meta.tier).trim() : '',
      paperType: meta.paper_type ? String(meta.paper_type).trim().toLowerCase() : 'official',
      durationMinutes: toPositiveInt(meta.duration_minutes, 60),
      sectionDurations: sanitizeSectionDurations(meta.section_durations),
      marksCorrect: toFiniteNumber(meta.marks_correct, MARKS_CORRECT),
      marksWrong: toFiniteNumber(meta.marks_wrong, MARKS_WRONG),
      sections,
      questions,
    };

    state.paperCache[paperId] = normalized;
    return normalized;
  }

  // ==================== STORAGE: HISTORY & ACTIVE ATTEMPT ====================
  function getHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.HISTORY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof item.paperId === 'string' &&
          Number.isFinite(Number(item.score)) &&
          Number.isFinite(Number(item.maxMarks)) &&
          Number.isFinite(Number(item.accuracy))
      );
    } catch (_) {
      return [];
    }
  }

  function saveToHistory(resultRecord) {
    const list = getHistory();
    list.unshift(resultRecord);
    localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(list.slice(0, 25)));
  }

  function getActiveAttempt() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.ACTIVE_ATTEMPT) || 'null');
      if (!parsed || typeof parsed !== 'object' || typeof parsed.paperId !== 'string') {
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function persistActiveAttempt() {
    if (!state.exam) return;
    const payload = {
      paperId: state.exam.paper.id,
      paperTitle: state.exam.paper.title,
      mode: state.exam.mode,
      scope: state.exam.scope,
      currentIndex: state.exam.currentIndex,
      remainingSeconds: state.exam.remainingSeconds,
      elapsedSeconds: state.exam.elapsedSeconds,
      totalSeconds: state.exam.totalSeconds,
      isSectionalTimed: Boolean(state.exam.isSectionalTimed),
      activeSectionIndex: state.exam.activeSectionIndex || 0,
      sectionRemaining: state.exam.sectionRemaining || null,
      sectionTotal: state.exam.sectionTotal || null,
      responses: state.exam.responses,
      savedAt: Date.now(),
    };
    try {
      localStorage.setItem(STORAGE_KEYS.ACTIVE_ATTEMPT, JSON.stringify(payload));
    } catch (_) {}
  }

  function clearActiveAttempt() {
    localStorage.removeItem(STORAGE_KEYS.ACTIVE_ATTEMPT);
  }

  // ==================== HOME VIEW RENDERING ====================
  async function initHome() {
    try {
      state.autoNext = localStorage.getItem(STORAGE_KEYS.AUTO_NEXT) === 'true';
      if ($('chk-auto-next')) $('chk-auto-next').checked = state.autoNext;

      const savedRepo = localStorage.getItem(STORAGE_KEYS.HF_REPO) || DEFAULT_HF_REPO;
      if (savedRepo) {
        $('hf-repo-input').value = savedRepo;
        loadHfCatalog(savedRepo);
      } else {
        renderPapersGrid();
      }

      renderScopeOptions();
      renderResumeBanner();
      renderHistoryTable();

      const stored = await dbGetAllPapers();
      state.library = stored.sort(comparePaperEntries);
      renderScopeOptions();
      renderResumeBanner();
      renderPapersGrid();
      renderHistoryTable();
    } catch (err) {
      showCatalogStatus(`Startup error: ${err.message}`, 'error');
    }
  }

  function renderScopeOptions() {
    const select = $('section-scope-select');
    const prev = state.selectedScope;
    const allSections = new Set([
      'English Language (Basic Knowledge)',
      'General Intelligence',
      'Quantitative Aptitude (Basic Arithmetic Skill)',
      'General Awareness',
    ]);
    state.library.forEach((p) => {
      const secs = (p.raw && p.raw.metadata && p.raw.metadata.sections) || [];
      secs.forEach((s) => allSections.add(s));
    });

    const opts = ['<option value="ALL">Full Paper (All Sections)</option>'];
    Array.from(allSections).forEach((sec) => {
      opts.push(`<option value="${escapeHtml(sec)}">Section: ${escapeHtml(shortSection(sec))}</option>`);
    });
    select.innerHTML = opts.join('');
    if (Array.from(allSections).includes(prev) || prev === 'ALL') {
      select.value = prev;
    } else {
      state.selectedScope = 'ALL';
      select.value = 'ALL';
    }
  }

  function renderResumeBanner() {
    const banner = $('resume-banner');
    const saved = getActiveAttempt();
    if (!saved) {
      banner.classList.add('hidden');
      return;
    }
    const answered = (saved.responses || []).filter((r) => r && r.answer !== null).length;
    const total = (saved.responses || []).length || 100;
    let clock;
    if (saved.mode === 'exam') {
      if (saved.isSectionalTimed && Array.isArray(saved.sectionRemaining)) {
        const sIdx = saved.activeSectionIndex || 0;
        const secRem = saved.sectionRemaining[sIdx] ?? saved.remainingSeconds ?? 0;
        clock = `Sec ${sIdx + 1}/${saved.sectionRemaining.length} (${formatClock(secRem)} left)`;
      } else {
        clock = `${formatClock(saved.remainingSeconds ?? 0)} left`;
      }
    } else {
      clock = `${formatClock(saved.elapsedSeconds ?? 0)} elapsed`;
    }

    $('resume-banner-title').textContent = saved.paperTitle || saved.paperId;
    $('resume-banner-meta').textContent = `${answered}/${total} answered • ${clock}`;
    banner.classList.remove('hidden');
  }

  function getUnifiedPapers() {
    const map = new Map();

    state.library.forEach((lib) => {
      const libMeta = (lib.raw && lib.raw.metadata) || {};
      map.set(lib.id, {
        id: lib.id,
        title: lib.title,
        examDate: lib.examDate || '',
        examTime: lib.examTime != null ? String(lib.examTime).trim() : '',
        shift: lib.shift != null ? lib.shift : (libMeta.shift != null ? toPositiveInt(libMeta.shift, null) : null),
        tier: lib.tier || (libMeta.tier ? String(libMeta.tier) : ''),
        paperType: lib.paperType || (libMeta.paper_type ? String(libMeta.paper_type).toLowerCase() : 'official'),
        totalQuestions: lib.totalQuestions,
        sectionCount: lib.sectionCount,
        durationMinutes: lib.durationMinutes,
        marksCorrect: lib.marksCorrect,
        marksWrong: lib.marksWrong,
        inLibrary: true,
        sizeBytes: 0,
      });
    });

    state.hfCatalog.forEach((remote) => {
      const existing = map.get(remote.id);
      if (existing) {
        existing.sizeBytes = remote.size_bytes || 0;
        if (remote.shift != null && existing.shift == null) existing.shift = remote.shift;
        if (remote.paper_type && !existing.paperType) existing.paperType = remote.paper_type;
        if (remote.exam_time && !existing.examTime) existing.examTime = remote.exam_time;
        return;
      }
      map.set(remote.id, {
        id: remote.id,
        title: remote.title,
        examDate: remote.exam_date || '',
        examTime: remote.exam_time || '',
        shift: remote.shift != null ? remote.shift : null,
        tier: remote.tier || '',
        paperType: remote.paper_type || 'official',
        totalQuestions: remote.total_questions || 100,
        sectionCount: remote.section_count || 4,
        durationMinutes: remote.duration_minutes || 60,
        marksCorrect: remote.marks_correct != null ? remote.marks_correct : MARKS_CORRECT,
        marksWrong: remote.marks_wrong != null ? remote.marks_wrong : MARKS_WRONG,
        inLibrary: false,
        sizeBytes: remote.size_bytes || 0,
      });
    });

    return Array.from(map.values()).sort(comparePaperEntries);
  }

  function renderPapersGrid() {
    const grid = $('papers-grid');
    const emptyEl = $('library-empty');
    const clearLibBtn = $('btn-clear-library');
    const history = getHistory();
    const activeSaved = getActiveAttempt();

    const unified = getUnifiedPapers();
    const query = state.paperSearch.trim().toLowerCase();
    const filtered = unified.filter(
      (p) =>
        !query ||
        (p.title || '').toLowerCase().includes(query) ||
        (p.id || '').toLowerCase().includes(query) ||
        (p.examDate || '').toLowerCase().includes(query) ||
        (p.examTime || '').toLowerCase().includes(query) ||
        (p.paperType || '').toLowerCase().includes(query) ||
        (p.shift != null && `shift ${p.shift}`.includes(query))
    );

    $('papers-count-badge').textContent = state.catalogLoading && !unified.length
      ? 'Loading shifts...'
      : `${filtered.length} Test${filtered.length === 1 ? '' : 's'}`;
    clearLibBtn.classList.toggle('hidden', state.library.length === 0);

    if (state.catalogLoading && !unified.length) {
      emptyEl.classList.add('hidden');
      grid.innerHTML = '<div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div>';
      return;
    }

    if (!filtered.length) {
      grid.innerHTML = '';
      emptyEl.classList.remove('hidden');
      return;
    }

    emptyEl.classList.add('hidden');

    const cardsHtml = filtered.map((entry) => {
      const paperAttempts = history.filter((h) => h.paperId === entry.id);
      const bestScore = paperAttempts.length
        ? Math.max(...paperAttempts.map((a) => Number(a.score) || 0))
        : null;
      const canResume = activeSaved && activeSaved.paperId === entry.id;
      const totalQ = toPositiveInt(entry.totalQuestions, 100);
      const durMin = toPositiveInt(entry.durationMinutes, 60);
      const marksCorrect = toFiniteNumber(entry.marksCorrect, MARKS_CORRECT);
      const maxMarks = totalQ * marksCorrect;

      const timeOrShiftLabel = entry.examTime || (entry.shift != null ? `Shift ${entry.shift}` : '');

      return `
        <article class="paper-card">
          <div class="paper-card-top">
            <div class="paper-date-row">
              <span>${escapeHtml(entry.examDate || 'Practice Shift')}${timeOrShiftLabel ? ` &bull; ${escapeHtml(timeOrShiftLabel)}` : ''}</span>
              <div class="paper-card-badges">
                ${entry.paperType === 'similar' ? '<span class="pill-tag">Similar</span>' : ''}
                ${
                  entry.inLibrary
                    ? '<span class="pill-tag pill-saved">Saved Offline ✓</span>'
                    : `<span class="pill-tag">${escapeHtml(totalQ)} Qs</span>`
                }
                ${
                  entry.inLibrary
                    ? `<button type="button" class="btn-icon-remove" data-action="remove" data-paper-id="${escapeHtml(entry.id)}" title="Remove offline copy">&times;</button>`
                    : ''
                }
              </div>
            </div>
            <h3>${escapeHtml(entry.title).replace(/(Tier-[IV]+|\(Shift\s+\d+\)|\(S\d+\))/gi, '<span class="nowrap">$1</span>')}</h3>
            <div class="paper-meta-list">
              <span class="meta-pill">${escapeHtml(totalQ)} Qs</span>
              <span class="meta-pill">${escapeHtml(durMin)} Mins</span>
              <span class="meta-pill">${escapeHtml(maxMarks)} Marks</span>
            </div>
          </div>

          ${
            paperAttempts.length
              ? `<div class="paper-card-stats">
                   <span>Attempts: <strong>${paperAttempts.length}</strong></span>
                   <span>Best: <strong>${bestScore.toFixed(1)} / ${maxMarks}</strong></span>
                 </div>`
              : ''
          }

          <div class="paper-card-actions">
            ${
              canResume
                ? `<button type="button" class="btn btn-amber" data-action="resume" data-paper-id="${escapeHtml(entry.id)}">Resume</button>`
                : ''
            }
            <button type="button" class="btn btn-primary" data-action="start" data-paper-id="${escapeHtml(entry.id)}">
              ${canResume ? 'Start Fresh' : 'Start Test &rarr;'}
            </button>
          </div>
        </article>
      `;
    });

    grid.innerHTML = cardsHtml.join('');

    grid.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const paperId = btn.getAttribute('data-paper-id');
        const action = btn.getAttribute('data-action');
        if (action === 'resume') {
          await resumeSavedAttempt(paperId, btn);
        } else if (action === 'remove') {
          await removePaperFromLibrary(paperId);
        } else {
          await startPaperNow(paperId, btn);
        }
      });
    });
  }

  async function removePaperFromLibrary(paperId) {
    revokePaperBlobUrls(paperId);
    delete state.paperCache[paperId];
    state.library = state.library.filter((p) => p.id !== paperId);
    const active = getActiveAttempt();
    if (active && active.paperId === paperId) clearActiveAttempt();
    await dbDeletePaper(paperId);
    renderScopeOptions();
    renderResumeBanner();
    renderPapersGrid();
  }

  function renderHistoryTable() {
    const history = getHistory();
    const sec = $('history-section');
    const tbody = $('history-tbody');

    if (!history.length) {
      sec.classList.add('hidden');
      return;
    }

    sec.classList.remove('hidden');
    tbody.innerHTML = history
      .map((item, idx) => {
        const dateStr = new Date(item.completedAt).toLocaleString(undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        });
        const scopeLabel = item.scope === 'ALL' ? 'Full Paper' : shortSection(String(item.scope || ''));
        const hasPaperInLib = state.library.some((p) => p.id === item.paperId);
        const modeLabel = String(item.mode || 'exam').toUpperCase();
        const scoreVal = Number(item.score || 0).toFixed(1);
        const maxMarksVal = escapeHtml(item.maxMarks);
        const accVal = Number(item.accuracy || 0).toFixed(1);
        return `
          <tr>
            <td><strong>${escapeHtml(item.paperTitle || item.paperId)}</strong></td>
            <td>${escapeHtml(modeLabel)} &bull; ${escapeHtml(scopeLabel)}</td>
            <td><strong>${scoreVal}</strong> / ${maxMarksVal}</td>
            <td>${accVal}%</td>
            <td>${formatClock(item.timeTakenSeconds || 0)}</td>
            <td>${escapeHtml(dateStr)}</td>
            <td>
              <button type="button" class="btn btn-outline btn-sm" data-history-idx="${idx}" ${
          hasPaperInLib ? '' : 'disabled title="Re-import this paper to review questions"'
        }>Review</button>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('button[data-history-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-history-idx'));
        openSavedHistoryReview(history[idx]);
      });
    });
  }

  // ==================== INSTANT 1-CLICK START / RESUME ====================
  function buildScopedPaper(fullPaper, scope) {
    if (scope === 'ALL') return fullPaper;
    const filtered = fullPaper.questions
      .filter((q) => q.section === scope)
      .map((q, idx) => ({ ...q, globalNumber: idx + 1 }));
    return {
      ...fullPaper,
      sections: [scope],
      questions: filtered,
    };
  }

  function buildSectionTimerPlan(scopedPaper, fullPaper, mode, scope) {
    const fullMinutes = scopedPaper.durationMinutes || 60;
    const fullSectionCount = Math.max(1, (fullPaper && fullPaper.sections.length) || scopedPaper.sections.length || 4);
    const isSectionalTimed = mode === 'exam' && scopedPaper.sections.length > 1;

    const sectionTotal = scopedPaper.sections.map((sec) => {
      if (scopedPaper.sectionDurations && scopedPaper.sectionDurations[sec] != null) {
        return Math.max(60, Math.round(Number(scopedPaper.sectionDurations[sec]) * 60));
      }
      if (scope === 'ALL') {
        return Math.max(60, Math.round((fullMinutes * 60) / Math.max(1, scopedPaper.sections.length)));
      }
      return Math.max(60, Math.round((fullMinutes * 60) / fullSectionCount));
    });

    return {
      isSectionalTimed,
      sectionTotal,
      totalSeconds: sectionTotal.reduce((acc, s) => acc + s, 0),
    };
  }

  function getSectionBounds(sectionIdx) {
    if (!state.exam) return { startIdx: 0, endIdx: 0, sectionName: '' };
    const sections = state.exam.paper.sections;
    const clamped = Math.max(0, Math.min(sectionIdx, sections.length - 1));
    const sectionName = sections[clamped];
    let startIdx = -1;
    let endIdx = -1;
    state.exam.paper.questions.forEach((q, i) => {
      if (q.section === sectionName) {
        if (startIdx === -1) startIdx = i;
        endIdx = i;
      }
    });
    if (startIdx === -1) return { startIdx: 0, endIdx: 0, sectionName };
    return { startIdx, endIdx, sectionName };
  }

  async function startPaperNow(paperId, btnEl) {
    const ok = await ensurePaperCached(paperId, btnEl);
    if (!ok) return;

    const fullPaper = getNormalizedPaper(paperId);
    if (!fullPaper) return;

    const scopedPaper = buildScopedPaper(fullPaper, state.selectedScope);
    if (!scopedPaper.questions.length) {
      alert(`This paper has no questions in "${state.selectedScope}". Switch Paper Scope to Full Paper.`);
      return;
    }

    const mode = state.selectedMode;
    const scope = state.selectedScope;
    const plan = buildSectionTimerPlan(scopedPaper, fullPaper, mode, scope);

    const responses = scopedPaper.questions.map(() => ({
      answer: null,
      marked: false,
      visited: false,
      timeSpent: 0,
      checkedInPractice: false,
    }));

    startExamSession({
      paper: scopedPaper,
      mode,
      scope,
      isSectionalTimed: plan.isSectionalTimed,
      activeSectionIndex: 0,
      sectionTotal: plan.sectionTotal,
      sectionRemaining: [...plan.sectionTotal],
      currentIndex: 0,
      remainingSeconds: plan.isSectionalTimed ? plan.sectionTotal[0] : plan.totalSeconds,
      elapsedSeconds: 0,
      totalSeconds: plan.totalSeconds,
      responses,
    });
  }

  async function resumeSavedAttempt(paperId, btnEl) {
    const saved = getActiveAttempt();
    if (!saved || saved.paperId !== paperId) return;
    const ok = await ensurePaperCached(paperId, btnEl);
    if (!ok) return;

    const fullPaper = getNormalizedPaper(paperId);
    if (!fullPaper) return;
    const scopedPaper = buildScopedPaper(fullPaper, saved.scope || 'ALL');
    const mode = saved.mode || 'exam';
    const scope = saved.scope || 'ALL';
    const plan = buildSectionTimerPlan(scopedPaper, fullPaper, mode, scope);

    const isSectionalTimed =
      typeof saved.isSectionalTimed === 'boolean' ? saved.isSectionalTimed : plan.isSectionalTimed;
    const activeSectionIndex = Math.max(
      0,
      Math.min(saved.activeSectionIndex || 0, scopedPaper.sections.length - 1)
    );
    const sectionTotal =
      Array.isArray(saved.sectionTotal) && saved.sectionTotal.length === scopedPaper.sections.length
        ? saved.sectionTotal
        : plan.sectionTotal;
    const sectionRemaining =
      Array.isArray(saved.sectionRemaining) && saved.sectionRemaining.length === scopedPaper.sections.length
        ? saved.sectionRemaining
        : [...sectionTotal];

    startExamSession({
      paper: scopedPaper,
      mode,
      scope,
      isSectionalTimed,
      activeSectionIndex,
      sectionTotal,
      sectionRemaining,
      currentIndex: Math.min(saved.currentIndex || 0, scopedPaper.questions.length - 1),
      remainingSeconds: isSectionalTimed
        ? sectionRemaining[activeSectionIndex]
        : (saved.remainingSeconds ?? plan.totalSeconds),
      elapsedSeconds: saved.elapsedSeconds || 0,
      totalSeconds: saved.totalSeconds || plan.totalSeconds,
      responses: saved.responses,
    });
  }

  function exitExamToHome() {
    if (state.exam) {
      persistActiveAttempt();
      stopTimer();
      state.exam = null;
    }
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    renderResumeBanner();
    renderPapersGrid();
    switchView('view-home');
  }

  function startExamSession(session) {
    stopTimer();
    state.exam = {
      ...session,
      isPaused: false,
    };

    state.exam.responses[state.exam.currentIndex].visited = true;

    $('exam-header-title').textContent = state.exam.paper.shortTitle || state.exam.paper.title;
    $('exam-mode-pill').textContent =
      state.exam.mode === 'exam'
        ? (state.exam.isSectionalTimed ? 'Exam • Sectional Timer' : 'Exam Mode')
        : 'Practice Mode';
    $('btn-check-answer').classList.toggle('hidden', state.exam.mode !== 'practice');
    $('pause-overlay').classList.add('hidden');
    $('exam-section-notice').classList.add('hidden');
    $('btn-pause-timer').textContent = 'Pause';

    renderSectionTabs();
    renderCurrentQuestion();
    renderPalette();
    updateTimerDisplay();
    startTimer();
    persistActiveAttempt();
    switchView('view-exam');
  }

  // ==================== TIMER ====================
  function startTimer() {
    stopTimer();
    state.timerInterval = setInterval(() => {
      if (!state.exam || state.exam.isPaused) return;

      const curResp = state.exam.responses[state.exam.currentIndex];
      if (curResp) curResp.timeSpent += 1;

      state.exam.elapsedSeconds += 1;

      if (state.exam.mode === 'exam') {
        if (state.exam.isSectionalTimed) {
          const sIdx = state.exam.activeSectionIndex;
          const nextRem = Math.max(0, (state.exam.sectionRemaining[sIdx] ?? 0) - 1);
          state.exam.sectionRemaining[sIdx] = nextRem;
          state.exam.remainingSeconds = nextRem;
          updateTimerDisplay();

          if (nextRem <= 0) {
            if (sIdx < state.exam.paper.sections.length - 1) {
              advanceToNextSection(true);
            } else {
              stopTimer();
              finalizeAndSubmit(true);
            }
            return;
          }
        } else {
          state.exam.remainingSeconds = Math.max(0, state.exam.remainingSeconds - 1);
          updateTimerDisplay();
          if (state.exam.remainingSeconds <= 0) {
            stopTimer();
            finalizeAndSubmit(true);
            return;
          }
        }
      } else {
        updateTimerDisplay();
      }

      $('q-time-spent').textContent = `⏱ ${formatClock(curResp ? curResp.timeSpent : 0)}`;

      if (state.exam.elapsedSeconds % 5 === 0) {
        persistActiveAttempt();
      }
    }, 1000);
  }

  function stopTimer() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
    if (state.autoNextTimer) {
      clearTimeout(state.autoNextTimer);
      state.autoNextTimer = null;
    }
  }

  function updateTimerDisplay() {
    if (!state.exam) return;
    const box = $('timer-box');
    const disp = $('timer-display');
    const labelEl = $('timer-label');
    box.classList.remove('warning', 'critical');

    if (state.exam.mode === 'exam') {
      const rem = state.exam.isSectionalTimed
        ? state.exam.sectionRemaining[state.exam.activeSectionIndex]
        : state.exam.remainingSeconds;
      if (state.exam.isSectionalTimed) {
        labelEl.textContent = `Sec ${state.exam.activeSectionIndex + 1}/${state.exam.paper.sections.length}`;
      } else {
        labelEl.textContent = 'Time Left';
      }
      disp.textContent = formatClock(rem);
      if (rem <= 60) box.classList.add('critical');
      else if (rem <= 180) box.classList.add('warning');
    } else {
      labelEl.textContent = 'Elapsed';
      disp.textContent = formatClock(state.exam.elapsedSeconds);
    }
  }

  function togglePause() {
    if (!state.exam) return;
    state.exam.isPaused = !state.exam.isPaused;
    $('pause-overlay').classList.toggle('hidden', !state.exam.isPaused);
    $('btn-pause-timer').textContent = state.exam.isPaused ? 'Resume' : 'Pause';
    persistActiveAttempt();
  }

  // ==================== QUESTION STATUS & NAVIGATION ====================
  function getQuestionPaletteState(idx) {
    const r = state.exam.responses[idx];
    if (!r || !r.visited) return 'not-visited';
    if (r.marked && r.answer !== null) return 'answered-marked';
    if (r.marked && r.answer === null) return 'marked';
    if (r.answer !== null) return 'answered';
    return 'not-answered';
  }

  function goToQuestion(idx) {
    if (!state.exam) return;
    const total = state.exam.paper.questions.length;
    if (idx < 0 || idx >= total) return;

    if (state.exam.isSectionalTimed) {
      const { startIdx, endIdx } = getSectionBounds(state.exam.activeSectionIndex);
      if (idx < startIdx || idx > endIdx) return;
    }

    state.exam.currentIndex = idx;
    state.exam.responses[idx].visited = true;

    renderSectionTabs();
    renderCurrentQuestion();
    renderPalette();
    persistActiveAttempt();
    $('question-scroll-body').scrollTop = 0;
    closeMobilePalette();
  }

  function openMobilePalette() {
    $('palette-sidebar').classList.add('open');
    const backdrop = $('palette-backdrop');
    if (backdrop) backdrop.classList.remove('hidden');
  }

  function closeMobilePalette() {
    $('palette-sidebar').classList.remove('open');
    const backdrop = $('palette-backdrop');
    if (backdrop) backdrop.classList.add('hidden');
  }

  function switchSection(sectionName) {
    if (!state.exam) return;
    if (state.exam.isSectionalTimed) {
      const activeSec = state.exam.paper.sections[state.exam.activeSectionIndex];
      if (sectionName !== activeSec) return;
    }
    const firstIdx = state.exam.paper.questions.findIndex((q) => q.section === sectionName);
    if (firstIdx !== -1) goToQuestion(firstIdx);
  }

  function showSectionNotice(msg) {
    const notice = $('exam-section-notice');
    if (!notice) return;
    notice.innerHTML = `<span>${escapeHtml(msg)}</span><button type="button" class="btn btn-ghost btn-sm" aria-label="Dismiss notice">&times;</button>`;
    notice.classList.remove('hidden');
    const dismissBtn = notice.querySelector('button');
    if (dismissBtn) {
      dismissBtn.addEventListener('click', () => notice.classList.add('hidden'));
    }
  }

  function openNextSectionModal() {
    if (!state.exam || !state.exam.isSectionalTimed) return;
    const sIdx = state.exam.activeSectionIndex;
    const sections = state.exam.paper.sections;
    if (sIdx >= sections.length - 1) return;

    const { startIdx, endIdx, sectionName } = getSectionBounds(sIdx);
    const totalInSec = endIdx - startIdx + 1;
    let answeredInSec = 0;
    for (let i = startIdx; i <= endIdx; i += 1) {
      if (state.exam.responses[i].answer !== null) answeredInSec += 1;
    }

    const remLeft = state.exam.sectionRemaining[sIdx] ?? 0;
    const nextName = shortSection(sections[sIdx + 1]);
    const nextDur = formatClock(state.exam.sectionTotal[sIdx + 1] ?? 900);

    $('next-section-msg').innerHTML =
      `You have answered <strong>${answeredInSec} of ${totalInSec}</strong> questions in <strong>${escapeHtml(
        shortSection(sectionName)
      )}</strong>.<br><br>Unused time (<strong>${formatClock(
        remLeft
      )}</strong>) will <strong>not</strong> carry over, and you cannot return to this section once you start <strong>${escapeHtml(
        nextName
      )} (${nextDur})</strong>.`;
    $('modal-next-section').classList.remove('hidden');
  }

  function advanceToNextSection(autoExpired = false) {
    if (!state.exam || !state.exam.isSectionalTimed) return;
    const prevIdx = state.exam.activeSectionIndex;
    const sections = state.exam.paper.sections;
    if (prevIdx >= sections.length - 1) return;

    if (state.autoNextTimer) {
      clearTimeout(state.autoNextTimer);
      state.autoNextTimer = null;
    }
    $('modal-next-section').classList.add('hidden');
    $('modal-qpaper').classList.add('hidden');

    const prevName = shortSection(sections[prevIdx]);
    const nextIdx = prevIdx + 1;
    state.exam.activeSectionIndex = nextIdx;
    // Start next section with its own full untouched allocation (zero carryover)
    const nextAlloc = state.exam.sectionTotal[nextIdx];
    state.exam.sectionRemaining[nextIdx] = nextAlloc;
    state.exam.remainingSeconds = nextAlloc;

    const { startIdx, sectionName } = getSectionBounds(nextIdx);
    state.exam.currentIndex = startIdx;
    state.exam.responses[startIdx].visited = true;

    renderSectionTabs();
    renderCurrentQuestion();
    renderPalette();
    updateTimerDisplay();
    persistActiveAttempt();
    $('question-scroll-body').scrollTop = 0;

    if (autoExpired) {
      showSectionNotice(
        `⏰ Time expired for ${prevName}. Unused time does not carry over — now in ${shortSection(
          sectionName
        )} (${formatClock(nextAlloc)}).`
      );
    } else {
      showSectionNotice(
        `Locked ${prevName}. Started ${shortSection(sectionName)} with ${formatClock(nextAlloc)}.`
      );
    }
  }

  function selectOption(optIndex) {
    if (!state.exam) return;
    if (state.autoNextTimer) {
      clearTimeout(state.autoNextTimer);
      state.autoNextTimer = null;
    }

    const resp = state.exam.responses[state.exam.currentIndex];
    resp.answer = optIndex;
    resp.visited = true;
    resp.checkedInPractice = false;
    renderCurrentQuestion();
    renderSectionTabs();
    renderPalette();
    persistActiveAttempt();

    const maxBound = state.exam.isSectionalTimed
      ? getSectionBounds(state.exam.activeSectionIndex).endIdx
      : state.exam.paper.questions.length - 1;

    if (
      state.autoNext &&
      state.exam.mode === 'exam' &&
      state.exam.currentIndex < maxBound
    ) {
      state.autoNextTimer = setTimeout(() => {
        state.autoNextTimer = null;
        if (state.exam) saveAndNext();
      }, 180);
    }
  }

  function clearResponse() {
    if (!state.exam) return;
    const resp = state.exam.responses[state.exam.currentIndex];
    resp.answer = null;
    resp.marked = false;
    resp.checkedInPractice = false;
    renderCurrentQuestion();
    renderSectionTabs();
    renderPalette();
    persistActiveAttempt();
  }

  function saveAndNext() {
    if (!state.exam) return;
    const idx = state.exam.currentIndex;
    const resp = state.exam.responses[idx];
    if (resp.answer !== null) resp.marked = false;

    if (state.exam.isSectionalTimed) {
      const { endIdx } = getSectionBounds(state.exam.activeSectionIndex);
      if (idx < endIdx) {
        goToQuestion(idx + 1);
      } else if (state.exam.activeSectionIndex < state.exam.paper.sections.length - 1) {
        renderSectionTabs();
        renderPalette();
        openNextSectionModal();
      } else {
        renderSectionTabs();
        renderPalette();
        openSubmitModal();
      }
      return;
    }

    const total = state.exam.paper.questions.length;
    if (idx < total - 1) {
      goToQuestion(idx + 1);
    } else {
      renderSectionTabs();
      renderPalette();
      openSubmitModal();
    }
  }

  function markForReviewAndNext() {
    if (!state.exam) return;
    const idx = state.exam.currentIndex;
    state.exam.responses[idx].marked = true;
    state.exam.responses[idx].visited = true;

    const endBound = state.exam.isSectionalTimed
      ? getSectionBounds(state.exam.activeSectionIndex).endIdx
      : state.exam.paper.questions.length - 1;

    if (idx < endBound) {
      goToQuestion(idx + 1);
    } else {
      renderSectionTabs();
      renderPalette();
    }
  }

  function checkPracticeAnswer() {
    if (!state.exam || state.exam.mode !== 'practice') return;
    const resp = state.exam.responses[state.exam.currentIndex];
    resp.checkedInPractice = true;
    renderPracticeFeedback();
  }

  // ==================== RENDERING ACTIVE EXAM ====================
  function renderSectionTabs() {
    const container = $('section-tabs');
    const currentQ = state.exam.paper.questions[state.exam.currentIndex];
    const isSectional = Boolean(state.exam.isSectionalTimed);
    const activeSecIdx = state.exam.activeSectionIndex || 0;

    container.innerHTML = state.exam.paper.sections
      .map((secName, sIdx) => {
        const secIndices = [];
        state.exam.paper.questions.forEach((q, i) => {
          if (q.section === secName) secIndices.push(i);
        });
        const answeredCount = secIndices.filter(
          (i) => state.exam.responses[i].answer !== null
        ).length;

        const isActive = isSectional ? sIdx === activeSecIdx : currentQ.section === secName;
        const isPast = isSectional && sIdx < activeSecIdx;
        const isFuture = isSectional && sIdx > activeSecIdx;
        const locked = isPast || isFuture;

        let prefix = '';
        let badge = `${answeredCount}/${secIndices.length}`;
        if (isPast) {
          prefix = '✓ ';
        } else if (isFuture) {
          prefix = '🔒 ';
          badge = formatClock(state.exam.sectionTotal[sIdx] ?? 900);
        }

        return `
          <button
            type="button"
            class="section-tab ${isActive ? 'active' : ''} ${locked ? 'locked' : ''} ${isPast ? 'completed-sec' : ''}"
            data-section="${escapeHtml(secName)}"
            ${locked ? 'disabled title="Section locked (cannot switch or revisit sections)"' : ''}
          >
            <span>${prefix}${escapeHtml(shortSection(secName))}</span>
            <span class="sec-count">${badge}</span>
          </button>
        `;
      })
      .join('');

    container.querySelectorAll('.section-tab:not(:disabled)').forEach((btn) => {
      btn.addEventListener('click', () => switchSection(btn.getAttribute('data-section')));
    });
  }

  function renderCurrentQuestion() {
    const idx = state.exam.currentIndex;
    const q = state.exam.paper.questions[idx];
    const resp = state.exam.responses[idx];
    const total = state.exam.paper.questions.length;

    $('q-number-label').textContent = `Question No. ${q.questionNumber}`;
    $('q-global-label').textContent = `(#${q.globalNumber} of ${total})`;
    $('q-section-chip').textContent = shortSection(q.section);
    $('q-time-spent').textContent = `⏱ ${formatClock(resp.timeSpent)}`;

    const marksPos = $('marking-pos-badge');
    const marksNeg = $('marking-neg-badge');
    if (marksPos) marksPos.textContent = `+${state.exam.paper.marksCorrect}`;
    if (marksNeg) marksNeg.textContent = `−${state.exam.paper.marksWrong}`;

    const passageContainer = $('passage-container');
    if (q.passage) {
      passageContainer.classList.remove('hidden');
      $('passage-text').innerHTML = formatPassageHtml(q.passage);
    } else {
      passageContainer.classList.add('hidden');
    }

    $('question-text').textContent = q.questionText;

    const diagWrap = $('question-diagram-wrap');
    const diagImg = $('question-diagram-img');
    if (q.diagram) {
      diagWrap.classList.remove('hidden');
      diagImg.src = q.diagram;
    } else {
      diagWrap.classList.add('hidden');
      diagImg.removeAttribute('src');
    }

    const letters = ['A', 'B', 'C', 'D'];
    const optionsEl = $('options-list');
    optionsEl.innerHTML = q.options
      .map((opt, oIdx) => {
        const isSelected = resp.answer === opt.index;
        const safeOptIdx = escapeHtml(opt.index);
        const safeOptLetter = escapeHtml(letters[oIdx] || opt.index);
        const textHtml = opt.text ? `<span>${escapeHtml(opt.text)}</span>` : '';
        const imgHtml = opt.diagram
          ? `<div class="option-diagram-wrap"><img class="option-diagram-img" src="${escapeHtml(opt.diagram)}" alt="Option ${safeOptIdx}" /></div>`
          : '';

        return `
          <button type="button" class="option-card ${isSelected ? 'selected' : ''}" data-opt-index="${safeOptIdx}" role="radio" aria-checked="${isSelected}">
            <span class="option-index">${safeOptLetter}</span>
            <div class="option-body">
              ${textHtml}
              ${imgHtml}
            </div>
            <span class="option-kbd">${safeOptIdx}</span>
          </button>
        `;
      })
      .join('');

    optionsEl.querySelectorAll('.option-card').forEach((card) => {
      card.addEventListener('click', () => {
        selectOption(Number(card.getAttribute('data-opt-index')));
      });
    });

    const minBound = state.exam.isSectionalTimed
      ? getSectionBounds(state.exam.activeSectionIndex).startIdx
      : 0;
    const maxBound = state.exam.isSectionalTimed
      ? getSectionBounds(state.exam.activeSectionIndex).endIdx
      : total - 1;
    const hasNextSection =
      state.exam.isSectionalTimed &&
      state.exam.activeSectionIndex < state.exam.paper.sections.length - 1;

    $('btn-prev-q').disabled = idx <= minBound;
    $('btn-next-section').classList.toggle('hidden', !hasNextSection);

    if (idx >= maxBound) {
      $('btn-save-next').textContent = hasNextSection ? 'Finish Section →' : 'Save & Finish';
    } else {
      $('btn-save-next').textContent = 'Save & Next →';
    }

    renderPracticeFeedback();
  }

  function renderPracticeFeedback() {
    const box = $('practice-feedback');
    if (!state.exam || state.exam.mode !== 'practice') {
      box.classList.add('hidden');
      return;
    }

    const q = state.exam.paper.questions[state.exam.currentIndex];
    const resp = state.exam.responses[state.exam.currentIndex];
    if (!resp.checkedInPractice) {
      box.classList.add('hidden');
      return;
    }

    const correctOpt = q.options.find((o) => o.index === q.correctOption);
    const correctLabel = `Option ${q.correctOption}${correctOpt && correctOpt.text ? ` (${correctOpt.text})` : ''}`;

    const noteText = q.explanation || q.diagramDescription;
    box.classList.remove('hidden', 'correct', 'wrong');
    if (resp.answer === q.correctOption) {
      box.classList.add('correct');
      box.innerHTML = `<strong>Correct!</strong> ${escapeHtml(correctLabel)} is the right answer.${
        noteText ? `<br><small>${escapeHtml(noteText)}</small>` : ''
      }`;
    } else {
      box.classList.add('wrong');
      const userMsg = resp.answer === null ? 'Not attempted.' : `You chose Option ${resp.answer}.`;
      box.innerHTML = `<strong>Incorrect.</strong> ${escapeHtml(userMsg)} Correct answer: <strong>${escapeHtml(
        correctLabel
      )}</strong>.${
        noteText ? `<br><small>${escapeHtml(noteText)}</small>` : ''
      }`;
    }
  }

  function renderPalette() {
    const questions = state.exam.paper.questions;
    const currentQ = questions[state.exam.currentIndex];

    const counts = {
      answered: 0,
      'not-answered': 0,
      'not-visited': 0,
      marked: 0,
      'answered-marked': 0,
    };

    questions.forEach((_, idx) => {
      counts[getQuestionPaletteState(idx)] += 1;
    });

    $('count-answered').textContent = counts.answered;
    $('count-not-answered').textContent = counts['not-answered'];
    $('count-not-visited').textContent = counts['not-visited'];
    $('count-marked').textContent = counts.marked;
    $('count-answered-marked').textContent = counts['answered-marked'];

    $('palette-section-title').textContent = shortSection(currentQ.section);

    const grid = $('palette-grid');
    const sectionItems = [];
    questions.forEach((q, idx) => {
      if (q.section === currentQ.section) {
        sectionItems.push({ q, idx });
      }
    });

    grid.innerHTML = sectionItems
      .map(({ q, idx }) => {
        const st = getQuestionPaletteState(idx);
        const isCurrent = idx === state.exam.currentIndex;
        const safeQNum = escapeHtml(q.questionNumber);
        return `
          <button type="button" class="q-badge state-${st} ${isCurrent ? 'current' : ''}" data-q-idx="${idx}" title="Question ${safeQNum}">
            ${safeQNum}
          </button>
        `;
      })
      .join('');

    grid.querySelectorAll('.q-badge').forEach((btn) => {
      btn.addEventListener('click', () => goToQuestion(Number(btn.getAttribute('data-q-idx'))));
    });
  }

  // ==================== MODALS ====================
  function openSubmitModal() {
    if (!state.exam) return;
    const rows = state.exam.paper.sections.map((secName) => {
      const indices = [];
      state.exam.paper.questions.forEach((q, i) => {
        if (q.section === secName) indices.push(i);
      });
      let answered = 0;
      let marked = 0;
      let notVisited = 0;
      indices.forEach((i) => {
        const st = getQuestionPaletteState(i);
        if (st === 'answered' || st === 'answered-marked') answered += 1;
        if (st === 'marked' || st === 'answered-marked') marked += 1;
        if (st === 'not-visited') notVisited += 1;
      });
      const unanswered = indices.length - answered;
      return `
        <tr>
          <td><strong>${escapeHtml(shortSection(secName))}</strong></td>
          <td>${indices.length}</td>
          <td>${answered}</td>
          <td>${unanswered}</td>
          <td>${marked}</td>
          <td>${notVisited}</td>
        </tr>
      `;
    });

    $('submit-summary-table').innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Section</th>
            <th>Total</th>
            <th>Answered</th>
            <th>Unanswered</th>
            <th>Marked</th>
            <th>Not Visited</th>
          </tr>
        </thead>
        <tbody>${rows.join('')}</tbody>
      </table>
    `;

    $('modal-submit').classList.remove('hidden');
  }

  function openQuestionPaperModal() {
    if (!state.exam) return;
    const currentSec = state.exam.paper.questions[state.exam.currentIndex].section;
    $('modal-qpaper-title').textContent = `Question Paper — ${shortSection(currentSec)}`;

    const itemsHtml = state.exam.paper.questions
      .map((q, idx) => ({ q, idx }))
      .filter(({ q }) => q.section === currentSec)
      .map(({ q, idx }) => {
        const st = getQuestionPaletteState(idx);
        const safeQNum = escapeHtml(q.questionNumber);
        return `
          <div class="qpaper-item" data-jump-idx="${idx}">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
              <strong>Q${safeQNum}.</strong>
              <span class="q-badge sm state-${st}">${safeQNum}</span>
            </div>
            <div style="font-size:0.9rem;color:var(--text-muted);">${escapeHtml(q.questionText)}</div>
          </div>
        `;
      })
      .join('');

    $('modal-qpaper-body').innerHTML = itemsHtml;
    $('modal-qpaper-body')
      .querySelectorAll('.qpaper-item')
      .forEach((el) => {
        el.addEventListener('click', () => {
          $('modal-qpaper').classList.add('hidden');
          goToQuestion(Number(el.getAttribute('data-jump-idx')));
        });
      });

    $('modal-qpaper').classList.remove('hidden');
  }

  function openLightbox(src) {
    if (!src) return;
    if (
      !/^blob:/i.test(src) &&
      !/^https:\/\//i.test(src) &&
      !SAFE_DATA_IMAGE_RE.test(src) &&
      !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(src)
    ) {
      return;
    }
    $('lightbox-img').src = src;
    $('modal-lightbox').classList.remove('hidden');
  }

  // ==================== SCORING & RESULTS ====================
  function finalizeAndSubmit(autoSubmitted = false) {
    if (!state.exam) return;
    stopTimer();
    $('modal-submit').classList.add('hidden');

    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }

    const { paper, mode, scope, elapsedSeconds, responses } = state.exam;
    const resultRecord = computeResultsRecord({
      paper,
      mode,
      scope,
      timeTakenSeconds: elapsedSeconds,
      responses,
      autoSubmitted,
    });

    saveToHistory(resultRecord);
    clearActiveAttempt();
    state.exam = null;

    renderResultsView(paper, resultRecord);
    renderHistoryTable();
    renderResumeBanner();
    renderPapersGrid();
  }

  function computeResultsRecord({ paper, mode, scope, timeTakenSeconds, responses, autoSubmitted }) {
    const marksCorrect = paper.marksCorrect ?? MARKS_CORRECT;
    const marksWrong = paper.marksWrong ?? MARKS_WRONG;
    let correct = 0;
    let wrong = 0;
    let unattempted = 0;

    const sectionStats = {};
    paper.sections.forEach((s) => {
      sectionStats[s] = {
        section: s,
        total: 0,
        attempted: 0,
        correct: 0,
        wrong: 0,
        timeSpent: 0,
        score: 0,
      };
    });

    paper.questions.forEach((q, idx) => {
      const r = responses[idx] || { answer: null, marked: false, timeSpent: 0 };
      const st = sectionStats[q.section];
      st.total += 1;
      st.timeSpent += r.timeSpent || 0;

      if (r.answer === null || r.answer === undefined) {
        unattempted += 1;
      } else if (r.answer === q.correctOption) {
        correct += 1;
        st.attempted += 1;
        st.correct += 1;
        st.score += marksCorrect;
      } else {
        wrong += 1;
        st.attempted += 1;
        st.wrong += 1;
        st.score -= marksWrong;
      }
    });

    const totalQ = paper.questions.length;
    const maxMarks = totalQ * marksCorrect;
    const attempted = correct + wrong;
    const score = correct * marksCorrect - wrong * marksWrong;
    const accuracy = attempted ? (correct / attempted) * 100 : 0;

    return {
      id: `res_${Date.now()}`,
      paperId: paper.id,
      paperTitle: paper.title,
      mode,
      scope,
      marksCorrect,
      marksWrong,
      autoSubmitted: Boolean(autoSubmitted),
      completedAt: Date.now(),
      timeTakenSeconds,
      totalQuestions: totalQ,
      maxMarks,
      attempted,
      correct,
      wrong,
      unattempted,
      score,
      accuracy,
      sectionBreakdown: paper.sections.map((s) => sectionStats[s]),
      responses,
    };
  }

  function openSavedHistoryReview(historyItem) {
    const fullPaper = getNormalizedPaper(historyItem.paperId);
    if (!fullPaper) {
      alert('Please re-import this paper folder or ZIP to inspect its questions.');
      return;
    }
    const scopedPaper = buildScopedPaper(fullPaper, historyItem.scope || 'ALL');
    renderResultsView(scopedPaper, historyItem);
  }

  function renderResultsView(paper, result) {
    state.lastReviewedResult = { paper, result };
    state.reviewFilterStatus = 'all';
    state.reviewFilterSection = 'ALL';

    const marksCorrect = result.marksCorrect ?? paper.marksCorrect ?? MARKS_CORRECT;
    const marksWrong = result.marksWrong ?? paper.marksWrong ?? MARKS_WRONG;

    $('res-paper-title').textContent = paper.title;
    $('res-subtitle').textContent = `${result.mode === 'exam' ? 'Exam Mode' : 'Practice Mode'} • ${
      result.scope === 'ALL' ? 'Full Paper' : shortSection(result.scope)
    }${result.autoSubmitted ? ' • Auto-Submitted on Time Up' : ''}`;

    const resMarkingNote = $('res-marking-note');
    if (resMarkingNote) {
      resMarkingNote.innerHTML = `Marking: +${marksCorrect} correct, &minus;${marksWrong} wrong`;
    }

    const pctScore = result.maxMarks ? Math.max(0, (result.score / result.maxMarks) * 100) : 0;

    $('results-kpis').innerHTML = `
      <div class="kpi-card accent">
        <div class="kpi-label">Total Score</div>
        <div class="kpi-value">${result.score.toFixed(1)} <small style="font-size:0.9rem;font-weight:500;">/ ${result.maxMarks}</small></div>
        <div class="kpi-sub">${pctScore.toFixed(1)}% of max marks</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Accuracy</div>
        <div class="kpi-value">${result.accuracy.toFixed(1)}%</div>
        <div class="kpi-sub">${result.attempted} attempted of ${result.totalQuestions}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Correct / Wrong</div>
        <div class="kpi-value"><span style="color:var(--success)">${result.correct}</span> / <span style="color:var(--danger)">${result.wrong}</span></div>
        <div class="kpi-sub">${result.unattempted} unattempted</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Time Taken</div>
        <div class="kpi-value">${formatClock(result.timeTakenSeconds)}</div>
        <div class="kpi-sub">Avg ${
          result.totalQuestions ? Math.round(result.timeTakenSeconds / result.totalQuestions) : 0
        }s per question</div>
      </div>
    `;

    $('res-section-tbody').innerHTML = result.sectionBreakdown
      .map((s) => {
        const acc = s.attempted ? ((s.correct / s.attempted) * 100).toFixed(1) : '0.0';
        return `
          <tr>
            <td><strong>${escapeHtml(shortSection(s.section))}</strong></td>
            <td>${s.total}</td>
            <td>${s.attempted}</td>
            <td style="color:var(--success);font-weight:700;">${s.correct}</td>
            <td style="color:var(--danger);font-weight:700;">${s.wrong}</td>
            <td>${acc}%</td>
            <td>${formatClock(s.timeSpent)}</td>
            <td><strong>${s.score.toFixed(1)}</strong> / ${s.total * marksCorrect}</td>
          </tr>
        `;
      })
      .join('');

    $('res-section-bars').innerHTML = result.sectionBreakdown
      .map((s) => {
        const maxSec = s.total * marksCorrect;
        const pct = maxSec ? Math.max(0, Math.min(100, (s.score / maxSec) * 100)) : 0;
        return `
          <div class="bar-card">
            <div class="bar-head">
              <span>${escapeHtml(shortSection(s.section))}</span>
              <span>${s.score.toFixed(1)} / ${maxSec}</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill" style="width:${pct.toFixed(1)}%"></div>
            </div>
          </div>
        `;
      })
      .join('');

    const secSelect = $('review-section-filter');
    secSelect.innerHTML = `<option value="ALL">All Sections</option>${paper.sections
      .map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(shortSection(s))}</option>`)
      .join('')}`;
    secSelect.value = 'ALL';

    document.querySelectorAll('#review-status-filters .filter-pill').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-filter') === 'all');
    });

    renderReviewList();
    switchView('view-results');
  }

  function renderReviewList() {
    if (!state.lastReviewedResult) return;
    const { paper, result } = state.lastReviewedResult;
    const marksCorrect = result.marksCorrect ?? paper.marksCorrect ?? MARKS_CORRECT;
    const marksWrong = result.marksWrong ?? paper.marksWrong ?? MARKS_WRONG;
    const statusFilter = state.reviewFilterStatus;
    const sectionFilter = state.reviewFilterSection;

    const filtered = paper.questions
      .map((q, idx) => {
        const r = result.responses[idx] || { answer: null, marked: false, timeSpent: 0 };
        let outcome = 'unattempted';
        if (r.answer !== null && r.answer !== undefined) {
          outcome = r.answer === q.correctOption ? 'correct' : 'wrong';
        }
        return { q, r, outcome };
      })
      .filter(({ q, r, outcome }) => {
        if (sectionFilter !== 'ALL' && q.section !== sectionFilter) return false;
        if (statusFilter === 'all') return true;
        if (statusFilter === 'marked') return Boolean(r.marked);
        return outcome === statusFilter;
      });

    const listEl = $('review-list');
    if (!filtered.length) {
      listEl.innerHTML = `<p class="muted" style="padding:16px 0;">No questions match the selected filters.</p>`;
      return;
    }

    const letters = ['A', 'B', 'C', 'D'];
    listEl.innerHTML = filtered
      .map(({ q, r, outcome }) => {
        const badgeText =
          outcome === 'correct'
            ? `Correct (+${marksCorrect})`
            : outcome === 'wrong'
            ? `Incorrect (−${marksWrong})`
            : 'Unattempted (0)';

        const optsHtml = q.options
          .map((opt, oIdx) => {
            const isCorrect = opt.index === q.correctOption;
            const isUser = r.answer === opt.index;
            let cls = 'rev-opt';
            if (isCorrect) cls += ' opt-correct';
            else if (isUser && !isCorrect) cls += ' opt-user-wrong';
            const safeOptIdx = escapeHtml(opt.index);
            const safeOptLetter = escapeHtml(letters[oIdx] || opt.index);

            return `
              <div class="${cls}">
                <strong>${safeOptLetter}.</strong>
                <div style="flex:1;">
                  ${opt.text ? `<span>${escapeHtml(opt.text)}</span>` : ''}
                  ${
                    opt.diagram
                      ? `<div class="option-diagram-wrap" style="margin-top:4px;"><img class="option-diagram-img" src="${escapeHtml(opt.diagram)}" alt="Option ${safeOptIdx}" /></div>`
                      : ''
                  }
                </div>
                ${isCorrect ? '<span title="Correct Answer">✓</span>' : ''}
                ${isUser && !isCorrect ? '<span title="Your Answer">✗</span>' : ''}
              </div>
            `;
          })
          .join('');

        return `
          <article class="review-card is-${outcome}">
            <div class="review-card-head">
              <div>
                <strong>${escapeHtml(shortSection(q.section))} &bull; Q${escapeHtml(q.questionNumber)}</strong>
                <span class="muted" style="margin-left:8px;">(#${escapeHtml(q.globalNumber)} &bull; Time: ${formatClock(
          r.timeSpent || 0
        )}${r.marked ? ' &bull; Marked' : ''})</span>
              </div>
              <span class="status-badge ${outcome}">${escapeHtml(badgeText)}</span>
            </div>

            ${
              q.passage
                ? `<div class="passage-box"><div class="passage-header">Passage</div><div class="passage-content">${formatPassageHtml(
                    q.passage
                  )}</div></div>`
                : ''
            }

            <div class="question-text" style="font-size:0.96rem;">${escapeHtml(q.questionText)}</div>

            ${
              q.diagram
                ? `<div class="diagram-wrap"><img class="diagram-img review-zoom-img" src="${escapeHtml(
                    q.diagram
                  )}" alt="Question Diagram" /></div>`
                : ''
            }

            <div class="review-options">${optsHtml}</div>

            ${
              q.explanation || q.diagramDescription
                ? `<div class="diagram-note"><strong>Explanation / Note:</strong> ${escapeHtml(
                    q.explanation || q.diagramDescription
                  )}</div>`
                : ''
            }
          </article>
        `;
      })
      .join('');

    listEl.querySelectorAll('.review-zoom-img').forEach((img) => {
      img.addEventListener('click', () => openLightbox(img.src));
    });
  }

  // ==================== EVENT LISTENERS ====================
  function bindEvents() {
    $('btn-theme-home').addEventListener('click', toggleTheme);
    $('btn-theme-exam').addEventListener('click', toggleTheme);

    document.querySelectorAll('.mode-pill-btn[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.mode-pill-btn[data-mode]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.selectedMode = btn.getAttribute('data-mode');
      });
    });

    $('btn-toggle-import').addEventListener('click', () => {
      const drawer = $('import-drawer');
      if (drawer.classList.contains('hidden')) {
        openImportDrawer();
      } else {
        closeImportDrawer();
      }
    });

    $('btn-close-import').addEventListener('click', closeImportDrawer);

    const importDrawer = $('import-drawer');
    importDrawer.addEventListener('mouseenter', () => {
      state.importHovering = true;
      if (state.importIdleTimer) {
        clearTimeout(state.importIdleTimer);
        state.importIdleTimer = null;
      }
    });
    importDrawer.addEventListener('mouseleave', () => {
      state.importHovering = false;
      scheduleImportDrawerAutoHide(IMPORT_IDLE_MS);
    });
    ['focusin', 'focusout', 'input', 'pointerdown', 'keydown', 'dragover'].forEach((evt) => {
      importDrawer.addEventListener(evt, () => scheduleImportDrawerAutoHide(IMPORT_IDLE_MS));
    });

    $('btn-banner-resume').addEventListener('click', async () => {
      const saved = getActiveAttempt();
      if (saved) await resumeSavedAttempt(saved.paperId, $('btn-banner-resume'));
    });

    $('btn-banner-discard').addEventListener('click', () => {
      if (confirm('Discard your unfinished test progress?')) {
        clearActiveAttempt();
        renderResumeBanner();
        renderPapersGrid();
      }
    });

    $('paper-search-input').addEventListener('input', (e) => {
      state.paperSearch = e.target.value;
      renderPapersGrid();
    });

    // Open import drawer automatically if user drags a file anywhere on Home
    $('view-home').addEventListener('dragenter', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        openImportDrawer();
      }
    });

    $('section-scope-select').addEventListener('change', (e) => {
      state.selectedScope = e.target.value;
    });

    // File / Folder / ZIP / URL Importers
    $('folder-input').addEventListener('change', (e) => {
      handleFileListImport(e.target.files, 'folder_paper');
      e.target.value = '';
    });

    $('zip-input').addEventListener('change', (e) => {
      handleFileListImport(e.target.files, 'zip_paper');
      e.target.value = '';
    });

    $('custom-json-input').addEventListener('change', (e) => {
      handleFileListImport(e.target.files, 'json_paper');
      e.target.value = '';
    });

    $('btn-url-import').addEventListener('click', () => {
      handleUrlImport($('url-import-input').value);
    });

    $('url-import-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleUrlImport($('url-import-input').value);
      }
    });

    // Drag & Drop Zone
    const dropzone = $('paper-dropzone');
    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove('drag-over');
      });
    });
    dropzone.addEventListener('drop', handleDropEvent);

    $('btn-clear-library').addEventListener('click', async () => {
      if (confirm('Remove all cached offline papers from this browser? Attempt history stays unless cleared separately.')) {
        state.library.forEach((p) => revokePaperBlobUrls(p.id));
        state.paperCache = {};
        state.library = [];
        clearActiveAttempt();
        await dbClearPapers();
        renderScopeOptions();
        renderResumeBanner();
        renderPapersGrid();
        renderHistoryTable();
      }
    });

    $('btn-hf-catalog').addEventListener('click', () => {
      loadHfCatalog($('hf-repo-input').value);
    });

    $('hf-repo-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadHfCatalog($('hf-repo-input').value);
      }
    });

    $('btn-clear-history').addEventListener('click', () => {
      if (confirm('Clear all saved attempt history from this browser?')) {
        localStorage.removeItem(STORAGE_KEYS.HISTORY);
        renderHistoryTable();
        renderPapersGrid();
      }
    });

    // Exam controls
    $('btn-exam-exit').addEventListener('click', exitExamToHome);
    $('btn-exam-guide').addEventListener('click', () => {
      $('modal-guide').classList.remove('hidden');
    });
    $('btn-exam-fullscreen').addEventListener('click', () => {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    });
    $('chk-auto-next').addEventListener('change', (e) => {
      state.autoNext = e.target.checked;
      localStorage.setItem(STORAGE_KEYS.AUTO_NEXT, String(state.autoNext));
    });

    // Exam controls
    $('btn-prev-q').addEventListener('click', () => goToQuestion(state.exam.currentIndex - 1));
    $('btn-next-section').addEventListener('click', openNextSectionModal);
    $('btn-confirm-next-section').addEventListener('click', () => advanceToNextSection(false));
    $('btn-save-next').addEventListener('click', saveAndNext);
    $('btn-mark-review').addEventListener('click', markForReviewAndNext);
    $('btn-clear-response').addEventListener('click', clearResponse);
    $('btn-check-answer').addEventListener('click', checkPracticeAnswer);
    $('btn-pause-timer').addEventListener('click', togglePause);
    $('btn-resume-timer').addEventListener('click', togglePause);
    $('btn-submit-exam').addEventListener('click', openSubmitModal);
    $('btn-confirm-submit').addEventListener('click', () => finalizeAndSubmit(false));
    $('btn-question-paper').addEventListener('click', openQuestionPaperModal);

    // Mobile palette toggle
    $('btn-palette-toggle').addEventListener('click', openMobilePalette);
    $('btn-close-palette').addEventListener('click', closeMobilePalette);
    if ($('palette-backdrop')) {
      $('palette-backdrop').addEventListener('click', closeMobilePalette);
    }

    // Image lightbox
    $('question-diagram-img').addEventListener('click', (e) => openLightbox(e.target.src));

    // Modals close buttons & backdrop clicks
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $(btn.getAttribute('data-close')).classList.add('hidden');
      });
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    // Results actions & filters
    $('btn-results-home').addEventListener('click', () => {
      renderResumeBanner();
      renderPapersGrid();
      switchView('view-home');
    });
    $('btn-retake-test').addEventListener('click', async () => {
      if (state.lastReviewedResult) {
        state.selectedScope = state.lastReviewedResult.result.scope || 'ALL';
        state.selectedMode = state.lastReviewedResult.result.mode || 'exam';
        await startPaperNow(state.lastReviewedResult.paper.id, $('btn-retake-test'));
      }
    });

    document.querySelectorAll('#review-status-filters .filter-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        document
          .querySelectorAll('#review-status-filters .filter-pill')
          .forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        state.reviewFilterStatus = pill.getAttribute('data-filter');
        renderReviewList();
      });
    });

    $('review-section-filter').addEventListener('change', (e) => {
      state.reviewFilterSection = e.target.value;
      renderReviewList();
    });

    // Keyboard shortcuts during active exam
    document.addEventListener('keydown', (e) => {
      if (!$('view-exam').classList.contains('active') || !state.exam || state.exam.isPaused) return;
      if (
        !$('modal-submit').classList.contains('hidden') ||
        !$('modal-next-section').classList.contains('hidden') ||
        !$('modal-qpaper').classList.contains('hidden') ||
        !$('modal-guide').classList.contains('hidden') ||
        !$('modal-lightbox').classList.contains('hidden')
      ) {
        if (e.key === 'Escape') {
          document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
        }
        return;
      }

      if (['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        selectOption(Number(e.key));
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
        e.preventDefault();
        saveAndNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToQuestion(state.exam.currentIndex - 1);
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        markForReviewAndNext();
      } else if (e.key.toLowerCase() === 'c') {
        e.preventDefault();
        clearResponse();
      }
    });
  }

  // ==================== BOOTSTRAP ====================
  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    bindEvents();
    initHome();
  });
})();
