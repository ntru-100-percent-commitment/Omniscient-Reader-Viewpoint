/* === [js/study-editor.js — Highlighter, float bar, undo stack, Pell toolbar & inline card editor] === */
import { DEVICE_ID, HL_CLASSES, MAX_UNDO_STEPS, UNDO_SESSION_KEY } from './config.js';
import { icon } from './icons.js';
import { state, caches, appHooks } from './state.js';
import { $, cleanZws, toast, showConfirmDialog, deepCloneSafe } from './utils.js';
import { updateSearchIndexEntry } from './parser.js';
import { scheduleSaveDeck, flushPendingDeckSave, scheduleSaveProg, stripBlobSrcs, stripHighlightSpans } from './storage.js';
import { isOnStudyPage, getUserPrefix2, markSyncDirty, scheduleBackgroundSync, recordSharedEditPatch, recordSharedEditPatchForDeck } from './sync.js';
import { isVirtualSession, getVirtualMeta } from './virtual-session.js';
import { rebuildCurrentDeckMaps } from './ingest.js';
import { getActiveAnswer, getActiveElims, setActiveElims, getEffectiveQuestion, renderStudyPage, refreshSingleCard, updateCounters, scrollToQuestionId } from './study-core.js';

let floatHlShown = false;

function hideFloatHighlightBar() {
  if (!floatHlShown && !state.floatHlTimer && !state.floatHlRange) return;
  clearTimeout(state.floatHlTimer);
  state.floatHlTimer = null;
  state.floatHlRange = null;
  floatHlShown = false;
  const fb = $('float-hl-bar');
  if (fb) fb.classList.add('hidden');
}

function evaluateSelectionForFloatHl(pointerEvent = null) {
  if (!isOnStudyPage()) { hideFloatHighlightBar(); return; }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) { hideFloatHighlightBar(); return; }
  if (!cleanZws(sel.toString()).trim()) { hideFloatHighlightBar(); return; }

  const range = sel.getRangeAt(0);
  const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const endEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
  const startField = startEl?.closest('.editable-field');
  const endField = endEl?.closest('.editable-field');
  if (!startField || startField !== endField) { hideFloatHighlightBar(); return; }

  // Only trigger in question stem, clinical case/theory block, or explanation/notes (not answer options)
  const fieldKind = startField.dataset.field || '';
  if (fieldKind !== 'q' && fieldKind !== 'html' && fieldKind !== 'notes') { hideFloatHighlightBar(); return; }

  const card = startField.closest('.q-card');
  if (!card || card.dataset.editing === '1') { hideFloatHighlightBar(); return; }
  if (state.openHlCardId === Number(card.dataset.qid)) { hideFloatHighlightBar(); return; }

  // Do not pop up across table cell boundaries
  const startCell = startEl?.closest('td, th');
  const endCell = endEl?.closest('td, th');
  if (startCell !== endCell || (!startCell && (startEl?.matches('table, thead, tbody, tfoot, tr') || endEl?.matches('table, thead, tbody, tfoot, tr')))) {
    hideFloatHighlightBar();
    return;
  }

  let rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    const rects = range.getClientRects();
    rect = rects && rects.length ? rects[0] : null;
  }
  if (!rect && pointerEvent) {
    rect = { left: pointerEvent.clientX, right: pointerEvent.clientX, top: pointerEvent.clientY, bottom: pointerEvent.clientY, width: 0, height: 0 };
  }
  if (!rect) { hideFloatHighlightBar(); return; }

  state.floatHlRange = range.cloneRange();
  const bar = $('float-hl-bar');
  if (!bar) return;
  bar.style.visibility = 'hidden';
  floatHlShown = true;
  bar.classList.remove('hidden');
  const barW = bar.offsetWidth || 230;
  const barH = bar.offsetHeight || 38;

  const railVisible = window.innerWidth > 900 && !document.body.classList.contains('force-top-bar');
  const railLeft = railVisible ? ($('right-rail')?.getBoundingClientRect()?.left || window.innerWidth) : window.innerWidth;
  const minX = 10;
  const maxX = Math.max(minX, railLeft - barW - 10);
  const anchorX = pointerEvent
    ? Math.min(Math.max(pointerEvent.clientX, rect.left), rect.right)
    : (rect.left + rect.width / 2);
  const left = Math.max(minX, Math.min(maxX, anchorX - barW / 2));

  const isTouch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const hasTopBar = window.innerWidth <= 900 || document.body.classList.contains('force-top-bar');
  const minY = hasTopBar ? 82 : 10;
  const maxY = Math.max(minY, window.innerHeight - barH - 10);

  let top;
  if (isTouch) {
    // Place below selection on touch devices so it doesn't overlap native Copy/Paste popup above
    top = rect.bottom + 14;
    if (top > maxY) top = rect.top - barH - 12;
  } else {
    // Place above selection on desktop, flipping below if near top edge
    top = rect.top - barH - 10;
    if (top < minY) top = rect.bottom + 10;
  }
  top = Math.max(minY, Math.min(maxY, top));

  bar.style.left = Math.round(left) + 'px';
  bar.style.top = Math.round(top) + 'px';
  bar.style.visibility = '';
}

function openHighlightBar(cardEl, qId) {
  hideFloatHighlightBar();
  closeHighlightBar();
  const bar = document.createElement('span');
  bar.className = 'hl-bar'; bar.id = 'active-hl-bar';
  bar.innerHTML = `
    <button data-hl="hl-y" title="Vàng (#FFDC74)"><span class="swatch" style="background:#FFDC74"></span></button>
    <button data-hl="hl-p" title="Hồng (#F3A6C8)"><span class="swatch" style="background:#F3A6C8"></span></button>
    <button data-hl="hl-b" title="Xanh (#95C8F3)"><span class="swatch" style="background:#95C8F3"></span></button>
    <button data-hl="hl-cloze" title="Ẩn chữ">Ẩn chữ</button>
    <button data-hl="clear" title="Xóa định dạng vùng chọn">${icon('clear-format')}</button>
    <button data-hl="close" title="Đóng">✕</button>
  `;
  cardEl.querySelector('.card-tools').prepend(bar);
  cardEl.querySelector('[data-act="hl"]')?.classList.add('active');
  state.openHlCardId = qId; state.openHlIndex = Number(cardEl.dataset.idx);

  if (state.hlObserver) state.hlObserver.disconnect();
  state.hlObserver = new IntersectionObserver(entries => {
    if (entries[0] && !entries[0].isIntersecting) closeHighlightBar();
  }, { rootMargin: '250px 0px' });
  state.hlObserver.observe(cardEl);
}

function closeHighlightBar() {
  const b = $('active-hl-bar');
  if (b) { b.closest('.q-card')?.querySelector('[data-act="hl"]')?.classList.remove('active'); b.remove(); }
  state.openHlCardId = null; state.openHlIndex = -1;
  if (state.hlObserver) state.hlObserver.disconnect();
}

function unwrapHlSpansInFragment(frag) {
  frag.querySelectorAll('.hl-y, .hl-p, .hl-b, .hl-cloze').forEach(sp => {
    const parent = sp.parentNode;
    while (sp.firstChild) parent.insertBefore(sp.firstChild, sp);
    sp.remove();
  });
}

function ensureTrailingAnchor(container) {
  if (!container) return;
  while (container.lastChild && container.lastChild.nodeType === 3 && container.lastChild.nodeValue === '') {
    container.lastChild.remove();
  }
  const last = container.lastChild;
  if (last && last.nodeType === 1 && last.matches('.hl-y, .hl-p, .hl-b, .hl-cloze')) {
    container.appendChild(document.createTextNode('\u200B'));
  }
}

