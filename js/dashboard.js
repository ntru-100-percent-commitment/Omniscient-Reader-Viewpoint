/* === [js/dashboard.js — Page 2 Dashboard, topic tree rows/checkboxes, mock test launcher & heatmap] === */
import { HM_WEEKS, lsKey } from './config.js';
import { icon } from './icons.js';
import { state, caches, appHooks } from './state.js';
import { $, escHtml, normVN, toDateKey, fmtDMY, toast, shuffleArray, sortBilingual, showConfirmDialog } from './utils.js';
import { sortContentTags, getContentTagVariant, getQuestionContentTags } from './parser.js';
import { getStudyDayDate } from './clock.js';
import { loadProg, sumDayEntry, getDueSrsIds, getDueSrsIdsSorted, getSrsDailyUsed } from './storage.js';
import { loadStudyPlan, resolveDeckPlan, getNodeMetaEntry, computeNodeStatus, aggregateDeckTopicCounters, renderDashboardPaceStrip } from './plan.js';
import { updateDiagPoolHint } from './diagnostic.js';
import { clearVirtualSession } from './virtual-session.js';
import { loadExamDraft, saveExamDraft, clearExamDraft, hydrateExamUnitsFromDraft, renderExamResumeBanner, renderExamHistoryPanel, fmtExamMMSS } from './mock-history.js';

function getAggregatedDailyMap() {
  const agg = new Map();
  const deckIds = state.hmScope === 'deck' && state.currentDeck ? [state.currentDeck.meta.id] : state.allDecksMeta.map(d => d.id);
  deckIds.forEach(id => {
    const p = (state.currentDeck && id === state.currentDeck.meta.id) ? state.currentProg : loadProg(id);
    Object.keys(p.daily || {}).forEach(day => {
      const s = sumDayEntry(p.daily[day]), cur = agg.get(day) || { n: 0, ok: 0, srs: 0 };
      cur.n += s.n; cur.ok += s.ok; cur.srs += s.srs; agg.set(day, cur);
    });
  });
  return agg;
}

function calcStreak(agg) {
  let streak = 0; const d = getStudyDayDate(Date.now());
  if (!(agg.get(toDateKey(d))?.n > 0)) d.setDate(d.getDate() - 1);
  while ((agg.get(toDateKey(d))?.n || 0) > 0) { streak++; d.setDate(d.getDate() - 1); }
  return streak;
}

function renderHeatmapInto(containerEl, dailyMap, opts = {}) {
  if (!containerEl) return { streak: 0, todayN: 0, rangeLbl: '' };
  const agg = dailyMap instanceof Map ? dailyMap : new Map();
  const pageOffset = Number.isFinite(Number(opts.pageOffset)) ? Number(opts.pageOffset) : 0;
  const weeks = Number.isFinite(Number(opts.weeks)) ? Number(opts.weeks) : HM_WEEKS;
  const today = getStudyDayDate(Date.now());
  const streak = calcStreak(agg);
  const todayN = agg.get(toDateKey(today))?.n || 0;

  const dayOfWeek = (today.getDay() + 6) % 7;
  const endSunday = new Date(today);
  endSunday.setDate(today.getDate() + (6 - dayOfWeek) + (pageOffset * weeks * 7));
  const startMonday = new Date(endSunday);
  startMonday.setDate(endSunday.getDate() - (weeks * 7 - 1));
  const rangeLbl = `${fmtDMY(toDateKey(startMonday))} – ${fmtDMY(toDateKey(endSunday))}`;

  const grid = opts.gridEl || containerEl.querySelector('.hm-grid') || containerEl;
  const frag = document.createDocumentFragment();
  const cur = new Date(startMonday);
  for (let i = 0; i < weeks * 7; i++) {
    const key = toDateKey(cur), isFuture = cur > today, st = agg.get(key) || { n: 0, ok: 0, srs: 0 };
    let lv = '';
    if (st.n >= 100) lv = 'lv4'; else if (st.n >= 50) lv = 'lv3'; else if (st.n >= 20) lv = 'lv2'; else if (st.n >= 1) lv = 'lv1';
    const cell = document.createElement('div');
    cell.className = `hm-cell ${lv}${isFuture ? ' future' : ''}`;
    cell.dataset.day = key; cell.dataset.n = st.n; cell.dataset.ok = st.ok; cell.dataset.srs = st.srs;
    frag.appendChild(cell); cur.setDate(cur.getDate() + 1);
  }
  grid.innerHTML = '';
  grid.appendChild(frag);

  if (opts.streakEl) opts.streakEl.textContent = streak;
  if (opts.todayEl) opts.todayEl.textContent = todayN;
  if (opts.rangeEl) opts.rangeEl.textContent = rangeLbl;
  if (opts.nextBtn) opts.nextBtn.disabled = pageOffset >= 0;
  return { streak, todayN, rangeLbl };
}

