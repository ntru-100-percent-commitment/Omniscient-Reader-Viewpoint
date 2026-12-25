/* === [js/main.js — App bootstrap, appHooks wiring, DOM event delegation & Service Worker] === */
import { SANDBOX_MODE, lsKey } from './config.js';
import { initIconSprite } from './icons.js';
import { state, caches, appHooks } from './state.js';
import { $, normVN, stripHtml, fmtDMY, toast, showPromptDialog, showConfirmDialog } from './utils.js';
import { seedTomorrowFsrsCard } from './fsrs.js';
import { initReMeta } from './re-queue.js';
import { isVirtualSession, getVirtualMeta, flushVirtualSessionToOriginDecks, clearVirtualSession, gradeReCardCold, startGlobalFsrsSession, startReQueueSession } from './virtual-session.js';
import { openDB, idbGetDeck, idbPutDeck, idbDeleteDeck, idbDeleteDeckStat, insertImageAtCaret, getDirtyCloudDecks, flushPendingProgSave, flushPendingDeckSave, hydrateUserProgressCache, scheduleSaveProg, progressStoreKey } from './storage.js';
import { defaultDeckPlan, normalizeDeckPlan, loadStudyPlan, buildDeckStatsRecord, reconcileWriteOnceDoneAt, toggleTopicDone, toggleTopicSkip, renderLibraryPaceCommandBar, openStudyPlanModal, saveStudyPlanFromModal, openDeckPlanModal, saveDeckPlanFromModal, resetDeckPlanOverrides, toggleDeckExcludedFromLibrary } from './plan.js';
import { markSyncDirty, scheduleBackgroundSync, isOnStudyPage, setSyncStatus, migrateLegacyProgToUser, updateUserPills, fetchUsersList, renderUsersPage, selectUserProfile, createNewUserProfile, pushProgressOnlyQuiet, reconcileDirtyCloudDecks, syncDeckWithSupabase, syncAllNow, loadCloudCatalog, getEffectiveEditForQ, recordSharedEditPatchForDeck, nbInitials, getUserPrefix2, importCloudDeck } from './sync.js';
import { finalizeIngest, populateGroupSubSourceSelect, renderGroupModalPreview, openNextPendingIngest, handleIngest, selectDeck, rebuildCurrentDeckMaps, deleteCardPermanently } from './ingest.js';
import { syncMergeFormatUI, openMergeModal, refreshMergeSources, updateMergeTopicSummary, filterMergeTopicList, renderMergeTopicPreview, runMergeExport, parseMultiDeckBundle, restoreMultiDeckBundle, exportAllDecksHTML, exportFullHTML, importStudyDataFile } from './merge-export.js';
import { navigate, handleRoute, refreshDecksMeta, renderLibraryOverview, renderLibrary } from './library.js';
import { getActiveAnswer, getActiveElims, setActiveElims, deleteActiveElims, isQuestionAnswered, getOptOrder, reorderCardOptionsInPlace, toggleCardShuffle, flushPendingTopicFilterMenu, syncTopicFilterBtnLabel, renderStudyPage, getEffectiveQuestion, applyFiltersAndRender, refreshSingleCard, updateCounters, stopExamClock, submitExam, runSearch, jumpToSearchResult, scrollToQuestionId, commitAnswer, applyFsrsRating, applyCardLanguageDOM, closeSrsCompleteModal, handleSrsContinueUnseen, handleSrsReviewStillDue, handleSrsFinish } from './study-core.js';
import { hideFloatHighlightBar, evaluateSelectionForFloatHl, openHighlightBar, closeHighlightBar, applyHighlightClass, syncUndoScope, captureQuestionSnapshot, pushEditUndo, undoLastEdit, pellUpdateStates, addChoiceInEditMode, deleteChoiceInEditMode, toggleInlineEdit, startAddUserNote, saveAnswerKeyFromDOM, saveCardEditsFromDOM } from './study-editor.js';
import { updateDiagPoolHint, startDiagnosticSprint, finishDiagnosticSprint } from './diagnostic.js';
import { renderHeatmapInto, renderHeatmap, renderDashboard, updateExamPoolHint, startStudyTopic, startSrsMode, resumeExamFromDraft, startExamMode } from './dashboard.js';
import { openKgBatchQueue, renderKgPage } from './kg-queue.js';
import { openCoopTriagePage } from './coop-triage.js';
import { saveExamDraft } from './mock-history.js';

const STUDY_CHECKPOINT_INTERVAL_MS = 45000;
const STUDY_CHECKPOINT_ANSWERS = 10;
let studyAnswersSinceCheckpoint = 0;

const KG_AI_MAX_CHARS = 3899;
const KG_AI_PROMPT_HEADER =
`Tôi sai câu sau do hổng kiến thức (Knowledge Gap). Dựa chặt vào nguồn trong notebook (thiếu/mâu thuẫn nguồn phải nêu rõ, không tự suy diễn), hãy khái quát mảng kiến thức tôi đang yếu và dạy lại theo hướng high-yield, tối đa hiệu suất thi:
1. CHẨN ĐOÁN LỖ HỔNG: Gọi tên chính xác chủ đề/cơ chế cốt lõi câu này kiểm tra và điểm dễ hiểu nhầm.
2. HỆ THỐNG KIẾN THỨC HIGH-YIELD: Tóm gọn toàn bộ trọng tâm ăn điểm của mảng này (cơ chế, tiêu chuẩn chẩn đoán, phân độ, chỉ định/chống chỉ định, ngoại lệ kinh điển; ưu tiên bảng phân biệt các cặp dễ nhầm).
3. GIẢI MÃ CÂU HỎI: Chốt đáp án đúng + từ khóa quyết định; giải thích bẫy từng ý sai (1 dòng/ý).
4. CHỐT NHỚ NHANH: 2–3 nguyên tắc cốt lõi để gặp dạng tương tự chọn đúng ngay.
DẪN NGUỒN: Ghi [Tên tài liệu — tr. X] ngay cạnh nhận định chính.`;