function applyHighlightClass(cls) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) { toast('Hãy bôi đen hoặc chạm vào chữ đã highlight'); return; }
  const range = sel.getRangeAt(0);
  const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const endEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
  const startField = startEl?.closest('.editable-field');
  const endField = endEl?.closest('.editable-field');
  if (!startField || startField !== endField) { toast('Chọn đoạn văn bản trong cùng một khối'); return; }
  const startCell = startEl?.closest('td, th');
  const endCell = endEl?.closest('td, th');
  if (startCell !== endCell || (!startCell && (startEl?.matches('table, thead, tbody, tfoot, tr') || endEl?.matches('table, thead, tbody, tfoot, tr'))) || range.cloneContents().querySelector('table, td, th, tr')) {
    toast('Chọn văn bản trong cùng một ô bảng'); return;
  }
  const anchorContainer = startCell || startField;
  const card = startField.closest('.q-card'); if (!card) return;

  const ancEl = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const enclosingSpan = ancEl?.closest('.hl-y, .hl-p, .hl-b, .hl-cloze');
  if (enclosingSpan && startField.contains(enclosingSpan)) {
    if (cleanZws(enclosingSpan.textContent) === cleanZws(range.toString())) {
      if (cls === 'clear') {
        const parent = enclosingSpan.parentNode;
        while (enclosingSpan.firstChild) parent.insertBefore(enclosingSpan.firstChild, enclosingSpan);
        enclosingSpan.remove();
      } else { enclosingSpan.className = cls; }
      ensureTrailingAnchor(anchorContainer);
      sel.removeAllRanges(); saveCardEditsFromDOM(card, true); return;
    }
    const oldCls = HL_CLASSES.find(c => enclosingSpan.classList.contains(c)) || '';
    const beforeRange = document.createRange();
    beforeRange.setStart(enclosingSpan, 0); beforeRange.setEnd(range.startContainer, range.startOffset);
    const afterRange = document.createRange();
    afterRange.setStart(range.endContainer, range.endOffset); afterRange.setEnd(enclosingSpan, enclosingSpan.childNodes.length);

    const beforeFrag = beforeRange.cloneContents(), midFrag = range.cloneContents(), afterFrag = afterRange.cloneContents();
    unwrapHlSpansInFragment(midFrag);

    const out = document.createDocumentFragment();
    if (cleanZws(beforeFrag.textContent)) { const s = document.createElement('span'); s.className = oldCls; s.appendChild(beforeFrag); out.appendChild(s); }
    if (cls === 'clear') { out.appendChild(midFrag); }
    else { const s = document.createElement('span'); s.className = cls; s.appendChild(midFrag); out.appendChild(s); }
    if (cleanZws(afterFrag.textContent)) { const s = document.createElement('span'); s.className = oldCls; s.appendChild(afterFrag); out.appendChild(s); }

    enclosingSpan.replaceWith(out); ensureTrailingAnchor(anchorContainer);
    sel.removeAllRanges(); saveCardEditsFromDOM(card, true); return;
  }

  const extracted = range.extractContents();
  unwrapHlSpansInFragment(extracted);
  if (cls === 'clear') range.insertNode(extracted);
  else { const span = document.createElement('span'); span.className = cls; span.appendChild(extracted); range.insertNode(span); }
  startField.querySelectorAll('.hl-y, .hl-p, .hl-b, .hl-cloze').forEach(sp => {
    if (!cleanZws(sp.textContent) && !sp.querySelector('img')) sp.remove();
  });
  ensureTrailingAnchor(anchorContainer);
  sel.removeAllRanges(); saveCardEditsFromDOM(card, true);
}

function getUndoScopeKey() {
  return `${state.currentDeck?.meta?.id || ''}|${state.activeMode || ''}|${state.activeTopicId || ''}`;
}

function updateUndoBtn() {
  const btn = $('tool-undo');
  if (!btn) return;
  const n = state.editUndoStack.length;
  btn.disabled = n === 0;
  btn.textContent = n > 0 ? `Hoàn tác (${n})` : 'Hoàn tác';
}

function persistUndoSession() {
  try {
    if (!state.editUndoStack.length) { sessionStorage.removeItem(UNDO_SESSION_KEY); return; }
    const payload = JSON.stringify({ scope: state.undoScopeKey, stack: state.editUndoStack });
    if (payload.length <= 400000) sessionStorage.setItem(UNDO_SESSION_KEY, payload);
  } catch {}
}

function clearUndoStack() {
  state.editUndoStack = [];
  caches.editSessionSnapshots.clear();
  try { sessionStorage.removeItem(UNDO_SESSION_KEY); } catch {}
  updateUndoBtn();
}

function syncUndoScope() {
  const nextScope = getUndoScopeKey();
  if (nextScope !== state.undoScopeKey) {
    state.undoScopeKey = nextScope;
    caches.editSessionSnapshots.clear();
    let restored = [];
    try {
      const saved = JSON.parse(sessionStorage.getItem(UNDO_SESSION_KEY) || 'null');
      if (saved && saved.scope === state.undoScopeKey && Array.isArray(saved.stack)) {
        restored = saved.stack.slice(-MAX_UNDO_STEPS);
      } else {
        sessionStorage.removeItem(UNDO_SESSION_KEY);
      }
    } catch { restored = []; }
    state.editUndoStack = restored;
    updateUndoBtn();
  }
}

function captureQuestionSnapshot(qId) {
  if (!state.currentDeck) return null;
  const orig = caches.qMap.get(qId);
  if (!orig) return null;
  const qIndex = state.currentDeck.questions.findIndex(x => x.id === qId);
  const ans = getActiveAnswer(qId);
  const elims = getActiveElims(qId);
  return {
    deckId: state.currentDeck.meta.id,
    qId,
    qIndex: qIndex >= 0 ? qIndex : state.currentDeck.questions.length,
    prevQuestion: deepCloneSafe(orig),
    prevSharedEdit: state.currentDeck._sharedEdits?.[qId] ? deepCloneSafe(state.currentDeck._sharedEdits[qId]) : null,
    prevAns: ans ? deepCloneSafe(ans) : null,
    prevElims: Array.isArray(elims) ? [...elims] : [],
    prevHl: state.currentProg?.highlights?.[qId] ? deepCloneSafe(state.currentProg.highlights[qId]) : null
  };
}

function questionCoreSig(q) {
  if (!q) return '';
  return JSON.stringify({
    html: q.html || '',
    q: q.q || '',
    opts: q.opts || null,
    notes: q.notes || null,
    correct: q.correct || null,
    multiSelect: !!q.multiSelect,
    tfAnswers: q.tfAnswers || null
  });
}

function detectChangedField(prevQ, nextQ) {
  if (!prevQ || !nextQ) return '';
  if (prevQ.type === 'theory') return prevQ.html !== nextQ.html ? 'html' : '';
  if (JSON.stringify(prevQ.notes || []) !== JSON.stringify(nextQ.notes || [])) return 'notes';
  if ((prevQ.q || '') !== (nextQ.q || '')) return 'q';
  const a = prevQ.opts || [], b = nextQ.opts || [];
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if ((a[i]?.t || '') !== (b[i]?.t || '')) return `opt-${Math.min(i, Math.max(0, b.length - 1))}`;
  }
  return '';
}

function pushEditUndo(snap, actionType, label, focusField = '') {
  if (!snap || !state.currentDeck || snap.deckId !== state.currentDeck.meta.id) return;
  state.editUndoStack.push(Object.assign({}, snap, { actionType, label, focusField, ts: Date.now() }));
  if (state.editUndoStack.length > MAX_UNDO_STEPS) state.editUndoStack.shift();
  persistUndoSession();
  updateUndoBtn();
}

