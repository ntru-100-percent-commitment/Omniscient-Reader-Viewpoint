/* === [js/study-core.js — Study/SRS/Exam/Diagnostic rendering, filters, search, clock & commitAnswer] === */
import { FIRST_CHUNK_SIZE, CHUNK_SIZE, FACET_NOISE_KEYS, FACET_EXTRA_TOP_KEYS, FACET_PATH_KEYS, CONTENT_TAG_CANONICAL } from './config.js';
import { icon } from './icons.js';
import { state, caches, appHooks } from './state.js';
import { $, cleanZws, normVN, stripHtml, normPlainText, escHtml, toast, shuffleArray, sortBilingual } from './utils.js';
import { getDeckTopicTree, toTagList, questionInSection, splitQuestionContentTags, sortContentTags, getContentTagVariant } from './parser.js';
import { idbGetAllDecks, hydrateCardImages, scheduleSaveProg, flushPendingProgSave, recordDailyActivity, getDueSrsIdsSorted, incrementSrsDaily, getSrsDailyUsed, getGlobalSrsDailyUsed } from './storage.js';
import { selectDeck } from './ingest.js';
import { loadStudyPlan, resolveDeckPlan } from './plan.js';
import { getStudyDayKey } from './clock.js';
import { RATING_META, previewFsrsRatings, rateFsrsCard } from './fsrs.js';
import { isVirtualSession, makeVirtualKey, getVirtualMeta, flushVirtualSessionToOriginDecks, clearVirtualSession, recordVirtualDailyActivity, recordVirtualSrsDaily, gradeReCardCold, collectGlobalDueSrsCandidates, appendVirtualSrsItems, restartGlobalFsrsSessionWithStillDue } from './virtual-session.js';
import { saveExamDraft, clearExamDraft, buildExamAttemptRecord, normalizeExamHistory } from './mock-history.js';

const RATING_NUM_TO_KEY = { 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' };
const RATING_KEY_TO_NUM = { again: 1, hard: 2, good: 3, easy: 4 };

function cloneSrsSnapshot(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(entry); } catch {}
  }
  return Object.assign({}, entry, entry.fsrs ? { fsrs: Object.assign({}, entry.fsrs) } : {});
}

function applyFsrsRating(qId, rating, { isManual = false, nowTs = Date.now() } = {}) {
  const rateNum = typeof rating === 'string'
    ? (RATING_KEY_TO_NUM[rating.toLowerCase()] || 1)
    : Math.max(1, Math.min(4, Math.round(Number(rating) || 1)));
  const rateKey = RATING_NUM_TO_KEY[rateNum] || 'again';
  const plan = loadStudyPlan();
  if (!caches.srsSessionBase.has(qId)) {
    caches.srsSessionBase.set(qId, cloneSrsSnapshot(state.currentProg?.srs?.[qId]));
  }
  const baseSnapshot = caches.srsSessionBase.get(qId);
  const next = rateFsrsCard(baseSnapshot, rateNum, { examDate: plan.examDate, nowTs });
  if (!state.currentProg.srs || typeof state.currentProg.srs !== 'object') state.currentProg.srs = {};
  state.currentProg.srs[qId] = next;
  if (!caches.srsSessionCounted.has(qId)) {
    incrementSrsDaily(nowTs);
    caches.srsSessionCounted.add(qId);
    if (isVirtualSession()) recordVirtualSrsDaily(qId, nowTs);
  }
  if (state.srsState) {
    if (!state.srsState.ratings) state.srsState.ratings = new Map();
    state.srsState.ratings.set(qId, rateKey);
    if (isManual) {
      if (!state.srsState.manualRatings) state.srsState.manualRatings = new Set();
      state.srsState.manualRatings.add(qId);
    }
  }
  scheduleSaveProg();
  return { rateNum, rateKey, next };
}

function setStudyModeStatus(text) {
  const titleEl = $('study-title');
  if (!titleEl) return;
  let wrap = titleEl.parentElement;
  if (wrap && !wrap.classList.contains('study-banner-left')) {
    const left = document.createElement('div');
    left.className = 'study-banner-left';
    wrap.insertBefore(left, titleEl);
    left.appendChild(titleEl);
    wrap = left;
  }
  let statusEl = $('study-mode-status');
  if (!statusEl && wrap) {
    statusEl = document.createElement('span');
    statusEl.id = 'study-mode-status';
    statusEl.className = 'study-mode-status';
    wrap.appendChild(statusEl);
  }
  if (statusEl) statusEl.textContent = text || '';
}

function applyCardLanguageDOM(cardEl, rawQ, useVi) {
  if (!cardEl || !rawQ || !rawQ.vi) return;
  const eq = getEffectiveQuestion(rawQ);
  const langBtn = cardEl.querySelector('[data-act="lang"]');
  if (langBtn) {
    langBtn.dataset.lang = useVi ? 'vi' : 'primary';
    langBtn.classList.toggle('active', Boolean(useVi));
  }
  const qEl = cardEl.querySelector('[data-field="q"]');
  if (qEl) qEl.innerHTML = useVi ? (rawQ.vi.q || eq.q || '') : (eq.q || '');
  const eqOpts = eq.opts || [];
  const viOpts = Array.isArray(rawQ.vi.opts) && rawQ.vi.opts.length === eqOpts.length ? rawQ.vi.opts : null;
  const srcOpts = (useVi && viOpts) ? viOpts : eqOpts;
  srcOpts.forEach((o, i) => {
    const oe = cardEl.querySelector(`[data-field="opt-${i}"]`);
    if (oe) oe.innerHTML = o.t;
  });
  const nEl = cardEl.querySelector('[data-field="notes"]');
  if (nEl) {
    const viNotes = Array.isArray(rawQ.vi.notes) ? rawQ.vi.notes.filter(Boolean).join('\n') : '';
    const enNotes = (eq.notes || []).filter(Boolean).join('\n');
    const txt = (useVi && viNotes) ? viNotes : enNotes;
    nEl.innerHTML = (txt || '<em>Không có giải thích</em>') + renderFigureImgs(eq.explanationImages);
  }
  hydrateCardImages(cardEl);
}

function updateSrsStudyTitle() {
  if (state.activeMode !== 'srs' || !state.srsState) return;
  const shownCount = state.srsState.questions.length;
  const totalDue = Number(state.srsState.totalDue) || shownCount;
  const prefix = isVirtualSession() ? 'SRS toàn bộ môn' : 'Ôn SRS';
  $('study-title').textContent = totalDue > shownCount
    ? `${prefix} · ${shownCount}/${totalDue} thẻ`
    : `${prefix} · ${shownCount} thẻ`;
}

function getActiveAnswer(qId) {
  if (state.activeMode === 'exam') return state.examState?.answers?.get(qId);
  if (state.activeMode === 'srs') return state.srsState?.answers?.get(qId);
  return state.currentProg?.answers?.[qId];
}

function getActiveElims(qId) {
  if (state.activeMode === 'exam') return state.examState?.elims?.get(qId) || [];
  if (state.activeMode === 'srs') return state.srsState?.elims?.get(qId) || [];
  return state.currentProg?.elims?.[qId] || [];
}

function setActiveElims(qId, list) {
  if (state.activeMode === 'exam') {
    if (state.examState?.elims) {
      state.examState.elims.set(qId, list);
      saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
    }
  }
  else if (state.activeMode === 'srs') { if (state.srsState?.elims) state.srsState.elims.set(qId, list); }
  else { state.currentProg.elims[qId] = list; scheduleSaveProg(); }
}

function deleteActiveElims(qId) {
  if (state.activeMode === 'exam') {
    state.examState?.elims?.delete(qId);
    saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
  }
  else if (state.activeMode === 'srs') state.srsState?.elims?.delete(qId);
  else if (state.currentProg?.elims) delete state.currentProg.elims[qId];
}

function isQuestionAnswered(qId) {
  return !!getActiveAnswer(qId);
}

function isCardShuffled(q) {
  if (!q || q.type !== 'mc' || (q.opts?.length || 0) <= 1) return false;
  if (state.currentProg?.noShuffle?.[q.id]) return false;
  if (caches.cardShuffleOverrides.has(q.id)) return !!caches.cardShuffleOverrides.get(q.id);
  if (isQuestionAnswered(q.id)) return caches.shuffledOptOrders.has(q.id);
  return state.shuffleChoicesOn;
}

function getCardShuffleTitle(q, isOn) {
  if (isOn) return 'Đang trộn đáp án câu này — bấm để khóa về thứ tự gốc';
  if (state.currentProg?.noShuffle?.[q.id]) return 'Đã khóa thứ tự gốc câu này — bấm để trộn lại';
  return 'Trộn thứ tự đáp án riêng câu này';
}

function getOptOrder(q, len) {
  if (!q || q.type !== 'mc' || len <= 1 || !isCardShuffled(q)) {
    return Array.from({ length: len }, (_, i) => i);
  }
  let ord = caches.shuffledOptOrders.get(q.id);
  if (!ord || ord.length !== len) {
    ord = shuffleArray(Array.from({ length: len }, (_, i) => i));
    if (len > 1 && ord.every((v, i) => v === i)) [ord[0], ord[1]] = [ord[1], ord[0]];
    caches.shuffledOptOrders.set(q.id, ord);
  }
  return ord;
}

function reorderCardOptionsInPlace(cardEl, eq) {
  const optsBox = cardEl.querySelector('.q-opts');
  if (!optsBox) return;
  const rows = [...optsBox.querySelectorAll('.opt-row')];
  if (rows.length <= 1) return;
  const rowByOrig = new Map();
  rows.forEach(r => rowByOrig.set(Number(r.dataset.opt), r));
  const order = getOptOrder(eq, rows.length);
  const frag = document.createDocumentFragment();
  order.forEach((origIdx, dispIdx) => {
    const row = rowByOrig.get(origIdx);
    if (!row) return;
    const letterEl = row.querySelector('.opt-letter');
    if (letterEl) letterEl.textContent = `${String.fromCharCode(65 + dispIdx)}.`;
    frag.appendChild(row);
  });
  optsBox.appendChild(frag);
  const shufBtn = cardEl.querySelector('[data-act="card-shuffle"]');
  if (shufBtn) {
    const on = isCardShuffled(eq);
    shufBtn.classList.toggle('active', on);
    shufBtn.title = getCardShuffleTitle(eq, on);
  }
}

