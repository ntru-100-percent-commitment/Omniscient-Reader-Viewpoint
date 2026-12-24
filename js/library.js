/* === [js/library.js — Hash router, decks metadata refresh & Page 1 Library cards] === */
import { state, appHooks } from './state.js';
import { icon } from './icons.js';
import { $, escHtml, fmtDMY } from './utils.js';
import { idbGetAllDecks } from './storage.js';
import { loadStudyPlan, getLiveDeckStatSnapshot, getPaceMetricsFromStats, renderLibraryPaceCommandBar } from './plan.js';
import { updateUserPills, updateSyncHamsterPopup, fetchUsersList, renderUsersPage, syncDeckWithSupabase, renderCloudCatalog } from './sync.js';
import { selectDeck } from './ingest.js';
import { loadExamDraft } from './mock-history.js';

function navigate(hash) { if (location.hash === hash) handleRoute(); else location.hash = hash; }

async function handleRoute() {
  const h = location.hash || (state.activeUser ? '#library' : '#users');
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  appHooks.stopExamClock();
  appHooks.hideFloatHighlightBar();
  state.topicFilterGen++;
  state.pendingTopicFilterFn = null;
  if (!h.startsWith('#kg')) state.kgSession = null;
  if (h.startsWith('#users') || !state.activeUser) {
    clearTimeout(state.syncTimer);
    updateSyncHamsterPopup(false);
    document.body.classList.add('nb-surface');
    $('page-users').classList.add('active');
    renderUsersPage();
    fetchUsersList().then(renderUsersPage);
    return;
  }
  updateUserPills();
  if (h.startsWith('#kg')) {
    clearTimeout(state.syncTimer);
    updateSyncHamsterPopup(false);
    document.body.classList.remove('nb-surface');
    const ok = await appHooks.openKgBatchQueue({ deckId: null, returnHash: '#library', fromRoute: true });
    if (!ok) {
      navigate('#library');
    }
    return;
  }
  if (h.startsWith('#triage')) {
    clearTimeout(state.syncTimer);
    updateSyncHamsterPopup(false);
    document.body.classList.remove('nb-surface');
    const ok = await appHooks.openCoopTriagePage({ returnHash: '#library', fromRoute: true });
    if (!ok) {
      navigate('#library');
    }
    return;
  }
  if (h.startsWith('#dashboard')) {
    document.body.classList.remove('nb-surface');
    if (!state.currentDeck && state.allDecksMeta.length) await selectDeck(state.allDecksMeta[0].id);
    if (!state.currentDeck) { navigate('#library'); return; }
    $('page-dashboard').classList.add('active'); appHooks.renderDashboard();
    if (state.syncInFlight) updateSyncHamsterPopup(true);
    else if (state.syncDirty && state.activeUser && state.currentDeck && navigator.onLine) {
      syncDeckWithSupabase(state.currentDeck.meta.id, { silent: true });
    }
  } else if (h.startsWith('#study') || h.startsWith('#exam')) {
    clearTimeout(state.syncTimer);
    updateSyncHamsterPopup(false);
    document.body.classList.remove('nb-surface');
    if (h.startsWith('#exam') && !state.examState) {
      const draft = loadExamDraft(state.activeUser?.id);
      if (draft) {
        const ok = await appHooks.resumeExamFromDraft(draft);
        if (ok) return;
      }
      navigate(state.currentDeck ? '#dashboard' : '#library');
      return;
    }
    if (!state.currentDeck) { navigate('#library'); return; }
    $('page-study').classList.add('active'); appHooks.renderStudyPage();
  } else {
    updateSyncHamsterPopup(false);
    document.body.classList.add('nb-surface');
    $('page-library').classList.add('active');
    const libMetrics = getPaceMetricsFromStats();
    renderLibraryPaceCommandBar(libMetrics); renderLibrary(libMetrics); renderCloudCatalog();
    if (state.syncDirty && state.activeUser && state.currentDeck && navigator.onLine && !state.syncInFlight) {
      syncDeckWithSupabase(state.currentDeck.meta.id, { silent: true });
    }
  }
}