function buildSharedPatchFromQuestion(q, now) {
  const fields = {};
  if (q.type === 'theory') {
    fields.html = q.html || '';
  } else {
    fields.q = q.q || '';
    if (Array.isArray(q.opts)) fields.opts = deepCloneSafe(q.opts);
    if (Array.isArray(q.notes)) fields.notes = deepCloneSafe(q.notes);
    if (Array.isArray(q.correct)) fields.correct = [...q.correct];
    if (typeof q.multiSelect === 'boolean') fields.multiSelect = q.multiSelect;
    if (Array.isArray(q.tfAnswers)) fields.tfAnswers = [...q.tfAnswers];
  }
  const fieldTs = {};
  Object.keys(fields).forEach(k => { fieldTs[k] = now; });
  return Object.assign({ _ts: now, _by: state.activeUser?.id || DEVICE_ID, _fieldTs: fieldTs }, fields);
}

function restoreActiveAnswerAndElims(qId, prevAns, prevElims) {
  if (state.activeMode === 'exam' && state.examState) {
    if (prevAns) state.examState.answers.set(qId, deepCloneSafe(prevAns));
    else state.examState.answers.delete(qId);
    if (prevElims && prevElims.length) state.examState.elims.set(qId, [...prevElims]);
    else state.examState.elims.delete(qId);
  } else if (state.activeMode === 'srs' && state.srsState) {
    if (prevAns) state.srsState.answers.set(qId, deepCloneSafe(prevAns));
    else state.srsState.answers.delete(qId);
    if (prevElims && prevElims.length) state.srsState.elims.set(qId, [...prevElims]);
    else state.srsState.elims.delete(qId);
  } else if (state.currentProg) {
    if (prevAns) state.currentProg.answers[qId] = deepCloneSafe(prevAns);
    else delete state.currentProg.answers[qId];
    if (prevElims && prevElims.length) state.currentProg.elims[qId] = [...prevElims];
    else delete state.currentProg.elims[qId];
  }
}

function flashUndoneField(qId, focusField) {
  if (!focusField) return;
  const run = () => {
    const card = caches.cardElMap.get(qId);
    const fieldEl = card?.querySelector(`[data-field="${focusField}"]`);
    if (!fieldEl) return;
    const row = fieldEl.closest('.opt-row, .tf-row') || fieldEl;
    row.classList.add('undo-field-flash');
    setTimeout(() => row.classList.remove('undo-field-flash'), 1300);
  };
  requestAnimationFrame(() => requestAnimationFrame(run));
}

async function undoLastEdit() {
  if (!isOnStudyPage() || !state.currentDeck) return;
  if (!state.editUndoStack.length) { toast('Không có thao tác sửa nào để hoàn tác'); return; }
  const entry = state.editUndoStack.pop();
  persistUndoSession();
  updateUndoBtn();
  if (!entry || entry.deckId !== state.currentDeck.meta.id) return;

  // Exit edit mode on any open card without pushing a new undo step
  $('cards-container').querySelectorAll('.q-card[data-editing="1"]').forEach(c => {
    const id = Number(c.dataset.qid);
    caches.editSessionSnapshots.delete(id);
    unmountPellBar(c);
    c.dataset.editing = '0';
    delete c.dataset.ansLogAdded;
    c.querySelector('[data-act="edit"]')?.classList.remove('active');
    c.querySelectorAll('.editable-field').forEach(f => { f.contentEditable = 'false'; });
  });

  const qId = entry.qId;
  const now = Date.now();
  if (!state.currentDeck._sharedEdits || typeof state.currentDeck._sharedEdits !== 'object') state.currentDeck._sharedEdits = {};

  if (entry.actionType === 'del-card') {
    const restoredQ = deepCloneSafe(entry.prevQuestion);
    if (!caches.qMap.has(qId)) {
      const idx = Math.max(0, Math.min(entry.qIndex, state.currentDeck.questions.length));
      state.currentDeck.questions.splice(idx, 0, restoredQ);
    }
    rebuildCurrentDeckMaps();
    updateSearchIndexEntry(state.currentDeck, qId, restoredQ);
    state.currentDeck._sharedEdits[qId] = Object.assign(buildSharedPatchFromQuestion(restoredQ, now), { _deleted: false });
    if (state.currentDeck._sharedEdits[qId]._fieldTs) state.currentDeck._sharedEdits[qId]._fieldTs._deleted = now;
    restoreActiveAnswerAndElims(qId, entry.prevAns, entry.prevElims);
    if (state.currentProg) {
      if (!state.currentProg.highlights) state.currentProg.highlights = {};
      if (entry.prevHl) state.currentProg.highlights[qId] = deepCloneSafe(entry.prevHl);
      else delete state.currentProg.highlights[qId];
    }
    scheduleSaveDeck();
    scheduleSaveProg(true);
    markSyncDirty();
    await appHooks.refreshDecksMeta();
    renderStudyPage();
    scrollToQuestionId(qId);
    toast(`Đã hoàn tác: ${entry.label}`);
    return;
  }

  const orig = caches.qMap.get(qId);
  if (!orig || !entry.prevQuestion) return;
  const prevQ = entry.prevQuestion;
  if (orig.type === 'theory') {
    orig.html = prevQ.html || '';
  } else {
    orig.q = prevQ.q || '';
    if (Array.isArray(prevQ.opts)) orig.opts = deepCloneSafe(prevQ.opts);
    if (Array.isArray(prevQ.notes)) orig.notes = deepCloneSafe(prevQ.notes);
    if (Array.isArray(prevQ.correct)) orig.correct = [...prevQ.correct];
    if (typeof prevQ.multiSelect === 'boolean') orig.multiSelect = prevQ.multiSelect;
    if (Array.isArray(prevQ.tfAnswers)) orig.tfAnswers = [...prevQ.tfAnswers];
  }
  state.currentDeck._sharedEdits[qId] = buildSharedPatchFromQuestion(orig, now);
  restoreActiveAnswerAndElims(qId, entry.prevAns, entry.prevElims);
  if (state.currentProg) {
    if (!state.currentProg.highlights) state.currentProg.highlights = {};
    if (entry.prevHl) state.currentProg.highlights[qId] = deepCloneSafe(entry.prevHl);
    else delete state.currentProg.highlights[qId];
  }
  caches.shuffledOptOrders.delete(qId);
  updateSearchIndexEntry(state.currentDeck, qId, orig);
  scheduleSaveDeck();
  scheduleSaveProg(true);
  markSyncDirty();

  if (caches.cardElMap.has(qId)) refreshSingleCard(qId);
  else updateCounters();

  const inView = state.renderedUnits.some(u =>
    u.type === 'case'
      ? ((u.caseQ && u.caseQ.id === qId) || u.questions.some(q => q.id === qId))
      : (u.q && u.q.id === qId)
  );
  if (inView) {
    scrollToQuestionId(qId);
    flashUndoneField(qId, entry.focusField);
  }
  toast(`Đã hoàn tác: ${entry.label}`);
}

function pellExec(cmd, val = null) {
  try { return document.execCommand(cmd, false, val); } catch { return false; }
}

function pellClosePopovers(bar) {
  bar?.querySelectorAll('.pell-pop').forEach(p => p.classList.add('hidden'));
}

function pellEnsureNotesFocus(cardEl) {
  const nEl = cardEl?.querySelector('[data-field="notes"]');
  if (!nEl) return null;
  const plain = (nEl.textContent || '').trim();
  if (plain === 'Không có giải thích' && !nEl.querySelector('img')) {
    nEl.innerHTML = '';
  }
  const sel = window.getSelection();
  const anchorNode = sel?.anchorNode;
  if (!anchorNode || !nEl.contains(anchorNode)) {
    placeCaretAtEnd(nEl);
  }
  return nEl;
}

function pellUpdateStates(cardEl) {
  const bar = cardEl?.querySelector('.pell-bar');
  const nEl = cardEl?.querySelector('[data-field="notes"]');
  if (!bar || !nEl) return;
  const sel = window.getSelection();
  const inside = !!(sel?.anchorNode && nEl.contains(sel.anchorNode));
  bar.querySelectorAll('[data-pell-state]').forEach(btn => {
    let on = false;
    if (inside) {
      try { on = !!document.queryCommandState(btn.dataset.pellState); } catch {}
    }
    btn.classList.toggle('active', on);
  });
}