function toggleCardShuffle(cardEl, qId) {
  const orig = caches.qMap.get(qId); if (!orig) return;
  const eq = getEffectiveQuestion(orig);
  if (eq.type !== 'mc' || (eq.opts?.length || 0) <= 1) return;
  const wasShuffled = isCardShuffled(eq);
  if (!state.currentProg.noShuffle) state.currentProg.noShuffle = {};
  if (wasShuffled) {
    state.currentProg.noShuffle[qId] = true;
    caches.cardShuffleOverrides.delete(qId);
    caches.shuffledOptOrders.delete(qId);
    scheduleSaveProg(true);
    reorderCardOptionsInPlace(cardEl, eq);
    toast('Đã khóa thứ tự đáp án gốc cho câu này');
  } else {
    delete state.currentProg.noShuffle[qId];
    caches.cardShuffleOverrides.set(qId, true);
    caches.shuffledOptOrders.delete(qId);
    scheduleSaveProg(true);
    reorderCardOptionsInPlace(cardEl, eq);
    toast('Đã trộn thứ tự đáp án cho câu này');
  }
}

function flushPendingTopicFilterMenu() {
  if (state.pendingTopicFilterFn) {
    const fn = state.pendingTopicFilterFn;
    state.pendingTopicFilterFn = null;
    fn();
  }
}

function getQuestionFilterFacets(q, activeNode, secNameMap = null) {
  const facets = [];
  if (!q || q.type === 'theory') return facets;
  const qSecs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [String(q.sec)];

  if (state.activeMode === 'study' && activeNode && activeNode.children.length > 0) {
    const subVals = activeNode.children
      .filter(c => qSecs.includes(c.id))
      .map(c => ({ key: c.id, label: c.name }));
    if (subVals.length) facets.push({ groupId: 'sub', groupLabel: 'Chủ đề con', values: subVals });
  } else if (state.activeMode === 'srs' || state.activeMode === 'exam' || state.activeMode === 'diagnostic' || (state.activeMode === 'study' && state.weakDrillScope)) {
    const secVals = [];
    const seenS = new Set();
    qSecs.forEach(sid => {
      if (seenS.has(sid)) return;
      seenS.add(sid);
      const node = state.currentDeckTree?.nodeById?.get(sid);
      const lbl = node
        ? (node.parentId ? `${state.currentDeckTree.nodeById.get(node.parentId)?.name || ''} › ${node.name}` : node.name)
        : (secNameMap ? (secNameMap.get(sid) || sid) : (state.currentDeck?.sections?.find(s => String(s.id) === sid)?.name || sid));
      secVals.push({ key: sid, label: lbl });
    });
    if (secVals.length) facets.push({ groupId: 'sub', groupLabel: 'Chủ đề', values: secVals });
  }

  const { primary: primaryTags, extra: extraTags } = splitQuestionContentTags(q);
  if (primaryTags.length) {
    facets.push({
      groupId: 'ctag',
      groupLabel: 'Nhãn đề thi (NTRU/CCHN)',
      values: primaryTags.map(t => ({ key: normVN(t), label: t }))
    });
  }
  if (extraTags.length) {
    facets.push({
      groupId: 'etag',
      groupLabel: 'Nhãn bổ sung',
      values: extraTags.map(t => ({ key: normVN(t), label: t }))
    });
  }

  if (q.classification && typeof q.classification === 'object') {
    Object.keys(q.classification).forEach(k => {
      const kl = k.toLowerCase();
      if (FACET_NOISE_KEYS.has(kl)) return;
      const v = q.classification[k];
      let list = [];
      if (FACET_PATH_KEYS.has(kl) && Array.isArray(v)) {
        const joined = v.map(x => cleanZws(String(x || '')).trim()).filter(Boolean).join(' › ');
        if (joined) list = [joined];
      } else {
        list = toTagList(v);
      }
      if (list.length) {
        facets.push({
          groupId: 'cls:' + k,
          groupLabel: `Tag: ${k}`,
          values: [...new Set(list)].map(t => ({ key: normVN(t), label: t }))
        });
      }
    });
  }

  FACET_EXTRA_TOP_KEYS.forEach(k => {
    if (k === 'tags' || k === 'tag' || q[k] === undefined) return;
    const list = toTagList(q[k]);
    if (list.length) {
      facets.push({
        groupId: 'field:' + k,
        groupLabel: `Tag: ${k}`,
        values: [...new Set(list)].map(t => ({ key: normVN(t), label: t }))
      });
    }
  });

  return facets;
}

function syncTopicFilterBtnLabel() {
  let count = 0;
  caches.activeTopicFilters.forEach(set => { count += set.size; });
  $('topic-filter-drop-btn').textContent = count > 0 ? `Chủ đề & Nhãn (${count}) ▾` : 'Theo chủ đề ▾';
}

function populateTopicFilterMenu(baseList, activeNode) {
  if (state.activeMode === 're_queue') {
    const items = baseList.filter(q => q.type !== 'theory');
    $('topic-filter-list').innerHTML = items.map((_, i) =>
      `<div style="font-size:12.5px;color:var(--text-muted);padding:3px 6px;">#${i + 1} · Chủ đề đã ẩn</div>`
    ).join('') || '<div style="font-size:12.5px;color:var(--text-muted);padding:4px;">Không có câu hỏi</div>';
    $('topic-filter-search').classList.add('hidden');
    $('topic-filter-drop-btn').textContent = 'Chủ đề (ẩn)';
    return;
  }
  const secNameMap = new Map();
  const allSecNamesNorm = new Set();
  (state.currentDeck?.sections || []).forEach(s => {
    secNameMap.set(String(s.id), s.name);
    allSecNamesNorm.add(normVN(s.name));
  });
  const groupOrder = [];
  const groupsMap = new Map();
  const nonTheory = baseList.filter(q => q.type !== 'theory');
  nonTheory.forEach(q => {
    const facets = getQuestionFilterFacets(q, activeNode, secNameMap);
    facets.forEach(f => {
      let g = groupsMap.get(f.groupId);
      if (!g) { g = { id: f.groupId, label: f.groupLabel, items: new Map() }; groupsMap.set(f.groupId, g); groupOrder.push(g); }
      const seenInQ = new Set();
      f.values.forEach(v => {
        if (!v.key || seenInQ.has(v.key)) return;
        seenInQ.add(v.key);
        const cur = g.items.get(v.key) || { key: v.key, label: v.label, count: 0 };
        cur.count++;
        g.items.set(v.key, cur);
      });
    });
  });

  // Drop redundant topic/subtopic mirrors and single-value facets that duplicate the active node
  const MIRROR_TOPIC_GROUPS = new Set(['cls:topic', 'cls:topics', 'cls:subtopic', 'cls:subtopics', 'field:topic', 'field:topics', 'field:subtopic', 'field:subtopics']);
  const visibleGroups = groupOrder.filter(g => {
    if (g.items.size === 0) return false;
    if (g.id === 'sub' || g.id === 'ctag' || g.id === 'etag') return g.items.size >= 1;
    if (MIRROR_TOPIC_GROUPS.has(g.id.toLowerCase())) {
      const vals = [...g.items.values()];
      if (vals.every(v => allSecNamesNorm.has(normVN(v.label)))) return false;
    }
    if (g.items.size === 1) {
      const only = [...g.items.values()][0];
      if (activeNode && normVN(only.label) === normVN(activeNode.name)) return false;
    }
    return true;
  });

  // Prune stale selections not present in current baseList
  for (const [gid, set] of [...caches.activeTopicFilters.entries()]) {
    const g = groupsMap.get(gid);
    if (!g) { caches.activeTopicFilters.delete(gid); continue; }
    for (const k of [...set]) if (!g.items.has(k)) set.delete(k);
    if (set.size === 0) caches.activeTopicFilters.delete(gid);
  }

  let totalItems = 0;
  const html = visibleGroups.map(g => {
    let items = [...g.items.values()];
    if (g.id === 'ctag') {
      const ordered = sortContentTags(items.map(it => it.label));
      const byLbl = new Map(items.map(it => [it.label, it]));
      items = ordered.map(lbl => byLbl.get(lbl)).filter(Boolean);
    } else if (g.id === 'etag') {
      items.sort((a, b) => String(a.label).localeCompare(String(b.label), 'vi'));
    }
    totalItems += items.length;
    const selSet = caches.activeTopicFilters.get(g.id);
    return `<div class="tf-group-head">${escHtml(g.label)}</div>` + items.map(it => {
      const checked = selSet && selSet.has(it.key) ? ' checked' : '';
      const lblHtml = g.id === 'ctag'
        ? `<span class="tf-ctag-badge ctag-${getContentTagVariant(it.label)}">${escHtml(it.label)}</span>`
        : `<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;">${escHtml(it.label)}</span>`;
      return `<label data-tf-norm="${escHtml(normVN(it.label))}"><input type="checkbox" class="topic-flt-cb" data-tf-group="${escHtml(g.id)}" value="${escHtml(it.key)}"${checked}>${lblHtml}<span class="tf-item-cnt">${it.count}</span></label>`;
    }).join('');
  }).join('');

  $('topic-filter-list').innerHTML = html || '<div style="font-size:12.5px;color:var(--text-muted);padding:4px;">Không có chủ đề con / tag phụ</div>';
  const searchEl = $('topic-filter-search');
  searchEl.classList.toggle('hidden', totalItems <= 10);
  if (totalItems <= 10) searchEl.value = '';
  syncTopicFilterBtnLabel();
  if (state.activeMode === 'study' && !state.weakDrillScope) {
    const lbls = [];
    ['ctag', 'etag'].forEach(gid => {
      const sel = caches.activeTopicFilters.get(gid);
      const grp = groupsMap.get(gid);
      if (sel && grp) sel.forEach(k => { const it = grp.items.get(k); if (it) lbls.push(it.label); });
    });
    setStudyModeStatus(lbls.length ? `Lọc: ${lbls.join(' + ')}` : '');
  }
}

