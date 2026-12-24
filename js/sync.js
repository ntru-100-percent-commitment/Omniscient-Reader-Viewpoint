/* === [js/sync.js — Supabase guards, User profiles, field-level deck_edits merge & Cloud Library] === */
import { SANDBOX_MODE, LS_PREFIX, lsKey, SUPABASE_URL, SUPABASE_KEY, DEVICE_ID, PATCH_FIELDS, NB_CLOUD_SVG_SM } from './config.js';
import { icon } from './icons.js';
import { state, caches, appHooks } from './state.js';
import { $, escHtml, toast, showPromptDialog, slugify, deepCloneSafe } from './utils.js';
import { buildSearchIndex, ingestRawContent } from './parser.js';
import { idbPutDeck, idbGetDeck, idbGetMedia, progressStoreKey, isRealCloudDeckId, getDirtyCloudDecks, markDeckCloudDirty, clearDeckCloudDirty, flushPendingProgSave, flushPendingDeckSave, loadProgAsync, normalizeProgObj, saveProgRecord, hydrateUserProgressCache, smartMergeProgress } from './storage.js';
import { loadStudyPlan, reconcileWriteOnceDoneAt } from './plan.js';

async function hashPin(userId, pin) {
  const raw = `${userId}::${String(pin || '').trim()}`;
  if (crypto?.subtle?.digest) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16);
}