function renderHeatmap() {
  const agg = getAggregatedDailyMap();
  renderHeatmapInto($('heatmap-panel'), agg, {
    pageOffset: state.hmPageOffset,
    gridEl: $('hm-grid'),
    streakEl: $('hm-streak'),
    todayEl: $('hm-today'),
    rangeEl: $('hm-range-lbl'),
    nextBtn: $('hm-next')
  });
}

function renderDashboard() {
  $('deck-switcher').innerHTML = state.allDecksMeta.map((d, idx) => `
    <button class="deck-pill ${d.id === state.currentDeck.meta.id ? 'active' : ''}" data-switch-deck="${escHtml(d.id)}" data-shell="${idx % 4}">
      <span class="fp-shutter"><span class="mono-tag" style="font-size:8px;opacity:.75;">MF2-ED</span><span class="fp-shutter-win"></span></span>
      <span class="fp-label">
        <span class="fp-title">${escHtml(d.title)}</span>
        <span class="fp-count">· ${d.count} câu</span>
        <span class="fp-stripes"></span>
      </span>
    </button>
  `).join('') + `<button class="deck-pill add-disk-btn" id="dash-add-new">+ Nạp file mới</button>`;

  const globalPlan = loadStudyPlan();
  const plan = resolveDeckPlan(globalPlan, state.currentProg?.deckPlan);
  const agg = aggregateDeckTopicCounters(state.currentDeck, state.currentProg);
  state.currentDeckTree = agg.tree;
  const { hasSubTopics, mothers } = state.currentDeckTree;
  $('dash-deck-title').textContent = state.currentDeck.meta.title;
  const subTotal = mothers.reduce((s, m) => s + m.children.length, 0);
  $('dash-deck-meta').textContent = hasSubTopics
    ? `${agg.total} câu hỏi · ${mothers.length} chủ đề mẹ · ${subTotal} chủ đề con`
    : `${agg.total} câu hỏi · ${mothers.length} chủ đề`;
  const dueSrsCount = getDueSrsIds().length;
  const srsUsed = getSrsDailyUsed(state.currentProg);
  $('srs-due-num').textContent = dueSrsCount;
  if ($('dash-srs-sub')) {
    $('dash-srs-sub').textContent = `${srsUsed}/${plan.srsDailyBudget} today`;
  }
  if ($('kg-due-num')) $('kg-due-num').textContent = agg.kgCount;
  const dashKgSub = $('dash-kg-sub');
  if (dashKgSub) {
    if (agg.kgCount > 0) {
      dashKgSub.textContent = '1 subject';
      dashKgSub.classList.remove('hidden');
    } else {
      dashKgSub.textContent = '';
      dashKgSub.classList.add('hidden');
    }
  }
  if ($('re-due-num')) $('re-due-num').textContent = agg.dueRe;
  const reWaiting = Math.max(0, (agg.reDueMeta?.length || agg.reCount) - agg.dueRe);
  const dashReSub = $('dash-re-sub');
  if (dashReSub) {
    if (reWaiting > 0) {
      dashReSub.textContent = `${reWaiting} cooldown`;
      dashReSub.classList.remove('hidden');
    } else {
      dashReSub.textContent = '';
      dashReSub.classList.add('hidden');
    }
  }
  $('stage-total-lbl').textContent = `${mothers.length} STAGES`;
  $('topic-tree-actions').classList.toggle('hidden', !hasSubTopics);

  renderDashboardPaceStrip();

  const calcStats = node => {
    const st = agg.countersByKey.get(node.nodeKey) || { total: 0, answered: 0, ok: 0, kgCount: 0, reCount: 0, mfCount: 0, dueSrs: 0, totalAttempts: 0, tagCounts: new Map() };
    const denom = st.total || 1;
    return {
      count: st.total,
      answered: st.answered,
      ok: st.ok,
      kgCount: st.kgCount,
      dueSrs: st.dueSrs,
      tagCounts: st.tagCounts || new Map(),
      pctDone: Math.round((st.answered / denom) * 100),
      pctOk: st.answered ? Math.round((st.ok / st.answered) * 100) : 0,
      avgRep: st.answered ? (st.totalAttempts / st.answered).toFixed(1) : '0.0',
      raw: st
    };
  };

  const renderTopicTagStrip = (tagCounts, secId) => {
    if (!tagCounts || tagCounts.size === 0) return '';
    const ordered = sortContentTags(tagCounts.keys());
    const pills = ordered.map(t => {
      const cnt = tagCounts.get(t) || 0;
      const variant = getContentTagVariant(t);
      return `<button type="button" class="ctag-pill ctag-${variant}" data-open-topic-tag="${escHtml(secId)}" data-tag-value="${escHtml(t)}" title="Học mục này lọc theo nhãn ${escHtml(t)} (${cnt} câu)"><span class="ctag-name">${escHtml(t)}</span><span class="ctag-cnt">${cnt}</span></button>`;
    }).join('');
    return `<div class="topic-tag-strip">${pills}</div>`;
  };

  $('topic-list').innerHTML = mothers.map((m, idx) => {
    const st = calcStats(m);
    const hasKids = m.children.length > 0;
    const isOpen = hasKids && caches.expandedMotherIds.has(m.id);
    const childStatusPairs = hasKids ? m.children.map(c => {
      const cst = calcStats(c);
      const cMeta = getNodeMetaEntry(state.currentProg, c.nodeKey);
      const cRes = computeNodeStatus(cst.raw, cMeta, plan, null);
      return { node: c, cst, cMeta, cRes };
    }) : [];
    const mMeta = getNodeMetaEntry(state.currentProg, m.nodeKey);
    const mRes = computeNodeStatus(st.raw, mMeta, plan, hasKids ? childStatusPairs.map(x => x.cRes) : null);

    const kidsHtml = hasKids ? `
      <div class="sub-topic-list${isOpen ? '' : ' hidden'}" data-sub-list="${escHtml(m.id)}">
        ${childStatusPairs.map(({ node: c, cst, cRes }) => {
          const rowCls = cRes.isSkipped ? ' is-skipped' : (cRes.isDone ? ' is-done' : '');
          const stateBadges = [
            cRes.isSkipped ? `<span class="topic-badge topic-badge-skip">BỎ QUA</span>` : '',
            cRes.isDone && cRes.isAuto ? `<span class="topic-badge topic-badge-auto">AUTO</span>` : '',
            cRes.diagPass ? `<span class="topic-badge topic-badge-diag">${icon('bolt', 'ic-sm')} ĐẠT KS</span>` : '',
            cst.kgCount > 0 ? `<span class="topic-badge topic-badge-kg" title="${cst.kgCount} Knowledge Gap">${cst.kgCount}</span>` : '',
            cst.dueSrs > 0 ? `<span class="topic-badge topic-badge-srs" title="${cst.dueSrs} SRS đến hạn">${cst.dueSrs}</span>` : ''
          ].filter(Boolean).join('');
          const cTagStrip = renderTopicTagStrip(cst.tagCounts, c.id);
          return `
            <div class="sub-topic-item${rowCls}${cTagStrip ? ' has-ctags' : ''}" data-open-topic="${escHtml(c.id)}">
              <div class="topic-item-row">
                <div style="min-width:0;flex:1;">
                  <div class="sub-topic-name" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span>${escHtml(c.name)}</span>
                    ${stateBadges}
                  </div>
                  <div class="topic-stats">
                    <span>${cst.count} câu</span>
                    <span>Hoàn thành: <strong>${cst.pctDone}%</strong></span>
                    <span>Chính xác: <strong>${cst.pctOk}%</strong></span>
                    <span>Lặp lại: <strong>${cst.avgRep}x</strong></span>
                  </div>
                </div>
                <div class="topic-right-controls" data-no-open="1">
                  <label class="topic-done-cb-wrap" title="Đánh dấu đã hoàn thành mục con">
                    <input type="checkbox" class="topic-done-cb" data-node-key="${escHtml(c.nodeKey)}"${cRes.isDone ? ' checked' : ''}${cRes.isSkipped ? ' disabled' : ''}>
                    <span class="topic-done-lbl">Đã xong</span>
                  </label>
                  <button type="button" class="topic-skip-btn${cRes.isSkipped ? ' active' : ''}" data-skip-node="${escHtml(c.nodeKey)}" title="${cRes.isSkipped ? 'Khôi phục mục con này' : 'Bỏ qua mục con này'}">${cRes.isSkipped ? '↺' : 'Bỏ qua'}</button>
                  <span class="stage-go mono-tag">→</span>
                </div>
              </div>
              ${cTagStrip}
            </div>
          `;
        }).join('')}
      </div>
    ` : '';

    const mRowCls = mRes.isSkipped ? ' is-skipped' : (mRes.isDone ? ' is-done' : '');
    const mBadges = [
      hasKids ? `<span class="topic-badge topic-badge-rollup">${mRes.doneKids || 0}/${mRes.activeKidsTotal || 0} mục nhỏ</span>` : '',
      mRes.isSkipped ? `<span class="topic-badge topic-badge-skip">BỎ QUA</span>` : '',
      mRes.isDone && mRes.isAuto ? `<span class="topic-badge topic-badge-auto">AUTO</span>` : '',
      mRes.diagPass ? `<span class="topic-badge topic-badge-diag">${icon('bolt', 'ic-sm')} ĐẠT KS</span>` : '',
      st.kgCount > 0 ? `<span class="topic-badge topic-badge-kg" title="${st.kgCount} Knowledge Gap">${st.kgCount}</span>` : '',
      st.dueSrs > 0 ? `<span class="topic-badge topic-badge-srs" title="${st.dueSrs} SRS đến hạn">${st.dueSrs}</span>` : ''
    ].filter(Boolean).join('');
    const mTagStrip = renderTopicTagStrip(st.tagCounts, m.id);

    return `
      <div class="topic-group-wrap">
        <div class="topic-item${mRowCls}${mTagStrip ? ' has-ctags' : ''}" data-open-topic="${escHtml(m.id)}">
          <div class="topic-item-row">
            <div class="topic-left">
              ${hasKids ? `<button type="button" class="topic-toggle-btn" data-toggle-mother="${escHtml(m.id)}" aria-expanded="${isOpen ? 'true' : 'false'}" title="${isOpen ? 'Thu gọn chủ đề con' : 'Mở rộng chủ đề con'}">${isOpen ? '▾' : '▸'}</button>` : ''}
              <div style="min-width:0;flex:1;">
                <div class="topic-name" style="flex-wrap:wrap;gap:6px;">
                  <span class="stage-num mono-tag">STG ${String(idx + 1).padStart(2, '0')}</span>
                  <span>${escHtml(m.name)}</span>
                  ${mBadges}
                </div>
                <div class="topic-stats">
                  <span>${st.count} câu${hasKids ? ` · ${m.children.length} mục con` : ''}</span>
                  <span>Hoàn thành: <strong>${st.pctDone}%</strong></span>
                  <span>Chính xác: <strong>${st.pctOk}%</strong></span>
                  <span>Lặp lại: <strong>${st.avgRep}x</strong></span>
                </div>
              </div>
            </div>
            <div class="topic-right-controls" data-no-open="1">
              <label class="topic-done-cb-wrap" title="Đánh dấu đã hoàn thành chủ đề">
                <input type="checkbox" class="topic-done-cb" data-node-key="${escHtml(m.nodeKey)}"${mRes.isDone ? ' checked' : ''}${mRes.isSkipped ? ' disabled' : ''}>
                <span class="topic-done-lbl">Đã xong</span>
              </label>
              <button type="button" class="topic-skip-btn${mRes.isSkipped ? ' active' : ''}" data-skip-node="${escHtml(m.nodeKey)}" title="${mRes.isSkipped ? 'Khôi phục chủ đề này' : 'Bỏ qua chủ đề này'}">${mRes.isSkipped ? '↺' : 'Bỏ qua'}</button>
              <span class="stage-go mono-tag">→</span>
            </div>
          </div>
          ${mTagStrip}
        </div>
        ${kidsHtml}
      </div>
    `;
  }).join('');

  // Render content-tag pills (NTRU / CCHN / ...) at the top of "Tạo Đề Thi Thử"
  const deckTagCounts = agg.deckTagCounts || new Map();
  const orderedDeckTags = sortContentTags(deckTagCounts.keys());
  const validDeckTagNorms = new Set(orderedDeckTags.map(t => normVN(t)));
  for (const k of [...caches.examContentTags]) {
    if (!validDeckTagNorms.has(k)) caches.examContentTags.delete(k);
  }
  const examCtagWrap = $('exam-ctag-wrap');
  const examCtagPills = $('exam-ctag-pills');
  if (examCtagWrap && examCtagPills) {
    if (orderedDeckTags.length > 0) {
      examCtagWrap.classList.remove('hidden');
      const allActive = caches.examContentTags.size === 0;
      examCtagPills.innerHTML = `<button type="button" class="ctag-pill ctag-all${allActive ? ' active' : ''}" data-exam-ctag="__all__"><span class="ctag-name">Tất cả</span><span class="ctag-cnt">${agg.total}</span></button>` +
        orderedDeckTags.map(t => {
          const cnt = deckTagCounts.get(t) || 0;
          const variant = getContentTagVariant(t);
          const normKey = normVN(t);
          const isActive = caches.examContentTags.has(normKey);
          return `<button type="button" class="ctag-pill ctag-${variant}${isActive ? ' active' : ''}" data-exam-ctag="${escHtml(normKey)}" aria-pressed="${isActive ? 'true' : 'false'}"><span class="ctag-name">${escHtml(t)}</span><span class="ctag-cnt">${cnt}</span></button>`;
        }).join('');
    } else {
      examCtagWrap.classList.add('hidden');
      examCtagPills.innerHTML = '';
    }
  }

  if (hasSubTopics) {
    const treeCbHtml = clsPrefix => mothers.map(m => {
      if (m.children.length > 0) {
        const directSec = !m.isVirtual ? `<input type="checkbox" class="${clsPrefix}-topic-cb hidden" value="${escHtml(m.id)}" data-${clsPrefix}-mother="${escHtml(m.id)}" checked>` : '';
        return `
          <label style="font-weight:600;"><input type="checkbox" class="${clsPrefix}-mother-cb" data-mother-id="${escHtml(m.id)}" checked>${directSec} ${escHtml(m.name)}</label>
          ${m.children.map(c => `<label class="${clsPrefix}-sub-lbl"><input type="checkbox" class="${clsPrefix}-topic-cb" value="${escHtml(c.id)}" data-${clsPrefix}-mother="${escHtml(m.id)}" checked> ${escHtml(c.name)}</label>`).join('')}
        `;
      }
      return `<label style="font-weight:600;"><input type="checkbox" class="${clsPrefix}-topic-cb" value="${escHtml(m.id)}" checked> ${escHtml(m.name)}</label>`;
    }).join('');
    $('exam-topics-list').innerHTML = treeCbHtml('ex');
    $('diag-topics-list').innerHTML = treeCbHtml('diag');
  } else {
    $('exam-topics-list').innerHTML = mothers.map(sec => `
      <label><input type="checkbox" class="ex-topic-cb" value="${escHtml(sec.id)}" checked> ${escHtml(sec.name)}</label>
    `).join('');
    $('diag-topics-list').innerHTML = mothers.map(sec => `
      <label><input type="checkbox" class="diag-topic-cb" value="${escHtml(sec.id)}" checked> ${escHtml(sec.name)}</label>
    `).join('');
  }

  const lastCount = localStorage.getItem(lsKey('exam_count'));
  if (lastCount) $('ex-count').value = lastCount;
  updateExamPoolHint();
  updateDiagPoolHint();
  const activeDraft = loadExamDraft(state.activeUser?.id, state.currentDeck?.meta?.id);
  renderExamResumeBanner($('dash-exam-resume'), activeDraft, {
    onResume: d => resumeExamFromDraft(d),
    onDiscard: async d => {
      const ok = await showConfirmDialog('Hủy bài thi đang làm dở', 'Xóa bản nháp bài thi hiện tại? Hành động này không thể hoàn tác.', 'Hủy bài', true);
      if (!ok) return;
      clearExamDraft(state.activeUser?.id, d.deckId);
      if (state.examState && !state.examState.submitted) state.examState = null;
      renderDashboard();
      toast('Đã hủy bài thi đang làm dở');
    }
  });
  renderExamHistoryPanel($('dash-exam-history'), state.currentProg?.examHistory || []);
  renderHeatmap();
}