function questionMatchesTopicFilters(q, activeNode) {
  if (caches.activeTopicFilters.size === 0) return true;
  if (q.type === 'theory') return false;
  const facets = getQuestionFilterFacets(q, activeNode);
  const byGroup = new Map();
  facets.forEach(f => {
    let s = byGroup.get(f.groupId);
    if (!s) { s = new Set(); byGroup.set(f.groupId, s); }
    f.values.forEach(v => s.add(v.key));
  });
  for (const [gid, wantedSet] of caches.activeTopicFilters.entries()) {
    if (!wantedSet.size) continue;
    const haveSet = byGroup.get(gid);
    if (!haveSet) return false;
    let matchedAny = false;
    for (const k of wantedSet) { if (haveSet.has(k)) { matchedAny = true; break; } }
    if (!matchedAny) return false;
  }
  return true;
}

function renderStudyPage() {
  appHooks.syncUndoScope();
  $('exam-summary').classList.add('hidden');
  $('exam-clock').classList.add('hidden');
  $('exam-submit-btn').classList.add('hidden');
  if (!state.currentDeckTree && state.currentDeck) state.currentDeckTree = getDeckTopicTree(state.currentDeck);
  let list = [];
  let activeNode = null;
  if (state.activeMode === 'exam' && state.examState) {
    const unitCount = state.examState.units ? state.examState.units.length : state.examState.questions.length;
    const itemCount = state.examState.questions.length;
    $('study-title').textContent = itemCount > unitCount
      ? `Thi thử · ${unitCount} câu (${itemCount} mục)`
      : `Thi thử · ${unitCount} câu`;
    setStudyModeStatus('Đang thi thử');
    $('exam-submit-btn').textContent = 'Nộp bài';
    $('exam-submit-btn').classList.remove('hidden');
    if (state.examState.mode !== 'none') { $('exam-clock').classList.remove('hidden'); startExamClock(); }
    list = state.examState.questions;
  } else if (state.activeMode === 'diagnostic' && state.diagState) {
    const unitCount = state.diagState.units ? state.diagState.units.length : 0;
    const qCount = state.diagState.sampledQuestionIds ? state.diagState.sampledQuestionIds.size : 0;
    $('study-title').textContent = `Khảo sát nhanh · ${unitCount} đơn vị · ${qCount} câu`;
    setStudyModeStatus('Đang khảo sát');
    $('exam-submit-btn').textContent = 'Kết thúc khảo sát';
    if (!state.diagState.finished) $('exam-submit-btn').classList.remove('hidden');
    list = state.diagState.questions;
  } else if (state.activeMode === 're_queue' && state.virtualSession) {
    const count = state.virtualSession.shownCount || state.currentDeck.questions.filter(q => q.type !== 'theory').length;
    $('study-title').textContent = `Lỗi suy luận (RE) · ${count} câu`;
    setStudyModeStatus('Chế độ trộn mù');
    list = state.currentDeck.questions.slice();
  } else if (state.activeMode === 'kg_queue' && state.virtualSession) {
    const count = state.virtualSession.shownCount || state.currentDeck.questions.filter(q => q.type !== 'theory').length;
    $('study-title').textContent = `Knowledge Gap · ${count} câu`;
    setStudyModeStatus('Đối chiếu & phân loại');
    list = state.currentDeck.questions.slice();
  } else if (state.activeMode === 'triage_queue' && state.virtualSession) {
    const count = state.virtualSession.shownCount || state.currentDeck.questions.filter(q => q.type !== 'theory').length;
    $('study-title').textContent = `Textbook Triage · ${count} câu`;
    setStudyModeStatus('Đối chiếu sách giáo khoa');
    list = state.currentDeck.questions.slice();
  } else if (state.activeMode === 'srs') {
    if (!state.srsState) {
      caches.srsSessionBase.clear();
      caches.srsSessionCounted.clear();
      const effPlan = resolveDeckPlan(loadStudyPlan(), state.currentProg?.deckPlan);
      const dueIds = getDueSrsIdsSorted(state.currentDeck, state.currentProg);
      const qById = new Map(state.currentDeck.questions.map(q => [q.id, q]));
      state.srsState = {
        questions: dueIds.map(id => qById.get(id)).filter(Boolean),
        totalDue: dueIds.length,
        budget: Math.max(1, Number(effPlan.srsDailyBudget) || 80),
        returnHash: '#dashboard',
        backlogItems: [],
        answers: new Map(),
        elims: new Map(),
        ratings: new Map(),
        manualRatings: new Set(),
        completionShownForCount: -1,
        quotaPopupShown: false
      };
    }
    updateSrsStudyTitle();
    setStudyModeStatus(isVirtualSession() ? 'Ưu tiên dễ quên nhất' : 'FSRS · Tự chấm Good / Again');
    list = state.srsState.questions;
  } else if (state.activeMode === 'study' && state.weakDrillScope && state.weakDrillScope.size > 0) {
    const allowedSecIds = new Set();
    state.weakDrillScope.forEach(nk => {
      const n = state.currentDeckTree?.nodeByKey?.get(nk);
      if (n?.sectionIds) n.sectionIds.forEach(sid => allowedSecIds.add(String(sid)));
      else allowedSecIds.add(String(nk));
    });
    $('study-title').textContent = `Luyện sâu phần yếu · ${state.weakDrillScope.size} mục`;
    setStudyModeStatus('');
    list = sortBilingual(state.currentDeck.questions.filter(q => {
      const qSecs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [String(q.sec)];
      return qSecs.some(s => allowedSecIds.has(s));
    }));
  } else {
    activeNode = state.currentDeckTree?.nodeById?.get(String(state.activeTopicId)) || state.currentDeckTree?.mothers?.[0] || null;
    const ctagFilterSet = caches.activeTopicFilters.get('ctag');
    const etagFilterSet = caches.activeTopicFilters.get('etag');
    const activeTagLabels = [
      ...(ctagFilterSet ? [...ctagFilterSet].map(k => CONTENT_TAG_CANONICAL[k] || k.toUpperCase()) : []),
      ...(etagFilterSet ? [...etagFilterSet] : [])
    ];
    const ctagStatus = activeTagLabels.length ? `Lọc: ${activeTagLabels.join(' + ')}` : '';
    if (activeNode) {
      state.activeTopicId = String(activeNode.id);
      const parentNode = activeNode.parentId ? state.currentDeckTree.nodeById.get(activeNode.parentId) : null;
      $('study-title').textContent = parentNode ? `${parentNode.name} › ${activeNode.name}` : activeNode.name;
      setStudyModeStatus(ctagStatus);
      list = sortBilingual(state.currentDeck.questions.filter(q => questionInSection(q, activeNode.id)));
    } else {
      const sec = state.currentDeck.sections.find(s => String(s.id) === String(state.activeTopicId)) || state.currentDeck.sections[0];
      state.activeTopicId = String(sec.id);
      $('study-title').textContent = sec.name;
      setStudyModeStatus(ctagStatus);
      list = sortBilingual(state.currentDeck.questions.filter(q => questionInSection(q, sec.id)));
    }
  }
  // Render cards FIRST for instant visual paint, then populate topic-filter menu asynchronously
  applyFiltersAndRender(list, activeNode);
  const myTfg = ++state.topicFilterGen;
  const runPopulate = () => {
    if (myTfg !== state.topicFilterGen) return;
    state.pendingTopicFilterFn = null;
    populateTopicFilterMenu(list, activeNode);
  };
  state.pendingTopicFilterFn = runPopulate;
  if (typeof requestIdleCallback === 'function') requestIdleCallback(runPopulate, { timeout: 250 });
  else setTimeout(runPopulate, 16);
}

function getEffectiveQuestion(q) {
  if (!q) return q;
  const legacyEd = state.currentProg?.edits?.[q.id];
  const base = legacyEd ? Object.assign({}, q, legacyEd) : Object.assign({}, q);
  const hl = state.currentProg?.highlights?.[q.id];
  if (!hl) return base;
  if (base.type === 'theory') {
    if (hl.html && normPlainText(hl.html) === normPlainText(base.html || '')) base.html = hl.html;
  } else {
    if (hl.q && normPlainText(hl.q) === normPlainText(base.q || '')) base.q = hl.q;
    if (Array.isArray(hl.notes) && hl.notes[0] && normPlainText(hl.notes[0]) === normPlainText((base.notes || []).filter(Boolean).join('\n'))) {
      base.notes = hl.notes;
    }
    if (Array.isArray(hl.opts) && Array.isArray(base.opts) && hl.opts.length === base.opts.length) {
      base.opts = base.opts.map((o, i) => {
        const ho = hl.opts[i];
        return (ho && typeof ho.t === 'string' && normPlainText(ho.t) === normPlainText(o?.t || '')) ? { t: ho.t } : o;
      });
    }
  }
  return base;
}

function buildRenderUnits(list, initialCaseCounter = 0) {
  const rawUnits = [];
  const seenCases = new Map();
  for (const q of list) {
    if (q.caseId) {
      let u = seenCases.get(q.caseId);
      if (!u) {
        u = {
          type: 'case',
          caseId: q.caseId,
          caseQ: caches.caseCardMap.get(q.caseId) || (q.type === 'theory' ? q : null),
          questions: [],
          caseNum: 0
        };
        seenCases.set(q.caseId, u);
        rawUnits.push(u);
      }
      if (q.type === 'theory') {
        if (!u.caseQ) u.caseQ = q;
      } else {
        u.questions.push(q);
      }
    } else {
      rawUnits.push({ type: 'card', q });
    }
  }
  let caseCounter = initialCaseCounter;
  return rawUnits.map(u => {
    if (u.type === 'case' && u.questions.length === 0) {
      return u.caseQ ? { type: 'card', q: u.caseQ } : null;
    }
    if (u.type === 'case') u.caseNum = ++caseCounter;
    return u;
  }).filter(Boolean);
}