async function sbRest(path, { method = 'GET', body = null, rawBody = undefined, prefer = '', keepalive = false } = {}) {
  const upperMethod = String(method || 'GET').toUpperCase();
  if (SANDBOX_MODE && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(upperMethod)) {
    console.warn('[SANDBOX BLOCKED WRITE]', upperMethod, path, rawBody !== undefined ? `[raw ${rawBody.length} chars]` : body);
    return null;
  }
  const headers = { apikey: SUPABASE_KEY };
  const serializedBody = rawBody !== undefined ? rawBody : (body !== null ? JSON.stringify(body) : undefined);
  if (serializedBody !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers['Prefer'] = prefer;
  const fetchOpts = {
    method: upperMethod,
    headers,
    body: serializedBody,
    cache: 'no-store'
  };
  if (keepalive) fetchOpts.keepalive = true;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, fetchOpts);
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Supabase ${res.status}: ${errTxt.slice(0, 140)}`);
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json') ? res.json() : null;
}

async function sbUploadMedia(mid, blob) {
  if (SANDBOX_MODE) {
    console.warn('[SANDBOX BLOCKED WRITE]', 'STORAGE_UPLOAD', mid, blob?.size || 0);
    return '';
  }
  const safePath = encodeURIComponent(mid);
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/deck-media/${safePath}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      'x-upsert': 'true',
      'Content-Type': blob.type || 'image/webp'
    },
    body: blob
  });
  if (!res.ok) throw new Error('Storage upload failed: ' + res.status);
  return `${SUPABASE_URL}/storage/v1/object/public/deck-media/${safePath}`;
}

function updateUserPills() {
  const name = state.activeUser ? state.activeUser.name : 'Chọn hồ sơ';
  const html = `${icon('user')} ${escHtml(name)}`;
  document.querySelectorAll('[data-switch-user]').forEach(b => { b.innerHTML = html; });
}

function setSyncStatus(syncState, text, customIconKey = null) {
  document.querySelectorAll('[data-sync-btn]').forEach(btn => {
    btn.classList.remove('sync-dirty', 'sync-ok', 'sync-busy');
    if (syncState === 'dirty') {
      btn.classList.add('sync-dirty');
      btn.innerHTML = `${icon(customIconKey || 'sync')} ${escHtml(text || 'Đồng bộ •')}`;
    } else if (syncState === 'busy') {
      btn.classList.add('sync-busy');
      btn.innerHTML = `${icon(customIconKey || 'sync-busy')} ${escHtml(text || 'Đang đồng bộ...')}`;
    } else if (syncState === 'ok') {
      btn.classList.add('sync-ok');
      btn.innerHTML = `${icon(customIconKey || 'sync-ok')} ${escHtml(text || 'Đã đồng bộ')}`;
    } else if (syncState === 'offline') {
      btn.innerHTML = `${icon(customIconKey || 'warning')} ${escHtml(text || 'Offline')}`;
    } else {
      btn.innerHTML = `${icon(customIconKey || 'sync')} ${escHtml(text || 'Đồng bộ')}`;
    }
  });
}

function markSyncDirty() {
  state.syncDirty = true;
  if (!state.syncInFlight) setSyncStatus('dirty');
}

function isOnStudyPage() {
  return !!$('page-study')?.classList.contains('active');
}

function isOnDashboardPage() {
  return !!$('page-dashboard')?.classList.contains('active');
}

function updateSyncHamsterPopup(show) {
  const modal = $('sync-hamster-modal');
  if (!modal) return;
  modal.classList.toggle('hidden', !(show && isOnDashboardPage()));
}

function getUserPrefix2() {
  const raw = String(state.activeUser?.name || 'US')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'D')
    .replace(/[^a-zA-Z0-9]/g, '');
  return (raw.slice(0, 2) || 'US').toUpperCase();
}

function getUserInitialsPrefix(activeUser = state.activeUser) {
  const raw = String(activeUser?.name || activeUser?.id || 'US')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'D')
    .replace(/[^a-zA-Z0-9\s_-]/g, '');
  const parts = raw.split(/[\s_-]+/).filter(Boolean);
  let code = 'US';
  if (parts.length >= 2) code = (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  else if (parts.length === 1) code = (parts[0].slice(0, 2) || 'US').toUpperCase();
  return `[${code.padEnd(2, 'X').slice(0, 2)}] `;
}

function scheduleBackgroundSync() {
  if (!state.activeUser || !state.currentDeck || !navigator.onLine) return;
  if (isOnStudyPage()) {
    clearTimeout(state.syncTimer);
    return;
  }
  clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(() => {
    if (state.activeUser && state.currentDeck && navigator.onLine && !state.syncInFlight && !isOnStudyPage()) {
      syncDeckWithSupabase(state.currentDeck.meta.id, { silent: true });
    }
  }, 3200);
}

function migrateLegacyProgToUser(userId) {
  if (!userId) return;
  const prefix = `${LS_PREFIX}prog_`;
  const legacy = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith(prefix)) continue;
    const rest = k.slice(prefix.length);
    if (rest.startsWith('u_')) continue;
    legacy.push({ legacyKey: k, deckId: rest });
  }
  legacy.forEach(({ legacyKey, deckId }) => {
    const targetKey = `${LS_PREFIX}prog_${userId}_${deckId}`;
    if (!localStorage.getItem(targetKey)) {
      localStorage.setItem(targetKey, localStorage.getItem(legacyKey));
    }
  });
}

function nbInitials(name) {
  const parts = String(name || 'U').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

async function fetchUsersList() {
  let cached = [];
  try { cached = JSON.parse(localStorage.getItem(lsKey('users_cache')) || '[]') || []; } catch {}
  state.usersList = cached;
  if (!navigator.onLine) {
    $('users-status').textContent = `Chế độ Offline · ${state.usersList.length} hồ sơ đã lưu trên máy`;
    return state.usersList;
  }
  try {
    const rows = await sbRest('app_users?select=id,name,avatar,pin_hash,created_at&order=created_at.asc');
    if (Array.isArray(rows)) {
      const byId = new Map(rows.map(u => [u.id, u]));
      // Keep any offline-created users not yet pushed
      cached.forEach(u => { if (!byId.has(u.id)) byId.set(u.id, u); });
      state.usersList = [...byId.values()];
      localStorage.setItem(lsKey('users_cache'), JSON.stringify(state.usersList));
      $('users-status').textContent = `Đã kết nối Supabase · ${state.usersList.length} hồ sơ`;
    }
  } catch {
    $('users-status').textContent = `Không thể kết nối Supabase · ${state.usersList.length} hồ sơ offline`;
  }
  return state.usersList;
}

function renderUsersPage() {
  const grid = $('users-grid');
  const cntEl = $('users-count-num');
  if (cntEl) cntEl.textContent = String(state.usersList.length);
  const cards = state.usersList.map((u, idx) => {
    const isCur = state.activeUser && state.activeUser.id === u.id;
    const pastel = 'nb-card-p' + (idx % 6);
    const badge = isCur
      ? `<span class="nb-pill-tag nb-pill-active">● ĐANG DÙNG</span>`
      : (u.pin_hash ? `<span class="nb-pill-tag">🔒 PIN</span>` : `<span class="nb-pill-tag">PROFILE #${String(idx + 1).padStart(2, '0')}</span>`);
    return `
      <div class="nb-card ${pastel} nb-card-clickable${isCur ? ' nb-card-active' : ''}" data-pick-user="${escHtml(u.id)}">
        <div class="nb-card-top">
          <div class="nb-avatar-box">${icon('avatar-default', 'ic-avatar')}</div>
          ${badge}
        </div>
        <h3 class="nb-card-title">${escHtml(u.name)}</h3>
        <div class="nb-card-meta">${isCur ? 'Hồ sơ đang hoạt động' : (u.pin_hash ? 'Hồ sơ bảo vệ mã PIN' : 'Đồng bộ Supabase sẵn sàng')}</div>
        <div class="nb-card-foot">
          <span class="nb-card-go">${isCur ? 'TIẾP TỤC HỌC →' : 'CHỌN HỒ SƠ →'}</span>
        </div>
      </div>
    `;
  }).join('');
  const addCard = `
    <div class="nb-card nb-card-white nb-card-clickable" id="add-user-card">
      <div class="nb-card-top">
        <div class="nb-avatar-box nb-avatar-box-add">+</div>
        <span class="nb-pill-tag">NEW USER</span>
      </div>
      <h3 class="nb-card-title">TẠO HỒ SƠ MỚI</h3>
      <div class="nb-card-meta">Thêm hồ sơ riêng để đồng bộ tiến độ &amp; highlight</div>
      <div class="nb-card-foot">
        <span class="nb-card-go">TẠO NGAY →</span>
      </div>
    </div>
  `;
  grid.innerHTML = cards + addCard;
}