function getExamUnits() {
  const checkedSecs = new Set([...document.querySelectorAll('.ex-topic-cb:checked')].map(c => String(c.value)));
  const checkedTags = new Set([...document.querySelectorAll('.ex-tag-cb:checked')].map(c => c.value));
  const useContentTags = caches.examContentTags.size > 0;
  const matchesContentTag = q => {
    if (!useContentTags) return true;
    const ctags = getQuestionContentTags(q);
    return ctags.some(t => caches.examContentTags.has(normVN(t)));
  };
  const seenQIds = new Set();
  const seenCaseIds = new Set();
  const units = [];
  for (const q of state.currentDeck.questions) {
    if (q.type === 'theory' || seenQIds.has(q.id)) continue;
    const inSec = (q.secs || [String(q.sec)]).some(s => checkedSecs.has(String(s)));
    if (!inSec) continue;
    if (!checkedTags.has(state.currentProg.tags[q.id] || 'untagged')) continue;
    if (!matchesContentTag(q)) continue;
    if (q.caseId) {
      if (seenCaseIds.has(q.caseId)) continue;
      seenCaseIds.add(q.caseId);
      const children = (caches.caseChildrenMap.get(q.caseId) || [q]).filter(c => !seenQIds.has(c.id) && matchesContentTag(c));
      if (!children.length) continue;
      children.forEach(c => seenQIds.add(c.id));
      units.push({ type: 'case', caseId: q.caseId, questions: children });
    } else {
      seenQIds.add(q.id);
      units.push({ type: 'single', questions: [q] });
    }
  }
  return units;
}

