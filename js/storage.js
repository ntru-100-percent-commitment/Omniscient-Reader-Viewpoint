/* === [js/storage.js — IndexedDB v3 (decks/media/progress/deck_stats), media & progress sync helpers] === */
import { DB_NAME, DB_VER, STORE_DECKS, STORE_MEDIA, STORE_PROGRESS, STORE_DECK_STATS, LS_PREFIX, lsKey, DEVICE_ID } from './config.js';
import { state, caches, appHooks } from './state.js';
import { cleanZws, toast } from './utils.js';
import { getStudyDayKey } from './clock.js';
import { sortDueItemsLowestRetrievability } from './fsrs.js';
import { mergeExamHistory, normalizeExamHistory } from './mock-history.js';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = e => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains(STORE_DECKS)) d.createObjectStore(STORE_DECKS, { keyPath: 'meta.id' });
      if (!d.objectStoreNames.contains(STORE_MEDIA)) d.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
      if (!d.objectStoreNames.contains(STORE_PROGRESS)) d.createObjectStore(STORE_PROGRESS, { keyPath: 'key' });
      if (!d.objectStoreNames.contains(STORE_DECK_STATS)) d.createObjectStore(STORE_DECK_STATS, { keyPath: 'key' });
    };
    req.onsuccess = e => { state.db = e.target.result; resolve(state.db); };
    req.onerror = e => reject(e.target.error);
  });
}

function idbPutDeck(deck) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(STORE_DECKS, 'readwrite');
    tx.objectStore(STORE_DECKS).put(deck);
    tx.oncomplete = () => resolve(); tx.onerror = e => reject(e.target.error);
  });
}

function idbGetDeck(id) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(STORE_DECKS, 'readonly');
    const req = tx.objectStore(STORE_DECKS).get(id);
    req.onsuccess = () => resolve(req.result || null); req.onerror = e => reject(e.target.error);
  });
}

function idbGetAllDecks() {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(STORE_DECKS, 'readonly');
    const req = tx.objectStore(STORE_DECKS).getAll();
    req.onsuccess = () => resolve(req.result || []); req.onerror = e => reject(e.target.error);
  });
}

function idbDeleteDeck(id) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(STORE_DECKS, 'readwrite');
    tx.objectStore(STORE_DECKS).delete(id);
    tx.oncomplete = () => resolve(); tx.onerror = e => reject(e.target.error);
  });
}

function idbPutMedia(id, blob) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).put({ id, blob });
    tx.oncomplete = () => resolve(); tx.onerror = e => reject(e.target.error);
  });
}

function idbGetMedia(id) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(STORE_MEDIA, 'readonly');
    const req = tx.objectStore(STORE_MEDIA).get(id);
    req.onsuccess = () => resolve(req.result?.blob || null); req.onerror = e => reject(e.target.error);
  });
}

function progressStoreKey(deckId, userId = state.activeUser?.id) {
  return `${userId || 'anon'}::${deckId}`;
}

function idbGetProgress(deckId, userId = state.activeUser?.id) {
  return new Promise((resolve, reject) => {
    if (!state.db || !state.db.objectStoreNames.contains(STORE_PROGRESS)) { resolve(null); return; }
    const tx = state.db.transaction(STORE_PROGRESS, 'readonly');
    const req = tx.objectStore(STORE_PROGRESS).get(progressStoreKey(deckId, userId));
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = e => reject(e.target.error);
  });
}

function idbPutProgress(deckId, progObj, userId = state.activeUser?.id) {
  return new Promise((resolve, reject) => {
    if (!state.db || !state.db.objectStoreNames.contains(STORE_PROGRESS)) { resolve(); return; }
    const uid = userId || 'anon';
    const rec = { key: progressStoreKey(deckId, uid), userId: uid, deckId, data: progObj, updatedAt: Date.now() };
    const tx = state.db.transaction(STORE_PROGRESS, 'readwrite');
    tx.objectStore(STORE_PROGRESS).put(rec);
    tx.oncomplete = () => resolve(rec);
    tx.onerror = e => reject(e.target.error);
  });
}

function idbDeleteProgress(deckId, userId = state.activeUser?.id) {
  return new Promise((resolve, reject) => {
    if (!state.db || !state.db.objectStoreNames.contains(STORE_PROGRESS)) { resolve(); return; }
    const tx = state.db.transaction(STORE_PROGRESS, 'readwrite');
    tx.objectStore(STORE_PROGRESS).delete(progressStoreKey(deckId, userId));
    tx.oncomplete = () => resolve();
    tx.onerror = e => reject(e.target.error);
  });
}