async function selectUserProfile(user) {
  if (!user) return;
  if (user.pin_hash && (!state.activeUser || state.activeUser.id !== user.id)) {
    const pin = await showPromptDialog(`Mở hồ sơ — ${user.name}`, 'Nhập mã PIN 4 số của hồ sơ này:', '', 'Xác nhận');
    if (pin === null) return;
    const hashed = await hashPin(user.id, pin);
    if (hashed !== user.pin_hash) {
      toast('Sai mã PIN');
      return;
    }
  }
  state.activeUser = { id: user.id, name: user.name, pin_hash: user.pin_hash || null };
  localStorage.setItem(lsKey('active_user'), JSON.stringify(state.activeUser));
  migrateLegacyProgToUser(state.activeUser.id);
  await hydrateUserProgressCache(state.activeUser.id);
  updateUserPills();
  if (state.currentDeck) state.currentProg = await loadProgAsync(state.currentDeck.meta.id, state.activeUser.id);
  toast(`Xin chào, ${state.activeUser.name}!`);
  appHooks.navigate('#library');
  syncAllNow({ silent: true });
}

async function createNewUserProfile() {
  const name = ($('uc-name-input').value || '').trim();
  const pin = ($('uc-pin-input').value || '').trim();
  if (!name) { toast('Vui lòng nhập tên hiển thị'); return; }
  if (pin && !/^\d{4}$/.test(pin)) { toast('Mã PIN phải gồm đúng 4 chữ số (hoặc để trống)'); return; }
  const id = 'u_' + slugify(name) + '_' + Math.random().toString(36).slice(2, 6);
  const pin_hash = pin ? await hashPin(id, pin) : null;
  const userObj = { id, name, avatar: '🩺', pin_hash };
  state.usersList.push(userObj);
  localStorage.setItem(lsKey('users_cache'), JSON.stringify(state.usersList));
  $('user-create-modal').classList.add('hidden');
  try {
    if (navigator.onLine) {
      await sbRest('app_users', { method: 'POST', body: userObj, prefer: 'return=minimal,resolution=merge-duplicates' });
    }
  } catch {
    toast('Đã tạo hồ sơ offline — sẽ tự đồng bộ khi có mạng');
  }
  state.activeUser = { id: userObj.id, name: userObj.name, pin_hash: userObj.pin_hash };
  localStorage.setItem(lsKey('active_user'), JSON.stringify(state.activeUser));
  migrateLegacyProgToUser(state.activeUser.id);
  await hydrateUserProgressCache(state.activeUser.id);
  updateUserPills();
  toast(`Đã tạo hồ sơ: ${name}`);
  appHooks.navigate('#library');
}

function getPatchFieldTs(patch, field, rowUpdatedAtMs = 0) {
  if (!patch || typeof patch !== 'object' || patch[field] === undefined) return -1;
  const ft = patch._fieldTs && patch._fieldTs[field];
  if (ft !== undefined && ft !== null && Number.isFinite(Number(ft))) return Number(ft);
  if (patch._ts !== undefined && patch._ts !== null && Number.isFinite(Number(patch._ts))) return Number(patch._ts);
  return Number(rowUpdatedAtMs) || 0;
}

function mergeSharedEditPatches(localPatch, cloudPatch, cloudRowUpdatedAtMs = 0) {
  const lp = localPatch && typeof localPatch === 'object' ? localPatch : null;
  const cp = cloudPatch && typeof cloudPatch === 'object' ? cloudPatch : null;
  const merged = {};
  const fieldTs = {};
  let maxTs = 0;
  let localChanged = false;
  let shouldPush = false;

  PATCH_FIELDS.forEach(field => {
    const lTs = getPatchFieldTs(lp, field, 0);
    const cTs = getPatchFieldTs(cp, field, cloudRowUpdatedAtMs);
    if (lTs < 0 && cTs < 0) return;
    if (cTs > lTs) {
      merged[field] = deepCloneSafe(cp[field]);
      fieldTs[field] = cTs;
      localChanged = true;
      if (cTs > maxTs) maxTs = cTs;
    } else if (lTs > cTs) {
      merged[field] = deepCloneSafe(lp[field]);
      fieldTs[field] = lTs;
      shouldPush = true;
      if (lTs > maxTs) maxTs = lTs;
    } else {
      // Equal timestamps: prefer local if present, else cloud
      if (lTs >= 0) {
        merged[field] = deepCloneSafe(lp[field]);
        fieldTs[field] = lTs;
      } else {
        merged[field] = deepCloneSafe(cp[field]);
        fieldTs[field] = cTs;
        localChanged = true;
      }
      if (Math.max(lTs, cTs) > maxTs) maxTs = Math.max(lTs, cTs);
    }
  });

  if (maxTs === 0) maxTs = Math.max(Number(lp?._ts) || 0, Number(cp?._ts) || 0, Number(cloudRowUpdatedAtMs) || 0);
  merged._ts = maxTs;
  merged._fieldTs = fieldTs;
  merged._by = shouldPush ? (lp?._by || state.activeUser?.id || DEVICE_ID) : (cp?._by || lp?._by || '');
  return { merged, localChanged, shouldPush };
}