async function refreshDecksMeta() {
  const all = await idbGetAllDecks();
  state.allDecksMeta = all.map(d => ({
    id: d.meta.id, title: d.meta.title,
    count: d.questions.filter(q => q.type !== 'theory').length,
    sectionsCount: d.sections.length
  }));
  $('lib-goto-dash').classList.toggle('hidden', state.allDecksMeta.length === 0);
  $('open-merge-btn').classList.toggle('hidden', state.allDecksMeta.length === 0);
}

function selectDefaultLibHeatmapCell(todayKey) {
  const grid = $('lib-hm-grid');
  const detail = $('lib-hm-detail');
  if (!grid || !detail) return;
  const cells = [...grid.querySelectorAll('.hm-cell:not(.future)')];
  if (!cells.length) return;
  const todayCell = todayKey ? cells.find(c => c.dataset.day === todayKey) : null;
  let chosen = (todayCell && Number(todayCell.dataset.n) > 0) ? todayCell : null;
  if (!chosen) {
    for (let i = cells.length - 1; i >= 0; i--) {
      if (Number(cells[i].dataset.n) > 0) { chosen = cells[i]; break; }
    }
  }
  if (!chosen) chosen = todayCell || cells[cells.length - 1];
  grid.querySelectorAll('.hm-cell.selected').forEach(c => c.classList.remove('selected'));
  chosen.classList.add('selected');
  const n = Number(chosen.dataset.n) || 0;
  const ok = Number(chosen.dataset.ok) || 0;
  const srs = Number(chosen.dataset.srs) || 0;
  detail.textContent = `${fmtDMY(chosen.dataset.day)} · ${n} MCQs · ${n ? Math.round((ok / n) * 100) : 0}% · SRS ${srs}`;
}

function renderLibraryOverview(precomputed = null) {
  const hmPanel = $('lib-global-heatmap');
  if (!hmPanel) return;
  const m = precomputed || getPaceMetricsFromStats();
  const hmRes = appHooks.renderHeatmapInto(hmPanel, m.globalDailyMap, {
    pageOffset: state.libHmPageOffset,
    gridEl: $('lib-hm-grid'),
    streakEl: $('lib-hm-streak'),
    todayEl: $('lib-hm-today'),
    nextBtn: $('lib-hm-next')
  });
  selectDefaultLibHeatmapCell(m.todayKey);
  let activeDays = 0;
  m.globalDailyMap.forEach(v => { if (v && Number(v.n) > 0) activeDays++; });
  if ($('lib-hm-total')) $('lib-hm-total').textContent = String(m.globalTotalMcqs);
  if ($('lib-hm-streak')) $('lib-hm-streak').textContent = `${hmRes.streak}d`;
  if ($('lib-hm-days')) $('lib-hm-days').textContent = String(activeDays);
  if ($('lib-hm-today')) $('lib-hm-today').textContent = String(hmRes.todayN);

  if ($('lib-srs-due-num')) $('lib-srs-due-num').textContent = String(m.globalDueSrs);
  if ($('lib-srs-sub')) $('lib-srs-sub').textContent = `${m.globalSrsDailyUsed}/${m.plan.srsDailyBudget} today`;
  if ($('lib-kg-count-num')) $('lib-kg-count-num').textContent = String(m.globalKgCount);
  const libKgSub = $('lib-kg-sub');
  if (libKgSub) {
    if (m.globalKgCount > 0) {
      libKgSub.textContent = `${m.globalKgDeckCount} subjects`;
      libKgSub.classList.remove('hidden');
    } else {
      libKgSub.textContent = '';
      libKgSub.classList.add('hidden');
    }
  }
  if ($('lib-re-due-num')) $('lib-re-due-num').textContent = String(m.globalDueRe);
  const libReSub = $('lib-re-sub');
  if (libReSub) {
    if (m.globalReWaiting > 0) {
      libReSub.textContent = `${m.globalReWaiting} cooldown`;
      libReSub.classList.remove('hidden');
    } else {
      libReSub.textContent = '';
      libReSub.classList.add('hidden');
    }
  }
}