function idbGetAllProgressForUser(userId = state.activeUser?.id) {
  return new Promise((resolve, reject) => {
    if (!state.db || !state.db.objectStoreNames.contains(STORE_PROGRESS)) { resolve([]); return; }
    const uid = userId || 'anon';
    const tx = state.db.transaction(STORE_PROGRESS, 'readonly');
    const req = tx.objectStore(STORE_PROGRESS).getAll();
    req.onsuccess = () => resolve((req.result || []).filter(r => r && r.userId === uid));
    req.onerror = e => reject(e.target.error);
  });
}

function idbPutDeckStat(statObj) {
  return new Promise((resolve, reject) => {
    if (!state.db || !state.db.objectStoreNames.contains(STORE_DECK_STATS) || !statObj?.key) { resolve(); return; }
    const tx = state.db.transaction(STORE_DECK_STATS, 'readwrite');
    tx.objectStore(STORE_DECK_STATS).put(statObj);
    tx.oncomplete = () => resolve(statObj);
    tx.onerror = e => reject(e.target.error);
  });
}

function idbDeleteDeckStat(deckId, userId = state.activeUser?.id) {
  return new Promise((resolve, reject) => {
    if (!state.db || !state.db.objectStoreNames.contains(STORE_DECK_STATS)) { resolve(); return; }
    const tx = state.db.transaction(STORE_DECK_STATS, 'readwrite');
    tx.objectStore(STORE_DECK_STATS).delete(progressStoreKey(deckId, userId));
    tx.oncomplete = () => resolve();
    tx.onerror = e => reject(e.target.error);
  });
}

function idbGetAllDeckStatsForUser(userId = state.activeUser?.id) {
  return new Promise((resolve, reject) => {
    if (!state.db || !state.db.objectStoreNames.contains(STORE_DECK_STATS)) { resolve([]); return; }
    const uid = userId || 'anon';
    const tx = state.db.transaction(STORE_DECK_STATS, 'readonly');
    const req = tx.objectStore(STORE_DECK_STATS).getAll();
    req.onsuccess = () => resolve((req.result || []).filter(r => r && r.userId === uid));
    req.onerror = e => reject(e.target.error);
  });
}

function compressImageToBlob(fileOrBlob, maxW = 1200, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(fileOrBlob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let w = img.naturalWidth, h = img.naturalHeight;
      if (w > maxW) { h = Math.round(h * (maxW / w)); w = maxW; }
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      canvas.toBlob(b => b ? resolve(b) : reject(new Error('Compress failed')), 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Invalid image')); };
    img.src = url;
  });
}

function blobToDataUrl(blob) {
  return new Promise(resolve => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.readAsDataURL(blob); });
}

function dataUrlToBlob(dataUrl) {
  try {
    const str = String(dataUrl || '').trim();
    const commaIdx = str.indexOf(',');
    if (commaIdx < 0) return null;
    const head = str.slice(0, commaIdx), body = str.slice(commaIdx + 1);
    const mimeMatch = head.match(/data:([^;]+);base64/i);
    if (!mimeMatch) return null;
    const bin = atob(body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mimeMatch[1] || 'image/jpeg' });
  } catch { return null; }
}

function collectMediaIdsFromText(str, set) {
  if (typeof str !== 'string' || !str.includes('data-mid')) return;
  const re = /data-mid\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(str)) !== null) if (m[1]) set.add(m[1]);
}

function collectMediaIdsFromObj(val, set) {
  if (!val) return;
  if (typeof val === 'string') { collectMediaIdsFromText(val, set); return; }
  if (Array.isArray(val)) { for (const x of val) collectMediaIdsFromObj(x, set); return; }
  if (typeof val === 'object') { for (const k of Object.keys(val)) collectMediaIdsFromObj(val[k], set); }
}

function stripSearchIndex(deck) {
  const { _searchIndex, ...clean } = deck;
  return clean;
}

function isRealCloudDeckId(deckId) {
  const id = String(deckId || '').trim();
  return Boolean(id) && !id.startsWith('__virtual_');
}

function readDirtyDecksMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(lsKey('dirty_decks')) || '{}');
    return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  } catch {
    return {};
  }
}

function writeDirtyDecksMap(map) {
  try {
    localStorage.setItem(lsKey('dirty_decks'), JSON.stringify(map));
  } catch {}
}