function attachChunkObserverIfNeeded(myGen) {
  if (state.chunkObserver) state.chunkObserver.disconnect();
  if (state.renderedOffset >= state.renderedUnits.length) return;
  const sentinel = $('chunk-sentinel');
  if (!sentinel) return;
  state.chunkObserver = new IntersectionObserver(entries => {
    if (entries[0].isIntersecting && state.renderedOffset < state.renderedUnits.length) {
      renderNextChunk(CHUNK_SIZE);
      ensureChunksFillViewport(myGen);
    }
  }, { rootMargin: '600px' });
  state.chunkObserver.observe(sentinel);
  ensureChunksFillViewport(myGen);
}

function applyFiltersAndRender(sourceList, activeNode = null) {
  let list = sourceList;
  const resolvedNode = activeNode || (state.activeMode === 'study' ? state.currentDeckTree?.nodeById?.get(String(state.activeTopicId)) : null);
  if (caches.activeFilters.size > 0 || caches.activeTopicFilters.size > 0) {
    list = sourceList.filter(q => {
      if (q.type === 'theory') return false;
      if (caches.activeTopicFilters.size > 0 && !questionMatchesTopicFilters(q, resolvedNode)) return false;
      if (caches.activeFilters.size > 0) {
        const ans = getActiveAnswer(q.id);
        const tag = state.currentProg.tags[q.id];
        let matchedStatus = false;
        if (caches.activeFilters.has('unanswered') && !ans) matchedStatus = true;
        else if (caches.activeFilters.has('wrong') && ans && !ans.ok) matchedStatus = true;
        else if (caches.activeFilters.has('correct') && ans && ans.ok) matchedStatus = true;
        else if (caches.activeFilters.has('kg') && tag === 'kg') matchedStatus = true;
        else if (caches.activeFilters.has('mf') && tag === 'mf') matchedStatus = true;
        else if (caches.activeFilters.has('re') && tag === 're') matchedStatus = true;
        else if (caches.activeFilters.has('multi') && getEffectiveQuestion(q).multiSelect) matchedStatus = true;
        if (!matchedStatus) return false;
      }
      return true;
    });
  }
  state.renderedList = list;
  state.renderedUnits = buildRenderUnits(list);
  state.renderedOffset = 0;
  state.renderedVisualIdx = 0;
  const myGen = ++state.renderChunkGen;
  caches.cardElMap.clear();
  $('cards-container').replaceChildren();
  appHooks.closeHighlightBar();
  if (state.chunkObserver) state.chunkObserver.disconnect();
  if (state.hlObserver) state.hlObserver.disconnect();
  const useChunking = state.renderedUnits.length > FIRST_CHUNK_SIZE || list.length > FIRST_CHUNK_SIZE;
  if (useChunking) {
    renderNextChunk(FIRST_CHUNK_SIZE);
    attachChunkObserverIfNeeded(myGen);
  } else {
    renderUnitSlice(0, state.renderedUnits.length);
    state.renderedOffset = state.renderedUnits.length;
  }
  updateCounters();
}

function ensureChunksFillViewport(gen) {
  if (gen !== state.renderChunkGen || state.renderedOffset >= state.renderedUnits.length) return;
  requestAnimationFrame(() => {
    if (gen !== state.renderChunkGen || state.renderedOffset >= state.renderedUnits.length) return;
    const sentinel = $('chunk-sentinel');
    if (!sentinel) return;
    const rect = sentinel.getBoundingClientRect();
    if (rect.height > 0 && rect.top <= window.innerHeight + 600) {
      renderNextChunk(CHUNK_SIZE);
      ensureChunksFillViewport(gen);
    }
  });
}

function renderNextChunk(limit = CHUNK_SIZE) {
  const start = state.renderedOffset;
  let end = start, cardsAdded = 0;
  while (end < state.renderedUnits.length && (cardsAdded === 0 || cardsAdded < limit)) {
    const u = state.renderedUnits[end];
    cardsAdded += u.type === 'case' ? (u.questions.length + (u.caseQ ? 1 : 0)) : 1;
    end++;
  }
  renderUnitSlice(start, end);
  state.renderedOffset = end;
}

function renderUnitSlice(start, end) {
  const frag = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    const u = state.renderedUnits[i];
    if (u.type === 'case') {
      const grp = document.createElement('section');
      grp.className = 'case-group';
      grp.dataset.caseId = u.caseId;
      if (u.caseQ) {
        const cEl = buildCardElement(u.caseQ, state.renderedVisualIdx++, { isCaseBox: true, caseNum: u.caseNum });
        caches.cardElMap.set(u.caseQ.id, cEl);
        hydrateCardImages(cEl);
        grp.appendChild(cEl);
      } else {
        const hd = document.createElement('div');
        hd.className = 'case-group-head';
        hd.textContent = `Ca lâm sàng #${u.caseNum}`;
        grp.appendChild(hd);
      }
      const allCaseQs = caches.caseChildrenMap.get(u.caseId);
      const useFullPos = allCaseQs && allCaseQs.length > u.questions.length && (caches.activeFilters.size > 0 || state.activeMode === 'srs');
      const denom = useFullPos ? allCaseQs.length : u.questions.length;
      u.questions.forEach((childQ, idx) => {
        const pos = useFullPos ? ((allCaseQs.findIndex(x => x.id === childQ.id) + 1) || (idx + 1)) : (idx + 1);
        const el = buildCardElement(childQ, state.renderedVisualIdx++, { localLabel: `Câu ${pos}/${denom}` });
        caches.cardElMap.set(childQ.id, el);
        hydrateCardImages(el);
        grp.appendChild(el);
      });
      frag.appendChild(grp);
    } else {
      const el = buildCardElement(u.q, state.renderedVisualIdx++);
      caches.cardElMap.set(u.q.id, el);
      hydrateCardImages(el);
      frag.appendChild(el);
    }
  }
  $('cards-container').appendChild(frag);
}

function renderFigureImgs(arr) {
  if (!Array.isArray(arr) || !arr.length) return '';
  return `<div class="q-figures">` + arr.map(item => {
    const isObj = item && typeof item === 'object';
    const src = typeof item === 'string' ? item : (item?.src || item?.url || '');
    if (!src) return '';
    const alt = isObj && item.alt ? String(item.alt) : '';
    const cap = isObj && item.caption ? String(item.caption) : '';
    const imgHtml = `<img class="q-fig-img" src="${escHtml(src)}"${alt ? ` alt="${escHtml(alt)}"` : ''} loading="lazy" decoding="async">`;
    return cap
      ? `<figure class="q-fig-item">${imgHtml}<figcaption class="q-fig-cap">${escHtml(cap)}</figcaption></figure>`
      : imgHtml;
  }).join('') + `</div>`;
}