function getEffectiveEditForQ(deck, prog, qId) {
  const shared = deck?._sharedEdits?.[qId];
  const local = prog?.edits?.[qId];
  if (!shared && !local) return null;
  if (!shared) return local;
  if (!local) return shared;
  return mergeSharedEditPatches(local, shared, 0).merged;
}

function recordSharedEditPatch(qId, changedFields, now = Date.now()) {
  if (!state.currentDeck) return null;
  if (!state.currentDeck._sharedEdits || typeof state.currentDeck._sharedEdits !== 'object') state.currentDeck._sharedEdits = {};
  const prev = state.currentDeck._sharedEdits[qId] && typeof state.currentDeck._sharedEdits[qId] === 'object' ? state.currentDeck._sharedEdits[qId] : {};
  const prevFieldTs = prev._fieldTs && typeof prev._fieldTs === 'object' ? Object.assign({}, prev._fieldTs) : {};
  const next = Object.assign({}, prev);
  Object.keys(changedFields || {}).forEach(field => {
    if (changedFields[field] === undefined) return;
    next[field] = deepCloneSafe(changedFields[field]);
    prevFieldTs[field] = now;
  });
  next._fieldTs = prevFieldTs;
  next._ts = now;
  next._by = state.activeUser?.id || DEVICE_ID;
  state.currentDeck._sharedEdits[qId] = next;
  return next;
}

function recordSharedEditPatchForDeck(deckId, prog, qId, fieldUpdates, opts = {}) {
  if (!deckId || !prog || typeof prog !== 'object') return null;
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const uid = opts.userId || state.activeUser?.id || 'anon';
  const targetDeck = opts.deck || (state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta?.id === deckId ? state.currentDeck : null);

  if (!prog.edits || typeof prog.edits !== 'object') prog.edits = {};
  const prevEdit = prog.edits[qId] && typeof prog.edits[qId] === 'object' ? prog.edits[qId] : {};
  const prevFieldTs = prevEdit._fieldTs && typeof prevEdit._fieldTs === 'object' ? Object.assign({}, prevEdit._fieldTs) : {};
  const nextEdit = Object.assign({}, prevEdit);

  let hasChange = false;
  Object.keys(fieldUpdates || {}).forEach(field => {
    if (fieldUpdates[field] === undefined) return;
    nextEdit[field] = deepCloneSafe(fieldUpdates[field]);
    prevFieldTs[field] = now;
    hasChange = true;
  });
  if (!hasChange) return null;

  nextEdit._fieldTs = prevFieldTs;
  nextEdit._ts = now;
  nextEdit._by = state.activeUser?.id || DEVICE_ID;
  prog.edits[qId] = nextEdit;

  if (targetDeck && !targetDeck.isVirtual) {
    if (!targetDeck._sharedEdits || typeof targetDeck._sharedEdits !== 'object') targetDeck._sharedEdits = {};
    const prevShared = targetDeck._sharedEdits[qId] && typeof targetDeck._sharedEdits[qId] === 'object' ? targetDeck._sharedEdits[qId] : {};
    const prevSharedTs = prevShared._fieldTs && typeof prevShared._fieldTs === 'object' ? Object.assign({}, prevShared._fieldTs) : {};
    const nextShared = Object.assign({}, prevShared);
    Object.keys(fieldUpdates || {}).forEach(field => {
      if (fieldUpdates[field] === undefined) return;
      nextShared[field] = deepCloneSafe(fieldUpdates[field]);
      prevSharedTs[field] = now;
    });
    nextShared._fieldTs = prevSharedTs;
    nextShared._ts = now;
    nextShared._by = state.activeUser?.id || DEVICE_ID;
    targetDeck._sharedEdits[qId] = nextShared;
    idbPutDeck(targetDeck).catch(() => {});
  }

  saveProgRecord(deckId, prog, targetDeck, uid);
  markDeckCloudDirty(uid, deckId);
  markSyncDirty();
  return nextEdit;
}

