/* === [js/ingest.js — Import grouping modal, deck selection, card maps & permanent delete] === */
import { lsKey } from './config.js';
import { state, caches, appHooks } from './state.js';
import { $, normVN, escHtml, toast, showConfirmDialog } from './utils.js';
import { buildSearchIndex, updateSearchIndexEntry, ingestRawContent, detectImportTagSources, getDeckTopicTree, computeGroupCounts, applyGroupingSelection, collectDeckContentTagCounts } from './parser.js';
import { idbPutDeck, idbGetDeck, idbPutDeckStat, flushPendingDeckSave, loadProgAsync, progressStoreKey, saveProgRecord, scheduleSaveProg, smartMergeProgress } from './storage.js';
import { loadStudyPlan, reconcileWriteOnceDoneAt, buildDeckStatsRecord } from './plan.js';
import { markSyncDirty, scheduleBackgroundSync, recordSharedEditPatch, syncDeckWithSupabase } from './sync.js';

async function finalizeIngest(deck, embeddedProg, source, multiMode, selectedNamesSet, skipNav = false, subSource = null) {
  applyGroupingSelection(deck, source, multiMode, selectedNamesSet, subSource);
  deck._searchIndex = buildSearchIndex(deck);
  await idbPutDeck(deck);
  const progToSave = embeddedProg || deck._embeddedProgress;
  const baseProg = await loadProgAsync(deck.meta.id);
  const merged = progToSave ? smartMergeProgress(baseProg, progToSave) : baseProg;
  reconcileWriteOnceDoneAt(deck, merged, loadStudyPlan());
  saveProgRecord(deck.meta.id, merged, deck);
  await appHooks.refreshDecksMeta();
  await selectDeck(deck.meta.id);
  const tree = getDeckTopicTree(deck);
  toast(`Đã nạp: ${deck.meta.title} (${tree.mothers.length} chủ đề${tree.hasSubTopics ? ' có chủ đề con' : ''})`);
  if (!skipNav) appHooks.navigate('#dashboard');
}

function populateGroupSubSourceSelect(preserveChoice = false) {
  if (!state.pendingIngest) return;
  const selId = document.querySelector('input[name="grp-source"]:checked')?.value || state.pendingIngest.sources[0].id;
  const motherSrc = state.pendingIngest.sources.find(s => s.id === selId) || state.pendingIngest.sources[0];
  const subSel = $('grp-sub-source');
  const prevVal = preserveChoice ? subSel.value : '';
  if (motherSrc.isOrigTree) {
    subSel.innerHTML = `<option value="">Giữ nguyên chủ đề con gốc của file (parentId)</option>`;
    subSel.disabled = true;
    return;
  }
  subSel.disabled = false;
  const opts = [`<option value="">Không chia chủ đề con (danh sách phẳng)</option>`];
  state.pendingIngest.sources.forEach(s => {
    if (s.id === motherSrc.id || s.isOrigTree) return;
    opts.push(`<option value="${escHtml(s.id)}">${escHtml(s.label)}</option>`);
  });
  subSel.innerHTML = opts.join('');
  if (preserveChoice && prevVal && [...subSel.options].some(o => o.value === prevVal)) {
    subSel.value = prevVal;
  } else {
    // Smart default: auto-pair Level 1 -> Level 2 or topic -> subtopic when present
    let autoSub = '';
    if (motherSrc.id === 'sec_hier_l1' && state.pendingIngest.sources.some(s => s.id === 'sec_hier_l2')) autoSub = 'sec_hier_l2';
    else if (motherSrc.id.endsWith('__lvl1')) {
      const cand = motherSrc.id.replace('__lvl1', '__lvl2');
      if (state.pendingIngest.sources.some(s => s.id === cand)) autoSub = cand;
    } else if (motherSrc.id.endsWith(':lvl1')) {
      const cand = motherSrc.id.replace(':lvl1', ':lvl2');
      if (state.pendingIngest.sources.some(s => s.id === cand)) autoSub = cand;
    } else if (motherSrc.id === 'cls:topic' && state.pendingIngest.sources.some(s => s.id === 'cls:subtopic')) autoSub = 'cls:subtopic';
    else if (motherSrc.id === 'cls:topics' && state.pendingIngest.sources.some(s => s.id === 'cls:subtopics')) autoSub = 'cls:subtopics';
    else if (motherSrc.id === 'heading:h1' && state.pendingIngest.sources.some(s => s.id === 'heading:h2')) autoSub = 'heading:h2';
    subSel.value = autoSub;
  }
}