function buildCardElement(rawQ, listIdx, opts = {}) {
  const q = getEffectiveQuestion(rawQ);
  const card = document.createElement('article');
  const isCaseBox = !!opts.isCaseBox;
  const localLabel = opts.localLabel || '';
  card.className = 'q-card'
    + (q.type === 'theory' ? ' theory-card' : '')
    + (isCaseBox ? ' case-box' : '')
    + (localLabel ? ' case-child-card' : '');
  card.dataset.qid = q.id; card.dataset.idx = listIdx;
  if (isCaseBox) { card.dataset.caseBox = '1'; card.dataset.caseNum = String(opts.caseNum || 1); }
  if (localLabel) card.dataset.localLabel = localLabel;

  if (q.type === 'theory') {
    const vMetaT = isVirtualSession() ? getVirtualMeta(q.id) : null;
    const theoryTitle = isCaseBox ? `Ca lâm sàng #${opts.caseNum || 1}` : 'Lý thuyết / Ca lâm sàng';
    const originPillT = vMetaT
      ? ((vMetaT.blindHeader && !vMetaT.revealed)
        ? `<span class="v-origin-pill blind">🔒 Chủ đề ẩn — Trả lời để hiện</span>`
        : `<span class="v-origin-pill">${escHtml(vMetaT.topicLabel)}</span>`)
      : '';
    card.innerHTML = `
      <div class="card-header">
        <div class="card-head-left"><span class="card-num">${theoryTitle}</span>${originPillT}</div>
        <div class="card-tools">
          <button data-act="hl" title="Highlight">🖍️</button>
          <button data-act="add-img" title="Chèn ảnh tại con trỏ">${icon('image')}</button>
          <button data-act="edit" title="Sửa trực tiếp">Edit</button><button data-act="delete-card" class="btn-del-card" title="Xóa thẻ này khỏi bộ đề">Xóa</button>
        </div>
      </div>
      <div class="q-stem editable-field" data-field="html">${q.html || ''}</div>
      ${renderFigureImgs(q.images)}
    `;
    return card;
  }

  const ans = getActiveAnswer(q.id);
  const elims = getActiveElims(q.id), tag = state.currentProg.tags[q.id] || '', srs = state.currentProg.srs[q.id];
  const isBilingual = !!q.vi, isMultiTF = q.type === 'tf' && Array.isArray(q.tfAnswers) && q.tfAnswers.length > 0;
  const langOverride = caches.cardLangOverrides.get(q.id);
  const useVi = Boolean(isBilingual && (langOverride !== undefined ? langOverride === 'vi' : state.defaultLangVi));
  const dispOpts = (useVi && Array.isArray(q.vi.opts) && q.vi.opts.length === (q.opts || []).length) ? q.vi.opts : (q.opts || []);
  const dispStem = (useVi && q.vi.q) ? q.vi.q : (q.q || '');
  if (ans) card.classList.add('answered');

  let optsHtml = '';
  if (isMultiTF) {
    optsHtml = `<div class="q-opts">` + (q.opts || []).map((o, idx) => {
      const corVal = !!q.tfAnswers[idx], chosenVal = ans ? ans.chosen?.[idx] : undefined;
      const tCls = ans ? (corVal ? 'tf-ok' : (chosenVal === true ? 'tf-err' : '')) : '';
      const fCls = ans ? (!corVal ? 'tf-ok' : (chosenVal === false ? 'tf-err' : '')) : '';
      const optTxt = (dispOpts[idx] && dispOpts[idx].t !== undefined) ? dispOpts[idx].t : o.t;
      return `
        <div class="tf-row${corVal ? ' tf-edit-true' : ''}" data-tf-row="${idx}">
          <input type="checkbox" class="opt-cor-cb" data-cor-tf="${idx}" ${corVal ? 'checked' : ''} title="Đánh dấu ý này là Đúng">
          <span class="opt-letter">${String.fromCharCode(65 + idx)}.</span>
          <div class="opt-text editable-field" data-field="opt-${idx}">${optTxt}</div>
          <div class="tf-btns">
            <button data-tf-pick="${idx}" data-tf-val="1" data-tf-cor="${corVal ? '1' : '0'}" class="${tCls}">Đ</button>
            <button data-tf-pick="${idx}" data-tf-val="0" data-tf-cor="${!corVal ? '1' : '0'}" class="${fCls}">S</button>
          </div>
          <button class="opt-del-btn" data-act="del-opt" data-opt-idx="${idx}" title="Xóa ý này">✕</button>
        </div>
      `;
    }).join('') + `<button class="opt-add-btn" data-act="add-opt">+ Thêm phương án (${String.fromCharCode(65 + (q.opts?.length || 0))})</button></div>` + (!ans ? `<button class="primary check-btn" data-act="check-tf">Kiểm tra</button>` : '');
  } else if (q.type === 'mc' || q.type === 'tf') {
    const opts = q.type === 'tf' ? [{ t: 'ĐÚNG' }, { t: 'SAI' }] : dispOpts;
    const corSet = new Set(q.type === 'tf'
      ? [String(q.correct?.[0]).toUpperCase() === 'ĐÚNG' || q.correct?.[0] === 0 ? 0 : 1]
      : (q.correct || []).map(Number));
    const chosenSet = new Set(ans ? (ans.chosen || []).map(Number) : []);
    const order = getOptOrder(q, opts.length);
    const wrongLetters = [];
    const missedLetters = [];
    const isMultiAnswered = Boolean(q.type === 'mc' && q.multiSelect && ans);
    optsHtml = `<div class="q-opts">` + order.map((origIdx, dispIdx) => {
      const o = opts[origIdx];
      const dispLetter = String.fromCharCode(65 + dispIdx);
      const isCor = corSet.has(origIdx), isChosen = chosenSet.has(origIdx), isElim = elims.includes(origIdx);
      let cls = 'opt-row' + (isElim ? ' eliminated' : '');
      let missedBadge = '';
      if (ans) {
        if (isMultiAnswered) {
          if (isCor && isChosen) cls += ' correct';
          else if (!isCor && isChosen) { cls += ' wrong'; wrongLetters.push(dispLetter); }
          else if (isCor && !isChosen) {
            cls += ' opt-missed';
            missedBadge = `<span class="opt-missed-badge">Thiếu</span>`;
            missedLetters.push(dispLetter);
          }
        } else {
          if (isCor) cls += ' correct';
          else if (isChosen) cls += ' wrong';
        }
      }
      return `
        <div class="${cls}" data-opt="${origIdx}" data-is-correct="${isCor ? '1' : '0'}">
          <input type="checkbox" class="opt-cor-cb" data-cor-opt="${origIdx}" ${isCor ? 'checked' : ''} title="Đánh dấu là đáp án đúng">
          <span class="opt-letter">${dispLetter}.</span>
          <div class="opt-text editable-field" data-field="opt-${origIdx}">${o.t}</div>
          ${missedBadge}
          <button class="opt-elim-btn" data-elim="${origIdx}" title="Loại trừ">✕</button>
          ${q.type === 'mc' ? `<button class="opt-del-btn" data-act="del-opt" data-opt-idx="${origIdx}" title="Xóa phương án này">✕</button>` : ''}
        </div>
      `;
    }).join('') + (q.type === 'mc' ? `<button class="opt-add-btn" data-act="add-opt">+ Thêm phương án (${String.fromCharCode(65 + opts.length)})</button>` : '') + `</div>` + (q.multiSelect && !ans ? `<button class="primary check-btn" data-act="check-multi">Kiểm tra</button>` : '');
    if (isMultiAnswered && (wrongLetters.length > 0 || missedLetters.length > 0)) {
      const verdictParts = [];
      if (wrongLetters.length > 0) verdictParts.push(`Chọn sai: ${wrongLetters.join(', ')}`);
      if (missedLetters.length > 0) verdictParts.push(`Bỏ sót: ${missedLetters.join(', ')}`);
      optsHtml += `<div class="ms-verdict-bar">${escHtml(verdictParts.join(' · '))}</div>`;
    }
  } else if (q.type === 'short') {
    optsHtml = `<button class="short-reveal-btn" data-act="reveal-short">Hiện đáp án</button>`;
  }

  const viNotesText = (useVi && Array.isArray(q.vi.notes)) ? q.vi.notes.filter(Boolean).join('\n') : '';
  const notesText = viNotesText || (q.notes || []).filter(Boolean).join('\n');
  const repBadge = (tag === 'mf' && srs) ? ` (${srs.reps || 0})` : '';
  const vMeta = isVirtualSession() ? getVirtualMeta(q.id) : null;
  const triageOriginDeck = vMeta ? state.virtualSession?.originDecks?.get(vMeta.deckId) : state.currentDeck;
  const triageOriginProg = vMeta ? state.virtualSession?.originProgs?.get(vMeta.deckId) : state.currentProg;
  const triageRealQId = vMeta ? vMeta.realQId : q.id;
  const triageEdit = appHooks.getEffectiveEditForQ(triageOriginDeck, triageOriginProg, triageRealQId);
  const isTriageOpen = triageEdit?.triage?.status === 'open';
  const triageTitle = isTriageOpen
    ? `Cờ đối chiếu: ${triageEdit.triage.reason || 'Đang mở'}`
    : 'Gắn cờ cần đối chiếu sách giáo khoa';
  const isBlindUnrevealed = Boolean(vMeta && vMeta.blindHeader && !vMeta.revealed);
  const cardTitle = isBlindUnrevealed
    ? (localLabel ? escHtml(localLabel) : `Câu #${listIdx + 1}`)
    : (vMeta ? (localLabel ? escHtml(localLabel) : `Câu #${vMeta.realQId}`) : (localLabel ? escHtml(localLabel) : `Câu #${q.id}`));
  const originPillHtml = vMeta
    ? (isBlindUnrevealed
      ? `<span class="v-origin-pill blind">🔒 Chủ đề ẩn — Trả lời để hiện</span>`
      : `<span class="v-origin-pill${vMeta.blindHeader ? ' revealed' : ''}">${escHtml(vMeta.topicLabel)}</span>`)
    : '';
  const reStatusCls = vMeta?.reGraduated ? ' is-graduated' : (vMeta?.reWasCorrect === true ? ' is-step' : (vMeta?.reWasCorrect === false ? ' is-reset' : ''));
  const reStatusHtml = (vMeta && vMeta.reStatusText)
    ? `<span class="re-status-pill${reStatusCls}">${escHtml(vMeta.reStatusText)}</span>`
    : '';
  const qContentTags = isBlindUnrevealed ? [] : splitQuestionContentTags(q).primary;
  const contentTagPillsHtml = qContentTags.length
    ? `<span class="q-ctags">${qContentTags.map(t => `<span class="q-ctag-pill ctag-${getContentTagVariant(t)}">${escHtml(t)}</span>`).join('')}</span>`
    : '';
  const rateBoxHtml = (() => {
    if (state.activeMode === 'srs' && ans) {
      if (!caches.srsSessionBase.has(q.id)) {
        caches.srsSessionBase.set(q.id, cloneSrsSnapshot(srs));
      }
      const baseSnap = caches.srsSessionBase.get(q.id);
      const curRate = state.srsState?.ratings.get(q.id) || '';
      const plan = loadStudyPlan();
      const preview = previewFsrsRatings(baseSnap, { examDate: plan.examDate });
      return `
      <div class="srs-bar srs-rate-box">
        <div class="srs-radio-inputs" role="radiogroup" aria-label="FSRS memory rating">
          ${RATING_META.map(m => {
            const p = preview[m.key];
            return `
          <label class="srs-radio">
            <input class="srs-radio-input" type="radio" name="srs-rate-${escHtml(String(q.id))}" value="${m.key}" data-srs="${m.key}"${curRate === m.key ? ' checked' : ''}>
            <span class="srs-name"><span class="srs-lbl">${m.name}</span><span class="srs-sub">${escHtml(p.label)}</span></span>
          </label>`;
          }).join('')}
        </div>
      </div>`;
    }
    if (state.activeMode === 'kg_queue') {
      const dec = state.virtualSession?.kgDecisions?.get(String(q.id)) || (tag === 'mf' ? 'srs' : '');
      return `
      <div class="srs-bar srs-rate-box">
        <div class="srs-radio-inputs" role="radiogroup" aria-label="Knowledge Gap triage">
          <label class="srs-radio">
            <input class="srs-radio-input kg-radio-input" type="radio" name="kg-rate-${escHtml(String(q.id))}" value="done" data-kg-act="done"${dec === 'done' ? ' checked' : ''}>
            <span class="srs-name"><span class="srs-lbl">✓ Đã hiểu</span><span class="srs-sub">Gỡ KG</span></span>
          </label>
          <label class="srs-radio">
            <input class="srs-radio-input kg-radio-input" type="radio" name="kg-rate-${escHtml(String(q.id))}" value="srs" data-kg-act="srs"${dec === 'srs' ? ' checked' : ''}>
            <span class="srs-name"><span class="srs-lbl">${icon('srs-repeat')} Đưa vào SRS</span><span class="srs-sub">Ngày mai 04:00</span></span>
          </label>
        </div>
      </div>`;
    }
    if (state.activeMode === 'triage_queue') {
      const pick = isTriageOpen ? 'keep' : 'resolve';
      return `
      <div class="srs-bar srs-rate-box">
        <div class="srs-radio-inputs" role="radiogroup" aria-label="Textbook Triage status">
          <label class="srs-radio">
            <input class="srs-radio-input triage-radio-input" type="radio" name="triage-rate-${escHtml(String(q.id))}" value="resolve" data-triage-act="resolve"${pick === 'resolve' ? ' checked' : ''}>
            <span class="srs-name"><span class="srs-lbl">✓ Đã đối chiếu</span><span class="srs-sub">Gỡ cờ Triage</span></span>
          </label>
          <label class="srs-radio">
            <input class="srs-radio-input triage-radio-input" type="radio" name="triage-rate-${escHtml(String(q.id))}" value="keep" data-triage-act="keep"${pick === 'keep' ? ' checked' : ''}>
            <span class="srs-name"><span class="srs-lbl">${icon('flag')} Giữ cờ</span><span class="srs-sub">Cần xem lại</span></span>
          </label>
        </div>
      </div>`;
    }
    if (state.activeMode === 're_queue' && ans) {
      const rePick = vMeta?.reWasCorrect === true ? '1' : (vMeta?.reWasCorrect === false ? '0' : '');
      return `
      <div class="srs-bar srs-rate-box">
        <div class="srs-radio-inputs" role="radiogroup" aria-label="Reasoning Error rating">
          <label class="srs-radio">
            <input class="srs-radio-input re-radio-input" type="radio" name="re-rate-${escHtml(String(q.id))}" value="1" data-re-rate="1"${rePick === '1' ? ' checked' : ''}>
            <span class="srs-name"><span class="srs-lbl">✓ Đúng</span><span class="srs-sub">Giãn lịch RE</span></span>
          </label>
          <label class="srs-radio">
            <input class="srs-radio-input re-radio-input" type="radio" name="re-rate-${escHtml(String(q.id))}" value="0" data-re-rate="0"${rePick === '0' ? ' checked' : ''}>
            <span class="srs-name"><span class="srs-lbl">✗ Sai</span><span class="srs-sub">Ôn lại 24h</span></span>
          </label>
        </div>
      </div>`;
    }
    return '';
  })();
  const canShuffle = q.type === 'mc' && (q.opts?.length || 0) > 1;
  const isShuffled = canShuffle && isCardShuffled(q);

  card.innerHTML = `
    <div class="card-header">
      <div class="card-head-left">
        <span class="card-num">${cardTitle}</span>
        ${contentTagPillsHtml}
        ${originPillHtml}
        ${reStatusHtml}
      </div>
      <div class="card-tools">
        <button data-act="reset" title="Làm lại câu này">↺ Làm lại</button>
        <button data-act="hl" title="Highlight">🖍️</button>
        <button data-act="add-img" title="Chèn ảnh tại vị trí con trỏ">${icon('image')}</button>
        <button data-act="edit" title="Sửa trực tiếp">Edit</button><button data-act="delete-card" class="btn-del-card" title="Xóa thẻ này khỏi bộ đề">Xóa</button>
        <button data-act="elim-toggle" title="Chế độ gạch bỏ"><s>ABCD</s></button>
        ${canShuffle ? `<button data-act="card-shuffle" class="${isShuffled ? 'active' : ''}" title="${escHtml(getCardShuffleTitle(q, isShuffled))}">${icon('shuffle')}</button>` : ''}
        ${isBilingual ? `<button data-act="lang" data-lang="${useVi ? 'vi' : 'primary'}" class="${useVi ? 'active' : ''}">EN/VI</button>` : ''}
      </div>
    </div>
    <div class="q-stem editable-field" data-field="q">${dispStem}</div>
    ${renderFigureImgs(q.images)}
    ${optsHtml}
    <div class="q-notes editable-field" data-field="notes">${notesText || '<em>Không có giải thích</em>'}${renderFigureImgs(q.explanationImages)}</div>
    <div class="edit-exit-hint">Ctrl Enter để kết thúc chỉnh sửa</div>
    ${rateBoxHtml}
    <div class="card-footer">
      <div class="diag-tags">
        <button class="tag-btn ${tag === 'kg' ? 'active-kg' : ''}" data-tag="kg">Knowledge gap</button>
        <button class="tag-btn ${tag === 'mf' ? 'active-mf' : ''}" data-tag="mf">Memory failure${repBadge}</button>
        <button class="tag-btn ${tag === 're' ? 'active-re' : ''}" data-tag="re">Reasoning error</button>
        <button class="tag-btn add-note-btn" data-act="add-note" title="Thêm ghi chú vào phần giải thích">✏️ Thêm ghi chú</button>
        <button type="button" class="tag-btn triage-flag-btn${isTriageOpen ? ' active-triage' : ''}" data-act="triage-flag" title="${escHtml(triageTitle)}">${isTriageOpen ? `${icon('flag')} Triage` : icon('flag')}</button>
      </div>
      <button class="ai-btn" data-act="copy-ai">${state.activeMode === 'kg_queue' ? 'Học với AI' : 'AI'}</button>
    </div>
  `;
  return card;
}