function renderLibrary(precomputed = null) {
  const m = precomputed || getPaceMetricsFromStats();
  renderLibraryOverview(m);
  const grid = $('deck-grid');
  if (!state.allDecksMeta.length) {
    grid.innerHTML = '<div class="nb-card nb-card-white"><div class="nb-card-meta">Chưa có bộ đề nào trong máy. Hãy tải từ Kho Online hoặc upload file ở trên.</div></div>';
    return;
  }
  const deckBg = ['nb-card-white', 'nb-card-p0', 'nb-card-p1', 'nb-card-p2', 'nb-card-p3', 'nb-card-p4'];
  grid.innerHTML = state.allDecksMeta.map((d, idx) => {
    const snap = m.deckSnaps?.get(d.id) || getLiveDeckStatSnapshot(d.id, m.plan);
    const doneT = snap ? snap.doneTopics : 0;
    const totT = snap ? snap.activeTotalTopics : d.sectionsCount;
    const pct = (snap && snap.total > 0) ? Math.round((snap.answered / snap.total) * 100) : 0;
    const due = snap ? snap.dueSrs : 0;
    const isExcl = !!(snap && snap.excludedFromGoal);
    const hasCustom = !!(snap && !isExcl && snap.hasOverrides);
    return `
    <div class="nb-card ${deckBg[idx % deckBg.length]}${isExcl ? ' nb-card-excluded' : ''}">
      <div class="nb-card-top">
        <span class="nb-pill-tag">DISK #${String(idx + 1).padStart(2, '0')}</span>
        <span class="nb-card-meta">${d.sectionsCount} CHỦ ĐỀ</span>
      </div>
      <h3 class="nb-card-title">${escHtml(d.title)}</h3>
      <div class="nb-card-meta">${d.count} CÂU HỎI · LƯU OFFLINE</div>
      <div class="deck-stat-pills">
        ${isExcl ? `<span class="deck-stat-pill excluded-pill">Ngoài mục tiêu BSNT</span>` : ''}
        ${hasCustom ? `<span class="deck-stat-pill custom-plan-pill">${icon('settings', 'ic-sm')} Kế hoạch riêng</span>` : ''}
        <span class="deck-stat-pill${!isExcl && totT > 0 && doneT >= totT ? ' done-ok' : ''}">${doneT}/${totT} chủ đề</span>
        <span class="deck-stat-pill">${pct}% câu</span>
        ${due > 0 ? `<span class="deck-stat-pill srs-due">${icon('srs-repeat', 'ic-sm')} ${due} SRS</span>` : ''}
      </div>
      <div class="nb-card-foot">
        <button class="nb-btn nb-btn-primary nb-btn-sm" style="flex:1;" data-open-deck="${escHtml(d.id)}">MỞ →</button>
        <button class="nb-btn nb-btn-sm${isExcl ? ' nb-btn-cyan' : ''}" data-toggle-exclude-deck="${escHtml(d.id)}">${isExcl ? 'ĐƯA VÀO BSNT' : 'BỎ QUA'}</button>
        <button class="nb-btn nb-btn-sm" data-rename-deck="${escHtml(d.id)}">ĐỔI TÊN</button>
        <button class="nb-btn nb-btn-danger nb-btn-sm" data-del-deck="${escHtml(d.id)}">XÓA</button>
      </div>
    </div>
  `;
  }).join('');
}

export {
  navigate,
  handleRoute,
  refreshDecksMeta,
  renderLibraryOverview,
  renderLibrary
};