function updateExamPoolHint() { $('ex-avail-hint').textContent = `(Khả dụng: ${getExamUnits().length} câu)`; }

function startStudyTopic(secId, prefilterTag = null) {
  clearVirtualSession();
  caches.srsSessionBase.clear(); caches.srsSessionCounted.clear();
  state.weakDrillScope = null; state.diagState = null; state.activeMode = 'study'; state.activeTopicId = String(secId); caches.activeFilters.clear(); caches.activeTopicFilters.clear(); caches.shuffledOptOrders.clear();
  if (prefilterTag) {
    caches.activeTopicFilters.set('ctag', new Set([normVN(prefilterTag)]));
  }
  appHooks.syncFilterCheckboxes(); appHooks.navigate('#study');
}

function startSrsMode() {
  clearVirtualSession();
  const allDueIds = getDueSrsIdsSorted(state.currentDeck, state.currentProg);
  if (!allDueIds.length) { toast('Không có câu Memory failure nào đến hạn hôm nay'); return; }
  const effPlan = resolveDeckPlan(loadStudyPlan(), state.currentProg?.deckPlan);
  const budget = Math.max(1, Number(effPlan.srsDailyBudget) || 80);
  const usedToday = getSrsDailyUsed(state.currentProg);
  const remaining = Math.max(0, budget - usedToday);
  const sessionCap = remaining > 0 ? remaining : budget;
  const pickedIds = allDueIds.slice(0, sessionCap);
  const backlogItems = allDueIds.slice(sessionCap);
  const qById = new Map(state.currentDeck.questions.map(q => [q.id, q]));
  const questions = pickedIds.map(id => qById.get(id)).filter(Boolean);
  if (!questions.length) { toast('Không có câu Memory failure nào đến hạn hôm nay'); return; }
  if (allDueIds.length > questions.length) {
    toast(`${questions.length}/${allDueIds.length} thẻ đến hạn (ưu tiên dễ quên nhất)`);
  }
  caches.srsSessionBase.clear(); caches.srsSessionCounted.clear();
  state.weakDrillScope = null; state.diagState = null; state.activeMode = 'srs'; state.activeTopicId = null; caches.activeFilters.clear(); caches.activeTopicFilters.clear(); caches.shuffledOptOrders.clear(); appHooks.syncFilterCheckboxes();
  state.srsState = {
    questions,
    totalDue: allDueIds.length,
    budget,
    returnHash: '#dashboard',
    backlogItems,
    answers: new Map(),
    elims: new Map(),
    ratings: new Map(),
    manualRatings: new Set(),
    completionShownForCount: -1,
    quotaPopupShown: remaining === 0
  };
  appHooks.navigate('#study');
}