function getDirtyCloudDecks(uid = state.activeUser?.id) {
  if (!uid || uid === 'anon') return [];
  const map = readDirtyDecksMap();
  const list = Array.isArray(map[uid]) ? map[uid] : [];
  return [...new Set(list.map(x => String(x)).filter(isRealCloudDeckId))];
}

function markDeckCloudDirty(uid = state.activeUser?.id, deckId = null) {
  if (!uid || uid === 'anon' || !isRealCloudDeckId(deckId)) return;
  const id = String(deckId).trim();
  const map = readDirtyDecksMap();
  const list = Array.isArray(map[uid]) ? map[uid].map(x => String(x)).filter(isRealCloudDeckId) : [];
  if (!list.includes(id)) {
    list.push(id);
    map[uid] = list;
    writeDirtyDecksMap(map);
  }
}

function clearDeckCloudDirty(uid = state.activeUser?.id, deckId = null) {
  if (!uid || uid === 'anon' || !deckId) return;
  const id = String(deckId).trim();
  const map = readDirtyDecksMap();
  if (!Array.isArray(map[uid])) return;
  const next = map[uid].map(x => String(x)).filter(x => isRealCloudDeckId(x) && x !== id);
  if (next.length) map[uid] = [...new Set(next)];
  else delete map[uid];
  writeDirtyDecksMap(map);
}

function flushPendingProgSave({ onlyIfPending = false } = {}) {
  if (!state.currentDeck || !state.currentProg) return;
  const hadTimer = Boolean(state.saveTimer);
  if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; }
  if (appHooks.isVirtualSession()) {
    appHooks.flushVirtualSessionToOriginDecks();
    return;
  }
  if (onlyIfPending && !hadTimer) return;
  appHooks.reconcileWriteOnceDoneAt(state.currentDeck, state.currentProg, appHooks.loadStudyPlan());
  const deckId = state.currentDeck.meta?.id;
  saveProgRecord(deckId, state.currentProg, state.currentDeck);
  markDeckCloudDirty(state.activeUser?.id, deckId);
}

function scheduleSaveDeck() {
  if (!state.currentDeck) return;
  state.pendingSaveDeck = state.currentDeck;
  clearTimeout(state.deckSaveTimer);
  state.deckSaveTimer = setTimeout(() => {
    state.deckSaveTimer = null;
    const d = state.pendingSaveDeck; state.pendingSaveDeck = null;
    if (d) idbPutDeck(d).catch(() => {});
  }, 200);
}

async function flushPendingDeckSave() {
  if (state.deckSaveTimer) { clearTimeout(state.deckSaveTimer); state.deckSaveTimer = null; }
  const d = state.pendingSaveDeck; state.pendingSaveDeck = null;
  if (d) { try { await idbPutDeck(d); } catch {} }
}

const mediaInFlight = new Map();

async function resolveMediaUrl(mid) {
  if (caches.mediaUrlCache.has(mid)) return caches.mediaUrlCache.get(mid);
  if (mediaInFlight.has(mid)) return mediaInFlight.get(mid);
  const p = idbGetMedia(mid).then(blob => {
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    caches.mediaUrlCache.set(mid, url);
    return url;
  }).finally(() => {
    mediaInFlight.delete(mid);
  });
  mediaInFlight.set(mid, p);
  return p;
}

function wrapTablesInCard(cardEl) {
  if (!cardEl.getElementsByTagName('table').length) return;
  cardEl.querySelectorAll('.editable-field table, .case-vignette table').forEach(tbl => {
    if (tbl.closest('.tbl-scroll') || !tbl.parentNode) return;
    const wrap = document.createElement('div');
    wrap.className = 'tbl-scroll';
    tbl.parentNode.insertBefore(wrap, tbl);
    wrap.appendChild(tbl);
  });
}

function hydrateCardImages(cardEl) {
  if (cardEl.getElementsByTagName('img').length) {
    cardEl.querySelectorAll('img[data-mid]').forEach(async img => {
      img.decoding = 'async';
      if (!img.getAttribute('loading')) img.loading = 'lazy';
      if (!img.getAttribute('src')) {
        const url = await resolveMediaUrl(img.dataset.mid);
        if (url) img.src = url;
        else if (img.dataset.cloudUrl) img.src = img.dataset.cloudUrl;
      }
    });
  }
  wrapTablesInCard(cardEl);
}