function applySharedPatchToQuestion(orig, patch) {
  if (!orig || !patch) return false;
  let changed = false;
  if (orig.type === 'theory') {
    if (typeof patch.html === 'string' && orig.html !== patch.html) { orig.html = patch.html; changed = true; }
  } else {
    if (typeof patch.q === 'string' && orig.q !== patch.q) { orig.q = patch.q; changed = true; }
    if (Array.isArray(patch.opts) && JSON.stringify(orig.opts) !== JSON.stringify(patch.opts)) { orig.opts = patch.opts; changed = true; }
    if (Array.isArray(patch.notes) && JSON.stringify(orig.notes) !== JSON.stringify(patch.notes)) { orig.notes = patch.notes; changed = true; }
    if (Array.isArray(patch.correct) && JSON.stringify(orig.correct) !== JSON.stringify(patch.correct)) { orig.correct = patch.correct; changed = true; }
    if (typeof patch.multiSelect === 'boolean' && orig.multiSelect !== patch.multiSelect) { orig.multiSelect = patch.multiSelect; changed = true; }
    if (Array.isArray(patch.tfAnswers) && JSON.stringify(orig.tfAnswers) !== JSON.stringify(patch.tfAnswers)) { orig.tfAnswers = patch.tfAnswers; changed = true; }
  }
  return changed;
}

async function uploadMediaInHtml(html) {
  if (!html || !html.includes('data-mid')) return html;
  const d = document.createElement('div');
  d.innerHTML = html;
  const imgs = [...d.querySelectorAll('img[data-mid]')];
  let modified = false;
  for (const img of imgs) {
    const mid = img.dataset.mid;
    if (!mid || img.dataset.cloudUrl) continue;
    const blob = await idbGetMedia(mid);
    if (!blob) continue;
    try {
      const publicUrl = await sbUploadMedia(mid, blob);
      if (!publicUrl) continue;
      img.setAttribute('data-cloud-url', publicUrl);
      img.setAttribute('src', publicUrl);
      modified = true;
    } catch {}
  }
  return modified ? d.innerHTML : html;
}

async function uploadMediaInPatch(patch) {
  const out = Object.assign({}, patch);
  if (out.html) out.html = await uploadMediaInHtml(out.html);
  if (out.q) out.q = await uploadMediaInHtml(out.q);
  if (Array.isArray(out.notes)) {
    const n2 = [];
    for (const n of out.notes) n2.push(await uploadMediaInHtml(n));
    out.notes = n2;
  }
  if (Array.isArray(out.opts)) {
    const o2 = [];
    for (const o of out.opts) o2.push({ t: await uploadMediaInHtml(o?.t || '') });
    out.opts = o2;
  }
  return out;
}

function stripEditsForUserSync(prog) {
  const clean = Object.assign({}, prog);
  delete clean.edits; // Shared edits sync via deck_edits; user_progress stays lightweight!
  return clean;
}

const quietPushInFlight = new Set();

function utf8ByteLength(str) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(str).length;
  return str.length * 3;
}

async function pushProgressOnlyQuiet(deckId, { useKeepalive = false } = {}) {
  const uid = state.activeUser?.id;
  if (!uid || !isRealCloudDeckId(deckId)) return { ok: false, skipped: true };
  if (!navigator.onLine) return { ok: false, offline: true };
  const realDeckId = String(deckId).trim();
  const lockKey = `${uid}::${realDeckId}`;
  if (!useKeepalive && quietPushInFlight.has(lockKey)) return { ok: false, busy: true };

  // Synchronously resolve cached/active progress so pagehide keepalive fetch starts before any await
  const isCurrentReal = Boolean(state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta?.id === realDeckId && state.currentProg);
  let prog = isCurrentReal ? state.currentProg : (caches.progCache.get(progressStoreKey(realDeckId, uid)) || null);
  if (!prog) {
    if (useKeepalive) return { ok: false, skipped: true };
    prog = await loadProgAsync(realDeckId, uid).catch(() => null);
    if (!prog) return { ok: false, skipped: true };
  }

  const slimCloudPayload = stripEditsForUserSync(normalizeProgObj(prog));
  const rawBody = JSON.stringify({
    user_id: uid,
    deck_id: realDeckId,
    progress_json: slimCloudPayload,
    updated_at: new Date().toISOString()
  });
  const keepalive = Boolean(useKeepalive && utf8ByteLength(rawBody) < 60000);

  if (!useKeepalive) quietPushInFlight.add(lockKey);
  try {
    await sbRest('user_progress?on_conflict=user_id,deck_id', {
      method: 'POST',
      rawBody,
      prefer: 'return=minimal,resolution=merge-duplicates',
      keepalive
    });
    if (!SANDBOX_MODE) {
      clearDeckCloudDirty(uid, realDeckId);
      return { ok: true, keepalive };
    }
    return { ok: false, sandboxBlocked: true, keepalive };
  } catch {
    return { ok: false, error: true, keepalive };
  } finally {
    if (!useKeepalive) quietPushInFlight.delete(lockKey);
  }
}