async function resumeExamFromDraft(draft) {
  if (!draft || !draft.deckId) return false;
  clearVirtualSession();
  if (!state.currentDeck || String(state.currentDeck.meta?.id) !== String(draft.deckId)) {
    await appHooks.selectDeck(draft.deckId);
  }
  if (!state.currentDeck || String(state.currentDeck.meta?.id) !== String(draft.deckId)) {
    toast('Không tìm thấy bộ đề của bài thi đang làm dở');
    return false;
  }
  caches.srsSessionBase.clear(); caches.srsSessionCounted.clear();
  caches.activeFilters.clear(); caches.activeTopicFilters.clear(); caches.shuffledOptOrders.clear();
  appHooks.syncFilterCheckboxes();
  const { units, questions } = hydrateExamUnitsFromDraft(state.currentDeck, draft.unitSpec, draft.optOrders);
  if (!units.length) {
    clearExamDraft(state.activeUser?.id, draft.deckId);
    toast('Bản nháp bài thi không còn câu hỏi hợp lệ');
    return false;
  }
  const qIdMap = new Map(questions.map(q => [String(q.id), q.id]));
  const answers = new Map();
  if (draft.answers && typeof draft.answers === 'object') {
    Object.keys(draft.answers).forEach(k => {
      const realId = qIdMap.get(String(k));
      if (realId !== undefined) answers.set(realId, draft.answers[k]);
    });
  }
  const elims = new Map();
  if (draft.elims && typeof draft.elims === 'object') {
    Object.keys(draft.elims).forEach(k => {
      const realId = qIdMap.get(String(k));
      if (realId !== undefined && Array.isArray(draft.elims[k])) elims.set(realId, draft.elims[k].slice());
    });
  }
  const mode = draft.clockMode || (draft.durationSec > 0 ? 'countdown' : 'stopwatch');
  const limitSec = mode === 'countdown' ? Math.max(0, Number(draft.durationSec) || 0) : 0;
  const prevElapsed = Number.isFinite(draft.elapsedSec)
    ? Math.max(0, Math.floor(draft.elapsedSec))
    : (limitSec > 0 && Number.isFinite(draft.remainingSec) ? Math.max(0, limitSec - draft.remainingSec) : 0);
  const startTime = Date.now() - prevElapsed * 1000;
  state.weakDrillScope = null; state.diagState = null; state.activeMode = 'exam'; state.activeTopicId = null;
  state.examState = { units, questions, answers, elims, startTime, elapsedSec: prevElapsed, mode, limitSec, timerId: null, submitted: false };
  appHooks.navigate('#exam');
  const remToast = mode === 'countdown'
    ? `còn ${fmtExamMMSS(Math.max(0, limitSec - prevElapsed))}`
    : `đã làm ${fmtExamMMSS(prevElapsed)}`;
  toast(`Đã khôi phục bài thi · ${remToast}`);
  return true;
}