function pellInsertTable(nEl, rows, cols) {
  let ths = '';
  for (let c = 0; c < cols; c++) ths += `<th>Tiêu đề ${c + 1}</th>`;
  let trs = '';
  for (let r = 1; r < rows; r++) {
    let tds = '';
    for (let c = 0; c < cols; c++) tds += `<td>...</td>`;
    trs += `<tr>${tds}</tr>`;
  }
  const tblHtml = `<div class="tbl-scroll"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div><br>`;
  pellExec('insertHTML', tblHtml);
}

function runPellAction(cardEl, bar, act, arg = '') {
  const nEl = pellEnsureNotesFocus(cardEl);
  if (!nEl) return;
  if (act === 'img') {
    pellClosePopovers(bar);
    state.pendingImgCard = cardEl;
    $('inline-img-input').click();
    return;
  }
  if (act === 'heading') {
    const cur = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
    pellExec('formatBlock', cur === 'h4' ? '<p>' : '<h4>');
  } else if (act === 'quote') {
    const cur = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
    pellExec('formatBlock', cur === 'blockquote' ? '<p>' : '<blockquote>');
  } else if (act === 'hr') {
    pellExec('insertHorizontalRule');
  } else if (act === 'color') {
    if (arg === 'reset') pellExec('removeFormat');
    else pellExec('foreColor', arg);
  } else if (act === 'table') {
    const [r, c] = String(arg || '2x2').split('x').map(Number);
    pellInsertTable(nEl, r || 2, c || 2);
  } else if (act === 'clear') {
    pellExec('removeFormat');
    const cur = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
    if (cur === 'h4' || cur === 'blockquote') pellExec('formatBlock', '<p>');
  } else {
    pellExec(act);
  }
  pellClosePopovers(bar);
  pellUpdateStates(cardEl);
}

function unmountPellBar(cardEl) {
  cardEl?.querySelector('.pell-bar')?.remove();
}

function mountPellBar(cardEl) {
  if (!cardEl || cardEl.querySelector('.pell-bar')) return;
  const nEl = cardEl.querySelector('[data-field="notes"]');
  if (!nEl) return; // ONLY mount on Explanation tab
  const bar = document.createElement('div');
  bar.className = 'pell-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Định dạng giải thích');
  bar.innerHTML = `
    <button type="button" class="pell-btn" data-pell="bold" data-pell-state="bold" title="In đậm (Ctrl+B)"><b>B</b></button>
    <button type="button" class="pell-btn" data-pell="italic" data-pell-state="italic" title="In nghiêng (Ctrl+I)"><i>I</i></button>
    <button type="button" class="pell-btn" data-pell="underline" data-pell-state="underline" title="Gạch chân (Ctrl+U)"><u>U</u></button>
    <button type="button" class="pell-btn pell-sec" data-pell="strikeThrough" data-pell-state="strikeThrough" title="Gạch ngang"><s>S</s></button>
    <span class="pell-sep"></span>
    <button type="button" class="pell-btn" data-pell="insertUnorderedList" data-pell-state="insertUnorderedList" title="Danh sách chấm">•</button>
    <button type="button" class="pell-btn" data-pell="insertOrderedList" data-pell-state="insertOrderedList" title="Danh sách số">1.</button>
    <button type="button" class="pell-btn pell-sec" data-pell="heading" title="Tiêu đề nhỏ">H</button>
    <button type="button" class="pell-btn pell-sec" data-pell="quote" title="Trích dẫn / Ghi chú nổi">❝</button>
    <button type="button" class="pell-btn pell-sec" data-pell="hr" title="Đường kẻ ngang">—</button>
    <span class="pell-sep pell-sep-sec"></span>
    <button type="button" class="pell-btn pell-sec" data-pell="subscript" data-pell-state="subscript" title="Chỉ số dưới (O₂, CO₂)">x<sub>2</sub></button>
    <button type="button" class="pell-btn pell-sec" data-pell="superscript" data-pell-state="superscript" title="Chỉ số trên (Ca²⁺, m²)">x<sup>2</sup></button>
    <span class="pell-sep"></span>
    <span class="pell-pop-wrap">
      <button type="button" class="pell-btn" data-pell-pop="color" title="Màu chữ">A▾</button>
      <div class="pell-pop hidden" data-pell-menu="color">
        <button type="button" class="pell-swatch" style="background:#dc2626;" data-pell="color" data-pell-arg="#dc2626" title="Đỏ"></button>
        <button type="button" class="pell-swatch" style="background:#2563eb;" data-pell="color" data-pell-arg="#2563eb" title="Xanh dương"></button>
        <button type="button" class="pell-swatch" style="background:#16a34a;" data-pell="color" data-pell-arg="#16a34a" title="Xanh lá"></button>
        <button type="button" class="pell-swatch" style="background:#d97706;" data-pell="color" data-pell-arg="#d97706" title="Cam"></button>
        <button type="button" class="pell-swatch" style="background:#7c3aed;" data-pell="color" data-pell-arg="#7c3aed" title="Tím"></button>
        <button type="button" class="pell-swatch" style="background:var(--surface);color:var(--text);" data-pell="color" data-pell-arg="reset" title="Mặc định">✕</button>
      </div>
    </span>
    <span class="pell-pop-wrap pell-sec">
      <button type="button" class="pell-btn" data-pell-pop="table" title="Chèn bảng">⊞▾</button>
      <div class="pell-pop hidden" data-pell-menu="table">
        <button type="button" class="pell-btn" data-pell="table" data-pell-arg="2x2">2×2</button>
        <button type="button" class="pell-btn" data-pell="table" data-pell-arg="3x3">3×3</button>
        <button type="button" class="pell-btn" data-pell="table" data-pell-arg="4x3">4×3</button>
      </div>
    </span>
    <button type="button" class="pell-btn" data-pell="img" title="Chèn ảnh vào giải thích">${icon('image')}</button>
    <button type="button" class="pell-btn pell-sec" data-pell="clear" title="Xóa định dạng">${icon('clear-format')}</button>
    <span class="pell-pop-wrap pell-more-wrap">
      <button type="button" class="pell-btn" data-pell-pop="more" title="Thêm công cụ định dạng">⋯</button>
      <div class="pell-pop pell-pop-right pell-pop-grid hidden" data-pell-menu="more">
        <button type="button" class="pell-btn" data-pell="strikeThrough" data-pell-state="strikeThrough" title="Gạch ngang"><s>S</s></button>
        <button type="button" class="pell-btn" data-pell="heading" title="Tiêu đề nhỏ">H</button>
        <button type="button" class="pell-btn" data-pell="quote" title="Trích dẫn">❝</button>
        <button type="button" class="pell-btn" data-pell="hr" title="Đường kẻ">—</button>
        <button type="button" class="pell-btn" data-pell="subscript" data-pell-state="subscript" title="Chỉ số dưới">x<sub>2</sub></button>
        <button type="button" class="pell-btn" data-pell="superscript" data-pell-state="superscript" title="Chỉ số trên">x<sup>2</sup></button>
        <button type="button" class="pell-btn" data-pell="table" data-pell-arg="2x2" title="Bảng 2×2">2×2</button>
        <button type="button" class="pell-btn" data-pell="table" data-pell-arg="3x3" title="Bảng 3×3">3×3</button>
        <button type="button" class="pell-btn" data-pell="clear" title="Xóa định dạng" style="grid-column:span 4;">${icon('clear-format')} Xóa định dạng</button>
      </div>
    </span>
  `;
  bar.addEventListener('mousedown', e => e.preventDefault());
  bar.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') e.preventDefault(); });
  bar.addEventListener('click', e => {
    const popBtn = e.target.closest('[data-pell-pop]');
    if (popBtn) {
      const targetMenu = bar.querySelector(`[data-pell-menu="${popBtn.dataset.pellPop}"]`);
      const wasOpen = targetMenu && !targetMenu.classList.contains('hidden');
      pellClosePopovers(bar);
      if (targetMenu && !wasOpen) targetMenu.classList.remove('hidden');
      return;
    }
    const actBtn = e.target.closest('[data-pell]');
    if (!actBtn) return;
    runPellAction(cardEl, bar, actBtn.dataset.pell, actBtn.dataset.pellArg || '');
  });
  nEl.before(bar);
  pellUpdateStates(cardEl);
}