function stripBlobSrcs(html) {
  let out = cleanZws(html);
  if (!out || !out.includes('data-mid')) return out;
  const d = document.createElement('div'); d.innerHTML = out;
  d.querySelectorAll('img[data-mid]').forEach(img => {
    const src = img.getAttribute('src') || '';
    if (src.startsWith('blob:')) img.setAttribute('src', img.dataset.cloudUrl || '');
  });
  return d.innerHTML;
}

function stripHighlightSpans(html) {
  if (!html) return '';
  const d = document.createElement('div');
  d.innerHTML = String(html);
  d.querySelectorAll('.hl-y, .hl-p, .hl-b, .hl-cloze').forEach(sp => {
    const p = sp.parentNode;
    while (sp.firstChild) p.insertBefore(sp.firstChild, sp);
    sp.remove();
  });
  return cleanZws(d.innerHTML);
}

async function inlineMediaForExport(html) {
  let out = cleanZws(html);
  if (!out || !out.includes('data-mid')) return out;
  const d = document.createElement('div'); d.innerHTML = out;
  for (const img of [...d.querySelectorAll('img[data-mid]')]) {
    const blob = await idbGetMedia(img.dataset.mid);
    if (blob) { img.setAttribute('src', await blobToDataUrl(blob)); img.removeAttribute('data-mid'); }
  }
  return d.innerHTML;
}

async function insertImageAtCaret(fileOrBlob, cardEl) {
  try {
    const blob = await compressImageToBlob(fileOrBlob);
    const mid = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    await idbPutMedia(mid, blob);
    const objUrl = URL.createObjectURL(blob);
    caches.mediaUrlCache.set(mid, objUrl);
    const img = document.createElement('img');
    img.className = 'inline-img'; img.dataset.mid = mid; img.src = objUrl; img.loading = 'lazy'; img.decoding = 'async';
    let targetRange = state.lastEditRange;
    if (!targetRange || !cardEl.contains(targetRange.commonAncestorContainer)) {
      const firstField = cardEl.querySelector('.editable-field');
      if (!firstField) return;
      firstField.appendChild(img);
    } else {
      targetRange.deleteContents(); targetRange.insertNode(img);
      targetRange.setStartAfter(img); targetRange.collapse(true);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(targetRange);
    }
    appHooks.saveCardEditsFromDOM(cardEl); toast('Đã chèn ảnh tại vị trí con trỏ');
  } catch { toast('Không thể xử lý ảnh này'); }
}

function progKey(deckId, userId = state.activeUser?.id) {
  return userId ? `${LS_PREFIX}prog_${userId}_${deckId}` : `${LS_PREFIX}prog_${deckId}`;
}

function defaultProg() {
  return { answers: {}, elims: {}, tags: {}, tagTs: {}, srs: {}, srsDaily: {}, reMeta: {}, edits: {}, highlights: {}, noShuffle: {}, daily: {}, topicMeta: {}, deckPlan: appHooks.defaultDeckPlan(), examHistory: [], lastAnsweredId: null };
}

function normalizeProgObj(p) {
  const base = defaultProg();
  if (!p || typeof p !== 'object') return base;
  if (p.flags && typeof p.flags === 'object') {
    Object.keys(p.flags).forEach(k => {
      if (p.flags[k] && (!p.tags || !p.tags[k])) {
        base.tags[k] = 'mf';
        if (!base.srs[k]) base.srs[k] = { reps: 0, intervalDays: 0, dueAt: Date.now() };
      }
    });
  }
  const merged = Object.assign(base, p);
  if (!merged.answers || typeof merged.answers !== 'object') merged.answers = {};
  if (!merged.elims || typeof merged.elims !== 'object') merged.elims = {};
  if (!merged.tags || typeof merged.tags !== 'object') merged.tags = {};
  if (!merged.tagTs || typeof merged.tagTs !== 'object') merged.tagTs = {};
  if (!merged.srs || typeof merged.srs !== 'object') merged.srs = {};
  if (!merged.srsDaily || typeof merged.srsDaily !== 'object') merged.srsDaily = {};
  if (!merged.reMeta || typeof merged.reMeta !== 'object') merged.reMeta = {};
  if (!merged.edits || typeof merged.edits !== 'object') merged.edits = {};
  if (!merged.noShuffle || typeof merged.noShuffle !== 'object') merged.noShuffle = {};
  if (!merged.highlights || typeof merged.highlights !== 'object') merged.highlights = {};
  if (!merged.daily || typeof merged.daily !== 'object') merged.daily = {};
  if (!merged.topicMeta || typeof merged.topicMeta !== 'object') merged.topicMeta = {};
  merged.deckPlan = appHooks.normalizeDeckPlan(merged.deckPlan);
  merged.examHistory = normalizeExamHistory(merged.examHistory);
  return merged;
}