function compressPromptWs(str) {
  return String(str || '').replace(/[ \t]+/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function buildKgAiPrompt({ caseTxt = '', stemTxt = '', optsTxt = '', keyAnswerTxt = '', originLoc = '', langLabel = '', maxChars = KG_AI_MAX_CHARS }) {
  const assemble = (cTxt, sTxt, oTxt, kTxt, locTxt, lTxt) => {
    const qBlock = cTxt
      ? `Ca lâm sàng:\n${cTxt}\n\nCâu hỏi:\n${sTxt}${oTxt ? '\n' + oTxt : ''}`
      : `${sTxt}${oTxt ? '\n' + oTxt : ''}`;
    return `${KG_AI_PROMPT_HEADER}\n\n${qBlock}\nĐáp án trong tài liệu của tôi: ${kTxt}\nVị trí câu gốc: ${locTxt}\nNgôn ngữ đang xem: ${lTxt}`;
  };

  let c = String(caseTxt || '').trim();
  let s = String(stemTxt || '').trim();
  let o = String(optsTxt || '').trim();
  let k = String(keyAnswerTxt || '').trim();
  let loc = String(originLoc || '').trim();
  const l = String(langLabel || '').trim();

  let out = assemble(c, s, o, k, loc, l);
  if (out.length <= maxChars) return out;

  c = compressPromptWs(c);
  s = compressPromptWs(s);
  o = compressPromptWs(o);
  k = compressPromptWs(k);
  loc = compressPromptWs(loc);
  out = assemble(c, s, o, k, loc, l);
  if (out.length <= maxChars) return out;

  if (c) {
    c = c.replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim();
    out = assemble(c, s, o, k, loc, l);
    if (out.length <= maxChars) return out;

    const baseNoCase = assemble('', s, o, k, loc, l);
    const wrapperExtra = assemble('X', s, o, k, loc, l).length - baseNoCase.length - 1;
    const availForCase = maxChars - baseNoCase.length - wrapperExtra;
    if (availForCase >= 2) {
      c = c.slice(0, availForCase - 1).trimEnd() + '…';
      return assemble(c, s, o, k, loc, l);
    }
    c = '';
    out = assemble(c, s, o, k, loc, l);
    if (out.length <= maxChars) return out;
  }

  // Defensive fallback only when no vignette exists or non-vignette fields alone exceed budget
  s = s.replace(/\s*\n\s*/g, ' ');
  o = o.replace(/[ \t]+/g, ' ');
  out = assemble('', s, o, k, loc, l);
  if (out.length <= maxChars) return out;

  if (loc.length > 60) {
    loc = loc.slice(0, 59).trimEnd() + '…';
    out = assemble('', s, o, k, loc, l);
    if (out.length <= maxChars) return out;
  }
  return out.slice(0, maxChars - 1).trimEnd() + '…';
}

function runSilentStudyCheckpoint({ useKeepalive = false } = {}) {
  flushPendingProgSave({ onlyIfPending: true });
  flushPendingDeckSave();
  if (!state.activeUser?.id || !navigator.onLine) return;
  const dirtyIds = getDirtyCloudDecks(state.activeUser.id);
  if (!dirtyIds.length) return;
  studyAnswersSinceCheckpoint = 0;
  dirtyIds.forEach(deckId => {
    pushProgressOnlyQuiet(deckId, { useKeepalive });
  });
}

function noteStudyAnswerCommitted() {
  if (!isOnStudyPage()) return;
  studyAnswersSinceCheckpoint++;
  if (studyAnswersSinceCheckpoint >= STUDY_CHECKPOINT_ANSWERS) {
    runSilentStudyCheckpoint({ useKeepalive: false });
  }
}

// Register all upward cross-layer hooks once before boot() (strict zero-cycle DAG)
Object.assign(appHooks, {
  navigate,
  renderLibrary,
  renderDashboard,
  renderStudyPage,
  refreshSingleCard,
  updateCounters,
  syncFilterCheckboxes,
  stopExamClock,
  hideFloatHighlightBar,
  closeHighlightBar,
  syncUndoScope,
  finishDiagnosticSprint,
  markSyncDirty,
  scheduleBackgroundSync,
  syncDeckWithSupabase,
  refreshDecksMeta,
  selectDeck,
  rebuildCurrentDeckMaps,
  defaultDeckPlan,
  normalizeDeckPlan,
  loadStudyPlan,
  buildDeckStatsRecord,
  reconcileWriteOnceDoneAt,
  saveCardEditsFromDOM,
  captureQuestionSnapshot,
  pushEditUndo,
  parseMultiDeckBundle,
  restoreMultiDeckBundle,
  getEffectiveQuestion,
  isVirtualSession,
  flushVirtualSessionToOriginDecks,
  clearVirtualSession,
  noteStudyAnswerCommitted,
  renderHeatmapInto,
  openKgBatchQueue,
  renderKgPage,
  getEffectiveEditForQ,
  openCoopTriagePage,
  resumeExamFromDraft,
});

if (SANDBOX_MODE) {
  document.body?.classList.add('sandbox-mode');
  document.getElementById('sandbox-banner')?.classList.remove('hidden');
}

function setUIScale(val) {
  const s = String(val);
  document.documentElement.style.setProperty('--ui-scale', s);
  localStorage.setItem(lsKey('uiscale'), s);
  document.querySelectorAll('[data-uiscale]').forEach(b => b.classList.toggle('active', b.dataset.uiscale === s));
}

function syncTranslateSwitchUI() {
  const btn = $('sw-translate');
  const st = $('sw-translate-st');
  if (btn) btn.classList.toggle('on', Boolean(state.defaultLangVi));
  if (st) st.textContent = state.defaultLangVi ? 'VI' : 'EN';
}

function setRetroMode(on) {
  const active = !!on;
  document.body.classList.toggle('retro-ui', active);
  localStorage.setItem(lsKey('retro_ui'), active ? '1' : '0');
  document.querySelectorAll('[data-toggle-retro]').forEach(cb => { cb.checked = active; });
}

function syncFilterCheckboxes() { document.querySelectorAll('#filter-drop-menu input[type="checkbox"]').forEach(cb => cb.checked = caches.activeFilters.has(cb.value)); }

function setDarkTheme(isDark) {
  const active = !!isDark;
  document.body.classList.toggle('dark', active);
  localStorage.setItem(lsKey('theme'), active ? 'dark' : 'light');
  document.querySelectorAll('[data-toggle-theme]').forEach(cb => { cb.checked = active; });
}

function setStudyBuffer(enabled) {
  const on = !!enabled;
  document.body.classList.toggle('study-no-buffer', !on);
  localStorage.setItem(lsKey('study_buf'), on ? '1' : '0');
  const btn = $('tool-toggle-buf');
  if (btn) {
    btn.classList.toggle('active', on);
  }
}

function initEvents() {
  document.querySelectorAll('[data-toggle-theme]').forEach(cb => {
    cb.addEventListener('change', () => setDarkTheme(cb.checked));
  });
  setDarkTheme(localStorage.getItem(lsKey('theme')) === 'dark');
  setStudyBuffer(localStorage.getItem(lsKey('study_buf')) !== '0');
  document.body.classList.add('retro-ui');
  $('tool-toggle-buf')?.addEventListener('click', () => {
    setStudyBuffer(document.body.classList.contains('study-no-buffer'));
  });
  $('tool-undo')?.addEventListener('click', () => { undoLastEdit(); });

  document.querySelectorAll('[data-sync-btn]').forEach(b => b.addEventListener('click', () => syncAllNow({ silent: false })));
  document.querySelectorAll('[data-switch-user]').forEach(b => b.addEventListener('click', () => navigate('#users')));

  $('users-refresh-btn').addEventListener('click', async () => {
    $('users-status').textContent = 'Đang tải danh sách hồ sơ...';
    await fetchUsersList();
    renderUsersPage();
  });
  $('users-grid').addEventListener('click', async e => {
    if (e.target.closest('#add-user-card')) {
      $('uc-name-input').value = '';
      $('uc-pin-input').value = '';
      $('user-create-modal').classList.remove('hidden');
      requestAnimationFrame(() => $('uc-name-input').focus());
      return;
    }
    const card = e.target.closest('[data-pick-user]');
    if (card) {
      const u = state.usersList.find(x => x.id === card.dataset.pickUser);
      if (u) await selectUserProfile(u);
    }
  });
  $('uc-cancel-btn').addEventListener('click', () => $('user-create-modal').classList.add('hidden'));
  $('user-create-modal').addEventListener('click', e => { if (e.target.id === 'user-create-modal') $('user-create-modal').classList.add('hidden'); });
  $('uc-form').addEventListener('submit', e => { e.preventDefault(); createNewUserProfile(); });

  $('cloud-refresh-btn').addEventListener('click', () => loadCloudCatalog().then(() => toast('Đã làm mới kho bộ đề online')));
  $('cloud-grid').addEventListener('click', async e => {
    const openBtn = e.target.closest('[data-open-deck]');
    const loadBtn = e.target.closest('[data-cloud-load]');
    if (openBtn) { await selectDeck(openBtn.dataset.openDeck); navigate('#dashboard'); }
    else if (loadBtn) { await importCloudDeck(loadBtn.dataset.cloudLoad); }
  });

  window.addEventListener('online', () => { setSyncStatus(state.syncDirty ? 'dirty' : 'idle'); if (state.syncDirty) scheduleBackgroundSync(); });
  window.addEventListener('offline', () => setSyncStatus('offline'));

  document.querySelectorAll('[data-uiscale]').forEach(b => b.addEventListener('click', () => setUIScale(b.dataset.uiscale)));
  $('dash-back-lib-btn').addEventListener('click', () => navigate('#library'));

  document.querySelectorAll('[data-hm-scope]').forEach(b => {
    b.addEventListener('click', () => {
      state.hmScope = b.dataset.hmScope;
      document.querySelectorAll('[data-hm-scope]').forEach(x => x.classList.toggle('active', x.dataset.hmScope === state.hmScope));
      renderHeatmap();
    });
  });
  $('hm-prev').addEventListener('click', () => { state.hmPageOffset--; renderHeatmap(); });
  $('hm-now').addEventListener('click', () => { state.hmPageOffset = 0; renderHeatmap(); });
  $('hm-next').addEventListener('click', () => { if (state.hmPageOffset < 0) { state.hmPageOffset++; renderHeatmap(); } });
  $('hm-grid').addEventListener('click', e => {
    const cell = e.target.closest('.hm-cell');
    if (!cell || cell.classList.contains('future')) return;
    $('hm-grid').querySelectorAll('.hm-cell.selected').forEach(c => c.classList.remove('selected'));
    cell.classList.add('selected');
    const n = Number(cell.dataset.n), ok = Number(cell.dataset.ok), srs = Number(cell.dataset.srs);
    $('hm-detail').textContent = `${fmtDMY(cell.dataset.day)} · ${n} câu · Đúng ${n ? Math.round((ok / n) * 100) : 0}% · SRS: ${srs}`;
  });

  document.addEventListener('selectionchange', () => {
    if (!isOnStudyPage()) return;
    const sel = window.getSelection(); if (!sel || !sel.rangeCount) return;
    const r = sel.getRangeAt(0), anc = r.commonAncestorContainer;
    const field = (anc.nodeType === 1 ? anc : anc.parentElement)?.closest('.editable-field');
    if (field && field.isContentEditable) { state.lastEditRange = r.cloneRange(); state.lastEditCard = field.closest('.q-card'); }
  });

  $('inline-img-input').addEventListener('change', async e => {
    if (e.target.files[0] && state.pendingImgCard) await insertImageAtCaret(e.target.files[0], state.pendingImgCard);
    e.target.value = ''; state.pendingImgCard = null;
  });
  $('img-lightbox').addEventListener('click', () => $('img-lightbox').classList.add('hidden'));

  $('grp-source-list').addEventListener('change', () => { populateGroupSubSourceSelect(false); renderGroupModalPreview(); });
  $('grp-sub-source').addEventListener('change', renderGroupModalPreview);
  $('grp-multi-box').addEventListener('change', renderGroupModalPreview);
  $('grp-sel-all').addEventListener('click', () => { document.querySelectorAll('.grp-pick-cb').forEach(cb => cb.checked = true); });
  $('grp-sel-none').addEventListener('click', () => { document.querySelectorAll('.grp-pick-cb').forEach(cb => cb.checked = false); });
  $('grp-cancel-btn').addEventListener('click', () => {
    state.pendingIngest = null; $('group-modal').classList.add('hidden');
    openNextPendingIngest();
  });
  $('grp-confirm-btn').addEventListener('click', async () => {
    if (!state.pendingIngest) return;
    const picked = new Set([...document.querySelectorAll('.grp-pick-cb:checked')].map(cb => cb.value));
    if (!picked.size) { toast('Chọn ít nhất 1 nhóm chủ đề để nạp'); return; }
    const selId = document.querySelector('input[name="grp-source"]:checked')?.value || state.pendingIngest.sources[0].id;
    const source = state.pendingIngest.sources.find(s => s.id === selId) || state.pendingIngest.sources[0];
    const subId = $('grp-sub-source').value;
    const subSource = subId ? state.pendingIngest.sources.find(s => s.id === subId) : null;
    const multiMode = (source.hasMulti || subSource?.hasMulti) ? (document.querySelector('input[name="grp-multi"]:checked')?.value || 'primary') : 'primary';
    const { deck, embeddedProg } = state.pendingIngest;
    state.pendingIngest = null; $('group-modal').classList.add('hidden');
    const hasMore = state.ingestQueue.length > 0;
    await finalizeIngest(deck, embeddedProg, source, multiMode, picked, hasMore, subSource);
    if (hasMore) openNextPendingIngest();
  });

  $('open-merge-btn').addEventListener('click', openMergeModal);
  $('merge-deck-list').addEventListener('change', refreshMergeSources);
  $('merge-source-list').addEventListener('change', renderMergeTopicPreview);
  $('merge-multi-box').addEventListener('change', renderMergeTopicPreview);
  $('merge-topic-list').addEventListener('change', updateMergeTopicSummary);
  $('merge-topic-filter').addEventListener('input', filterMergeTopicList);
  $('merge-sel-all').addEventListener('click', () => {
    document.querySelectorAll('#merge-topic-list label').forEach(lbl => {
      if (lbl.style.display !== 'none') { const cb = lbl.querySelector('.merge-topic-cb'); if (cb) cb.checked = true; }
    });
    updateMergeTopicSummary();
  });
  $('merge-sel-none').addEventListener('click', () => {
    document.querySelectorAll('#merge-topic-list label').forEach(lbl => {
      if (lbl.style.display !== 'none') { const cb = lbl.querySelector('.merge-topic-cb'); if (cb) cb.checked = false; }
    });
    updateMergeTopicSummary();
  });
  $('merge-format').addEventListener('change', syncMergeFormatUI);
  $('merge-cancel-btn').addEventListener('click', () => { state.mergeState = null; $('merge-modal').classList.add('hidden'); });
  $('merge-run-btn').addEventListener('click', runMergeExport);

  $('file-input').addEventListener('change', async e => { for (const f of e.target.files) await handleIngest(await f.text(), f.name); e.target.value = ''; });
  const dz = $('drop-zone');
  dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', async e => { e.preventDefault(); dz.classList.remove('dragover'); for (const f of e.dataTransfer.files) await handleIngest(await f.text(), f.name); });
  $('paste-load-btn').addEventListener('click', () => handleIngest($('paste-input').value, 'pasted'));
  $('lib-goto-dash').addEventListener('click', () => navigate('#dashboard'));

  $('deck-grid').addEventListener('click', async e => {
    const exclBtn = e.target.closest('[data-toggle-exclude-deck]');
    if (exclBtn) {
      e.stopPropagation();
      await toggleDeckExcludedFromLibrary(exclBtn.dataset.toggleExcludeDeck);
      return;
    }
    const openId = e.target.closest('[data-open-deck]')?.dataset.openDeck;
    const delId = e.target.closest('[data-del-deck]')?.dataset.delDeck;
    const renId = e.target.closest('[data-rename-deck]')?.dataset.renameDeck;
    if (openId) { await selectDeck(openId); navigate('#dashboard'); }
    if (renId) {
      const d = await idbGetDeck(renId); if (!d) return;
      const next = await showPromptDialog('Đổi tên bộ đề', 'Nhập tên mới cho bộ đề:', d.meta.title, 'Lưu tên');
      if (next && next.trim()) {
        d.meta.title = next.trim(); await idbPutDeck(d);
        if (state.currentDeck?.meta.id === renId) state.currentDeck.meta.title = d.meta.title;
        await refreshDecksMeta(); renderLibrary(); toast('Đã đổi tên bộ đề');
      }
    }
    if (delId && await showConfirmDialog('Xóa bộ đề', 'Xóa bộ đề này khỏi thư viện offline?', 'Xóa', true)) {
      await idbDeleteDeck(delId);
      await idbDeleteDeckStat(delId);
      caches.deckStatsCache.delete(progressStoreKey(delId));
      if (state.currentDeck?.meta.id === delId) state.currentDeck = null;
      await refreshDecksMeta(); renderLibraryPaceCommandBar(); renderLibrary();
    }
  });

  $('lib-open-plan-btn')?.addEventListener('click', openStudyPlanModal);
  $('lib-hm-prev')?.addEventListener('click', () => { state.libHmPageOffset--; renderLibraryOverview(); });
  $('lib-hm-next')?.addEventListener('click', () => { if (state.libHmPageOffset < 0) { state.libHmPageOffset++; renderLibraryOverview(); } });
  $('lib-hm-grid')?.addEventListener('click', e => {
    const cell = e.target.closest('.hm-cell');
    if (!cell || cell.classList.contains('future')) return;
    $('lib-hm-grid').querySelectorAll('.hm-cell.selected').forEach(c => c.classList.remove('selected'));
    cell.classList.add('selected');
    const n = Number(cell.dataset.n), ok = Number(cell.dataset.ok), srs = Number(cell.dataset.srs);
    if ($('lib-hm-detail')) $('lib-hm-detail').textContent = `${fmtDMY(cell.dataset.day)} · ${n} MCQs · ${n ? Math.round((ok / n) * 100) : 0}% · SRS ${srs}`;
  });
  $('lib-srs-launch-btn')?.addEventListener('click', () => startGlobalFsrsSession());
  $('lib-kg-launch-btn')?.addEventListener('click', () => openKgBatchQueue({ deckId: null, returnHash: '#library' }));
  $('lib-triage-btn')?.addEventListener('click', () => openCoopTriagePage({ returnHash: '#library' }));
  $('lib-re-launch-btn')?.addEventListener('click', () => startReQueueSession({ deckId: null }));
  $('dash-pace-strip')?.addEventListener('click', e => {
    if (e.target.closest('#dash-open-plan-btn')) {
      openDeckPlanModal();
    }
  });
  $('plan-cancel-btn')?.addEventListener('click', () => $('study-plan-modal').classList.add('hidden'));
  $('study-plan-modal')?.addEventListener('click', e => {
    if (e.target.id === 'study-plan-modal') $('study-plan-modal').classList.add('hidden');
  });
  $('study-plan-form')?.addEventListener('submit', saveStudyPlanFromModal);
  $('dplan-cancel-btn')?.addEventListener('click', () => $('deck-plan-modal').classList.add('hidden'));
  $('deck-plan-modal')?.addEventListener('click', e => {
    if (e.target.id === 'deck-plan-modal') $('deck-plan-modal').classList.add('hidden');
  });
  $('dplan-reset-btn')?.addEventListener('click', resetDeckPlanOverrides);
  $('deck-plan-form')?.addEventListener('submit', saveDeckPlanFromModal);

  $('srs-done-close')?.addEventListener('click', closeSrsCompleteModal);
  $('srs-complete-modal')?.addEventListener('click', e => {
    if (e.target.id === 'srs-complete-modal') closeSrsCompleteModal();
  });
  $('srs-done-continue')?.addEventListener('click', () => handleSrsContinueUnseen());
  $('srs-done-ahead')?.addEventListener('click', () => handleSrsReviewStillDue());
  $('srs-done-finish')?.addEventListener('click', () => handleSrsFinish());

  $('deck-switcher').addEventListener('click', async e => {
    if (e.target.closest('#dash-add-new')) { navigate('#library'); return; }
    const btn = e.target.closest('[data-switch-deck]');
    if (btn) { await selectDeck(btn.dataset.switchDeck); renderDashboard(); }
  });
  $('topic-expand-all').addEventListener('click', () => {
    if (!state.currentDeckTree) return;
    state.currentDeckTree.mothers.forEach(m => { if (m.children.length) caches.expandedMotherIds.add(m.id); });
    document.querySelectorAll('#topic-list [data-sub-list]').forEach(el => el.classList.remove('hidden'));
    document.querySelectorAll('#topic-list [data-toggle-mother]').forEach(btn => {
      btn.textContent = '▾'; btn.setAttribute('aria-expanded', 'true'); btn.title = 'Thu gọn chủ đề con';
    });
  });
  $('topic-collapse-all').addEventListener('click', () => {
    caches.expandedMotherIds.clear();
    document.querySelectorAll('#topic-list [data-sub-list]').forEach(el => el.classList.add('hidden'));
    document.querySelectorAll('#topic-list [data-toggle-mother]').forEach(btn => {
      btn.textContent = '▸'; btn.setAttribute('aria-expanded', 'false'); btn.title = 'Mở rộng chủ đề con';
    });
  });
  $('topic-list').addEventListener('click', e => {
    const tagPill = e.target.closest('[data-open-topic-tag]');
    if (tagPill) {
      e.stopPropagation();
      startStudyTopic(tagPill.dataset.openTopicTag, tagPill.dataset.tagValue);
      return;
    }
    if (e.target.closest('.topic-done-cb-wrap') || e.target.closest('.topic-done-cb')) {
      e.stopPropagation();
      return;
    }
    const skipBtn = e.target.closest('[data-skip-node]');
    if (skipBtn) {
      e.stopPropagation();
      toggleTopicSkip(skipBtn.dataset.skipNode);
      return;
    }
    if (e.target.closest('[data-no-open]')) {
      e.stopPropagation();
      return;
    }
    const toggleBtn = e.target.closest('[data-toggle-mother]');
    if (toggleBtn) {
      e.stopPropagation();
      const mid = toggleBtn.dataset.toggleMother;
      const wrap = toggleBtn.closest('.topic-group-wrap');
      const subList = wrap?.querySelector('[data-sub-list]');
      const willOpen = !caches.expandedMotherIds.has(mid);
      if (willOpen) caches.expandedMotherIds.add(mid); else caches.expandedMotherIds.delete(mid);
      if (subList) subList.classList.toggle('hidden', !willOpen);
      toggleBtn.textContent = willOpen ? '▾' : '▸';
      toggleBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      toggleBtn.title = willOpen ? 'Thu gọn chủ đề con' : 'Mở rộng chủ đề con';
      return;
    }
    const item = e.target.closest('[data-open-topic]');
    if (item) startStudyTopic(item.dataset.openTopic);
  });
  $('topic-list').addEventListener('change', e => {
    const cb = e.target.closest('.topic-done-cb');
    if (!cb) return;
    e.stopPropagation();
    toggleTopicDone(cb.dataset.nodeKey, !!cb.checked);
  });
  $('dash-srs-btn').addEventListener('click', startSrsMode);
  $('dash-kg-btn')?.addEventListener('click', () => {
    if (state.currentDeck && !state.currentDeck.isVirtual) {
      openKgBatchQueue({ deckId: state.currentDeck.meta.id, returnHash: '#dashboard' });
    }
  });
  $('dash-re-btn')?.addEventListener('click', () => {
    if (state.currentDeck && !state.currentDeck.isVirtual) {
      startReQueueSession({ deckId: state.currentDeck.meta.id });
    }
  });

  // Diagnostic Sprint Launcher Events
  $('diag-pct-group')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-diag-pct]');
    if (!btn) return;
    document.querySelectorAll('#diag-pct-group button').forEach(b => b.classList.toggle('active', b === btn));
    updateDiagPoolHint(true);
  });
  document.querySelectorAll('input[name="diag-scope"]').forEach(r => {
    r.addEventListener('change', () => {
      const isCustom = document.querySelector('input[name="diag-scope"]:checked')?.value === 'custom';
      $('diag-scope-box')?.classList.toggle('hidden', !isCustom);
      updateDiagPoolHint(true);
    });
  });
  $('diag-sel-all')?.addEventListener('click', () => {
    document.querySelectorAll('#diag-topics-list .diag-topic-cb, #diag-topics-list .diag-mother-cb').forEach(c => c.checked = true);
    updateDiagPoolHint(true);
  });
  $('diag-sel-none')?.addEventListener('click', () => {
    document.querySelectorAll('#diag-topics-list .diag-topic-cb, #diag-topics-list .diag-mother-cb').forEach(c => c.checked = false);
    updateDiagPoolHint(true);
  });
  $('diag-topics-list')?.addEventListener('change', e => {
    const t = e.target;
    if (t.classList.contains('diag-mother-cb')) {
      const mid = t.dataset.motherId;
      document.querySelectorAll(`#diag-topics-list .diag-topic-cb[data-diag-mother="${CSS.escape(mid)}"]`).forEach(c => { c.checked = t.checked; });
    } else if (t.classList.contains('diag-topic-cb') && t.dataset.diagMother) {
      const mid = t.dataset.diagMother;
      const subs = [...document.querySelectorAll(`#diag-topics-list .diag-topic-cb[data-diag-mother="${CSS.escape(mid)}"]:not(.hidden)`)];
      const mCb = document.querySelector(`#diag-topics-list .diag-mother-cb[data-mother-id="${CSS.escape(mid)}"]`);
      if (mCb && subs.length) mCb.checked = subs.some(c => c.checked);
    }
    updateDiagPoolHint(true);
  });
  $('diag-unanswered-only')?.addEventListener('change', () => updateDiagPoolHint(true));
  $('diag-start-btn')?.addEventListener('click', startDiagnosticSprint);

  $('exam-ctag-pills')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-exam-ctag]');
    if (!btn) return;
    const val = btn.dataset.examCtag;
    if (val === '__all__') {
      caches.examContentTags.clear();
    } else if (caches.examContentTags.has(val)) {
      caches.examContentTags.delete(val);
    } else {
      caches.examContentTags.add(val);
    }
    const allBtn = $('exam-ctag-pills').querySelector('[data-exam-ctag="__all__"]');
    if (allBtn) allBtn.classList.toggle('active', caches.examContentTags.size === 0);
    $('exam-ctag-pills').querySelectorAll('[data-exam-ctag]:not([data-exam-ctag="__all__"])').forEach(p => {
      const on = caches.examContentTags.has(p.dataset.examCtag);
      p.classList.toggle('active', on);
      p.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    updateExamPoolHint();
  });
  $('ex-sel-all').addEventListener('click', () => { document.querySelectorAll('.ex-topic-cb, .ex-mother-cb').forEach(c => c.checked = true); updateExamPoolHint(); });
  $('ex-sel-none').addEventListener('click', () => { document.querySelectorAll('.ex-topic-cb, .ex-mother-cb').forEach(c => c.checked = false); updateExamPoolHint(); });
  $('exam-topics-list').addEventListener('change', e => {
    const t = e.target;
    if (t.classList.contains('ex-mother-cb')) {
      const mid = t.dataset.motherId;
      document.querySelectorAll(`#exam-topics-list .ex-topic-cb[data-ex-mother="${CSS.escape(mid)}"]`).forEach(c => { c.checked = t.checked; });
    } else if (t.classList.contains('ex-topic-cb') && t.dataset.exMother) {
      const mid = t.dataset.exMother;
      const subs = [...document.querySelectorAll(`#exam-topics-list .ex-topic-cb[data-ex-mother="${CSS.escape(mid)}"]:not(.hidden)`)];
      const mCb = document.querySelector(`#exam-topics-list .ex-mother-cb[data-mother-id="${CSS.escape(mid)}"]`);
      if (mCb && subs.length) mCb.checked = subs.some(c => c.checked);
    }
    updateExamPoolHint();
  });
  $('exam-tags-box').addEventListener('change', updateExamPoolHint);
  $('ex-clock-mode').addEventListener('change', e => {
    const isCd = e.target.value === 'countdown';
    $('ex-countdown-min').classList.toggle('hidden', !isCd); $('ex-min-label').classList.toggle('hidden', !isCd);
  });
  $('ex-start-btn').addEventListener('click', startExamMode);
  $('exam-submit-btn').addEventListener('click', () => {
    if (state.activeMode === 'diagnostic') finishDiagnosticSprint();
    else submitExam();
  });

  const backFromStudy = () => {
    if (isVirtualSession()) {
      const target = state.virtualSession.returnHash || '#library';
      flushVirtualSessionToOriginDecks();
      clearVirtualSession();
      navigate(target);
      return;
    }
    navigate('#dashboard');
  };
  $('rail-back-btn').addEventListener('click', backFromStudy);
  $('mob-back-btn').addEventListener('click', backFromStudy);
  $('rail-collapse-btn').addEventListener('click', () => { document.body.classList.toggle('force-top-bar'); $('right-rail').classList.remove('open'); $('rail-backdrop').classList.remove('open'); });
  $('mob-menu-btn').addEventListener('click', () => { $('right-rail').classList.add('open'); $('rail-backdrop').classList.add('open'); });
  $('rail-backdrop').addEventListener('click', () => { $('right-rail').classList.remove('open'); $('rail-backdrop').classList.remove('open'); });

  $('sw-skim').addEventListener('click', () => {
    const on = document.body.classList.toggle('mode-skim');
    if (on) { document.body.classList.remove('mode-hide-opts'); $('sw-hide').classList.remove('on'); $('sw-hide-st').textContent = 'OFF'; }
    $('sw-skim').classList.toggle('on', on); $('sw-skim-st').textContent = on ? 'ON' : 'OFF';
  });
  $('sw-hide').addEventListener('click', () => {
    const on = document.body.classList.toggle('mode-hide-opts');
    if (on) { document.body.classList.remove('mode-skim'); $('sw-skim').classList.remove('on'); $('sw-skim-st').textContent = 'OFF'; }
    $('sw-hide').classList.toggle('on', on); $('sw-hide-st').textContent = on ? 'ON' : 'OFF';
  });
  $('sw-translate')?.addEventListener('click', () => {
    state.defaultLangVi = !state.defaultLangVi;
    localStorage.setItem(lsKey('default_lang_vi'), state.defaultLangVi ? '1' : '0');
    caches.cardLangOverrides.clear();
    syncTranslateSwitchUI();
    caches.cardElMap.forEach((cardEl, qId) => {
      if (cardEl.dataset.editing === '1') return;
      const rawQ = caches.qMap.get(qId);
      if (rawQ && rawQ.vi) applyCardLanguageDOM(cardEl, rawQ, state.defaultLangVi);
    });
    toast(state.defaultLangVi ? 'Translate ON: mặc định hiển thị Tiếng Việt' : 'Translate OFF: mặc định hiển thị bản gốc');
  });

  let sTimer = null;
  const triggerSearch = val => { clearTimeout(sTimer); sTimer = setTimeout(() => runSearch(val), 180); };
  $('search-input').addEventListener('input', e => triggerSearch(e.target.value));
  $('mob-search-input').addEventListener('input', e => { $('search-input').value = e.target.value; triggerSearch(e.target.value); });
  $('search-scope').addEventListener('change', () => runSearch($('search-input').value));
  $('search-prev').addEventListener('click', () => jumpToSearchResult(state.searchIdx - 1));
  $('search-next').addEventListener('click', () => jumpToSearchResult(state.searchIdx + 1));
  $('search-drop-btn').addEventListener('click', () => $('search-dropdown').classList.toggle('hidden'));
  $('search-dropdown').addEventListener('click', e => { const item = e.target.closest('.search-item'); if (item && item.dataset.sidx !== undefined) jumpToSearchResult(Number(item.dataset.sidx)); });

  $('filter-drop-btn').addEventListener('click', () => {
    $('topic-filter-drop-menu').classList.add('hidden');
    $('filter-drop-menu').classList.toggle('hidden');
  });
  $('filter-drop-menu').addEventListener('change', e => {
    if (e.target.type !== 'checkbox') return;
    if (e.target.checked) caches.activeFilters.add(e.target.value); else caches.activeFilters.delete(e.target.value);
    renderStudyPage();
  });
  $('filter-clear-btn').addEventListener('click', () => { caches.activeFilters.clear(); syncFilterCheckboxes(); $('filter-drop-menu').classList.add('hidden'); renderStudyPage(); });

  $('topic-filter-drop-btn').addEventListener('click', () => {
    flushPendingTopicFilterMenu();
    $('filter-drop-menu').classList.add('hidden');
    $('topic-filter-drop-menu').classList.toggle('hidden');
  });
  $('topic-filter-list').addEventListener('change', e => {
    if (!e.target.classList.contains('topic-flt-cb')) return;
    const gid = e.target.dataset.tfGroup;
    const val = e.target.value;
    let set = caches.activeTopicFilters.get(gid);
    if (!set) { set = new Set(); caches.activeTopicFilters.set(gid, set); }
    if (e.target.checked) set.add(val); else set.delete(val);
    if (!set.size) caches.activeTopicFilters.delete(gid);
    syncTopicFilterBtnLabel();
    renderStudyPage();
  });
  let tfSearchTimer = null;
  $('topic-filter-search').addEventListener('input', e => {
    const raw = e.target.value;
    clearTimeout(tfSearchTimer);
    tfSearchTimer = setTimeout(() => {
      const q = normVN(raw);
      document.querySelectorAll('#topic-filter-list label').forEach(lbl => {
        lbl.style.display = (!q || (lbl.dataset.tfNorm || '').includes(q)) ? '' : 'none';
      });
    }, 60);
  });
  $('topic-filter-clear-btn').addEventListener('click', () => {
    caches.activeTopicFilters.clear();
    $('topic-filter-search').value = '';
    $('topic-filter-drop-menu').classList.add('hidden');
    renderStudyPage();
  });

  const jumpToFarthestAnswered = () => {
    let farthestAnsweredId = null;
    let firstUnansweredId = null;
    for (const u of state.renderedUnits) {
      const qs = u.type === 'case' ? u.questions : (u.q && u.q.type !== 'theory' ? [u.q] : []);
      for (const q of qs) {
        if (getActiveAnswer(q.id)) farthestAnsweredId = q.id;
        else if (firstUnansweredId === null) firstUnansweredId = q.id;
      }
    }
    const targetId = farthestAnsweredId !== null ? farthestAnsweredId : firstUnansweredId;
    if (targetId !== null) scrollToQuestionId(targetId);
    else toast('Không có câu hỏi nào để chuyển tới');
  };

  $('jump-last-btn').addEventListener('click', () => {
    if (state.activeMode === 'srs' || state.activeMode === 'exam') {
      jumpToFarthestAnswered();
      return;
    }
    let bestId = null, bestTs = -1, bestIsLastHint = false;
    let firstUnansweredId = null;
    for (const u of state.renderedUnits) {
      const qs = u.type === 'case' ? u.questions : (u.q && u.q.type !== 'theory' ? [u.q] : []);
      for (const q of qs) {
        const ans = getActiveAnswer(q.id);
        if (ans) {
          const ts = Number(ans.ts) || 0;
          const isHint = q.id === state.currentProg.lastAnsweredId;
          if (ts > bestTs || (ts === bestTs && (isHint || !bestIsLastHint))) {
            bestTs = ts;
            bestId = q.id;
            bestIsLastHint = isHint;
          }
        } else if (firstUnansweredId === null) {
          firstUnansweredId = q.id;
        }
      }
    }
    const targetId = bestId !== null ? bestId : firstUnansweredId;
    if (targetId !== null) scrollToQuestionId(targetId);
    else toast('Không có câu hỏi nào để chuyển tới');
  });
  $('tool-jump-farthest').addEventListener('click', jumpToFarthestAnswered);
  $('jump-num-btn').addEventListener('click', () => { const n = Number($('jump-num-input').value); if (n) scrollToQuestionId(n); });

  $('tools-toggle-btn').addEventListener('click', () => { const open = !$('tools-body').classList.toggle('hidden'); $('tools-arrow').textContent = open ? '▴' : '▾'; });
  $('rng-fontsize').addEventListener('input', e => { document.documentElement.style.setProperty('--q-font-size', e.target.value + 'px'); $('fontsize-val').textContent = e.target.value + 'px'; });
  $('study-main').addEventListener('wheel', e => {
    if (!e.ctrlKey) return; e.preventDefault();
    const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--q-scale')) || 1;
    document.documentElement.style.setProperty('--q-scale', Math.min(1.5, Math.max(0.75, cur + (e.deltaY < 0 ? 0.05 : -0.05))).toFixed(2));
  }, { passive: false });

  $('tool-shuffle').addEventListener('click', () => {
    state.shuffleChoicesOn = !state.shuffleChoicesOn;
    $('tool-shuffle').classList.toggle('active', state.shuffleChoicesOn);
    for (const qId of [...caches.shuffledOptOrders.keys()]) {
      if (!isQuestionAnswered(qId) && !caches.cardShuffleOverrides.has(qId) && !state.currentProg?.noShuffle?.[qId]) {
        caches.shuffledOptOrders.delete(qId);
      }
    }
    caches.cardElMap.forEach((cardEl, qId) => {
      if (isQuestionAnswered(qId) || caches.cardShuffleOverrides.has(qId) || state.currentProg?.noShuffle?.[qId]) return;
      const orig = caches.qMap.get(qId);
      if (!orig || orig.type !== 'mc') return;
      const eq = getEffectiveQuestion(orig);
      if ((eq.opts?.length || 0) <= 1) return;
      reorderCardOptionsInPlace(cardEl, eq);
    });
    toast(state.shuffleChoicesOn ? 'Đã bật trộn đáp án cho các câu chưa làm' : 'Đã tắt trộn đáp án (thứ tự gốc cho các câu chưa làm)');
  });
  $('tool-reset-wrong').addEventListener('click', () => {
    const wrongBatch = state.renderedList.filter(q => { const a = getActiveAnswer(q.id); return a && !a.ok; });
    if (!wrongBatch.length) { toast('Không có câu sai nào để làm lại'); return; }
    wrongBatch.forEach(q => {
      if (state.activeMode === 'exam') state.examState?.answers?.delete(q.id);
      else if (state.activeMode === 'srs') state.srsState?.answers?.delete(q.id);
      else delete state.currentProg.answers[q.id];
      deleteActiveElims(q.id);
      caches.shuffledOptOrders.delete(q.id);
    });
    if (state.activeMode === 'study' || state.activeMode === 'diagnostic') scheduleSaveProg();
    if (state.activeMode === 'exam' && state.examState && !state.examState.submitted) saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
    caches.activeFilters.clear(); caches.activeTopicFilters.clear(); syncFilterCheckboxes(); syncTopicFilterBtnLabel(); applyFiltersAndRender(wrongBatch);
    toast(`Đã mở khóa ${wrongBatch.length} câu sai`);
  });
  $('tool-export').addEventListener('click', () => $('export-modal').classList.remove('hidden'));
  $('exp-close-btn').addEventListener('click', () => $('export-modal').classList.add('hidden'));
  $('exp-all-btn').addEventListener('click', () => { $('export-modal').classList.add('hidden'); exportAllDecksHTML(); });
  $('exp-full-btn').addEventListener('click', () => { $('export-modal').classList.add('hidden'); exportFullHTML(); });
  $('tool-import').addEventListener('click', () => $('import-json-input').click());
  $('import-json-input').addEventListener('change', async e => { if (e.target.files[0]) await importStudyDataFile(await e.target.files[0].text(), e.target.files[0].name); e.target.value = ''; });
  $('tool-clear-prog').addEventListener('click', async () => {
    const ok = await showConfirmDialog(
      'Đặt lại tiến độ bộ đề',
      'Đặt lại trạng thái chưa trả lời cho toàn bộ câu hỏi trong bộ đề này?\n(Giữ nguyên mọi chỉnh sửa, đáp án đã sửa, ảnh, tag, SRS và heatmap)',
      'Đặt lại',
      true
    );
    if (!ok) return;
    state.currentProg.answers = {};
    state.currentProg.lastAnsweredId = null;
    if (state.activeMode === 'exam' && state.examState) { state.examState.answers.clear(); state.examState.elims?.clear(); saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState); }
    if (state.activeMode === 'srs' && state.srsState) { state.srsState.answers.clear(); state.srsState.elims?.clear(); state.srsState.ratings?.clear(); state.srsState.manualRatings?.clear(); }
    caches.shuffledOptOrders.clear();
    caches.cardShuffleOverrides.clear();
    scheduleSaveProg(true);
    renderStudyPage();
    toast('Đã đặt lại trạng thái chưa trả lời cho bộ đề');
  });

  $('cards-container').addEventListener('paste', async e => {
    const card = e.target.closest('.q-card');
    if (!card || card.dataset.editing !== '1') return;
    const items = e.clipboardData?.items; if (!items) return;
    for (const it of items) {
      if (it.type.startsWith('image/')) { e.preventDefault(); const f = it.getAsFile(); if (f) await insertImageAtCaret(f, card); return; }
    }
  });

  $('cards-container').addEventListener('click', e => {
    const card = e.target.closest('.q-card'); if (!card) return;
    const rawQId = card.dataset.qid;
    const qId = caches.qMap.has(rawQId) ? rawQId : Number(rawQId);
    const q = caches.qMap.get(qId);
    const isEditing = card.dataset.editing === '1', isLocked = isEditing || state.openHlCardId === qId;

    if (state.openHlCardId === qId && !isEditing) {
      const hlSpan = e.target.closest('.hl-y, .hl-p, .hl-b, .hl-cloze');
      if (hlSpan && card.contains(hlSpan)) {
        const range = document.createRange();
        range.selectNodeContents(hlSpan);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
    }

    if (!isLocked && e.target.tagName === 'IMG' && (e.target.classList.contains('inline-img') || e.target.classList.contains('q-fig-img') || e.target.closest('.editable-field, .case-vignette'))) {
      $('lightbox-img').src = e.target.src; $('img-lightbox').classList.remove('hidden'); return;
    }
    if (!isLocked && e.target.classList.contains('hl-cloze')) { e.target.classList.toggle('revealed'); return; }

    const hlBtn = e.target.closest('[data-hl]');
    if (hlBtn) { const mode = hlBtn.dataset.hl; if (mode === 'close') closeHighlightBar(); else applyHighlightClass(mode); return; }

    const reGradeBtn = e.target.closest('[data-re-grade]');
    if (reGradeBtn && state.activeMode === 're_queue') {
      const isOk = reGradeBtn.dataset.reGrade === '1';
      const meta = getVirtualMeta(qId);
      const originAns = meta ? state.virtualSession?.originProgs?.get(meta.deckId)?.answers?.[meta.realQId] : null;
      state.currentProg.answers[qId] = { chosen: [0], ok: isOk, attempts: (originAns?.attempts || 0) + 1, ts: Date.now() };
      gradeReCardCold(qId, isOk, Date.now());
      refreshSingleCard(qId);
      return;
    }

    const triageBtn = e.target.closest('[data-act="triage-flag"]');
    if (triageBtn) {
      const inVirtual = isVirtualSession();
      const vMeta = inVirtual ? getVirtualMeta(qId) : null;
      const targetDeckId = inVirtual ? vMeta?.deckId : state.currentDeck?.meta?.id;
      const realQId = inVirtual ? vMeta?.realQId : qId;
      const targetDeck = inVirtual ? state.virtualSession?.originDecks?.get(targetDeckId) : state.currentDeck;
      const targetProg = inVirtual ? state.virtualSession?.originProgs?.get(targetDeckId) : state.currentProg;
      if (!targetDeckId || realQId == null || !targetProg) return;
      const effEdit = getEffectiveEditForQ(targetDeck, targetProg, realQId);
      const prevTriage = effEdit?.triage && typeof effEdit.triage === 'object' ? effEdit.triage : null;
      const nowTs = Date.now();
      const userName = state.activeUser?.name || 'User';
      const uid = state.activeUser?.id || 'anon';
      let nextTriage;
      let toastMsg;
      if (prevTriage?.status === 'open') {
        nextTriage = Object.assign({}, prevTriage, { status: 'resolved', resolvedBy: userName, resolvedAt: nowTs });
        toastMsg = '✓ Đã gỡ cờ đối chiếu';
      } else {
        nextTriage = {
          status: 'open',
          reason: '',
          by: userName,
          byInitials: nbInitials(userName),
          at: nowTs,
        };
        toastMsg = '⚑ Đã gắn cờ đối chiếu sách';
      }
      recordSharedEditPatchForDeck(targetDeckId, targetProg, realQId, { triage: nextTriage }, {
        deck: targetDeck,
        now: nowTs,
        userId: uid,
      });
      if (inVirtual && state.currentProg) {
        if (!state.currentProg.edits || typeof state.currentProg.edits !== 'object') state.currentProg.edits = {};
        const prevV = state.currentProg.edits[qId] && typeof state.currentProg.edits[qId] === 'object' ? state.currentProg.edits[qId] : {};
        const prevVTs = prevV._fieldTs && typeof prevV._fieldTs === 'object' ? Object.assign({}, prevV._fieldTs) : {};
        prevVTs.triage = nowTs;
        state.currentProg.edits[qId] = Object.assign({}, prevV, { triage: nextTriage, _fieldTs: prevVTs, _ts: nowTs });
      }
      scheduleBackgroundSync();
      refreshSingleCard(qId);
      toast(toastMsg);
      return;
    }

    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const act = actBtn.dataset.act;
      if (isVirtualSession() && (act === 'add-opt' || act === 'del-opt' || act === 'delete-card' || act === 'add-img' || (act === 'edit' && state.activeMode !== 'triage_queue') || (act === 'add-note' && state.activeMode !== 'kg_queue' && state.activeMode !== 'triage_queue'))) {
        toast('Mở bộ đề gốc để chỉnh sửa nội dung câu hỏi');
        return;
      }
      if (act === 'hl') { if (state.openHlCardId === qId) closeHighlightBar(); else openHighlightBar(card, qId); }
      else if (act === 'edit') { toggleInlineEdit(card); }
      else if (act === 'add-note') { startAddUserNote(card); }
      else if (act === 'add-opt') { addChoiceInEditMode(card, qId); }
      else if (act === 'del-opt') { deleteChoiceInEditMode(card, qId, Number(actBtn.dataset.optIdx)); }
      else if (act === 'delete-card') { deleteCardPermanently(card, qId); }
      else if (act === 'add-img') { toggleInlineEdit(card, true); state.pendingImgCard = card; $('inline-img-input').click(); }
      else if (act === 'elim-toggle') { card.classList.toggle('elim-mode'); actBtn.classList.toggle('active'); }
      else if (act === 'card-shuffle') { toggleCardShuffle(card, qId); }
      else if (act === 'reset') {
        if (state.activeMode === 'exam') state.examState?.answers?.delete(qId);
        else if (state.activeMode === 'srs') { state.srsState?.answers?.delete(qId); state.srsState?.ratings?.delete(qId); state.srsState?.manualRatings?.delete(qId); }
        else delete state.currentProg.answers[qId];
        deleteActiveElims(qId);
        if (state.activeMode === 'study' || state.activeMode === 'diagnostic') scheduleSaveProg();
    if (state.activeMode === 'exam' && state.examState && !state.examState.submitted) saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
        caches.shuffledOptOrders.delete(qId);
        refreshSingleCard(qId);
      } else if (act === 'lang' && q.vi) {
        const nextVi = actBtn.dataset.lang !== 'vi';
        caches.cardLangOverrides.set(qId, nextVi ? 'vi' : 'primary');
        applyCardLanguageDOM(card, q, nextVi);
      } else if (act === 'check-multi' && !isLocked) {
        const selected = [...card.querySelectorAll('.opt-row.selected')].map(r => Number(r.dataset.opt));
        if (!selected.length) { toast('Chọn ít nhất 1 đáp án'); return; }
        commitAnswer(qId, selected);
      } else if (act === 'check-tf' && !isLocked) {
        const rows = [...card.querySelectorAll('.tf-row')];
        const picks = rows.map(r => { const sel = r.querySelector('button.tf-sel'); return sel ? sel.dataset.tfVal === '1' : null; });
        if (picks.includes(null)) { toast('Chọn Đ hoặc S cho tất cả các ý'); return; }
        const eq = getEffectiveQuestion(q);
        commitAnswer(qId, picks, eq.tfAnswers.every((v, i) => Boolean(v) === picks[i]), true);
      } else if (act === 'reveal-short' && !isLocked) {
        commitAnswer(qId, [0], true, true);
      } else if (act === 'copy-ai') {
        const eq = getEffectiveQuestion(q);
        const langBtn = card.querySelector('[data-act="lang"]');
        const viewingVi = !!(q.vi && langBtn && langBtn.dataset.lang === 'vi');
        const src = viewingVi ? q.vi : eq;
        const stemTxt = stripHtml(src.q || eq.q || '').trim();
        const isMultiTF = eq.type === 'tf' && Array.isArray(eq.tfAnswers) && eq.tfAnswers.length > 0;

        let optsTxt = '';
        let keyAnswerTxt = 'Không có sẵn';
        if (isMultiTF) {
          const rawOpts = (src.opts && src.opts.length ? src.opts : eq.opts) || [];
          optsTxt = rawOpts.map((o, i) => `${String.fromCharCode(65 + i)}. ${stripHtml(o?.t).trim()}`).join('\n');
          keyAnswerTxt = eq.tfAnswers.map((v, i) => `${String.fromCharCode(65 + i)}-${v ? 'Đúng' : 'Sai'}`).join(', ');
        } else if (eq.type === 'tf') {
          optsTxt = 'A. ĐÚNG\nB. SAI';
          const isTrue = String(eq.correct?.[0]).toUpperCase() === 'ĐÚNG' || eq.correct?.[0] === 0;
          keyAnswerTxt = isTrue ? 'A. ĐÚNG' : 'B. SAI';
        } else if (eq.type === 'mc') {
          const rawOpts = (src.opts && src.opts.length ? src.opts : eq.opts) || [];
          const ord = getOptOrder(eq, rawOpts.length);
          optsTxt = ord.map((origIdx, dispIdx) => `${String.fromCharCode(65 + dispIdx)}. ${stripHtml(rawOpts[origIdx]?.t).trim()}`).join('\n');
          const corSet = new Set((eq.correct || []).map(Number));
          const corLetters = [];
          ord.forEach((origIdx, dispIdx) => { if (corSet.has(origIdx)) corLetters.push(String.fromCharCode(65 + dispIdx)); });
          if (corLetters.length) keyAnswerTxt = corLetters.join(', ');
        } else if (eq.type === 'short') {
          const notePreview = stripHtml(((src.notes && src.notes.length ? src.notes : eq.notes) || []).filter(Boolean).join(' ')).trim();
          if (notePreview) keyAnswerTxt = notePreview.slice(0, 220);
        }

        const caseRaw = eq.caseId ? caches.caseCardMap.get(eq.caseId) : null;
        const caseTxt = caseRaw ? stripHtml(getEffectiveQuestion(caseRaw).html).trim() : '';
        const qBlock = caseTxt
          ? `Ca lâm sàng:\n${caseTxt}\n\nCâu hỏi:\n${stemTxt}${optsTxt ? '\n' + optsTxt : ''}`
          : `${stemTxt}${optsTxt ? '\n' + optsTxt : ''}`;

        const secId = String(eq.sec || '');
        const node = state.currentDeckTree?.nodeById?.get(secId);
        const parentNode = node?.parentId ? state.currentDeckTree.nodeById.get(node.parentId) : null;
        const secObj = state.currentDeck?.sections?.find(s => String(s.id) === secId);
        const topicPath = node
          ? (parentNode ? `${parentNode.name} › ${node.name}` : node.name)
          : (secObj?.name || '');
        const localLbl = card.dataset.localLabel ? ` (${card.dataset.localLabel})` : '';
        const vMeta = isVirtualSession() ? getVirtualMeta(qId) : null;
        const originLoc = vMeta
          ? [vMeta.topicLabel, `Câu #${vMeta.realQId}${localLbl}`].filter(Boolean).join(' › ')
          : [state.currentDeck?.meta?.title, topicPath, `Câu #${eq.id}${localLbl}`].filter(Boolean).join(' › ');

        const hasViChars = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(stemTxt);
        const langLabel = q.vi
          ? (viewingVi ? 'Tiếng Việt' : 'Tiếng Anh (bản gốc)')
          : (hasViChars ? 'Tiếng Việt' : 'Tiếng Anh (bản gốc)');

        if (state.activeMode === 'kg_queue') {
          const promptTxt = buildKgAiPrompt({ caseTxt, stemTxt, optsTxt, keyAnswerTxt, originLoc, langLabel });
          navigator.clipboard?.writeText(promptTxt).then(() => toast(`Đã copy prompt Học với AI (${promptTxt.length.toLocaleString('vi-VN')} ký tự)`));
          return;
        }

        const promptTxt =
`Dựa trên nguồn trong notebook, phân tích câu trắc nghiệm sau theo 4 mục (rõ ràng, không lặp ý; thiếu/mâu thuẫn nguồn phải nêu rõ, không tự suy diễn):
1. CHỐT ĐÁP ÁN: Tự xác định từ nguồn & giải thích ngắn trước khi đối chiếu "Đáp án trong tài liệu của tôi"; nếu khác, nêu lý do + dẫn chứng.
2. GIẢI MÃ TỪNG PHƯƠNG ÁN: Đúng/sai & vì sao; thuộc khái niệm nào; với ý sai: điều kiện nào thành đúng (+ ví dụ ngắn nếu hợp lý, không ép ý vốn sai bản chất).
3. MỞ RỘNG KIẾN THỨC: Hệ thống hóa kiến thức liên quan trực tiếp để giải câu tương tự; ưu tiên điểm phân biệt & liên hệ (dùng bảng nếu hữu ích), tránh lan man.
4. BẪY TRẮC NGHIỆM: Từ khóa quyết định, cặp dễ nhầm, lỗi suy luận; kết bằng 1 câu ghi nhớ ngắn.
DẪN NGUỒN: Ghi ngay cạnh nhận định dạng [Tên tài liệu — trang X] hoặc [trang X–Y] kèm trích dẫn NotebookLM (ưu tiên trang in; chỉ có trang PDF ghi "trang PDF X"; không rõ ghi "không xác định được số trang" hoặc "nguồn không phân trang" + mục/tiêu đề; không tự đoán; nguồn mâu thuẫn dẫn riêng từng nguồn).

${qBlock}
Đáp án trong tài liệu của tôi: ${keyAnswerTxt}
Vị trí câu gốc: ${originLoc}
Ngôn ngữ đang xem: ${langLabel}`;

        navigator.clipboard?.writeText(promptTxt).then(() => toast(caseTxt ? 'Đã copy ca lâm sàng + prompt NotebookLM' : 'Đã copy câu hỏi + prompt NotebookLM'));
      }
      return;
    }

    if (isLocked) return;

    const tfBtn = e.target.closest('[data-tf-pick]');
    if (tfBtn && !card.classList.contains('answered')) {
      const row = tfBtn.closest('.tf-row');
      row.querySelectorAll('button').forEach(b => b.classList.remove('tf-sel'));
      tfBtn.classList.add('tf-sel'); return;
    }

    const elimBtn = e.target.closest('.opt-elim-btn');
    if (elimBtn) {
      const idx = Number(elimBtn.dataset.elim);
      const list = [...getActiveElims(qId)];
      const pos = list.indexOf(idx); if (pos >= 0) list.splice(pos, 1); else list.push(idx);
      setActiveElims(qId, list);
      elimBtn.closest('.opt-row').classList.toggle('eliminated'); return;
    }

    const optRow = e.target.closest('.opt-row');
    if (optRow) {
      if (optRow.classList.contains('eliminated')) return;
      if (isQuestionAnswered(qId)) return;
      const idx = Number(optRow.dataset.opt);
      const eq = getEffectiveQuestion(q);
      if (eq.multiSelect) optRow.classList.toggle('selected'); else commitAnswer(qId, [idx]);
      return;
    }


    const tagBtn = e.target.closest('.tag-btn[data-tag]');
    if (tagBtn) {
      const t = tagBtn.dataset.tag;
      if (!t) return;
      if (!state.currentProg.tags || typeof state.currentProg.tags !== 'object') state.currentProg.tags = {};
      if (!state.currentProg.tagTs || typeof state.currentProg.tagTs !== 'object') state.currentProg.tagTs = {};
      const prevT = state.currentProg.tags[qId] || '';
      const nowTs = Date.now();
      let toastMsg = '';
      if (prevT === t) {
        delete state.currentProg.tags[qId];
        state.currentProg.tagTs[qId] = nowTs;
        toastMsg = `Đã gỡ nhãn ${t.toUpperCase()}`;
      } else {
        state.currentProg.tags[qId] = t;
        state.currentProg.tagTs[qId] = nowTs;
        if (t === 'mf' && !state.currentProg.srs?.[qId]) {
          if (!state.currentProg.srs || typeof state.currentProg.srs !== 'object') state.currentProg.srs = {};
          state.currentProg.srs[qId] = seedTomorrowFsrsCard(nowTs);
        }
        if (t === 're') {
          if (!state.currentProg.reMeta || typeof state.currentProg.reMeta !== 'object') state.currentProg.reMeta = {};
          state.currentProg.reMeta[qId] = initReMeta(nowTs);
        }
        toastMsg = prevT ? `Đã chuyển nhãn → ${t.toUpperCase()}` : `Đã gắn nhãn ${t.toUpperCase()}`;
      }
      const curT = state.currentProg.tags[qId] || '';
      if (state.activeMode === 're_queue' && state.virtualSession && curT !== 're') {
        state.virtualSession.reGradedVKeys.add(String(qId));
      }
      if (isVirtualSession()) {
        const vMeta = getVirtualMeta(qId);
        if (vMeta?.deckId) state.virtualSession.dirtyDeckIds.add(vMeta.deckId);
        flushVirtualSessionToOriginDecks();
        markSyncDirty();
        scheduleBackgroundSync();
      } else if (state.activeMode === 'exam') {
        // Keep exam answer suppression intact; defer flush if needed
      } else {
        scheduleSaveProg(true);
        flushPendingProgSave({ onlyIfPending: true });
        markSyncDirty();
        scheduleBackgroundSync();
      }
      card.querySelectorAll('.tag-btn[data-tag]').forEach(b => {
        b.classList.remove('active-kg', 'active-mf', 'active-re');
        if (b.dataset.tag === curT) b.classList.add('active-' + curT);
        if (b.dataset.tag === 'mf') {
          const srsEntry = state.currentProg.srs?.[qId];
          b.textContent = (curT === 'mf' && srsEntry) ? `Memory failure (${srsEntry.reps || 0})` : 'Memory failure';
        }
      });
      updateCounters();
      if (toastMsg) toast(toastMsg);
    }
  });

  $('cards-container').addEventListener('change', e => {
    if (e.target.classList.contains('opt-cor-cb')) {
      if (isVirtualSession()) {
        e.target.checked = !e.target.checked;
        toast('Mở bộ đề gốc để chỉnh sửa nội dung câu hỏi');
        return;
      }
      const card = e.target.closest('.q-card');
      if (card) saveAnswerKeyFromDOM(card, e.target);
      return;
    }
    if (e.target.classList.contains('triage-radio-input')) {
      const card = e.target.closest('.q-card');
      if (!card || state.activeMode !== 'triage_queue') return;
      const rawQId = card.dataset.qid;
      const qId = caches.qMap.has(rawQId) ? rawQId : Number(rawQId);
      const vMeta = getVirtualMeta(qId);
      const targetDeckId = vMeta?.deckId;
      const realQId = vMeta?.realQId;
      const targetDeck = state.virtualSession?.originDecks?.get(targetDeckId);
      const targetProg = state.virtualSession?.originProgs?.get(targetDeckId);
      if (!targetDeckId || realQId == null || !targetProg) return;
      const effEdit = getEffectiveEditForQ(targetDeck, targetProg, realQId);
      const prevTriage = effEdit?.triage && typeof effEdit.triage === 'object' ? effEdit.triage : null;
      const nowTs = Date.now();
      const userName = state.activeUser?.name || 'User';
      const uid = state.activeUser?.id || 'anon';
      const isResolve = e.target.dataset.triageAct === 'resolve';
      const nextTriage = isResolve
        ? Object.assign({}, prevTriage || { at: nowTs }, { status: 'resolved', resolvedBy: userName, resolvedAt: nowTs })
        : Object.assign({}, prevTriage || {}, { status: 'open', by: prevTriage?.by || userName, byInitials: prevTriage?.byInitials || nbInitials(userName), at: prevTriage?.at || nowTs });
      recordSharedEditPatchForDeck(targetDeckId, targetProg, realQId, { triage: nextTriage }, {
        deck: targetDeck,
        now: nowTs,
        userId: uid,
      });
      if (state.currentProg) {
        if (!state.currentProg.edits || typeof state.currentProg.edits !== 'object') state.currentProg.edits = {};
        const prevV = state.currentProg.edits[qId] && typeof state.currentProg.edits[qId] === 'object' ? state.currentProg.edits[qId] : {};
        const prevVTs = prevV._fieldTs && typeof prevV._fieldTs === 'object' ? Object.assign({}, prevV._fieldTs) : {};
        prevVTs.triage = nowTs;
        state.currentProg.edits[qId] = Object.assign({}, prevV, { triage: nextTriage, _fieldTs: prevVTs, _ts: nowTs });
      }
      scheduleBackgroundSync();
      refreshSingleCard(qId);
      toast(isResolve ? '✓ Đã đối chiếu' : '⚑ Đã giữ cờ đối chiếu');
      return;
    }
    if (e.target.classList.contains('kg-radio-input')) {
      const card = e.target.closest('.q-card');
      if (!card || !state.virtualSession) return;
      const rawQId = card.dataset.qid;
      const qId = caches.qMap.has(rawQId) ? rawQId : Number(rawQId);
      const kgAct = e.target.dataset.kgAct;
      const meta = getVirtualMeta(qId);
      if (!meta) return;
      const nowTs = Date.now();
      if (!state.currentProg.tags || typeof state.currentProg.tags !== 'object') state.currentProg.tags = {};
      if (!state.currentProg.tagTs || typeof state.currentProg.tagTs !== 'object') state.currentProg.tagTs = {};
      if (!state.virtualSession.kgDecisions) state.virtualSession.kgDecisions = new Map();
      if (kgAct === 'done') {
        delete state.currentProg.tags[qId];
        state.currentProg.tagTs[qId] = nowTs;
        state.virtualSession.kgDecisions.set(String(qId), 'done');
        toast('✓ Đã hiểu · Đã gỡ KG');
      } else if (kgAct === 'srs') {
        state.currentProg.tags[qId] = 'mf';
        state.currentProg.tagTs[qId] = nowTs;
        if (!state.currentProg.srs || typeof state.currentProg.srs !== 'object') state.currentProg.srs = {};
        state.currentProg.srs[qId] = seedTomorrowFsrsCard(nowTs);
        state.virtualSession.kgDecisions.set(String(qId), 'srs');
        toast('🔁 Đã đưa vào SRS (ngày mai 04:00)');
      }
      state.virtualSession.dirtyDeckIds.add(meta.deckId);
      flushVirtualSessionToOriginDecks();
      markSyncDirty();
      scheduleBackgroundSync();
      refreshSingleCard(qId);
      return;
    }
    if (e.target.classList.contains('re-radio-input')) {
      const card = e.target.closest('.q-card');
      if (!card || state.activeMode !== 're_queue') return;
      const rawQId = card.dataset.qid;
      const qId = caches.qMap.has(rawQId) ? rawQId : Number(rawQId);
      const isOk = e.target.dataset.reRate === '1';
      const meta = getVirtualMeta(qId);
      const originAns = meta ? state.virtualSession?.originProgs?.get(meta.deckId)?.answers?.[meta.realQId] : null;
      const prevAns = state.currentProg.answers?.[qId];
      state.currentProg.answers[qId] = { chosen: prevAns?.chosen || [0], ok: isOk, attempts: (originAns?.attempts || 0) + 1, ts: Date.now() };
      gradeReCardCold(qId, isOk, Date.now(), { force: true });
      refreshSingleCard(qId);
      toast(isOk ? '✓ Đúng · Đã giãn lịch RE' : '✗ Sai · Hẹn ôn lại RE');
      return;
    }
    if (e.target.classList.contains('srs-radio-input')) {
      const card = e.target.closest('.q-card');
      if (!card) return;
      const rawQId = card.dataset.qid;
      const qId = caches.qMap.has(rawQId) ? rawQId : Number(rawQId);
      const rate = e.target.dataset.srs;
      const { next } = applyFsrsRating(qId, rate, { isManual: true });
      refreshSingleCard(qId);
      const label = rate.charAt(0).toUpperCase() + rate.slice(1);
      toast(rate === 'again'
        ? 'Đã lưu SRS (Again): ôn lại ngay trong phiên'
        : `Đã lưu SRS (${label}): lặp lại sau ${next.intervalDays} ngày`);
    }
  });

  const floatBar = $('float-hl-bar');
  if (floatBar) {
    floatBar.addEventListener('mousedown', e => e.preventDefault());
    floatBar.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') e.preventDefault(); });
    floatBar.addEventListener('click', e => {
      const btn = e.target.closest('[data-hl]');
      if (!btn) return;
      const mode = btn.dataset.hl;
      if (mode === 'close') {
        window.getSelection()?.removeAllRanges();
        hideFloatHighlightBar();
        return;
      }
      const sel = window.getSelection();
      if ((!sel || sel.isCollapsed || !sel.rangeCount) && state.floatHlRange && state.floatHlRange.startContainer?.isConnected) {
        try {
          sel.removeAllRanges();
          sel.addRange(state.floatHlRange);
        } catch {}
      }
      applyHighlightClass(mode);
      hideFloatHighlightBar();
    });
  }
  $('cards-container').addEventListener('mouseup', e => {
    if (!isOnStudyPage() || e.target.closest('#float-hl-bar')) return;
    setTimeout(() => evaluateSelectionForFloatHl(e), 10);
  });
  document.addEventListener('selectionchange', () => {
    if (!isOnStudyPage()) { hideFloatHighlightBar(); return; }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) { hideFloatHighlightBar(); return; }
    clearTimeout(state.floatHlTimer);
    state.floatHlTimer = setTimeout(() => evaluateSelectionForFloatHl(null), 140);
  });
  document.addEventListener('pointerdown', e => {
    if (!isOnStudyPage()) return;
    if (!e.target.closest('.pell-bar')) {
      document.querySelectorAll('.pell-bar .pell-pop:not(.hidden)').forEach(p => p.classList.add('hidden'));
    }
    if (e.target.closest('#float-hl-bar')) return;
    if (!e.target.closest('[data-field="q"], [data-field="html"], [data-field="notes"]')) hideFloatHighlightBar();
  });
  window.addEventListener('scroll', hideFloatHighlightBar, { passive: true });

  $('cards-container').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey) return;
    const nEl = e.target.closest('[data-field="notes"]');
    const card = nEl?.closest('.q-card');
    if (!nEl || !card || card.dataset.editing !== '1') return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const anchorEl = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
    if (anchorEl?.closest('li, td, th, blockquote, h1, h2, h3, h4')) return;
    e.preventDefault();
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(`\n${getUserPrefix2()}: `);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  });

  $('cards-container').addEventListener('keyup', e => {
    const nEl = e.target.closest?.('[data-field="notes"]');
    const card = nEl?.closest('.q-card[data-editing="1"]');
    if (card) pellUpdateStates(card);
  });
  $('cards-container').addEventListener('mouseup', e => {
    const nEl = e.target.closest?.('[data-field="notes"]');
    const card = nEl?.closest('.q-card[data-editing="1"]');
    if (card) pellUpdateStates(card);
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      const srsModal = $('srs-complete-modal');
      if (srsModal && !srsModal.classList.contains('hidden')) {
        closeSrsCompleteModal();
        return;
      }
    }
    if (!isOnStudyPage()) return;
    if (document.querySelector('.modal-overlay:not(.hidden)')) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      const ae = document.activeElement;
      const inEditable = ae && (ae.isContentEditable || ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
      if (inEditable) return;
      if (!state.editUndoStack.length) return;
      e.preventDefault();
      undoLastEdit();
      return;
    }
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
    const focusedCard = document.activeElement?.closest?.('.q-card[data-editing="1"]');
    const targets = focusedCard
      ? [focusedCard]
      : [...$('cards-container').querySelectorAll('.q-card[data-editing="1"]')];
    if (!targets.length) return;
    e.preventDefault();
    targets.forEach(c => toggleInlineEdit(c));
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    toast('Đã lưu & thoát chế độ sửa');
  });

  $('cards-container').addEventListener('focusout', e => {
    if (e.target.classList.contains('editable-field')) {
      const card = e.target.closest('.q-card');
      if (card && card.dataset.editing === '1') saveCardEditsFromDOM(card);
    }
  });
}