function setCardEditingSilent(cardEl, on) {
  if (!cardEl) return;
  cardEl.dataset.editing = on ? '1' : '0';
  cardEl.querySelector('[data-act="edit"]')?.classList.toggle('active', on);
  cardEl.querySelectorAll('.editable-field').forEach(f => { f.contentEditable = on ? 'true' : 'false'; });
  if (on) mountPellBar(cardEl);
  else unmountPellBar(cardEl);
}

function syncOptTextFromDomToOrig(cardEl, orig) {
  if (!cardEl || !orig) return;
  if (orig.type === 'theory') {
    const h = cardEl.querySelector('[data-field="html"]');
    if (h) orig.html = stripHighlightSpans(stripBlobSrcs(h.innerHTML));
    return;
  }
  const qEl = cardEl.querySelector('[data-field="q"]');
  if (qEl) orig.q = stripHighlightSpans(stripBlobSrcs(qEl.innerHTML));
  const nEl = cardEl.querySelector('[data-field="notes"]');
  if (nEl) orig.notes = [stripHighlightSpans(stripBlobSrcs(nEl.innerHTML))];
  if (Array.isArray(orig.opts)) {
    orig.opts = orig.opts.map((o, i) => {
      const oe = cardEl.querySelector(`[data-field="opt-${i}"]`);
      return { t: oe ? stripHighlightSpans(stripBlobSrcs(oe.innerHTML)) : o.t };
    });
  }
}

function remapIndexListAfterRemove(list, remIdx) {
  if (!Array.isArray(list)) return [];
  return list.filter(i => i !== remIdx).map(i => (i > remIdx ? i - 1 : i));
}

function addChoiceInEditMode(cardEl, qId) {
  if (!cardEl || cardEl.dataset.editing !== '1' || !state.currentDeck) return;
  const orig = caches.qMap.get(qId);
  if (!orig) return;
  const isMultiTF = orig.type === 'tf' && Array.isArray(orig.tfAnswers) && orig.tfAnswers.length > 0;
  if (orig.type !== 'mc' && !isMultiTF) return;
  if (!Array.isArray(orig.opts)) orig.opts = [];
  if (orig.opts.length >= 26) { toast('Tối đa 26 phương án'); return; }

  syncOptTextFromDomToOrig(cardEl, orig);
  const preSnap = captureQuestionSnapshot(qId);
  const newIdx = orig.opts.length;
  const letter = String.fromCharCode(65 + newIdx);
  if (preSnap) pushEditUndo(preSnap, 'add-opt', `thêm phương án ${letter} (Câu #${qId})`, `opt-${newIdx}`);

  caches.shuffledOptOrders.delete(qId);
  orig.opts.push({ t: '' });
  if (isMultiTF) orig.tfAnswers.push(false);
  const now = Date.now();
  const changedAdd = { opts: orig.opts };
  if (isMultiTF) changedAdd.tfAnswers = orig.tfAnswers;
  recordSharedEditPatch(qId, changedAdd, now);
  caches.editSessionSnapshots.set(qId, captureQuestionSnapshot(qId));

  refreshSingleCard(qId);
  const freshCard = caches.cardElMap.get(qId);
  if (freshCard) {
    setCardEditingSilent(freshCard, true);
    const newField = freshCard.querySelector(`[data-field="opt-${newIdx}"]`);
    const newRow = newField?.closest('.opt-row, .tf-row');
    if (newRow) newRow.dataset.newOpt = '1';
    if (newField) placeCaretAtEnd(newField);
  }
  scheduleSaveDeck();
  markSyncDirty();
}

async function deleteChoiceInEditMode(cardEl, qId, optIdx) {
  if (!cardEl || cardEl.dataset.editing !== '1' || !state.currentDeck) return;
  const orig = caches.qMap.get(qId);
  if (!orig || !Array.isArray(orig.opts)) return;
  const isMultiTF = orig.type === 'tf' && Array.isArray(orig.tfAnswers) && orig.tfAnswers.length > 0;
  if (orig.type !== 'mc' && !isMultiTF) return;
  if (optIdx < 0 || optIdx >= orig.opts.length) return;

  const minCount = isMultiTF ? 1 : 2;
  if (orig.opts.length <= minCount) {
    toast(isMultiTF ? 'Cần ít nhất 1 ý Đúng/Sai' : 'Cần ít nhất 2 phương án');
    return;
  }
  if (orig.type === 'mc') {
    const cor = Array.isArray(orig.correct) ? orig.correct : [];
    if (cor.includes(optIdx) && cor.length === 1) {
      toast('Không thể xóa đáp án đúng duy nhất — hãy chọn đáp án đúng khác trước');
      return;
    }
  }

  const fieldEl = cardEl.querySelector(`[data-field="opt-${optIdx}"]`);
  const hasContent = !!((fieldEl?.textContent || '').trim() || fieldEl?.querySelector('img'));
  const letter = String.fromCharCode(65 + optIdx);
  if (hasContent) {
    const ok = await showConfirmDialog('Xóa phương án', `Xóa phương án ${letter} khỏi câu #${qId}? (Có thể hoàn tác bằng Ctrl+Z)`, 'Xóa', true);
    if (!ok) return;
  }

  syncOptTextFromDomToOrig(cardEl, orig);
  const preSnap = captureQuestionSnapshot(qId);
  if (preSnap) pushEditUndo(preSnap, 'del-opt', `xóa phương án ${letter} (Câu #${qId})`, `opt-${Math.min(optIdx, Math.max(0, orig.opts.length - 2))}`);

  caches.shuffledOptOrders.delete(qId);
  orig.opts.splice(optIdx, 1);

  const ans = getActiveAnswer(qId);
  const elims = getActiveElims(qId);
  if (isMultiTF) {
    orig.tfAnswers.splice(optIdx, 1);
    if (ans && Array.isArray(ans.chosen)) {
      ans.chosen.splice(optIdx, 1);
      ans.ok = orig.tfAnswers.length === ans.chosen.length && orig.tfAnswers.every((v, i) => Boolean(v) === Boolean(ans.chosen[i]));
    }
  } else {
    const nextCor = remapIndexListAfterRemove(orig.correct || [], optIdx);
    orig.correct = nextCor;
    orig.multiSelect = nextCor.length > 1;
    if (ans && Array.isArray(ans.chosen)) {
      ans.chosen = remapIndexListAfterRemove(ans.chosen, optIdx);
      ans.ok = nextCor.length === ans.chosen.length && nextCor.every(c => ans.chosen.includes(c));
    }
    const nextElims = remapIndexListAfterRemove(elims, optIdx);
    setActiveElims(qId, nextElims);
  }

  const now = Date.now();
  const changedDel = { opts: orig.opts };
  if (isMultiTF) changedDel.tfAnswers = orig.tfAnswers;
  else { changedDel.correct = orig.correct; changedDel.multiSelect = orig.multiSelect; }
  recordSharedEditPatch(qId, changedDel, now);
  caches.editSessionSnapshots.set(qId, captureQuestionSnapshot(qId));

  refreshSingleCard(qId);
  const freshCard = caches.cardElMap.get(qId);
  if (freshCard) setCardEditingSilent(freshCard, true);
  scheduleSaveDeck();
  scheduleSaveProg(true);
  markSyncDirty();
  updateCounters();
  toast(`Đã xóa phương án ${letter}`);
}