function readLegacyLocalProg(deckId, userId = state.activeUser?.id) {
  try {
    const key = progKey(deckId, userId);
    const raw = localStorage.getItem(key);
    if (raw) return { key, prog: normalizeProgObj(JSON.parse(raw)) };
  } catch {}
  return null;
}

function loadProg(deckId, userId = state.activeUser?.id) {
  const uid = userId || 'anon';
  const cacheKey = progressStoreKey(deckId, uid);
  if (caches.progCache.has(cacheKey)) return caches.progCache.get(cacheKey);
  const leg = readLegacyLocalProg(deckId, uid === 'anon' ? null : uid);
  if (leg) {
    caches.progCache.set(cacheKey, leg.prog);
    // Transparent async migration to IndexedDB
    idbPutProgress(deckId, leg.prog, uid).then(() => {
      try { localStorage.removeItem(leg.key); } catch {}
    }).catch(() => {});
    return leg.prog;
  }
  const fresh = defaultProg();
  return fresh;
}

async function loadProgAsync(deckId, userId = state.activeUser?.id) {
  const uid = userId || 'anon';
  const cacheKey = progressStoreKey(deckId, uid);
  if (caches.progCache.has(cacheKey)) return caches.progCache.get(cacheKey);
  const rec = await idbGetProgress(deckId, uid).catch(() => null);
  if (rec && rec.data) {
    const p = normalizeProgObj(rec.data);
    caches.progCache.set(cacheKey, p);
    return p;
  }
  const leg = readLegacyLocalProg(deckId, uid === 'anon' ? null : uid);
  if (leg) {
    caches.progCache.set(cacheKey, leg.prog);
    await idbPutProgress(deckId, leg.prog, uid).catch(() => {});
    try { localStorage.removeItem(leg.key); } catch {}
    return leg.prog;
  }
  const fresh = defaultProg();
  caches.progCache.set(cacheKey, fresh);
  return fresh;
}

function saveProgRecord(deckId, progObj, deckObj = null, userId = state.activeUser?.id) {
  const uid = userId || 'anon';
  const normalized = normalizeProgObj(progObj);
  caches.progCache.set(progressStoreKey(deckId, uid), normalized);
  const pPromise = idbPutProgress(deckId, normalized, uid).catch(() => {
    toast('Lỗi lưu IndexedDB');
  });
  let stat = null;
  if (deckObj) {
    stat = appHooks.buildDeckStatsRecord(deckObj, normalized, uid, appHooks.loadStudyPlan(uid));
    caches.deckStatsCache.set(stat.key, stat);
    idbPutDeckStat(stat).catch(() => {});
  }
  return { pPromise, stat };
}

async function hydrateUserProgressCache(userId) {
  const uid = userId || 'anon';
  caches.progCache.clear();
  caches.deckStatsCache.clear();
  // 1. Load existing IDB progress records for this user
  const allProg = await idbGetAllProgressForUser(uid).catch(() => []);
  allProg.forEach(rec => {
    if (rec && rec.deckId && rec.data) {
      caches.progCache.set(progressStoreKey(rec.deckId, uid), normalizeProgObj(rec.data));
    }
  });
  // 2. Migrate any legacy localStorage prog keys into IDB
  const scopedPrefix = `${LS_PREFIX}prog_${uid}_`;
  const toMigrate = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(scopedPrefix)) {
      toMigrate.push({ key: k, deckId: k.slice(scopedPrefix.length) });
    }
  }
  for (const { key, deckId } of toMigrate) {
    const ck = progressStoreKey(deckId, uid);
    if (caches.progCache.has(ck)) continue;
    try {
      const parsed = normalizeProgObj(JSON.parse(localStorage.getItem(key) || '{}'));
      caches.progCache.set(ck, parsed);
      await idbPutProgress(deckId, parsed, uid).catch(() => {});
      try { localStorage.removeItem(key); } catch {}
    } catch {}
  }
  // 3. Load cached deck_stats for this user
  const allStats = await idbGetAllDeckStatsForUser(uid).catch(() => []);
  allStats.forEach(st => {
    if (st && st.key) caches.deckStatsCache.set(st.key, st);
  });
  // 4. Backfill missing/legacy deck_stats (only for decks missing topicsSummary)
  const plan = appHooks.loadStudyPlan(uid);
  for (const meta of state.allDecksMeta) {
    const sk = progressStoreKey(meta.id, uid);
    const existing = caches.deckStatsCache.get(sk);
    if (existing && Array.isArray(existing.topicsSummary) && Array.isArray(existing.mfDueAts) && Array.isArray(existing.mfDueMeta) && Array.isArray(existing.reDueMeta) && typeof existing.triageOpenCount === 'number' && existing.dailyTotals && existing.srsDailyTotals) {
      if (!existing.deckPlan || typeof existing.deckPlan !== 'object') {
        existing.deckPlan = appHooks.normalizeDeckPlan(caches.progCache.get(sk)?.deckPlan);
        await idbPutDeckStat(existing).catch(() => {});
      }
      continue;
    }
    const deck = (state.currentDeck && state.currentDeck.meta.id === meta.id) ? state.currentDeck : await idbGetDeck(meta.id).catch(() => null);
    if (!deck) continue;
    const prog = await loadProgAsync(meta.id, uid);
    const st = appHooks.buildDeckStatsRecord(deck, prog, uid, plan);
    caches.deckStatsCache.set(st.key, st);
    await idbPutDeckStat(st).catch(() => {});
  }
}