function refreshSingleCard(qId) {
  const oldEl = caches.cardElMap.get(qId); if (!oldEl) return;
  const opts = {
    isCaseBox: oldEl.dataset.caseBox === '1',
    caseNum: Number(oldEl.dataset.caseNum) || 0,
    localLabel: oldEl.dataset.localLabel || ''
  };
  const newEl = buildCardElement(caches.qMap.get(qId), Number(oldEl.dataset.idx), opts);
  oldEl.replaceWith(newEl); caches.cardElMap.set(qId, newEl); hydrateCardImages(newEl); updateCounters();
}

function updateCounters() {
  let total = 0, answered = 0, ok = 0, err = 0, tagged = 0;
  state.renderedList.forEach(q => {
    if (q.type === 'theory') return;
    total++;
    const a = getActiveAnswer(q.id);
    if (a) { answered++; if (a.ok) ok++; else err++; }
    if (state.currentProg.tags[q.id]) tagged++;
  });
  $('cnt-tot').textContent = total; $('cnt-ans').textContent = answered;
  $('cnt-ok').textContent = ok; $('cnt-err').textContent = err; $('cnt-tag').textContent = tagged;
}

function startExamClock() {
  stopExamClock();
  let ticks = 0;
  const updateClock = () => {
    if (!state.examState || state.examState.submitted) return;
    state.examState.elapsedSec = Math.floor((Date.now() - state.examState.startTime) / 1000);
    let disp = state.examState.elapsedSec;
    if (state.examState.mode === 'countdown') { disp = Math.max(0, state.examState.limitSec - state.examState.elapsedSec); if (disp === 0) { submitExam(); return; } }
    $('exam-clock').textContent = `${String(Math.floor(disp / 60)).padStart(2, '0')}:${String(disp % 60).padStart(2, '0')}`;
    if (ticks > 0 && ticks % 5 === 0) saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
    ticks++;
  };
  updateClock(); state.examState.timerId = setInterval(updateClock, 1000);
}

function stopExamClock() { if (state.examState && state.examState.timerId) { clearInterval(state.examState.timerId); state.examState.timerId = null; } }

function fmtExamScore(n) {
  return Number((Math.round(n * 100) / 100).toFixed(2));
}

function submitExam() {
  if (!state.examState || state.examState.submitted) return;
  state.examState.submitted = true; stopExamClock(); $('exam-submit-btn').classList.add('hidden');
  const units = state.examState.units && state.examState.units.length
    ? state.examState.units
    : state.examState.questions.map(q => ({ type: 'single', questions: [q] }));
  let score = 0; const secStats = new Map();
  let qCorrect = 0; let qAnswered = 0; let qTotal = 0;
  units.forEach(u => {
    const k = u.questions.length || 1;
    const w = 1 / k;
    u.questions.forEach(q => {
      qTotal++;
      const a = state.examState.answers.get(q.id);
      if (a) qAnswered++;
      if (a && a.ok) { score += w; qCorrect++; }
      const sid = String(q.sec), st = secStats.get(sid) || { total: 0, wrong: 0 };
      st.total += w;
      if (!a || !a.ok) st.wrong += w;
      secStats.set(sid, st);
    });
  });
  const totalUnits = units.length || 1;
  const attempt = buildExamAttemptRecord({
    deck: state.currentDeck,
    examState: state.examState,
    correct: qCorrect,
    total: qTotal,
    answered: qAnswered,
    elapsedSec: state.examState.elapsedSec
  });
  if (state.currentProg) {
    const prevHist = Array.isArray(state.currentProg.examHistory) ? state.currentProg.examHistory : [];
    state.currentProg.examHistory = normalizeExamHistory([attempt, ...prevHist]);
  }
  clearExamDraft(state.activeUser?.id, state.currentDeck?.meta?.id);
  scheduleSaveProg(true);
  flushPendingProgSave({ onlyIfPending: true });
  const topicRows = (attempt.byTopic || []).slice(0, 6);
  const weakRows = [...secStats.entries()]
    .map(([secId, st]) => ({
      name: state.currentDeck.sections.find(s => String(s.id) === secId)?.name || secId,
      wrong: fmtExamScore(st.wrong),
      total: fmtExamScore(st.total),
      errRate: Math.round((st.wrong / (st.total || 1)) * 100)
    }))
    .sort((a, b) => b.errRate - a.errRate).slice(0, 5);
  const sum = $('exam-summary');
  sum.innerHTML = `
    <h3>Kết quả Thi thử: ${fmtExamScore(score)}/${totalUnits} (${Math.round((score / totalUnits) * 100)}%)</h3>
    <div style="font-size:13.5px;color:var(--text-muted);margin-bottom:8px;">Thời gian: ${Math.floor(state.examState.elapsedSec / 60)} phút ${state.examState.elapsedSec % 60} giây · Đã làm ${qAnswered}/${qTotal} câu (${qCorrect} đúng)</div>
    <div style="font-size:13.5px;"><strong>Chủ đề yếu nhất:</strong></div>
    <ul style="margin:6px 0 0;padding-left:18px;font-size:13.5px;">${weakRows.map(w => `<li>${escHtml(w.name)}: sai/bỏ ${w.wrong}/${w.total} (${w.errRate}%)</li>`).join('')}</ul>
    ${topicRows.length ? `<div class="exam-hist-topics" style="margin-top:8px;">${topicRows.map(t => `<div class="exam-hist-topic-row ${t.accuracy < 70 ? 'is-weak' : ''}"><span class="exam-hist-topic-name">${escHtml(t.topicTitle)}</span><span class="exam-hist-topic-val">${t.correct}/${t.total} (${t.accuracy}%)</span></div>`).join('')}</div>` : ''}
  `;
  sum.classList.remove('hidden'); window.scrollTo({ top: 0, behavior: 'smooth' });
}