async function reconcileDirtyCloudDecks() {
  const uid = state.activeUser?.id;
  if (!uid || !navigator.onLine || isOnStudyPage()) return 0;
  const dirtyIds = getDirtyCloudDecks(uid);
  if (!dirtyIds.length) return 0;
  let okCount = 0;
  for (const deckId of dirtyIds) {
    if (isOnStudyPage()) break;
    const res = await syncDeckWithSupabase(deckId, { silent: true });
    if (res?.ok) okCount++;
  }
  return okCount;
}

async function syncDeckWithSupabase(deckId, { silent = false } = {}) {
  if (!state.activeUser || !isRealCloudDeckId(deckId)) return { ok: false };
  if (!navigator.onLine) {
    setSyncStatus('offline');
    if (!silent) toast('Đang offline — dữ liệu đã lưu an toàn trên máy');
    return { ok: false, offline: true };
  }
  if (state.syncInFlight) return { ok: false, busy: true };
  state.syncInFlight = true;
  setSyncStatus('busy');
  updateSyncHamsterPopup(true);
  try {
    flushPendingProgSave();
    await flushPendingDeckSave();

    // Ensure user exists in Supabase (in case created offline)
    await sbRest('app_users', {
      method: 'POST',
      body: { id: state.activeUser.id, name: state.activeUser.name, avatar: '🩺', pin_hash: state.activeUser.pin_hash || null },
      prefer: 'return=minimal,resolution=merge-duplicates'
    }).catch(() => {});

    const isCurrent = state.currentDeck && state.currentDeck.meta.id === deckId;
    const deck = isCurrent ? state.currentDeck : await idbGetDeck(deckId);
    let pulledEdits = 0, pushedEdits = 0, pulledDeletes = 0;

    // 1. Sync shared deck content edits (deck_edits)
    if (deck) {
      if (!deck._sharedEdits || typeof deck._sharedEdits !== 'object') deck._sharedEdits = {};
      const cloudEdits = await sbRest(`deck_edits?deck_id=eq.${encodeURIComponent(deckId)}&select=q_id,patch_json,updated_by,updated_at`);
      const cloudMap = new Map();
      (cloudEdits || []).forEach(r => cloudMap.set(Number(r.q_id), r));

      const qById = new Map(deck.questions.map(q => [q.id, q]));
      let deckModified = false;
      const deletedIds = new Set();

      // Field-level conflict merge across union of cloud and local shared edits
      const allQIds = new Set([
        ...cloudMap.keys(),
        ...Object.keys(deck._sharedEdits).map(Number).filter(Number.isFinite)
      ]);
      const toPush = [];
      for (const qId of allQIds) {
        const cloudRow = cloudMap.get(qId) || null;
        const cloudPatch = cloudRow?.patch_json || null;
        const cloudRowUpdatedAtMs = cloudRow ? (Date.parse(cloudRow.updated_at) || 0) : 0;
        const localPatch = deck._sharedEdits[qId] || null;
        const { merged, localChanged, shouldPush } = mergeSharedEditPatches(localPatch, cloudPatch, cloudRowUpdatedAtMs);

        if (localChanged) {
          deck._sharedEdits[qId] = merged;
          if (merged._deleted) {
            if (qById.has(qId)) {
              deletedIds.add(qId);
              deckModified = true;
              pulledEdits++;
              pulledDeletes++;
            }
          } else {
            const targetQ = qById.get(qId);
            if (targetQ && applySharedPatchToQuestion(targetQ, merged)) {
              deckModified = true;
              pulledEdits++;
            }
          }
        }

        if (shouldPush) {
          const uploadedPatch = await uploadMediaInPatch(merged);
          deck._sharedEdits[qId] = uploadedPatch;
          const targetQ = qById.get(qId);
          if (targetQ && !uploadedPatch._deleted) applySharedPatchToQuestion(targetQ, uploadedPatch);
          toPush.push({
            deck_id: deckId,
            q_id: qId,
            patch_json: uploadedPatch,
            updated_by: state.activeUser.id,
            updated_at: new Date(uploadedPatch._ts || Date.now()).toISOString()
          });
          deckModified = true;
          pushedEdits++;
        }
      }
      if (deletedIds.size) {
        deck.questions = deck.questions.filter(q => !deletedIds.has(q.id));
        deletedIds.forEach(id => qById.delete(id));
      }
      if (toPush.length) {
        await sbRest('deck_edits?on_conflict=deck_id,q_id', {
          method: 'POST',
          body: toPush,
          prefer: 'return=minimal,resolution=merge-duplicates'
        });
      }
      if (deckModified) {
        deck._searchIndex = buildSearchIndex(deck);
        await idbPutDeck(deck);
      }
    }

    // 2. Sync per-user lightweight progress & highlights JSON (user_progress)
    const localProg = isCurrent ? state.currentProg : await loadProgAsync(deckId);
    const progRows = await sbRest(
      `user_progress?user_id=eq.${encodeURIComponent(state.activeUser.id)}&deck_id=eq.${encodeURIComponent(deckId)}&select=progress_json,updated_at`
    );
    const cloudProg = progRows && progRows[0] && progRows[0].progress_json ? progRows[0].progress_json : null;
    const mergedProg = cloudProg ? smartMergeProgress(localProg, cloudProg) : normalizeProgObj(localProg);
    if (deck) reconcileWriteOnceDoneAt(deck, mergedProg, loadStudyPlan());
    const slimCloudPayload = stripEditsForUserSync(mergedProg);

    saveProgRecord(deckId, mergedProg, deck || null);
    if (isCurrent) state.currentProg = mergedProg;

    await sbRest('user_progress?on_conflict=user_id,deck_id', {
      method: 'POST',
      body: {
        user_id: state.activeUser.id,
        deck_id: deckId,
        progress_json: slimCloudPayload,
        updated_at: new Date().toISOString()
      },
      prefer: 'return=minimal,resolution=merge-duplicates'
    });

    if (!SANDBOX_MODE) clearDeckCloudDirty(state.activeUser.id, deckId);
    state.syncDirty = false;
    setSyncStatus('ok');
    setTimeout(() => { if (!state.syncDirty && !state.syncInFlight) setSyncStatus('idle'); }, 2200);

    // Refresh current UI smoothly without losing scroll position
    if (isCurrent) {
      if (pulledDeletes > 0) appHooks.rebuildCurrentDeckMaps();
      if ($('page-dashboard').classList.contains('active')) appHooks.renderDashboard();
      else if ($('page-study').classList.contains('active')) {
        if (pulledDeletes > 0) appHooks.renderStudyPage();
        else {
          caches.cardElMap.forEach((_, qId) => appHooks.refreshSingleCard(qId));
          appHooks.updateCounters();
        }
      }
    }
    if (!silent) {
      const editNote = (pulledEdits || pushedEdits) ? ` · Sửa HTML: ↓${pulledEdits} ↑${pushedEdits}` : '';
      toast(`Đã đồng bộ xong (${state.activeUser.name})${editNote}`);
    }
    return { ok: true, pulledEdits, pushedEdits };
  } catch (err) {
    console.error('Sync error:', err);
    setSyncStatus('dirty', 'Lỗi đồng bộ', 'warning');
    if (!silent) toast('Lỗi đồng bộ Supabase — kiểm tra mạng hoặc bảng SQL');
    return { ok: false, error: err };
  } finally {
    state.syncInFlight = false;
    updateSyncHamsterPopup(false);
  }
}