function renderGroupModalPreview() {
  if (!state.pendingIngest) return;
  const selId = document.querySelector('input[name="grp-source"]:checked')?.value || state.pendingIngest.sources[0].id;
  const source = state.pendingIngest.sources.find(s => s.id === selId) || state.pendingIngest.sources[0];
  const subId = $('grp-sub-source').value;
  const subSource = subId ? state.pendingIngest.sources.find(s => s.id === subId) : null;
  $('grp-multi-box').classList.toggle('hidden', !(source.hasMulti || subSource?.hasMulti));
  const multiMode = (source.hasMulti || subSource?.hasMulti) ? (document.querySelector('input[name="grp-multi"]:checked')?.value || 'primary') : 'primary';
  const groups = computeGroupCounts(state.pendingIngest.deck, source, multiMode);
  const subCountsByMother = new Map();
  if (subSource && !source.isOrigTree) {
    const sampleQs = state.pendingIngest.deck.questions.filter(q => q.type !== 'theory');
    (sampleQs.length ? sampleQs : state.pendingIngest.deck.questions).forEach(q => {
      const mRaw = source.getTags(q);
      const mTags = mRaw.length ? (multiMode === 'all' ? mRaw : [mRaw[0]]) : ['Khác'];
      const sRaw = subSource.getTags(q);
      const sTags = sRaw.length ? (multiMode === 'all' ? sRaw : [sRaw[0]]) : [];
      mTags.forEach(m => {
        if (!subCountsByMother.has(m)) subCountsByMother.set(m, new Set());
        sTags.forEach(s => { if (normVN(s) !== normVN(m)) subCountsByMother.get(m).add(s); });
      });
    });
  }
  $('grp-preview-summary').textContent = `Nhóm chủ đề mẹ sẽ nạp (${groups.length} nhóm${subSource ? ' · có chủ đề con' : ''}):`;
  $('grp-preview-list').innerHTML = groups.map(([name, cnt]) => {
    const subN = subCountsByMother.get(name)?.size || 0;
    const badge = subN > 0 ? `${cnt} câu · ${subN} mục con` : `${cnt} câu`;
    return `
      <label>
        <input type="checkbox" class="grp-pick-cb" value="${escHtml(name)}" checked>
        <span>${escHtml(name)}</span>
        <span class="grp-badge">${badge}</span>
      </label>
    `;
  }).join('');
}

function openNextPendingIngest() {
  if (state.pendingIngest || !state.ingestQueue.length) return;
  state.pendingIngest = state.ingestQueue.shift();
  const { deck, sources } = state.pendingIngest;
  const totalQ = deck.questions.filter(q => q.type !== 'theory').length;
  const extraTagCount = sources.filter(s => !s.isOriginal && !s.isOrigTree).length;
  const contentTags = collectDeckContentTagCounts(deck);
  const ctagSummary = contentTags.length
    ? ` · Nhãn câu hỏi: ${contentTags.map(([t, c]) => `${t} (${c})`).join(', ')}`
    : '';
  const qNote = state.ingestQueue.length ? ` (còn ${state.ingestQueue.length} file trong hàng đợi)` : '';
  $('group-modal-title').textContent = `Chọn Chủ đề mẹ / Chủ đề con — ${deck.meta.title}`;
  $('group-modal-desc').textContent = extraTagCount > 0
    ? `Phát hiện ${deck.sections.length} chương gốc (${totalQ} câu hỏi)${ctagSummary}${qNote}. Chủ đề & chủ đề con tách biệt hoàn toàn với nhãn câu hỏi (NTRU/CCHN).`
    : `Bộ đề gồm ${deck.sections.length} chương gốc (${totalQ} câu hỏi)${ctagSummary}${qNote}. Chọn các chủ đề muốn nạp:`;
  const defaultIdx = Math.max(0, sources.findIndex(s => s.isOrigTree || s.id === 'sec_hier_l1'));
  $('grp-source-list').innerHTML = sources.map((s, idx) => `
    <label class="radio-opt">
      <input type="radio" name="grp-source" value="${escHtml(s.id)}" ${idx === defaultIdx ? 'checked' : ''}>
      <div><strong>${escHtml(s.label)}</strong><br><span style="font-size:12px;color:var(--text-muted);">${escHtml(s.sub)}</span></div>
    </label>
  `).join('');
  document.querySelector('input[name="grp-multi"][value="primary"]').checked = true;
  populateGroupSubSourceSelect(false);
  renderGroupModalPreview();
  $('group-modal').classList.remove('hidden');
}

async function handleIngest(content, filename) {
  $('lib-error').classList.add('hidden');
  const bundle = appHooks.parseMultiDeckBundle(content);
  if (bundle) {
    await appHooks.restoreMultiDeckBundle(bundle, { fromStudyPage: false });
    return;
  }
  const res = ingestRawContent(content, filename);
  if (res.error) { $('lib-error').textContent = 'Wrong format'; $('lib-error').classList.remove('hidden'); return; }
  const sources = detectImportTagSources(res.deck);
  state.ingestQueue.push({ deck: res.deck, embeddedProg: res.embeddedProg, filename, sources });
  openNextPendingIngest();
}