function pruneEmptyNewOptions(cardEl, qId) {
  const orig = caches.qMap.get(qId);
  if (!cardEl || !orig || !Array.isArray(orig.opts)) return false;
  const isMultiTF = orig.type === 'tf' && Array.isArray(orig.tfAnswers) && orig.tfAnswers.length > 0;
  if (orig.type !== 'mc' && !isMultiTF) return false;
  const minCount = isMultiTF ? 1 : 2;
  const rows = [...cardEl.querySelectorAll('.opt-row[data-new-opt="1"], .tf-row[data-new-opt="1"]')];
  const emptyIndices = [];
  rows.forEach(r => {
    const idx = Number(r.dataset.opt ?? r.dataset.tfRow);
    const f = r.querySelector('.opt-text');
    const isEmpty = !((f?.textContent || '').trim() || f?.querySelector('img'));
    if (isEmpty && !Number.isNaN(idx)) emptyIndices.push(idx);
  });
  if (!emptyIndices.length) return false;
  emptyIndices.sort((a, b) => b - a);
  let pruned = false;
  for (const idx of emptyIndices) {
    if (orig.opts.length <= minCount) break;
    if (orig.type === 'mc') {
      const cor = Array.isArray(orig.correct) ? orig.correct : [];
      if (cor.includes(idx) && cor.length === 1) continue;
      orig.correct = remapIndexListAfterRemove(cor, idx);
      orig.multiSelect = orig.correct.length > 1;
    } else if (isMultiTF) {
      orig.tfAnswers.splice(idx, 1);
    }
    orig.opts.splice(idx, 1);
    cardEl.querySelector(`[data-field="opt-${idx}"]`)?.closest('.opt-row, .tf-row')?.remove();
    pruned = true;
  }
  if (pruned) {
    // Re-index remaining DOM opt fields so saveCardEditsFromDOM maps 1:1
    const remRows = [...cardEl.querySelectorAll('.q-opts > .opt-row, .q-opts > .tf-row')];
    remRows.forEach((r, i) => {
      if (r.classList.contains('opt-row')) r.dataset.opt = String(i);
      if (r.classList.contains('tf-row')) r.dataset.tfRow = String(i);
      const f = r.querySelector('.opt-text');
      if (f) f.dataset.field = `opt-${i}`;
    });
  }
  return pruned;
}

function toggleInlineEdit(cardEl, forceOn = false) {
  const isEditing = cardEl.dataset.editing === '1';
  if (forceOn && isEditing) return;
  const qId = Number(cardEl.dataset.qid);
  const fields = cardEl.querySelectorAll('.editable-field'), editBtn = cardEl.querySelector('[data-act="edit"]');
  if (!isEditing) {
    hideFloatHighlightBar();
    const snap = captureQuestionSnapshot(qId);
    if (snap) caches.editSessionSnapshots.set(qId, snap);
    cardEl.dataset.editing = '1'; editBtn?.classList.add('active');
    fields.forEach(f => { f.contentEditable = 'true'; });
    mountPellBar(cardEl);
    fields[0]?.focus();
    const isAns = cardEl.classList.contains('answered');
    toast(isAns ? 'Đang sửa — tích ô vuông để đổi đáp án đúng, dán ảnh (Ctrl+V), Ctrl+Enter để lưu & thoát' : 'Đang sửa — dán ảnh (Ctrl+V), bấm 🖼️, hoặc Ctrl+Enter để lưu & thoát');
  } else {
    const prunedEmpty = pruneEmptyNewOptions(cardEl, qId);
    const baseSnap = caches.editSessionSnapshots.get(qId);
    caches.editSessionSnapshots.delete(qId);
    unmountPellBar(cardEl);
    cardEl.dataset.editing = '0'; editBtn?.classList.remove('active');
    delete cardEl.dataset.ansLogAdded;
    fields.forEach(f => { f.contentEditable = 'false'; });
    saveCardEditsFromDOM(cardEl);
    const curQ = caches.qMap.get(qId);
    if (baseSnap && curQ && questionCoreSig(baseSnap.prevQuestion) !== questionCoreSig(curQ)) {
      const changedField = detectChangedField(baseSnap.prevQuestion, curQ);
      pushEditUndo(baseSnap, 'edit-card', `sửa nội dung Câu #${qId}`, changedField);
    }
    flushPendingDeckSave();
    if (cardEl.classList.contains('answered') || prunedEmpty) {
      refreshSingleCard(qId);
    }
  }
}