let searchRunGen = 0;

async function runSearch(query) {
  const mySearchGen = ++searchRunGen;
  const qNorm = normVN(query), drop = $('search-dropdown');
  if (!qNorm) { state.searchResults = []; state.searchIdx = -1; $('search-count').textContent = '0/0'; drop.classList.add('hidden'); return; }
  const scope = $('search-scope').value, results = [];
  if (scope === 'topic') {
    const allowed = new Set(state.renderedList.map(x => x.id));
    state.renderedUnits.forEach(u => { if (u.type === 'case' && u.caseQ) allowed.add(u.caseQ.id); });
    (state.currentDeck._searchIndex || []).forEach(item => { if (allowed.has(item.id) && item.text.includes(qNorm)) results.push({ deckId: state.currentDeck.meta.id, deckTitle: state.currentDeck.meta.title, ...item }); });
  } else if (scope === 'deck') {
    (state.currentDeck._searchIndex || []).forEach(item => { if (item.text.includes(qNorm)) results.push({ deckId: state.currentDeck.meta.id, deckTitle: state.currentDeck.meta.title, ...item }); });
  } else {
    const all = await idbGetAllDecks();
    if (mySearchGen !== searchRunGen) return;
    all.forEach(d => { (d._searchIndex || []).forEach(item => { if (item.text.includes(qNorm)) results.push({ deckId: d.meta.id, deckTitle: d.meta.title, ...item }); }); });
  }
  state.searchResults = results; state.searchIdx = results.length ? 0 : -1;
  $('search-count').textContent = results.length ? `1/${results.length}` : '0/0';
  drop.innerHTML = results.slice(0, 80).map((r, i) => `
    <div class="search-item" data-sidx="${i}"><div><strong>Câu #${r.id}</strong> — ${escHtml(r.preview)}</div><div class="si-meta">${escHtml(r.deckTitle)}</div></div>
  `).join('') || '<div class="search-item">Không tìm thấy</div>';
}

async function jumpToSearchResult(idx) {
  if (!state.searchResults.length) return;
  state.searchIdx = (idx + state.searchResults.length) % state.searchResults.length;
  $('search-count').textContent = `${state.searchIdx + 1}/${state.searchResults.length}`;
  $('search-dropdown').classList.add('hidden');
  const item = state.searchResults[state.searchIdx];
  if (isVirtualSession()) {
    flushVirtualSessionToOriginDecks();
    clearVirtualSession();
  }
  if (!state.currentDeck || item.deckId !== state.currentDeck.meta.id) await selectDeck(item.deckId);
  if (state.activeMode !== 'study' || String(state.activeTopicId) !== String(item.sec)) {
    state.activeMode = 'study'; state.activeTopicId = String(item.sec); caches.activeFilters.clear(); caches.activeTopicFilters.clear(); appHooks.syncFilterCheckboxes(); renderStudyPage();
  }
  scrollToQuestionId(item.id);
}

function scrollToQuestionId(qId) {
  let targetId = qId;
  let el = caches.cardElMap.get(targetId);
  if (!el && isVirtualSession() && typeof qId === 'number' && qId >= 1 && qId <= state.renderedList.length) {
    const nonTheory = state.renderedList.filter(x => x.type !== 'theory');
    if (nonTheory[qId - 1]) {
      targetId = nonTheory[qId - 1].id;
      el = caches.cardElMap.get(targetId);
    }
  }
  let didRenderChunks = false;
  if (!el) {
    const targetUnitIdx = state.renderedUnits.findIndex(u =>
      u.type === 'case'
        ? ((u.caseQ && u.caseQ.id === targetId) || u.questions.some(q => q.id === targetId))
        : (u.q && u.q.id === targetId)
    );
    if (targetUnitIdx === -1) { toast('Không tìm thấy câu #' + qId); return; }
    while (state.renderedOffset <= targetUnitIdx) renderNextChunk();
    didRenderChunks = true;
    el = caches.cardElMap.get(targetId);
  }
  if (!el) return;
  const doScroll = () => {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('highlight-jump');
    setTimeout(() => el.classList.remove('highlight-jump'), 1200);
  };
  if (didRenderChunks) requestAnimationFrame(doScroll);
  else doScroll();
}

function commitAnswer(qId, chosen, presetOk = false, usePresetOk = false) {
  const q = getEffectiveQuestion(caches.qMap.get(qId));
  let ok = presetOk;
  if (!usePresetOk) {
    const cor = q.type === 'tf'
      ? [String(q.correct?.[0]).toUpperCase() === 'ĐÚNG' || q.correct?.[0] === 0 ? 0 : 1]
      : (q.correct || []);
    ok = cor.length === chosen.length && cor.every(c => chosen.includes(c));
  }
  const now = Date.now();
  if (state.activeMode === 'exam') {
    state.examState.answers.set(qId, { chosen, ok, ts: now });
    saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
    recordDailyActivity(ok, false);
  } else if (state.activeMode === 'srs') {
    state.srsState?.answers?.set(qId, { chosen, ok, ts: now });
    const isGradable = Boolean(q && q.type !== 'short' && (q.type === 'tf' || (Array.isArray(q.opts) && q.opts.length > 0)));
    if (isGradable && !state.srsState?.manualRatings?.has(qId)) {
      applyFsrsRating(qId, ok ? 3 : 1, { isManual: false, nowTs: now });
    }
    if (isVirtualSession()) {
      recordVirtualDailyActivity(qId, ok, true, now);
      scheduleSaveProg(true);
    } else {
      recordDailyActivity(ok, true);
    }
  } else if (state.activeMode === 're_queue') {
    const isNonGradable = q.type === 'short' || !(q.opts?.length);
    if (isNonGradable) {
      state.currentProg.answers[qId] = { chosen, ok: true, pendingColdGrade: true, ts: now };
    } else {
      const originMeta = getVirtualMeta(qId);
      const originAns = originMeta ? state.virtualSession?.originProgs?.get(originMeta.deckId)?.answers?.[originMeta.realQId] : null;
      state.currentProg.answers[qId] = { chosen, ok, attempts: (originAns?.attempts || 0) + 1, ts: now };
      gradeReCardCold(qId, ok, now);
    }
  } else if (state.activeMode === 'kg_queue' || state.activeMode === 'triage_queue') {
    state.currentProg.answers[qId] = { chosen, ok, ts: now };
  } else {
    const prev = state.currentProg.answers[qId];
    state.currentProg.answers[qId] = { chosen, ok, attempts: (prev?.attempts || 0) + 1, ts: now };
    state.currentProg.lastAnsweredId = qId; scheduleSaveProg();
    if (state.activeMode === 'diagnostic' && state.diagState && !state.diagState.finished) {
      state.diagState.answeredInSprint.add(qId);
    }
    recordDailyActivity(ok, false);
  }
  refreshSingleCard(qId);
  if (state.activeMode !== 'exam') appHooks.noteStudyAnswerCommitted();
  if (state.activeMode === 'srs') {
    checkSrsSessionCompletion();
  }
  if (state.activeMode === 'diagnostic' && state.diagState && !state.diagState.finished && state.diagState.sampledQuestionIds.size > 0) {
    let allDone = true;
    for (const sid of state.diagState.sampledQuestionIds) {
      if (!state.currentProg.answers[sid]) { allDone = false; break; }
    }
    if (allDone) appHooks.finishDiagnosticSprint();
  }
}

function closeSrsCompleteModal() {
  $('srs-complete-modal')?.classList.add('hidden');
}

function getPendingUnseenDueItems() {
  if (!state.srsState) return [];
  const existingKeys = new Set(state.srsState.questions.map(q => String(q.id)));
  if (isVirtualSession()) {
    flushVirtualSessionToOriginDecks();
    return collectGlobalDueSrsCandidates(Date.now()).filter(item => !existingKeys.has(makeVirtualKey(item.deckId, item.qId)));
  }
  return getDueSrsIdsSorted(state.currentDeck, state.currentProg).filter(id => !existingKeys.has(String(id)));
}

function getAllStillDueCount() {
  if (isVirtualSession()) {
    flushVirtualSessionToOriginDecks();
    return collectGlobalDueSrsCandidates(Date.now()).length;
  }
  return getDueSrsIdsSorted(state.currentDeck, state.currentProg).length;
}