async function syncAllNow({ silent = false } = {}) {
  if (!state.activeUser) {
    if (!silent) toast('Hãy chọn người dùng trước khi đồng bộ');
    appHooks.navigate('#users');
    return;
  }
  if (!navigator.onLine) {
    setSyncStatus('offline');
    if (!silent) toast('Đang offline — không thể đồng bộ lúc này');
    return;
  }
  if (state.currentDeck && ($('page-study').classList.contains('active') || $('page-dashboard').classList.contains('active'))) {
    if (state.currentDeck.isVirtual) {
      flushPendingProgSave();
      const dirtyIds = getDirtyCloudDecks(state.activeUser.id);
      for (const id of dirtyIds) await syncDeckWithSupabase(id, { silent: true });
      if (!silent) toast(`Đã đồng bộ ${dirtyIds.length} bộ đề liên quan`);
      return;
    }
    await syncDeckWithSupabase(state.currentDeck.meta.id, { silent });
    return;
  }
  // On Page 1 (Library): refresh users, cloud catalog, and sync all locally installed decks
  setSyncStatus('busy');
  await fetchUsersList();
  await loadCloudCatalog();
  let okCount = 0;
  for (const meta of state.allDecksMeta) {
    const res = await syncDeckWithSupabase(meta.id, { silent: true });
    if (res.ok) okCount++;
  }
  setSyncStatus('ok');
  setTimeout(() => { if (!state.syncDirty && !state.syncInFlight) setSyncStatus('idle'); }, 2200);
  if (!silent) toast(`Đã đồng bộ ${okCount}/${state.allDecksMeta.length} bộ đề cho ${state.activeUser.name}`);
}

