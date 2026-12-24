/* === [js/diagnostic.js — Optional Diagnostic Sprint stratified sampler & triage summary] === */
import { state, caches, appHooks } from './state.js';
import { icon } from './icons.js';
import { $, escHtml, toast, shuffleArray } from './utils.js';
import { getDeckTopicTree } from './parser.js';
import { saveProgRecord } from './storage.js';
import { loadStudyPlan, ensureNodeMetaEntry, reconcileWriteOnceDoneAt } from './plan.js';
import { markSyncDirty, scheduleBackgroundSync } from './sync.js';
import { renderStudyPage } from './study-core.js';

function isGradableQuestion(q) {
  if (!q || q.type === 'theory' || q.type === 'short') return false;
  if (q.type === 'tf') return true;
  return Array.isArray(q.opts) && q.opts.length > 0;
}

function getDiagnosticScopeSecIds() {
  const mode = document.querySelector('input[name="diag-scope"]:checked')?.value || 'deck';
  if (mode === 'deck') return null; // Whole subject deck
  return new Set([...document.querySelectorAll('#diag-topics-list .diag-topic-cb:checked')].map(c => String(c.value)));
}

function getEligibleDiagnosticUnits(deck, prog, { secIds = null, unansweredOnly = true } = {}) {
  const seenQIds = new Set();
  const seenCaseIds = new Set();
  const units = [];
  const tree = getDeckTopicTree(deck);
  const getPrimaryNodeKey = q => {
    const qSecs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [String(q.sec)];
    for (const sid of qSecs) {
      const node = tree.nodeById.get(sid);
      if (node) return node.nodeKey;
    }
    return String(q.sec);
  };
  for (const q of (deck?.questions || [])) {
    if (q.type === 'theory' || seenQIds.has(q.id)) continue;
    const qSecs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [String(q.sec)];
    if (secIds && !qSecs.some(s => secIds.has(s))) continue;
    if (q.caseId) {
      if (seenCaseIds.has(q.caseId)) continue;
      seenCaseIds.add(q.caseId);
      const children = (caches.caseChildrenMap.get(q.caseId) || [q]).filter(c => !seenQIds.has(c.id));
      if (!children.length) continue;
      const eligibleKids = unansweredOnly ? children.filter(c => !prog?.answers?.[c.id]) : children;
      if (!eligibleKids.length) continue;
      // Keep full linked clinical case unit intact (never split mid-case)
      children.forEach(c => seenQIds.add(c.id));
      const caseVignette = caches.caseCardMap.get(q.caseId) || null;
      const hasMulti = children.some(c => !!c.multiSelect);
      units.push({
        type: 'case',
        caseId: q.caseId,
        caseQ: caseVignette,
        questions: children,
        isComplex: true,
        hasMulti,
        nodeKey: getPrimaryNodeKey(children[0])
      });
    } else {
      if (unansweredOnly && prog?.answers?.[q.id]) continue;
      seenQIds.add(q.id);
      units.push({
        type: 'single',
        questions: [q],
        isComplex: !!q.multiSelect,
        hasMulti: !!q.multiSelect,
        nodeKey: getPrimaryNodeKey(q)
      });
    }
  }
  return units;
}