function scheduleSaveProg(force = false) {
  if (!state.currentDeck) return;
  if (state.activeMode === 'exam' && !force) return;
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    if (appHooks.isVirtualSession()) {
      appHooks.flushVirtualSessionToOriginDecks();
      appHooks.markSyncDirty();
      appHooks.scheduleBackgroundSync();
      return;
    }
    const deckId = state.currentDeck.meta?.id;
    appHooks.reconcileWriteOnceDoneAt(state.currentDeck, state.currentProg, appHooks.loadStudyPlan());
    saveProgRecord(deckId, state.currentProg, state.currentDeck);
    markDeckCloudDirty(state.activeUser?.id, deckId);
    appHooks.markSyncDirty();
    appHooks.scheduleBackgroundSync();
  }, 450);
}

function recordDailyActivity(ok, isSrs = false) {
  if (!state.currentProg) return;
  const key = getStudyDayKey(Date.now());
  if (!state.currentProg.daily) state.currentProg.daily = {};
  if (!state.currentProg.daily[key]) state.currentProg.daily[key] = { byDev: {} };
  if (!state.currentProg.daily[key].byDev) {
    const old = state.currentProg.daily[key];
    state.currentProg.daily[key] = { byDev: { legacy: { n: old.n || 0, ok: old.ok || 0, srs: old.srs || 0 } } };
  }
  const bucket = state.currentProg.daily[key].byDev[DEVICE_ID] || { n: 0, ok: 0, srs: 0 };
  bucket.n += 1; if (ok) bucket.ok += 1; if (isSrs) bucket.srs += 1;
  state.currentProg.daily[key].byDev[DEVICE_ID] = bucket;
  scheduleSaveProg(true);
}

function sumDayEntry(entry) {
  if (!entry) return { n: 0, ok: 0, srs: 0 };
  if (entry.byDev) {
    let n = 0, ok = 0, srs = 0;
    Object.values(entry.byDev).forEach(b => { n += b.n || 0; ok += b.ok || 0; srs += b.srs || 0; });
    return { n, ok, srs };
  }
  return { n: entry.n || 0, ok: entry.ok || 0, srs: entry.srs || 0 };
}