async function loadCloudCatalog() {
  try {
    const res = await fetch('./decks/catalog.json?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) { state.cloudCatalog = []; state.cloudCatalogLoaded = true; renderCloudCatalog(); return; }
    const data = await res.json();
    state.cloudCatalog = Array.isArray(data) ? data : [];
  } catch {
    state.cloudCatalog = [];
  }
  state.cloudCatalogLoaded = true;
  renderCloudCatalog();
}

function renderCloudCatalog() {
  const sec = $('cloud-sec'), grid = $('cloud-grid');
  if (!sec || !grid) return;
  sec.classList.remove('hidden');
  if (!state.cloudCatalog.length) {
    grid.innerHTML = `<div class="nb-card nb-card-white"><div class="nb-card-meta">${
      !state.cloudCatalogLoaded ? 'Đang tải kho bộ đề online...' : (navigator.onLine ? 'Chưa có bộ đề nào trong kho online (hoặc chưa đẩy thư mục decks/).' : 'Đang offline — không thể tải danh sách kho online.')
    }</div></div>`;
    return;
  }
  const localIds = new Set(state.allDecksMeta.map(d => d.id));
  const cloudPastels = ['nb-card-p1', 'nb-card-p0', 'nb-card-p2', 'nb-card-p3', 'nb-card-p4', 'nb-card-p5'];
  grid.innerHTML = state.cloudCatalog.map((item, idx) => {
    const hasLocal = localIds.has(item.id);
    const bgCls = cloudPastels[idx % cloudPastels.length];
    return `
      <div class="nb-card ${bgCls}">
        <div class="nb-card-top">
          <span class="nb-pill-tag${hasLocal ? ' nb-pill-active' : ''}">${hasLocal ? '✓ ĐÃ TẢI' : 'ONLINE'}</span>
          ${NB_CLOUD_SVG_SM}
        </div>
        <h3 class="nb-card-title">${escHtml(item.title)}</h3>
        <div class="nb-card-meta">${item.count || 0} CÂU · ${item.sections || 0} CHỦ ĐỀ${item.sizeMB ? ` · ${item.sizeMB} MB` : ''}</div>
        <div class="nb-card-foot">
          ${hasLocal
            ? `<button class="nb-btn nb-btn-primary nb-btn-sm" style="flex:1;" data-open-deck="${escHtml(item.id)}">MỞ NGAY →</button>
               <button class="nb-btn nb-btn-sm" data-cloud-load="${escHtml(item.id)}">TẢI LẠI ↻</button>`
            : `<button class="nb-btn nb-btn-primary nb-btn-sm" style="flex:1;" data-cloud-load="${escHtml(item.id)}">${NB_CLOUD_SVG_SM}<span>TẢI VỀ HỌC →</span></button>`}
        </div>
      </div>
    `;
  }).join('');
}

async function importCloudDeck(deckId) {
  const item = state.cloudCatalog.find(x => x.id === deckId);
  if (!item || !item.file) return;
  toast(`Đang tải ${item.title}...`);
  try {
    const res = await fetch(item.file, { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const html = await res.text();
    const parsed = ingestRawContent(html, item.file);
    if (parsed.error || !parsed.deck) throw new Error('Invalid deck');
    const deck = parsed.deck;
    deck.sections = deck.sections.map(s => {
      const o = { id: String(s.id), name: s.name };
      if (s.parentId) o.parentId = String(s.parentId);
      return o;
    });
    deck.questions.forEach(q => {
      q.sec = String(q.sec);
      q.secs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [q.sec];
    });
    deck._searchIndex = buildSearchIndex(deck);
    await idbPutDeck(deck);
    await appHooks.refreshDecksMeta();
    await appHooks.selectDeck(deck.meta.id);
    renderCloudCatalog();
    appHooks.renderLibrary();
    await syncDeckWithSupabase(deck.meta.id, { silent: true });
    toast(`Đã tải xong: ${deck.meta.title}`);
    appHooks.navigate('#dashboard');
  } catch (err) {
    console.error(err);
    toast('Không thể tải bộ đề từ kho online');
  }
}

export {
  hashPin,
  sbRest,
  sbUploadMedia,
  updateUserPills,
  setSyncStatus,
  markSyncDirty,
  isOnStudyPage,
  isOnDashboardPage,
  updateSyncHamsterPopup,
  getUserPrefix2,
  getUserInitialsPrefix,
  scheduleBackgroundSync,
  migrateLegacyProgToUser,
  nbInitials,
  fetchUsersList,
  renderUsersPage,
  selectUserProfile,
  createNewUserProfile,
  getPatchFieldTs,
  mergeSharedEditPatches,
  getEffectiveEditForQ,
  recordSharedEditPatch,
  recordSharedEditPatchForDeck,
  applySharedPatchToQuestion,
  uploadMediaInHtml,
  uploadMediaInPatch,
  stripEditsForUserSync,
  pushProgressOnlyQuiet,
  reconcileDirtyCloudDecks,
  syncDeckWithSupabase,
  syncAllNow,
  loadCloudCatalog,
  renderCloudCatalog,
  importCloudDeck
};