window.addEventListener('pagehide', () => {
  if (state.activeMode === 'exam' && state.examState && !state.examState.submitted) {
    saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
  }
  runSilentStudyCheckpoint({ useKeepalive: true });
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (state.activeMode === 'exam' && state.examState && !state.examState.submitted) {
      saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
    }
    runSilentStudyCheckpoint({ useKeepalive: true });
  }
});
setInterval(() => {
  if (!isOnStudyPage() || !state.activeUser?.id || !navigator.onLine) return;
  if (getDirtyCloudDecks(state.activeUser.id).length > 0) {
    runSilentStudyCheckpoint({ useKeepalive: false });
  }
}, STUDY_CHECKPOINT_INTERVAL_MS);
window.addEventListener('hashchange', () => {
  if (location.hash !== '#study') closeSrsCompleteModal();
  if (location.hash !== '#study' && isVirtualSession()) {
    flushVirtualSessionToOriginDecks();
    clearVirtualSession();
  }
  handleRoute();
});
(async function boot() {
  initIconSprite();
  if (SANDBOX_MODE) {
    document.body.classList.add('sandbox-mode');
    $('sandbox-banner')?.classList.remove('hidden');
  }
  await openDB();
  await refreshDecksMeta();
  initEvents();
  try {
    const savedU = localStorage.getItem(lsKey('active_user'));
    if (savedU) state.activeUser = JSON.parse(savedU);
  } catch { state.activeUser = null; }
  if (state.activeUser && state.activeUser.id) {
    migrateLegacyProgToUser(state.activeUser.id);
    await hydrateUserProgressCache(state.activeUser.id);
  }
  updateUserPills();
  const lastId = localStorage.getItem(lsKey('last_deck'));
  if (state.activeUser && lastId && state.allDecksMeta.some(d => d.id === lastId)) await selectDeck(lastId);
  setUIScale(localStorage.getItem(lsKey('uiscale')) || '1');
  state.defaultLangVi = localStorage.getItem(lsKey('default_lang_vi')) === '1';
  syncTranslateSwitchUI();
  if (!navigator.onLine) setSyncStatus('offline');
  loadCloudCatalog();
  handleRoute();
  if (state.activeUser?.id && navigator.onLine && !isOnStudyPage() && getDirtyCloudDecks(state.activeUser.id).length > 0) {
    reconcileDirtyCloudDecks();
  }
})();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
    reg.update().catch(() => {});
  }).catch(() => {});
}