function smartMergeProgress(localP, incP) {
  const out = defaultProg();
  out.answers = Object.assign({}, localP.answers);
  out.elims = Object.assign({}, localP.elims);
  out.tags = Object.assign({}, localP.tags);
  out.tagTs = Object.assign({}, localP.tagTs || {});
  out.srs = Object.assign({}, localP.srs);
  out.srsDaily = Object.assign({}, localP.srsDaily || {});
  out.reMeta = Object.assign({}, localP.reMeta || {});
  out.edits = Object.assign({}, localP.edits);
  out.highlights = Object.assign({}, localP.highlights || {});
  out.noShuffle = Object.assign({}, localP.noShuffle || {}, incP.noShuffle || {});
  out.topicMeta = Object.assign({}, localP.topicMeta || {});
  const localDp = appHooks.normalizeDeckPlan(localP.deckPlan);
  const incDpRaw = incP.deckPlan && typeof incP.deckPlan === 'object' ? incP.deckPlan : null;
  if (incDpRaw) {
    const incDp = appHooks.normalizeDeckPlan(incDpRaw);
    out.deckPlan = (incDp._ts > 0 && incDp._ts >= localDp._ts) ? incDp : localDp;
  } else {
    out.deckPlan = localDp;
  }
  out.daily = JSON.parse(JSON.stringify(localP.daily || {}));
  out.examHistory = mergeExamHistory(localP.examHistory, incP.examHistory);
  out.lastAnsweredId = localP.lastAnsweredId || incP.lastAnsweredId || null;

  Object.keys(incP.answers || {}).forEach(k => {
    const a = out.answers[k], b = incP.answers[k];
    if (!a) { out.answers[k] = b; return; }
    const winner = (b.ts || 0) >= (a.ts || 0) ? Object.assign({}, b) : Object.assign({}, a);
    winner.attempts = Math.max(a.attempts || 1, b.attempts || 1);
    out.answers[k] = winner;
  });
  const incTagTs = incP.tagTs || {};
  Object.keys(incP.tags || {}).forEach(k => {
    if (!out.tags[k] || (incTagTs[k] || 0) >= (out.tagTs[k] || 0)) { out.tags[k] = incP.tags[k]; out.tagTs[k] = incTagTs[k] || 0; }
  });
  Object.keys(incP.srs || {}).forEach(k => {
    const a = out.srs[k], b = incP.srs[k];
    if (!a) { out.srs[k] = b; return; }
    const aTs = Math.max(Number(a.lastRated) || 0, Number(a.fsrs?.lastReview) || 0, Number(a.ts) || 0);
    const bTs = Math.max(Number(b.lastRated) || 0, Number(b.fsrs?.lastReview) || 0, Number(b.ts) || 0);
    if (aTs > 0 || bTs > 0) {
      if (bTs >= aTs) out.srs[k] = b;
    } else if ((Number(b.dueAt) || 0) >= (Number(a.dueAt) || 0)) {
      out.srs[k] = b;
    }
  });
  Object.keys(incP.srsDaily || {}).forEach(day => {
    out.srsDaily[day] = Math.max(Number(out.srsDaily[day]) || 0, Number(incP.srsDaily[day]) || 0);
  });
  Object.keys(incP.reMeta || {}).forEach(k => {
    const a = out.reMeta[k], b = incP.reMeta[k];
    if (!b || typeof b !== 'object') return;
    if (!a) { out.reMeta[k] = Object.assign({}, b); return; }
    const aTs = Number(a._ts || a.lastReviewedAt || 0);
    const bTs = Number(b._ts || b.lastReviewedAt || 0);
    if (bTs >= aTs) out.reMeta[k] = Object.assign({}, b);
  });
  Object.keys(incP.elims || {}).forEach(k => { if (!out.elims[k]) out.elims[k] = incP.elims[k]; });
  Object.keys(incP.edits || {}).forEach(k => {
    const a = out.edits[k], b = incP.edits[k];
    if (!a || (b._ts || 0) >= (a._ts || 0)) out.edits[k] = b;
  });
  Object.keys(incP.highlights || {}).forEach(k => {
    const a = out.highlights[k], b = incP.highlights[k];
    if (!a || (b._ts || 0) >= (a._ts || 0)) out.highlights[k] = b;
  });
  Object.keys(incP.topicMeta || {}).forEach(nodeKey => {
    const a = out.topicMeta[nodeKey], b = incP.topicMeta[nodeKey];
    if (!b || typeof b !== 'object') return;
    if (!a || (Number(b._ts) || 0) >= (Number(a._ts) || 0)) out.topicMeta[nodeKey] = Object.assign({}, b);
  });
  Object.keys(incP.daily || {}).forEach(day => {
    const incDay = incP.daily[day];
    if (!out.daily[day]) out.daily[day] = { byDev: {} };
    if (!out.daily[day].byDev) {
      const old = out.daily[day];
      out.daily[day] = { byDev: { legacy: { n: old.n || 0, ok: old.ok || 0, srs: old.srs || 0 } } };
    }
    const incDevs = incDay.byDev || { legacy_inc: { n: incDay.n || 0, ok: incDay.ok || 0, srs: incDay.srs || 0 } };
    Object.keys(incDevs).forEach(dev => {
      const cur = out.daily[day].byDev[dev] || { n: 0, ok: 0, srs: 0 }, add = incDevs[dev];
      out.daily[day].byDev[dev] = {
        n: Math.max(cur.n || 0, add.n || 0),
        ok: Math.max(cur.ok || 0, add.ok || 0),
        srs: Math.max(cur.srs || 0, add.srs || 0)
      };
    });
  });
  return out;
}