function placeCaretAtEnd(el) {
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function startAddUserNote(cardEl) {
  if (!cardEl) return;
  toggleInlineEdit(cardEl, true);
  const nEl = cardEl.querySelector('[data-field="notes"]');
  if (!nEl) return;
  const prefix = getUserPrefix2();
  const plain = (nEl.textContent || '').trim();
  if (plain === 'Không có giải thích' && !nEl.querySelector('img')) {
    nEl.innerHTML = '';
  }
  const curText = nEl.textContent || '';
  const trailingRe = new RegExp(`(?:^|\\n)${prefix}:\\s*$`);
  if (!trailingRe.test(curText)) {
    const needNl = curText.trim().length > 0 && !curText.endsWith('\n');
    nEl.appendChild(document.createTextNode(`${needNl ? '\n' : ''}${prefix}: `));
  }
  placeCaretAtEnd(nEl);
  nEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function upsertAnswerChangeLog(cardEl, orig, logLine) {
  const nEl = cardEl.querySelector('[data-field="notes"]');
  if (!nEl) return;
  const plain = (nEl.textContent || '').trim();
  if (plain === 'Không có giải thích' && !nEl.querySelector('img')) {
    nEl.innerHTML = '';
  }
  const existingLog = cardEl.dataset.ansLogAdded === '1' ? nEl.querySelector('.ans-key-log:last-of-type') : null;
  if (existingLog) {
    existingLog.textContent = logLine;
  } else {
    const curText = nEl.textContent || '';
    if (curText.trim().length > 0 && !curText.endsWith('\n')) {
      nEl.appendChild(document.createTextNode('\n'));
    }
    const span = document.createElement('span');
    span.className = 'ans-key-log';
    span.textContent = logLine;
    nEl.appendChild(span);
    cardEl.dataset.ansLogAdded = '1';
  }
  const cleanHtml = stripHighlightSpans(stripBlobSrcs(nEl.innerHTML));
  orig.notes = [cleanHtml];
  if (state.currentDeck) {
    recordSharedEditPatch(orig.id, { notes: [cleanHtml] }, Date.now());
  }
}

function normalizeUserNoteParagraphs(rawHtml, prevNotesArr) {
  const prefix = getUserPrefix2();
  const prevPlain = (prevNotesArr || []).filter(Boolean).join('\n').replace(/<[^>]+>/g, '');
  const prevLines = new Set(prevPlain.split('\n').map(l => l.trim()).filter(Boolean));
  const figParts = [];
  let bodyHtml = (rawHtml || '').replace(/<div[^>]+class="q-figures"[^>]*>[\s\S]*?<\/div>/gi, m => {
    figParts.push(m);
    return '';
  });
  // Protect rich HTML block elements (lists, tables, quotes, headings, hr) from line splitting/prefixing
  const richBlocks = [];
  const stashRich = m => {
    const idx = richBlocks.length;
    richBlocks.push(m);
    return `\n__PELL_BLK_${idx}__\n`;
  };
  bodyHtml = bodyHtml
    .replace(/<div[^>]+class="tbl-scroll"[^>]*>[\s\S]*?<\/div>/gi, stashRich)
    .replace(/<table[\s\S]*?<\/table>/gi, stashRich)
    .replace(/<ul[\s\S]*?<\/ul>/gi, stashRich)
    .replace(/<ol[\s\S]*?<\/ol>/gi, stashRich)
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, stashRich)
    .replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, stashRich)
    .replace(/<hr\s*\/?>/gi, stashRich);

  const tmp = document.createElement('div');
  tmp.innerHTML = bodyHtml;
  if (tmp.textContent.trim() === 'Không có giải thích' && !tmp.querySelector('img') && !richBlocks.length) return rawHtml;
  // Convert block divs/p inserted by contentEditable into newline-delimited lines while keeping inline HTML
  const normalized = bodyHtml
    .replace(/<div><br\s*\/?><\/div>/gi, '\n')
    .replace(/<\/div>\s*<div[^>]*>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/<div[^>]*>/gi, '\n')
    .replace(/<\/div>/gi, '')
    .replace(/<p[^>]*>/gi, '')
    .replace(/<\/p>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const lines = normalized.split('\n');
  const out = [];
  const emptyPrefixRe = new RegExp(`^${prefix}:\\s*$`);
  const anyPrefixRe = /^[A-Z0-9]{2}:\s/;
  const tokRe = /^__PELL_BLK_(\d+)__$/;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const tm = trimmed.match(tokRe);
    if (tm) {
      out.push(richBlocks[Number(tm[1])] || '');
      continue;
    }
    const d = document.createElement('div');
    d.innerHTML = rawLine;
    const txt = (d.textContent || '').trim();
    const hasImg = !!d.querySelector('img');
    if (!txt && !hasImg) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    if (emptyPrefixRe.test(txt) && !hasImg) continue; // drop empty "HO: " if user left it blank
    if (!hasImg && txt && !anyPrefixRe.test(txt) && !prevLines.has(txt) && txt !== 'Không có giải thích') {
      out.push(`${prefix}: ${trimmed}`);
    } else {
      out.push(rawLine);
    }
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n').replace(/__PELL_BLK_(\d+)__/g, (_, i) => richBlocks[Number(i)] || '') + figParts.join('');
}

function saveAnswerKeyFromDOM(cardEl, changedCb) {
  if (!cardEl || !cardEl.classList.contains('answered') || cardEl.dataset.editing !== '1') return;
  const qId = Number(cardEl.dataset.qid), orig = caches.qMap.get(qId);
  if (!orig || orig.type === 'theory' || orig.type === 'short') return;
  const eff = getEffectiveQuestion(orig);
  const ed = state.currentProg.edits[qId] || {};
  const ans = getActiveAnswer(qId);
  const preAnsSnap = captureQuestionSnapshot(qId);
  const isMultiTF = orig.type === 'tf' && Array.isArray(eff.tfAnswers) && eff.tfAnswers.length > 0;

  let answerLogLabel = '';
  if (isMultiTF) {
    const cbs = [...cardEl.querySelectorAll('.opt-cor-cb[data-cor-tf]')];
    const nextTf = new Array(eff.tfAnswers.length).fill(false);
    cbs.forEach(cb => {
      const idx = Number(cb.dataset.corTf);
      if (idx >= 0 && idx < nextTf.length) {
        nextTf[idx] = !!cb.checked;
        cb.closest('.tf-row')?.classList.toggle('tf-edit-true', !!cb.checked);
      }
    });
    orig.tfAnswers = nextTf;
    ed.tfAnswers = [...nextTf];
    const trueLetters = nextTf.map((v, i) => v ? String.fromCharCode(65 + i) : '').filter(Boolean);
    answerLogLabel = trueLetters.length ? trueLetters.join(' ') : '(không có ý đúng)';
    if (ans) {
      const picks = Array.isArray(ans.chosen) ? ans.chosen : [];
      ans.ok = nextTf.length === picks.length && nextTf.every((v, i) => Boolean(v) === Boolean(picks[i]));
    }
  } else if (orig.type === 'tf') {
    const cbs = [...cardEl.querySelectorAll('.opt-cor-cb[data-cor-opt]')];
    if (changedCb && changedCb.checked) {
      cbs.forEach(cb => { if (cb !== changedCb) cb.checked = false; });
    } else if (changedCb && !changedCb.checked) {
      changedCb.checked = true;
      toast('Phải có 1 đáp án đúng (ĐÚNG hoặc SAI)');
      return;
    }
    const picked = cbs.filter(cb => cb.checked).map(cb => Number(cb.dataset.corOpt));
    const cor = picked.length ? [picked[0]] : [0];
    orig.correct = cor;
    ed.correct = [...cor];
    answerLogLabel = cor[0] === 0 ? 'ĐÚNG' : 'SAI';
    if (ans) {
      const chosen = Array.isArray(ans.chosen) ? ans.chosen : [];
      ans.ok = cor.length === chosen.length && cor.every(c => chosen.includes(c));
    }
    const corSet = new Set(cor), chosenSet = new Set(ans?.chosen || []);
    cardEl.querySelectorAll('.opt-row').forEach(row => {
      const oIdx = Number(row.dataset.opt), isCor = corSet.has(oIdx);
      row.dataset.isCorrect = isCor ? '1' : '0';
      row.classList.toggle('correct', isCor);
      row.classList.toggle('wrong', !isCor && chosenSet.has(oIdx));
    });
  } else if (orig.type === 'mc') {
    const cbs = [...cardEl.querySelectorAll('.opt-cor-cb[data-cor-opt]')];
    const cor = cbs.filter(cb => cb.checked).map(cb => Number(cb.dataset.corOpt)).sort((a, b) => a - b);
    if (!cor.length) {
      if (changedCb) changedCb.checked = true;
      toast('Phải có ít nhất 1 đáp án đúng');
      return;
    }
    const isMulti = cor.length > 1;
    orig.correct = cor;
    orig.multiSelect = isMulti;
    ed.correct = [...cor];
    ed.multiSelect = isMulti;
    answerLogLabel = cor.map(i => String.fromCharCode(65 + i)).join(' ');
    if (ans) {
      const chosen = Array.isArray(ans.chosen) ? ans.chosen : [];
      ans.ok = cor.length === chosen.length && cor.every(c => chosen.includes(c));
    }
    const corSet = new Set(cor), chosenSet = new Set(ans?.chosen || []);
    cardEl.querySelectorAll('.opt-row').forEach(row => {
      const oIdx = Number(row.dataset.opt), isCor = corSet.has(oIdx);
      row.dataset.isCorrect = isCor ? '1' : '0';
      row.classList.toggle('correct', isCor);
      row.classList.toggle('wrong', !isCor && chosenSet.has(oIdx));
    });
  }

  if (answerLogLabel) {
    upsertAnswerChangeLog(cardEl, orig, `${getUserPrefix2()}: đổi đáp án đúng thành ${answerLogLabel}`);
    if (preAnsSnap) {
      pushEditUndo(preAnsSnap, 'ans-key', `đổi đáp án Câu #${qId}`, 'notes');
      caches.editSessionSnapshots.set(qId, captureQuestionSnapshot(qId));
    }
  }

  const now = Date.now();
  ed._ts = now;
  state.currentProg.edits[qId] = ed;
  if (state.currentDeck) {
    const changedAnsFields = {};
    if (isMultiTF && orig.tfAnswers) changedAnsFields.tfAnswers = [...orig.tfAnswers];
    else {
      if (orig.correct) changedAnsFields.correct = [...orig.correct];
      if (typeof orig.multiSelect === 'boolean') changedAnsFields.multiSelect = orig.multiSelect;
    }
    recordSharedEditPatch(qId, changedAnsFields, now);
  }
  scheduleSaveProg(true);
  scheduleSaveDeck();
  markSyncDirty();
  scheduleBackgroundSync();
  updateCounters();
}

function saveCardEditsFromDOM(cardEl, isHighlightOnly = false) {
  const rawQId = cardEl.dataset.qid;
  const qId = caches.qMap.has(rawQId) ? rawQId : Number(rawQId);
  const orig = caches.qMap.get(qId); if (!orig) return;
  const now = Date.now();
  if (isVirtualSession() && (state.activeMode === 'kg_queue' || state.activeMode === 'triage_queue') && !isHighlightOnly) {
    const meta = getVirtualMeta(qId);
    if (!meta || meta.isVignette) return;
    const originDeck = state.virtualSession?.originDecks?.get(meta.deckId);
    const originProg = state.virtualSession?.originProgs?.get(meta.deckId);
    const cleanPatch = {};
    let formattedNote = null;
    if (state.activeMode === 'triage_queue') {
      const qEl = cardEl.querySelector('[data-field="q"]');
      if (qEl) {
        const nextQ = stripHighlightSpans(stripBlobSrcs(qEl.innerHTML));
        if (nextQ !== (orig.q || '')) { cleanPatch.q = nextQ; orig.q = nextQ; }
      }
      if (orig.opts) {
        const nextOpts = orig.opts.map((o, i) => {
          const oe = cardEl.querySelector(`[data-field="opt-${i}"]`);
          return { t: oe ? stripHighlightSpans(stripBlobSrcs(oe.innerHTML)) : o.t };
        });
        if (JSON.stringify(nextOpts) !== JSON.stringify(orig.opts || [])) {
          cleanPatch.opts = nextOpts;
          orig.opts = nextOpts;
        }
      }
    }
    const nEl = cardEl.querySelector('[data-field="notes"]');
    if (nEl) {
      const rawNote = stripBlobSrcs(nEl.innerHTML);
      formattedNote = normalizeUserNoteParagraphs(stripHighlightSpans(rawNote), orig.notes);
      const nextNotes = [formattedNote];
      if (JSON.stringify(nextNotes) !== JSON.stringify(orig.notes || [])) {
        cleanPatch.notes = nextNotes;
        orig.notes = nextNotes;
      }
      if (cardEl.dataset.editing !== '1') {
        nEl.innerHTML = formattedNote || '<em>Không có giải thích</em>';
      }
    }
    if (Object.keys(cleanPatch).length > 0 && originDeck && originProg) {
      recordSharedEditPatchForDeck(meta.deckId, originProg, meta.realQId, cleanPatch, {
        deck: originDeck,
        now,
        userId: state.activeUser?.id || 'anon',
      });
      if (!state.currentProg.edits) state.currentProg.edits = {};
      state.currentProg.edits[qId] = Object.assign({}, state.currentProg.edits[qId] || {}, cleanPatch, { _ts: now });
      toast('Đã lưu thay đổi (dùng chung)');
    }
    scheduleBackgroundSync();
    return;
  }
  const domSnap = {};
  if (orig.type === 'theory') {
    const h = cardEl.querySelector('[data-field="html"]'); if (h) domSnap.html = stripBlobSrcs(h.innerHTML);
  } else {
    const qEl = cardEl.querySelector('[data-field="q"]'); if (qEl) domSnap.q = stripBlobSrcs(qEl.innerHTML);
    const nEl = cardEl.querySelector('[data-field="notes"]'); if (nEl) domSnap.notes = [stripBlobSrcs(nEl.innerHTML)];
    if (orig.opts) {
      domSnap.opts = orig.opts.map((o, i) => {
        const oe = cardEl.querySelector(`[data-field="opt-${i}"]`);
        return { t: oe ? stripBlobSrcs(oe.innerHTML) : o.t };
      });
    }
  }

  if (isHighlightOnly) {
    // Per-user highlight ONLY — stored inside dedicated user progress JSON
    if (!state.currentProg.highlights || typeof state.currentProg.highlights !== 'object') state.currentProg.highlights = {};
    state.currentProg.highlights[qId] = Object.assign({}, domSnap, { _ts: now });
    scheduleSaveProg(true);
    markSyncDirty();
    scheduleBackgroundSync();
    return;
  }

  // Shared content edit — strip personal highlights and stamp _fieldTs ONLY on actually changed fields
  const cleanPatch = {};
  if (orig.type === 'theory') {
    if (domSnap.html !== undefined) {
      const nextHtml = stripHighlightSpans(domSnap.html);
      if (nextHtml !== (orig.html || '')) { cleanPatch.html = nextHtml; orig.html = nextHtml; }
    }
  } else {
    if (domSnap.q !== undefined) {
      const nextQ = stripHighlightSpans(domSnap.q);
      if (nextQ !== (orig.q || '')) { cleanPatch.q = nextQ; orig.q = nextQ; }
    }
    if (domSnap.notes !== undefined) {
      const formattedNote = normalizeUserNoteParagraphs(stripHighlightSpans(domSnap.notes[0] || ''), orig.notes);
      const nextNotes = [formattedNote];
      if (JSON.stringify(nextNotes) !== JSON.stringify(orig.notes || [])) {
        cleanPatch.notes = nextNotes;
        orig.notes = nextNotes;
      }
      const nEl = cardEl.querySelector('[data-field="notes"]');
      if (nEl && cardEl.dataset.editing !== '1') {
        nEl.innerHTML = formattedNote || '<em>Không có giải thích</em>';
      }
    }
    if (domSnap.opts !== undefined) {
      const nextOpts = domSnap.opts.map(o => ({ t: stripHighlightSpans(o.t) }));
      if (JSON.stringify(nextOpts) !== JSON.stringify(orig.opts || [])) {
        cleanPatch.opts = nextOpts;
        orig.opts = nextOpts;
      }
    }
  }
  if (state.currentDeck && Object.keys(cleanPatch).length > 0) {
    recordSharedEditPatch(qId, cleanPatch, now);
    scheduleSaveDeck();
  }
  // Preserve any personal highlights still present on the edited card
  const hasHl = cardEl.querySelector('.hl-y, .hl-p, .hl-b, .hl-cloze');
  if (hasHl) {
    if (!state.currentProg.highlights || typeof state.currentProg.highlights !== 'object') state.currentProg.highlights = {};
    state.currentProg.highlights[qId] = Object.assign({}, domSnap, { _ts: now });
  } else if (state.currentProg.highlights?.[qId]) {
    delete state.currentProg.highlights[qId];
  }
  if (state.currentProg.edits?.[qId]) delete state.currentProg.edits[qId];
  scheduleSaveProg(true);
  markSyncDirty();
  scheduleBackgroundSync();
}

export {
  hideFloatHighlightBar,
  evaluateSelectionForFloatHl,
  openHighlightBar,
  closeHighlightBar,
  unwrapHlSpansInFragment,
  ensureTrailingAnchor,
  applyHighlightClass,
  getUndoScopeKey,
  updateUndoBtn,
  persistUndoSession,
  clearUndoStack,
  syncUndoScope,
  captureQuestionSnapshot,
  questionCoreSig,
  detectChangedField,
  pushEditUndo,
  buildSharedPatchFromQuestion,
  restoreActiveAnswerAndElims,
  flashUndoneField,
  undoLastEdit,
  pellExec,
  pellClosePopovers,
  pellEnsureNotesFocus,
  pellUpdateStates,
  pellInsertTable,
  runPellAction,
  unmountPellBar,
  mountPellBar,
  setCardEditingSilent,
  syncOptTextFromDomToOrig,
  remapIndexListAfterRemove,
  addChoiceInEditMode,
  deleteChoiceInEditMode,
  pruneEmptyNewOptions,
  toggleInlineEdit,
  placeCaretAtEnd,
  startAddUserNote,
  upsertAnswerChangeLog,
  normalizeUserNoteParagraphs,
  saveAnswerKeyFromDOM,
  saveCardEditsFromDOM
};