function buildDiagnosticSprintUnits(eligibleUnits, targetCount, prioritizeComplex = true) {
  const limit = Math.max(1, Math.min(eligibleUnits.length, Math.round(Number(targetCount) || 1)));
  // Group eligible units by topic/subtopic nodeKey for stratified round-robin sampling
  const bucketMap = new Map();
  eligibleUnits.forEach(u => {
    let b = bucketMap.get(u.nodeKey);
    if (!b) { b = { complex: [], regular: [] }; bucketMap.set(u.nodeKey, b); }
    if (prioritizeComplex && u.isComplex) b.complex.push(u);
    else b.regular.push(u);
  });
  const keys = shuffleArray([...bucketMap.keys()]);
  const orderedBuckets = keys.map(k => {
    const b = bucketMap.get(k);
    return prioritizeComplex
      ? [...shuffleArray(b.complex), ...shuffleArray(b.regular)]
      : shuffleArray([...b.complex, ...b.regular]);
  });

  const picked = [];
  if (prioritizeComplex) {
    // Pass 1: pull prioritized clinical-case & multiSelect units round-robin across topics
    const complexQueues = keys.map(k => shuffleArray(bucketMap.get(k).complex));
    let added = true;
    while (picked.length < limit && added) {
      added = false;
      for (const cq of complexQueues) {
        if (cq.length && picked.length < limit) {
          picked.push(cq.shift());
          added = true;
        }
      }
    }
    // Pass 2: fill remaining slots evenly across all topics/subtopics with regular units
    const regularQueues = keys.map(k => shuffleArray(bucketMap.get(k).regular));
    added = true;
    while (picked.length < limit && added) {
      added = false;
      for (const rq of regularQueues) {
        if (rq.length && picked.length < limit) {
          picked.push(rq.shift());
          added = true;
        }
      }
    }
  } else {
    let added = true;
    while (picked.length < limit && added) {
      added = false;
      for (const q of orderedBuckets) {
        if (q.length && picked.length < limit) {
          picked.push(q.shift());
          added = true;
        }
      }
    }
  }
  return picked;
}

function updateDiagPoolHint(recalcPct = false) {
  if (!state.currentDeck) return;
  const secIds = getDiagnosticScopeSecIds();
  const unansweredOnly = !!$('diag-unanswered-only')?.checked;
  const units = getEligibleDiagnosticUnits(state.currentDeck, state.currentProg, { secIds, unansweredOnly });
  const totalQCount = units.reduce((s, u) => s + u.questions.length, 0);
  const hint = $('diag-avail-hint');
  if (hint) hint.textContent = `(Khả dụng: ${units.length} đơn vị · ${totalQCount} câu)`;
  if (recalcPct) {
    const activePctBtn = document.querySelector('#diag-pct-group button.active');
    const pct = Number(activePctBtn?.dataset.diagPct) || 30;
    const suggested = Math.max(1, Math.round(units.length * (pct / 100)));
    if ($('diag-count')) $('diag-count').value = String(Math.max(1, suggested));
  }
}

function startDiagnosticSprint() {
  if (!state.currentDeck) return;
  const secIds = getDiagnosticScopeSecIds();
  if (secIds && !secIds.size) { toast('Chọn ít nhất 1 chủ đề hoặc mục con để khảo sát'); return; }
  const unansweredOnly = !!$('diag-unanswered-only')?.checked;
  const prioComplex = !!$('diag-prio-complex')?.checked;
  const eligible = getEligibleDiagnosticUnits(state.currentDeck, state.currentProg, { secIds, unansweredOnly });
  if (!eligible.length) { toast('Không có câu hỏi khả dụng cho bộ lọc khảo sát này'); return; }

  const rawCount = Number($('diag-count')?.value) || Math.round(eligible.length * 0.3);
  const pickedUnits = buildDiagnosticSprintUnits(eligible, rawCount, prioComplex);
  const flatQuestions = [];
  pickedUnits.forEach(u => {
    if (u.caseQ) flatQuestions.push(u.caseQ);
    u.questions.forEach(q => flatQuestions.push(q));
  });
  const sampledQuestionIds = new Set(pickedUnits.flatMap(u => u.questions.map(q => q.id)));
  state.weakDrillScope = null;
  state.activeMode = 'diagnostic';
  state.activeTopicId = null;
  caches.activeFilters.clear();
  caches.activeTopicFilters.clear();
  caches.shuffledOptOrders.clear();
  appHooks.syncFilterCheckboxes();
  state.diagState = {
    units: pickedUnits,
    questions: flatQuestions,
    sampledQuestionIds,
    answeredInSprint: new Set(),
    finished: false,
    weakNodeKeys: []
  };
  appHooks.navigate('#study');
}