async function selectDeck(id) {
  await flushPendingDeckSave();
  const d = await idbGetDeck(id); if (!d) return;
  state.currentDeck = d;
  state.currentProg = await loadProgAsync(d.meta.id);
  state.currentDeckTree = getDeckTopicTree(d);
  if (!caches.deckStatsCache.has(progressStoreKey(d.meta.id))) {
    const st = buildDeckStatsRecord(d, state.currentProg, state.activeUser?.id || 'anon', loadStudyPlan());
    caches.deckStatsCache.set(st.key, st);
    idbPutDeckStat(st).catch(() => {});
  }
  caches.expandedMotherIds.clear();
  caches.examContentTags.clear();
  state.examState = null; state.srsState = null; state.diagState = null;
  caches.shuffledOptOrders.clear(); caches.cardShuffleOverrides.clear();
  localStorage.setItem(lsKey('last_deck'), d.meta.id);
  rebuildCurrentDeckMaps();
  if (state.activeUser && navigator.onLine) {
    syncDeckWithSupabase(d.meta.id, { silent: true });
  }
}

function rebuildCurrentDeckMaps() {
  caches.qMap.clear(); caches.caseCardMap.clear(); caches.caseChildrenMap.clear();
  if (!state.currentDeck) return;
  state.currentDeck.questions.forEach(q => {
    caches.qMap.set(q.id, q);
    if (q.caseId) {
      if (q.type === 'theory') {
        if (!caches.caseCardMap.has(q.caseId)) caches.caseCardMap.set(q.caseId, q);
      } else {
        let arr = caches.caseChildrenMap.get(q.caseId);
        if (!arr) { arr = []; caches.caseChildrenMap.set(q.caseId, arr); }
        arr.push(q);
      }
    }
  });
}

async function deleteCardPermanently(cardEl, qId) {
  if (!cardEl || cardEl.dataset.editing !== '1' || !state.currentDeck) return;
  const ok = await showConfirmDialog(
    'Xóa thẻ câu hỏi',
    'Xóa vĩnh viễn thẻ này khỏi bộ đề? (Thay đổi sẽ được lưu và đồng bộ lên Supabase)',
    'Xóa',
    true
  );
  if (!ok) return;
  if (state.openHlCardId === qId) appHooks.closeHighlightBar();
  const preDelSnap = appHooks.captureQuestionSnapshot(qId);
  if (preDelSnap) appHooks.pushEditUndo(preDelSnap, 'del-card', `xóa thẻ #${qId}`, '');
  caches.editSessionSnapshots.delete(qId);
  recordSharedEditPatch(qId, { _deleted: true }, Date.now());
  state.currentDeck.questions = state.currentDeck.questions.filter(x => x.id !== qId);
  rebuildCurrentDeckMaps();
  updateSearchIndexEntry(state.currentDeck, qId, null);

  // Clean up progress & transient session maps
  if (state.currentProg) {
    delete state.currentProg.answers[qId];
    delete state.currentProg.elims[qId];
    delete state.currentProg.tags[qId];
    if (state.currentProg.tagTs) delete state.currentProg.tagTs[qId];
    delete state.currentProg.srs[qId];
    if (state.currentProg.highlights) delete state.currentProg.highlights[qId];
    if (state.currentProg.noShuffle) delete state.currentProg.noShuffle[qId];
    if (state.currentProg.edits) delete state.currentProg.edits[qId];
    if (state.currentProg.lastAnsweredId === qId) state.currentProg.lastAnsweredId = null;
  }
  state.examState?.answers?.delete(qId);
  state.examState?.elims?.delete(qId);
  state.srsState?.answers?.delete(qId);
  state.srsState?.ratings?.delete(qId);
  state.srsState?.elims?.delete(qId);
  caches.shuffledOptOrders.delete(qId);
  caches.cardShuffleOverrides.delete(qId);
  caches.cardElMap.delete(qId);
  state.renderedList = state.renderedList.filter(x => x.id !== qId);
  state.renderedUnits = state.renderedUnits.map(u => {
    if (u.kind === 'single') return u.q.id === qId ? null : u;
    const nextQs = u.questions.filter(x => x.id !== qId);
    const nextCase = u.caseCard && u.caseCard.id === qId ? null : u.caseCard;
    return nextQs.length ? Object.assign({}, u, { caseCard: nextCase, questions: nextQs }) : null;
  }).filter(Boolean);

  // Update DOM in place without losing scroll position
  const grp = cardEl.closest('.case-group');
  cardEl.remove();
  if (grp) {
    const remChildren = [...grp.querySelectorAll('.q-card.case-child-card')];
    if (!remChildren.length) {
      grp.remove();
    } else {
      const total = remChildren.length;
      remChildren.forEach((el, i) => {
        const lbl = `Câu ${i + 1}/${total}`;
        el.dataset.localLabel = lbl;
        const numEl = el.querySelector('.card-num');
        if (numEl) numEl.textContent = lbl;
      });
    }
  }

  await idbPutDeck(state.currentDeck);
  await appHooks.refreshDecksMeta();
  scheduleSaveProg();
  appHooks.updateCounters();
  markSyncDirty();
  scheduleBackgroundSync();
  toast('Đã xóa thẻ khỏi bộ đề');
}

export {
  finalizeIngest,
  populateGroupSubSourceSelect,
  renderGroupModalPreview,
  openNextPendingIngest,
  handleIngest,
  selectDeck,
  rebuildCurrentDeckMaps,
  deleteCardPermanently
};