function getLiveSrsDailyUsed() {
  const dayKey = getStudyDayKey(Date.now());
  if (isVirtualSession()) {
    let total = getGlobalSrsDailyUsed(dayKey);
    state.virtualSession?.pendingSrsDailyByDeck?.forEach(dayMap => {
      total += Math.max(0, Math.round(Number(dayMap?.[dayKey]) || 0));
    });
    return total;
  }
  return getSrsDailyUsed(state.currentProg);
}

function openSrsCompleteModal() {
  if (state.activeMode !== 'srs' || !state.srsState) return;
  const modal = $('srs-complete-modal');
  if (!modal) return;
  if (isVirtualSession()) flushVirtualSessionToOriginDecks();

  const sessionTotal = state.srsState.questions.length;
  const answeredCount = state.srsState.questions.reduce((s, q) => s + (state.srsState.answers.has(q.id) ? 1 : 0), 0);
  const budget = Math.max(1, Number(state.srsState.budget) || 80);
  const usedToday = getLiveSrsDailyUsed();
  const unseenDue = getPendingUnseenDueItems();
  state.srsState.backlogItems = unseenDue;
  const stillDueCount = getAllStillDueCount();
  const returnHash = isVirtualSession()
    ? (state.virtualSession?.returnHash || '#library')
    : (state.srsState.returnHash || '#dashboard');

  if ($('srs-done-meta')) {
    $('srs-done-meta').textContent = `Đã hoàn thành ${answeredCount}/${sessionTotal} câu trong phiên · Hôm nay: ${usedToday}/${budget} câu`;
  }
  const contBtn = $('srs-done-continue');
  if (contBtn) contBtn.disabled = unseenDue.length === 0;
  if ($('srs-done-continue-sub')) {
    $('srs-done-continue-sub').textContent = unseenDue.length > 0
      ? `Còn ${unseenDue.length} câu đến hạn chưa hiển thị — cuộn xuống để học tiếp`
      : 'Không còn câu đến hạn chưa hiển thị';
  }
  const aheadBtn = $('srs-done-ahead');
  if (aheadBtn) aheadBtn.disabled = stillDueCount === 0;
  if ($('srs-done-ahead-sub')) {
    $('srs-done-ahead-sub').textContent = stillDueCount > 0
      ? `Tải lại ${stillDueCount} câu đang đến hạn (gồm câu chọn Again)`
      : 'Không còn câu nào đang đến hạn';
  }
  if ($('srs-done-finish-sub')) {
    $('srs-done-finish-sub').textContent = returnHash === '#dashboard'
      ? 'Quay về trang Dashboard'
      : 'Quay về trang Thư viện';
  }
  modal.classList.remove('hidden');
}

function checkSrsSessionCompletion() {
  if (state.activeMode !== 'srs' || !state.srsState || !state.srsState.questions.length) return;
  const sessionTotal = state.srsState.questions.length;
  const answeredCount = state.srsState.questions.reduce((s, q) => s + (state.srsState.answers.has(q.id) ? 1 : 0), 0);
  const allAnswered = answeredCount >= sessionTotal;
  const budget = Math.max(1, Number(state.srsState.budget) || 80);
  const usedToday = getLiveSrsDailyUsed();
  const hitQuota = !state.srsState.quotaPopupShown && usedToday >= budget;

  if ((allAnswered && state.srsState.completionShownForCount !== sessionTotal) || hitQuota) {
    if (allAnswered) state.srsState.completionShownForCount = sessionTotal;
    if (hitQuota) state.srsState.quotaPopupShown = true;
    setTimeout(() => {
      if (state.activeMode === 'srs' && state.srsState) openSrsCompleteModal();
    }, 320);
  }
}

async function handleSrsContinueUnseen() {
  closeSrsCompleteModal();
  if (state.activeMode !== 'srs' || !state.srsState) return;
  const unseenDue = getPendingUnseenDueItems();
  if (!unseenDue.length) {
    toast('Không còn câu đến hạn chưa hiển thị');
    return;
  }
  const batchSize = Math.max(1, Number(state.srsState.budget) || 80);
  const batch = unseenDue.slice(0, batchSize);
  state.srsState.backlogItems = unseenDue.slice(batchSize);

  let newQuestions = [];
  if (isVirtualSession()) {
    newQuestions = await appendVirtualSrsItems(batch);
  } else {
    const existingIds = new Set(state.srsState.questions.map(q => q.id));
    const qById = new Map((state.currentDeck?.questions || []).map(q => [q.id, q]));
    newQuestions = batch.map(id => qById.get(id)).filter(q => q && !existingIds.has(q.id));
  }
  if (!newQuestions.length) {
    toast('Không còn câu đến hạn chưa hiển thị');
    return;
  }

  state.srsState.questions.push(...newQuestions);
  state.srsState.totalDue = state.srsState.questions.length + state.srsState.backlogItems.length;
  state.srsState.completionShownForCount = -1;
  state.srsState.quotaPopupShown = true;

  const hasFilters = caches.activeFilters.size > 0 || caches.activeTopicFilters.size > 0;
  const toAppend = hasFilters
    ? newQuestions.filter(q => {
        if (q.type === 'theory') return false;
        if (caches.activeTopicFilters.size > 0 && !questionMatchesTopicFilters(q, null)) return false;
        if (caches.activeFilters.size > 0) {
          const ans = getActiveAnswer(q.id);
          const tag = state.currentProg.tags[q.id];
          let matched = false;
          if (caches.activeFilters.has('unanswered') && !ans) matched = true;
          else if (caches.activeFilters.has('wrong') && ans && !ans.ok) matched = true;
          else if (caches.activeFilters.has('correct') && ans && ans.ok) matched = true;
          else if (caches.activeFilters.has('kg') && tag === 'kg') matched = true;
          else if (caches.activeFilters.has('mf') && tag === 'mf') matched = true;
          else if (caches.activeFilters.has('re') && tag === 're') matched = true;
          else if (caches.activeFilters.has('multi') && getEffectiveQuestion(q).multiSelect) matched = true;
          if (!matched) return false;
        }
        return true;
      })
    : newQuestions;

  if (toAppend.length) {
    state.renderedList.push(...toAppend);
    const existingCases = state.renderedUnits.filter(u => u.type === 'case').length;
    const newUnits = buildRenderUnits(toAppend, existingCases);
    const wasAtEnd = state.renderedOffset >= state.renderedUnits.length;
    state.renderedUnits.push(...newUnits);
    if (wasAtEnd) renderNextChunk(FIRST_CHUNK_SIZE);
    attachChunkObserverIfNeeded(state.renderChunkGen);
  }
  updateSrsStudyTitle();
  updateCounters();
  toast(`Đã tải thêm ${newQuestions.length} câu đến hạn bên dưới — cuộn xuống để học tiếp`);
}

async function handleSrsReviewStillDue() {
  closeSrsCompleteModal();
  if (state.activeMode !== 'srs' || !state.srsState) return;
  const budget = Math.max(1, Number(state.srsState.budget) || 80);
  const returnHash = isVirtualSession()
    ? (state.virtualSession?.returnHash || '#library')
    : (state.srsState.returnHash || '#dashboard');

  if (isVirtualSession()) {
    const shown = await restartGlobalFsrsSessionWithStillDue({ returnHash, budget });
    if (!shown) {
      toast('Không còn câu nào đang đến hạn');
      return;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast(`Đã tải lại ${shown} câu đang đến hạn`);
    return;
  }

  const stillDueIds = getDueSrsIdsSorted(state.currentDeck, state.currentProg);
  if (!stillDueIds.length) {
    toast('Không còn câu nào đang đến hạn');
    return;
  }
  const pickedIds = stillDueIds.slice(0, budget);
  const qById = new Map(state.currentDeck.questions.map(q => [q.id, q]));
  const questions = pickedIds.map(id => qById.get(id)).filter(Boolean);
  caches.srsSessionBase.clear();
  caches.srsSessionCounted.clear();
  caches.shuffledOptOrders.clear();
  caches.cardLangOverrides.clear();
  state.srsState = {
    questions,
    totalDue: stillDueIds.length,
    budget,
    returnHash,
    backlogItems: stillDueIds.slice(budget),
    answers: new Map(),
    elims: new Map(),
    ratings: new Map(),
    manualRatings: new Set(),
    completionShownForCount: -1,
    quotaPopupShown: true
  };
  renderStudyPage();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toast(`Đã tải lại ${questions.length} câu đang đến hạn`);
}

function handleSrsFinish() {
  closeSrsCompleteModal();
  const target = isVirtualSession()
    ? (state.virtualSession?.returnHash || '#library')
    : (state.srsState?.returnHash || '#dashboard');
  if (isVirtualSession()) {
    flushVirtualSessionToOriginDecks();
    clearVirtualSession();
  } else {
    flushPendingProgSave({ onlyIfPending: true });
  }
  appHooks.navigate(target);
}

export {
  getActiveAnswer,
  getActiveElims,
  setActiveElims,
  deleteActiveElims,
  isQuestionAnswered,
  isCardShuffled,
  getCardShuffleTitle,
  getOptOrder,
  reorderCardOptionsInPlace,
  toggleCardShuffle,
  flushPendingTopicFilterMenu,
  getQuestionFilterFacets,
  syncTopicFilterBtnLabel,
  populateTopicFilterMenu,
  questionMatchesTopicFilters,
  renderStudyPage,
  getEffectiveQuestion,
  buildRenderUnits,
  applyFiltersAndRender,
  ensureChunksFillViewport,
  renderNextChunk,
  renderUnitSlice,
  renderFigureImgs,
  buildCardElement,
  refreshSingleCard,
  updateCounters,
  startExamClock,
  stopExamClock,
  fmtExamScore,
  submitExam,
  runSearch,
  jumpToSearchResult,
  scrollToQuestionId,
  commitAnswer,
  applyFsrsRating,
  applyCardLanguageDOM,
  closeSrsCompleteModal,
  openSrsCompleteModal,
  checkSrsSessionCompletion,
  handleSrsContinueUnseen,
  handleSrsReviewStillDue,
  handleSrsFinish
};