function finishDiagnosticSprint() {
  if (!state.diagState || !state.currentDeck || !state.currentProg) return;
  state.diagState.finished = true;
  $('exam-submit-btn')?.classList.add('hidden');

  const tree = state.currentDeckTree || getDeckTopicTree(state.currentDeck);
  const now = Date.now();
  const makeBucket = node => ({
    nodeKey: node.nodeKey,
    id: node.id,
    name: node.name,
    isSub: !!node.isSub,
    parentKey: node.parentKey || null,
    gradableTotal: 0,
    gradableOk: 0,
    nonGradable: 0,
    kg: 0, mf: 0, re: 0,
    children: []
  });
  const buckets = new Map();
  tree.mothers.forEach(m => {
    buckets.set(m.nodeKey, makeBucket(m));
    m.children.forEach(c => buckets.set(c.nodeKey, makeBucket(c)));
  });

  const sampledQs = [];
  state.diagState.units.forEach(u => u.questions.forEach(q => sampledQs.push(q)));
  const seenInNode = new Set();

  sampledQs.forEach(q => {
    const qSecs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [String(q.sec)];
    const hitNodes = new Set();
    qSecs.forEach(sid => {
      const node = tree.nodeById.get(sid);
      if (!node) return;
      hitNodes.add(node.nodeKey);
      if (node.parentKey) hitNodes.add(node.parentKey);
    });
    const ans = state.currentProg.answers[q.id];
    const tag = state.currentProg.tags[q.id] || '';
    const gradable = isGradableQuestion(q);

    hitNodes.forEach(nk => {
      const dedupe = `${nk}::${q.id}`;
      if (seenInNode.has(dedupe)) return;
      seenInNode.add(dedupe);
      const b = buckets.get(nk);
      if (!b) return;
      if (gradable) {
        b.gradableTotal++;
        if (ans && ans.ok) b.gradableOk++;
      } else {
        b.nonGradable++;
      }
      if (tag === 'kg') b.kg++;
      else if (tag === 'mf') b.mf++;
      else if (tag === 're') b.re++;
    });
  });

  const pctOf = b => b.gradableTotal > 0 ? Math.round((b.gradableOk / b.gradableTotal) * 100) : null;
  const tierOf = pct => {
    if (pct === null) return { cls: 'diag-tier-mid', label: 'Mảnh đề (short)' };
    if (pct >= 80) return { cls: 'diag-tier-pass', label: 'Đạt (≥80%)' };
    if (pct >= 60) return { cls: 'diag-tier-mid', label: 'Cần củng cố' };
    return { cls: 'diag-tier-weak', label: 'Cần học kỹ' };
  };

  const stampDiagPass = nodeKey => {
    const meta = ensureNodeMetaEntry(state.currentProg, nodeKey);
    meta.diagPassedAt = now;
    if (meta.manualStatus === 'active') meta.manualStatus = null;
    meta._ts = now;
  };

  const stampedKeys = [];
  const weakKeys = [];
  const rowsHtml = [];

  tree.mothers.forEach(m => {
    const mb = buckets.get(m.nodeKey);
    if (!mb || (mb.gradableTotal === 0 && mb.nonGradable === 0)) return;
    const sampledKids = m.children.map(c => buckets.get(c.nodeKey)).filter(cb => cb && (cb.gradableTotal > 0 || cb.nonGradable > 0));
    const mPct = pctOf(mb);
    const mTier = tierOf(mPct);

    let anyChildBelow60 = false;
    sampledKids.forEach(cb => {
      const cPct = pctOf(cb);
      if (cPct !== null && cPct >= 80) {
        stampDiagPass(cb.nodeKey);
        stampedKeys.push(cb.name);
      } else if (cPct !== null) {
        weakKeys.push(cb.nodeKey);
        if (cPct < 60) anyChildBelow60 = true;
      }
    });

    if (m.children.length === 0) {
      if (mPct !== null && mPct >= 80) {
        stampDiagPass(m.nodeKey);
        stampedKeys.push(m.name);
      } else if (mPct !== null) {
        weakKeys.push(m.nodeKey);
      }
    } else if (mPct !== null && mPct >= 80 && !anyChildBelow60) {
      stampDiagPass(m.nodeKey);
      stampedKeys.push(m.name);
    } else if (mPct !== null && mPct < 80 && sampledKids.length === 0) {
      weakKeys.push(m.nodeKey);
    }

    rowsHtml.push(`
      <tr>
        <td><strong>${escHtml(m.name)}</strong></td>
        <td>${mPct !== null ? `<strong>${mPct}%</strong> (${mb.gradableOk}/${mb.gradableTotal})` : '—'}${mb.nonGradable > 0 ? ` <span style="opacity:.7;">+${mb.nonGradable} short</span>` : ''}</td>
        <td>${mb.kg}/${mb.mf}/${mb.re}</td>
        <td><span class="diag-tier-pill ${mTier.cls}">${mTier.label}</span></td>
      </tr>
    `);
    sampledKids.forEach(cb => {
      const cPct = pctOf(cb);
      const cTier = tierOf(cPct);
      rowsHtml.push(`
        <tr class="diag-triage-sub">
          <td>↳ ${escHtml(cb.name)}</td>
          <td>${cPct !== null ? `${cPct}% (${cb.gradableOk}/${cb.gradableTotal})` : '—'}${cb.nonGradable > 0 ? ` <span style="opacity:.7;">+${cb.nonGradable} short</span>` : ''}</td>
          <td>${cb.kg}/${cb.mf}/${cb.re}</td>
          <td><span class="diag-tier-pill ${cTier.cls}">${cTier.label}</span></td>
        </tr>
      `);
    });
  });

  state.diagState.weakNodeKeys = [...new Set(weakKeys)];
  reconcileWriteOnceDoneAt(state.currentDeck, state.currentProg, loadStudyPlan());
  saveProgRecord(state.currentDeck.meta.id, state.currentProg, state.currentDeck);
  markSyncDirty();
  scheduleBackgroundSync();

  const totalGradable = sampledQs.filter(isGradableQuestion).length;
  const totalGradableOk = sampledQs.filter(q => isGradableQuestion(q) && state.currentProg.answers[q.id]?.ok).length;
  const overallPct = totalGradable > 0 ? Math.round((totalGradableOk / totalGradable) * 100) : 0;

  const sum = $('exam-summary');
  sum.innerHTML = `
    <h3>${icon('bolt', 'ic-lg')} Tóm tắt Khảo sát nhanh: ${totalGradableOk}/${totalGradable} câu (${overallPct}%)</h3>
    <div style="font-size:13px;color:var(--text-muted);margin-bottom:8px;">
      Đã lưu trực tiếp vào tiến độ chính.${stampedKeys.length ? ` Đã gắn <strong>diagPassedAt</strong> cho ${stampedKeys.length} mục đạt ≥80% (tự động hoàn thành khi sạch KG).` : ''}
    </div>
    <div style="overflow-x:auto;">
      <table class="diag-triage-table">
        <thead><tr><th>Chủ đề / Mục con</th><th>Độ chính xác</th><th>KG / MF / RE</th><th>Phân loại</th></tr></thead>
        <tbody>${rowsHtml.join('') || '<tr><td colspan="4">Chưa có dữ liệu phân loại</td></tr>'}</tbody>
      </table>
    </div>
    ${state.diagState.weakNodeKeys.length
      ? `<button type="button" id="diag-drill-weak-btn" class="diag-weak-drill-btn">Luyện sâu các phần yếu (Basic Study) →</button>`
      : `<div style="font-weight:700;color:var(--ok);">${icon('party', 'ic-lg')} Tất cả phần khảo sát đều đạt ≥ 80%!</div>`}
  `;
  sum.classList.remove('hidden');
  $('diag-drill-weak-btn')?.addEventListener('click', () => {
    const weakSet = new Set(state.diagState.weakNodeKeys);
    state.weakDrillScope = weakSet;
    state.diagState = null;
    state.activeMode = 'study';
    state.activeTopicId = null;
    caches.activeFilters = new Set(['unanswered']);
    caches.activeTopicFilters.clear();
    appHooks.syncFilterCheckboxes();
    renderStudyPage();
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toast('Đã hoàn tất khảo sát & cập nhật trạng thái chủ đề');
}

export {
  isGradableQuestion,
  getDiagnosticScopeSecIds,
  getEligibleDiagnosticUnits,
  buildDiagnosticSprintUnits,
  updateDiagPoolHint,
  startDiagnosticSprint,
  finishDiagnosticSprint
};