async function startExamMode() {
  clearVirtualSession();
  const existingDraft = loadExamDraft(state.activeUser?.id, state.currentDeck?.meta?.id);
  if (existingDraft) {
    const ok = await showConfirmDialog(
      'Bắt đầu bài thi mới',
      'Đang có bài thi làm dở. Bắt đầu bài mới sẽ xóa bài cũ?',
      'Bắt đầu mới',
      true
    );
    if (!ok) return;
    clearExamDraft(state.activeUser?.id, state.currentDeck?.meta?.id);
  }
  const units = getExamUnits();
  if (!units.length) { toast('Không có câu hỏi nào khớp bộ lọc'); return; }
  const count = Math.min(units.length, Math.max(1, Number($('ex-count').value) || 50));
  localStorage.setItem(lsKey('exam_count'), String(count));
  const pickedUnits = shuffleArray(units).slice(0, count);
  const questions = pickedUnits.flatMap(u => u.questions);
  const clockMode = $('ex-clock-mode').value;
  const limitSec = clockMode === 'countdown' ? (Math.max(1, Number($('ex-countdown-min').value) || 45) * 60) : 0;
  caches.srsSessionBase.clear(); caches.srsSessionCounted.clear();
  state.weakDrillScope = null; state.diagState = null; state.activeMode = 'exam'; state.activeTopicId = null; caches.activeFilters.clear(); caches.activeTopicFilters.clear(); caches.shuffledOptOrders.clear(); appHooks.syncFilterCheckboxes();
  state.examState = { units: pickedUnits, questions, answers: new Map(), elims: new Map(), startTime: Date.now(), elapsedSec: 0, mode: clockMode, limitSec, timerId: null, submitted: false };
  saveExamDraft(state.activeUser?.id, state.currentDeck, state.examState);
  appHooks.navigate('#exam');
}

export {
  getAggregatedDailyMap,
  calcStreak,
  renderHeatmapInto,
  renderHeatmap,
  renderDashboard,
  getExamUnits,
  updateExamPoolHint,
  startStudyTopic,
  startSrsMode,
  resumeExamFromDraft,
  startExamMode
};