function getSrsDailyUsed(prog = state.currentProg, nowTs = Date.now()) {
  const dayKey = getStudyDayKey(nowTs);
  return Math.max(0, Math.round(Number(prog?.srsDaily?.[dayKey]) || 0));
}

function getGlobalSrsDailyUsed(studyDayKey = getStudyDayKey(Date.now())) {
  const uid = state.activeUser?.id || 'anon';
  const dayKey = String(studyDayKey || getStudyDayKey(Date.now()));
  const plan = appHooks.loadStudyPlan(uid);
  let total = 0;
  (state.allDecksMeta || []).forEach(meta => {
    const st = caches.deckStatsCache.get(progressStoreKey(meta.id, uid));
    if (!st) return;
    const dp = appHooks.normalizeDeckPlan(st.deckPlan);
    if (dp.excludedFromGoal) return;
    if (st.srsDailyTotals && typeof st.srsDailyTotals === 'object') {
      total += Math.max(0, Math.round(Number(st.srsDailyTotals[dayKey]) || 0));
    }
  });
  void plan;
  return total;
}

function incrementSrsDaily(nowTs = Date.now()) {
  if (!state.currentProg) return 0;
  const dayKey = getStudyDayKey(nowTs);
  if (!state.currentProg.srsDaily || typeof state.currentProg.srsDaily !== 'object') {
    state.currentProg.srsDaily = {};
  }
  const next = (Math.round(Number(state.currentProg.srsDaily[dayKey]) || 0)) + 1;
  state.currentProg.srsDaily[dayKey] = next;
  return next;
}

function getDueSrsIds(nowTs = Date.now()) {
  const items = [];
  Object.keys(state.currentProg?.tags || {}).forEach(k => {
    if (state.currentProg.tags[k] === 'mf') {
      const s = state.currentProg.srs?.[k] || null;
      if (!s || (Number(s.dueAt) || 0) <= nowTs) {
        items.push({ qId: Number(k), srsEntry: s });
      }
    }
  });
  return sortDueItemsLowestRetrievability(items, nowTs).map(x => x.qId);
}

function getDueSrsIdsSorted(deck = state.currentDeck, prog = state.currentProg, opts = {}) {
  const nowTs = Number.isFinite(Number(opts.nowTs)) ? Number(opts.nowTs) : Date.now();
  const validIds = deck?.questions
    ? new Set(deck.questions.filter(q => q.type !== 'theory').map(q => q.id))
    : null;
  const items = [];
  Object.keys(prog?.tags || {}).forEach(k => {
    if (prog.tags[k] !== 'mf') return;
    const qId = Number(k);
    if (validIds && !validIds.has(qId)) return;
    const s = prog.srs?.[k] || null;
    if (!s || (Number(s.dueAt) || 0) <= nowTs) {
      items.push({ qId, srsEntry: s });
    }
  });
  return sortDueItemsLowestRetrievability(items, nowTs).map(x => x.qId);
}

export {
  openDB,
  idbPutDeck,
  idbGetDeck,
  idbGetAllDecks,
  idbDeleteDeck,
  idbPutMedia,
  idbGetMedia,
  progressStoreKey,
  idbGetProgress,
  idbPutProgress,
  idbDeleteProgress,
  idbGetAllProgressForUser,
  idbPutDeckStat,
  idbDeleteDeckStat,
  idbGetAllDeckStatsForUser,
  compressImageToBlob,
  blobToDataUrl,
  dataUrlToBlob,
  collectMediaIdsFromText,
  collectMediaIdsFromObj,
  stripSearchIndex,
  isRealCloudDeckId,
  getDirtyCloudDecks,
  markDeckCloudDirty,
  clearDeckCloudDirty,
  flushPendingProgSave,
  scheduleSaveDeck,
  flushPendingDeckSave,
  resolveMediaUrl,
  wrapTablesInCard,
  hydrateCardImages,
  stripBlobSrcs,
  stripHighlightSpans,
  inlineMediaForExport,
  insertImageAtCaret,
  progKey,
  defaultProg,
  normalizeProgObj,
  readLegacyLocalProg,
  loadProg,
  loadProgAsync,
  saveProgRecord,
  hydrateUserProgressCache,
  scheduleSaveProg,
  recordDailyActivity,
  sumDayEntry,
  smartMergeProgress,
  getSrsDailyUsed,
  getGlobalSrsDailyUsed,
  incrementSrsDaily,
  getDueSrsIds,
  getDueSrsIdsSorted
};
