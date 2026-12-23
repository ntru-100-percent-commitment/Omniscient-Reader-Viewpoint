/* === [js/virtual-session.js — Composite Cross-Deck Virtual Session Engine (SRS Global & Blind RE Queue)] === */
import { DEVICE_ID } from './config.js';
import { state, caches, appHooks } from './state.js';
import { toast } from './utils.js';
import { getStudyDayKey } from './clock.js';
import { sortDueItemsLowestRetrievability } from './fsrs.js';
import { isReCardDue, gradeReColdAnswer, interleaveReCandidates } from './re-queue.js';
import { idbGetDeck, loadProgAsync, progressStoreKey, saveProgRecord, getGlobalSrsDailyUsed, scheduleSaveProg, markDeckCloudDirty } from './storage.js';
import { loadStudyPlan, resolveDeckPlan } from './plan.js';

function cloneSafe(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(val); } catch {}
  }
  return JSON.parse(JSON.stringify(val));
}

function stableJson(val) {
  try { return JSON.stringify(val); } catch { return ''; }
}

export function isVirtualSession() {
  return Boolean(state.virtualSession && state.currentDeck?.isVirtual);
}

export function makeVirtualKey(deckId, qId) {
  return `${deckId}::${qId}`;
}

export function getVirtualMeta(vKey) {
  if (!state.virtualSession?.metaByVKey) return null;
  return state.virtualSession.metaByVKey.get(String(vKey)) || null;
}

function buildTopicLabel(deck, realQ) {
  const deckName = deck?.meta?.title || deck?.meta?.id || '';
  const secId = String(Array.isArray(realQ?.secs) && realQ.secs.length ? realQ.secs[0] : (realQ?.sec ?? ''));
  const sec = (deck?.sections || []).find(s => String(s.id) === secId);
  if (!sec) return deckName;
  let secLabel = sec.name || '';
  if (sec.parentId) {
    const parent = (deck?.sections || []).find(s => String(s.id) === String(sec.parentId));
    if (parent?.name) secLabel = `${parent.name} › ${secLabel}`;
  }
  return secLabel ? `${deckName} · ${secLabel}` : deckName;
}

function getActiveDeckStatEntries(uid, globalPlan) {
  const out = [];
  (state.allDecksMeta || []).forEach(meta => {
    const st = caches.deckStatsCache.get(progressStoreKey(meta.id, uid));
    if (!st) return;
    const effPlan = resolveDeckPlan(globalPlan, st.deckPlan);
    if (effPlan.excludedFromGoal) return;
    out.push({ meta, st });
  });
  return out;
}

export function recordVirtualDailyActivity(vKey, ok, isSrs = false, nowTs = Date.now()) {
  const vs = state.virtualSession;
  if (!vs) return;
  const meta = vs.metaByVKey.get(String(vKey));
  if (!meta) return;
  const deckId = meta.deckId;
  const dayKey = getStudyDayKey(nowTs);
  let dMap = vs.pendingDailyByDeck.get(deckId);
  if (!dMap) { dMap = {}; vs.pendingDailyByDeck.set(deckId, dMap); }
  const cur = dMap[dayKey] || { n: 0, ok: 0, srs: 0 };
  cur.n += 1;
  if (ok) cur.ok += 1;
  if (isSrs) cur.srs += 1;
  dMap[dayKey] = cur;
  vs.dirtyDeckIds.add(deckId);
}

export function recordVirtualSrsDaily(vKey, nowTs = Date.now()) {
  const vs = state.virtualSession;
  if (!vs) return;
  const meta = vs.metaByVKey.get(String(vKey));
  if (!meta) return;
  const deckId = meta.deckId;
  const dayKey = getStudyDayKey(nowTs);
  let sMap = vs.pendingSrsDailyByDeck.get(deckId);
  if (!sMap) { sMap = {}; vs.pendingSrsDailyByDeck.set(deckId, sMap); }
  sMap[dayKey] = (Number(sMap[dayKey]) || 0) + 1;
  vs.dirtyDeckIds.add(deckId);
}

export function gradeReCardCold(vKey, isCorrect, nowTs = Date.now(), { force = false } = {}) {
  const vs = state.virtualSession;
  if (!vs || vs.mode !== 're_queue') return null;
  const key = String(vKey);
  const meta = vs.metaByVKey.get(key);
  if (!meta || meta.isVignette) return null;

  if (!vs.reBaseByVKey) vs.reBaseByVKey = new Map();
  if (vs.reGradedVKeys.has(key) && !force) {
    meta.revealed = true;
    return { alreadyGraded: true, meta };
  }

  const vp = state.currentProg;
  if (!vs.reBaseByVKey.has(key)) {
    vs.reBaseByVKey.set(key, {
      reMeta: vp.reMeta?.[key] ? cloneSafe(vp.reMeta[key]) : null,
      tag: vp.tags?.[key] || null,
      tagTs: vp.tagTs?.[key] !== undefined ? vp.tagTs[key] : undefined,
      counted: false
    });
  }
  const baseSnap = vs.reBaseByVKey.get(key);
  const res = gradeReColdAnswer(baseSnap.reMeta, Boolean(isCorrect), nowTs);
  if (!vp.reMeta || typeof vp.reMeta !== 'object') vp.reMeta = {};
  vp.reMeta[key] = res.nextMeta;

  if (!vp.tagTs || typeof vp.tagTs !== 'object') vp.tagTs = {};
  if (res.graduated) {
    if (vp.tags) delete vp.tags[key];
    vp.tagTs[key] = nowTs;
  } else {
    if (baseSnap.tag) {
      if (!vp.tags || typeof vp.tags !== 'object') vp.tags = {};
      vp.tags[key] = baseSnap.tag;
    }
    if (baseSnap.tagTs !== undefined) vp.tagTs[key] = baseSnap.tagTs;
    else delete vp.tagTs[key];
  }

  vs.reGradedVKeys.add(key);
  vs.dirtyDeckIds.add(meta.deckId);
  meta.revealed = true;
  meta.reStatusText = res.statusText;
  meta.reGraduated = res.graduated;
  meta.reWasCorrect = Boolean(isCorrect);

  if (!baseSnap.counted) {
    recordVirtualDailyActivity(key, Boolean(isCorrect), false, nowTs);
    baseSnap.counted = true;
  }
  scheduleSaveProg(true);
  return { alreadyGraded: false, ...res, meta };
}

export function flushVirtualSessionToOriginDecks() {
  const vs = state.virtualSession;
  const vp = state.currentProg;
  if (!vs || !vp || !state.currentDeck?.isVirtual) return;

  const uid = state.activeUser?.id || 'anon';
  const plan = loadStudyPlan(uid);
  const changedDeckIds = new Set();

  // Sync every composite card back into its owning originProg
  vs.metaByVKey.forEach((meta, vKey) => {
    const originProg = vs.originProgs.get(meta.deckId);
    if (!originProg) return;
    const rq = meta.realQId;
    let changed = false;

    const syncMapField = (field, { allowDelete = false } = {}) => {
      const hasV = Object.prototype.hasOwnProperty.call(vp[field] || {}, vKey);
      const hasO = Object.prototype.hasOwnProperty.call(originProg[field] || {}, rq);
      if (hasV) {
        const vVal = vp[field][vKey];
        if (!hasO || stableJson(originProg[field][rq]) !== stableJson(vVal)) {
          if (!originProg[field] || typeof originProg[field] !== 'object') originProg[field] = {};
          originProg[field][rq] = cloneSafe(vVal);
          changed = true;
        }
      } else if (allowDelete && hasO) {
        delete originProg[field][rq];
        changed = true;
      }
    };

    // CRITICAL: In re_queue, NEVER overwrite originProg.answers if the card is still unanswered in this session
    if (Object.prototype.hasOwnProperty.call(vp.answers || {}, vKey)) {
      const vAns = vp.answers[vKey];
      // Do not overwrite origin answer with a pending (ungraded) short-answer reveal
      if (!(vAns && vAns.pendingColdGrade)) {
        if (stableJson(originProg.answers?.[rq]) !== stableJson(vAns)) {
          if (!originProg.answers) originProg.answers = {};
          originProg.answers[rq] = cloneSafe(vAns);
          changed = true;
        }
      }
    }

    if (!meta.isVignette) {
      syncMapField('elims', { allowDelete: true });
      syncMapField('tags', { allowDelete: true });
      syncMapField('tagTs');
      syncMapField('srs');
      syncMapField('reMeta');
      syncMapField('noShuffle', { allowDelete: true });
    }
    syncMapField('highlights');

    if (changed) changedDeckIds.add(meta.deckId);
  });

  // Apply incremental daily MCQ counts per deck (and clear flushed deltas)
  vs.pendingDailyByDeck.forEach((dayMap, deckId) => {
    const originProg = vs.originProgs.get(deckId);
    if (!originProg) return;
    let addedAny = false;
    Object.keys(dayMap).forEach(dayKey => {
      const delta = dayMap[dayKey];
      if (!delta || (!delta.n && !delta.ok && !delta.srs)) return;
      if (!originProg.daily) originProg.daily = {};
      if (!originProg.daily[dayKey]) originProg.daily[dayKey] = { byDev: {} };
      if (!originProg.daily[dayKey].byDev) {
        const old = originProg.daily[dayKey];
        originProg.daily[dayKey] = { byDev: { legacy: { n: old.n || 0, ok: old.ok || 0, srs: old.srs || 0 } } };
      }
      const bucket = originProg.daily[dayKey].byDev[DEVICE_ID] || { n: 0, ok: 0, srs: 0 };
      bucket.n += delta.n || 0;
      bucket.ok += delta.ok || 0;
      bucket.srs += delta.srs || 0;
      originProg.daily[dayKey].byDev[DEVICE_ID] = bucket;
      addedAny = true;
    });
    if (addedAny) changedDeckIds.add(deckId);
  });
  vs.pendingDailyByDeck.clear();

  // Apply incremental FSRS daily review counts per deck (and clear flushed deltas)
  vs.pendingSrsDailyByDeck.forEach((dayMap, deckId) => {
    const originProg = vs.originProgs.get(deckId);
    if (!originProg) return;
    let addedAny = false;
    Object.keys(dayMap).forEach(dayKey => {
      const cnt = Math.max(0, Math.round(Number(dayMap[dayKey]) || 0));
      if (!cnt) return;
      if (!originProg.srsDaily || typeof originProg.srsDaily !== 'object') originProg.srsDaily = {};
      originProg.srsDaily[dayKey] = (Math.round(Number(originProg.srsDaily[dayKey]) || 0)) + cnt;
      addedAny = true;
    });
    if (addedAny) changedDeckIds.add(deckId);
  });
  vs.pendingSrsDailyByDeck.clear();

  changedDeckIds.forEach(deckId => {
    const originDeck = vs.originDecks.get(deckId);
    const originProg = vs.originProgs.get(deckId);
    if (!originDeck || !originProg) return;
    appHooks.reconcileWriteOnceDoneAt(originDeck, originProg, plan);
    saveProgRecord(deckId, originProg, originDeck, uid);
    markDeckCloudDirty(uid, deckId);
  });
  vs.dirtyDeckIds.clear();
}

export function clearVirtualSession() {
  const vs = state.virtualSession;
  if (!vs) return;
  if (state.saveTimer) {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
  }
  state.currentDeck = vs.prevDeck || null;
  state.currentProg = vs.prevProg || null;
  state.currentDeckTree = vs.prevDeckTree || null;
  state.virtualSession = null;
  state.srsState = null;
  state.activeMode = 'study';
  caches.srsSessionBase.clear();
  caches.srsSessionCounted.clear();
  caches.shuffledOptOrders.clear();
  caches.cardShuffleOverrides.clear();
  caches.cardLangOverrides.clear();
  if (state.currentDeck) {
    appHooks.rebuildCurrentDeckMaps();
  } else {
    caches.qMap.clear();
    caches.caseCardMap.clear();
    caches.caseChildrenMap.clear();
  }
}

function appendItemsToVirtualDeck(targetItems, { originDecks, originProgs, syntheticDeck, virtualProg, metaByVKey, addedVKeys, addedCases, blindHeaders }) {
  const newQuestions = [];
  for (const item of targetItems) {
    const deckId = String(item.deckId);
    const originDeck = originDecks.get(deckId);
    const originProg = originProgs.get(deckId);
    if (!originDeck || !originProg) continue;

    const realQ = (originDeck.questions || []).find(q => q.type !== 'theory' && String(q.id) === String(item.qId));
    if (!realQ) continue;

    const vKey = makeVirtualKey(deckId, realQ.id);
    if (addedVKeys.has(vKey)) continue;
    addedVKeys.add(vKey);

    const topicLabel = buildTopicLabel(originDeck, realQ);
    const deckName = originDeck.meta?.title || deckId;

    const clonedQ = cloneSafe(realQ);
    clonedQ.id = vKey;
    clonedQ.sec = 'virtual';
    clonedQ.secs = ['virtual'];

    if (realQ.caseId !== undefined && realQ.caseId !== null && realQ.caseId !== '') {
      const vCaseId = makeVirtualKey(deckId, realQ.caseId);
      clonedQ.caseId = vCaseId;
      if (!addedCases.has(vCaseId)) {
        addedCases.add(vCaseId);
        const vig = (originDeck.questions || []).find(
          q => q.type === 'theory' && String(q.caseId) === String(realQ.caseId)
        );
        if (vig) {
          const vVigKey = makeVirtualKey(deckId, vig.id);
          const clonedVig = cloneSafe(vig);
          clonedVig.id = vVigKey;
          clonedVig.caseId = vCaseId;
          clonedVig.sec = 'virtual';
          clonedVig.secs = ['virtual'];
          syntheticDeck.questions.push(clonedVig);
          metaByVKey.set(vVigKey, {
            deckId,
            deckName,
            realQId: vig.id,
            isVignette: true,
            topicLabel,
            blindHeader: blindHeaders,
            revealed: false,
            reStatusText: ''
          });
          if (originProg.edits?.[vig.id]) virtualProg.edits[vVigKey] = cloneSafe(originProg.edits[vig.id]);
          if (originProg.highlights?.[vig.id]) virtualProg.highlights[vVigKey] = cloneSafe(originProg.highlights[vig.id]);
        }
      }
    }

    syntheticDeck.questions.push(clonedQ);
    newQuestions.push(clonedQ);
    metaByVKey.set(vKey, {
      deckId,
      deckName,
      realQId: realQ.id,
      isVignette: false,
      topicLabel,
      blindHeader: blindHeaders,
      revealed: false,
      reStatusText: ''
    });

    const rq = realQ.id;
    // Project existing progress into virtualProg[vKey] (NEVER copy answers for re_queue!)
    if (originProg.elims?.[rq]) virtualProg.elims[vKey] = cloneSafe(originProg.elims[rq]);
    if (originProg.tags?.[rq]) virtualProg.tags[vKey] = originProg.tags[rq];
    if (originProg.tagTs?.[rq] !== undefined) virtualProg.tagTs[vKey] = originProg.tagTs[rq];
    if (originProg.srs?.[rq]) virtualProg.srs[vKey] = cloneSafe(originProg.srs[rq]);
    if (originProg.edits?.[rq]) virtualProg.edits[vKey] = cloneSafe(originProg.edits[rq]);
    if (originProg.highlights?.[rq]) virtualProg.highlights[vKey] = cloneSafe(originProg.highlights[rq]);
    if (originProg.reMeta?.[rq]) virtualProg.reMeta[vKey] = cloneSafe(originProg.reMeta[rq]);
    if (originProg.noShuffle?.[rq]) virtualProg.noShuffle[vKey] = cloneSafe(originProg.noShuffle[rq]);
  }
  return newQuestions;
}

async function launchVirtualSession({ mode, scope, title, targetItems, totalDue, blindHeaders, returnHash, srsBudget = 80, srsBacklogItems = [], srsQuotaPopupShown = false }) {
  const uid = state.activeUser?.id || 'anon';
  const distinctDeckIds = [...new Set(targetItems.map(x => String(x.deckId)))];
  const originDecks = new Map();
  const originProgs = new Map();

  for (const deckId of distinctDeckIds) {
    const deck = (state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta.id === deckId)
      ? state.currentDeck
      : await idbGetDeck(deckId).catch(() => null);
    if (!deck) continue;
    const prog = await loadProgAsync(deckId, uid);
    originDecks.set(deckId, deck);
    originProgs.set(deckId, prog);
  }

  const syntheticDeck = {
    meta: { id: `__virtual_${mode}__`, title, count: 0 },
    sections: [{ id: 'virtual', name: title }],
    questions: [],
    isVirtual: true,
    _searchIndex: []
  };

  const virtualProg = {
    answers: {},
    elims: {},
    tags: {},
    tagTs: {},
    srs: {},
    srsDaily: {},
    reMeta: {},
    edits: {},
    highlights: {},
    noShuffle: {},
    daily: {},
    topicMeta: {},
    deckPlan: appHooks.defaultDeckPlan(),
    lastAnsweredId: null
  };

  const metaByVKey = new Map();
  const addedVKeys = new Set();
  const addedCases = new Set();
  const sessionQuestions = appendItemsToVirtualDeck(targetItems, {
    originDecks,
    originProgs,
    syntheticDeck,
    virtualProg,
    metaByVKey,
    addedVKeys,
    addedCases,
    blindHeaders
  });

  if (!sessionQuestions.length) {
    return 0;
  }

  syntheticDeck.meta.count = sessionQuestions.length;

  // Flush any pending save on the previous deck before switching into virtual mode
  if (isVirtualSession()) {
    flushVirtualSessionToOriginDecks();
    clearVirtualSession();
  }

  const prevDeck = state.currentDeck || null;
  const prevProg = state.currentProg || null;
  const prevDeckTree = state.currentDeckTree || null;

  state.weakDrillScope = null;
  state.diagState = null;
  state.examState = null;
  caches.activeFilters.clear();
  caches.activeTopicFilters.clear();
  caches.shuffledOptOrders.clear();
  caches.cardShuffleOverrides.clear();
  caches.cardLangOverrides.clear();
  caches.srsSessionBase.clear();
  caches.srsSessionCounted.clear();
  appHooks.syncFilterCheckboxes();

  state.virtualSession = {
    mode,
    scope,
    title,
    blindHeaders: Boolean(blindHeaders),
    returnHash: returnHash || (window.location.hash === '#dashboard' ? '#dashboard' : '#library'),
    originDecks,
    originProgs,
    metaByVKey,
    addedVKeys,
    addedCases,
    dirtyDeckIds: new Set(),
    pendingDailyByDeck: new Map(),
    pendingSrsDailyByDeck: new Map(),
    totalDue,
    shownCount: sessionQuestions.length,
    reGradedVKeys: new Set(),
    reBaseByVKey: new Map(),
    kgDecisions: new Map(),
    prevDeck,
    prevProg,
    prevDeckTree
  };

  state.currentDeck = syntheticDeck;
  state.currentProg = virtualProg;
  state.currentDeckTree = null;
  state.activeMode = mode === 'srs_global' ? 'srs' : (mode === 'kg_queue' ? 'kg_queue' : (mode === 'triage_queue' ? 'triage_queue' : 're_queue'));
  state.activeTopicId = 'virtual';

  if (mode === 'srs_global') {
    state.srsState = {
      questions: sessionQuestions,
      totalDue,
      budget: Math.max(1, Number(srsBudget) || 80),
      returnHash: returnHash || '#library',
      backlogItems: Array.isArray(srsBacklogItems) ? srsBacklogItems.slice() : [],
      answers: new Map(),
      elims: new Map(),
      ratings: new Map(),
      manualRatings: new Set(),
      completionShownForCount: -1,
      quotaPopupShown: Boolean(srsQuotaPopupShown)
    };
  } else {
    state.srsState = null;
  }

  appHooks.rebuildCurrentDeckMaps();
  if (window.location.hash === '#study') appHooks.renderStudyPage();
  else appHooks.navigate('#study');
  return sessionQuestions.length;
}

export function collectGlobalDueSrsCandidates(nowTs = Date.now()) {
  const uid = state.activeUser?.id || 'anon';
  const plan = loadStudyPlan(uid);
  const activeStats = getActiveDeckStatEntries(uid, plan);
  const dueCandidates = [];
  activeStats.forEach(({ meta, st }) => {
    const arr = Array.isArray(st.mfDueMeta) ? st.mfDueMeta : [];
    arr.forEach(entry => {
      if (!entry) return;
      const dueAt = Number(entry.dueAt) || 0;
      if (dueAt <= nowTs) {
        dueCandidates.push({
          deckId: meta.id,
          qId: entry.qId,
          srsEntry: {
            dueAt,
            fsrs: Number(entry.s) > 0 ? { s: entry.s, d: 5.0, reps: 1, lapses: 0, state: 2, lastReview: Number(entry.lastReview) || 0 } : undefined
          }
        });
      }
    });
  });
  return sortDueItemsLowestRetrievability(dueCandidates, nowTs);
}

export async function appendVirtualSrsItems(items) {
  const vs = state.virtualSession;
  if (!isVirtualSession() || !vs || vs.mode !== 'srs_global' || !Array.isArray(items) || !items.length) return [];
  const uid = state.activeUser?.id || 'anon';
  const distinctDeckIds = [...new Set(items.map(x => String(x.deckId)))];
  for (const deckId of distinctDeckIds) {
    if (!vs.originDecks.has(deckId)) {
      const deck = await idbGetDeck(deckId).catch(() => null);
      if (deck) vs.originDecks.set(deckId, deck);
    }
    if (!vs.originProgs.has(deckId)) {
      const prog = await loadProgAsync(deckId, uid);
      vs.originProgs.set(deckId, prog);
    }
  }
  if (!vs.addedVKeys) vs.addedVKeys = new Set(vs.metaByVKey.keys());
  if (!vs.addedCases) vs.addedCases = new Set();
  const newQuestions = appendItemsToVirtualDeck(items, {
    originDecks: vs.originDecks,
    originProgs: vs.originProgs,
    syntheticDeck: state.currentDeck,
    virtualProg: state.currentProg,
    metaByVKey: vs.metaByVKey,
    addedVKeys: vs.addedVKeys,
    addedCases: vs.addedCases,
    blindHeaders: vs.blindHeaders
  });
  if (newQuestions.length) {
    vs.shownCount = (Number(vs.shownCount) || 0) + newQuestions.length;
    state.currentDeck.meta.count = vs.shownCount;
    appHooks.rebuildCurrentDeckMaps();
  }
  return newQuestions;
}

export async function restartGlobalFsrsSessionWithStillDue({ returnHash = '#library', budget = null } = {}) {
  if (isVirtualSession()) flushVirtualSessionToOriginDecks();
  const now = Date.now();
  const sorted = collectGlobalDueSrsCandidates(now);
  if (!sorted.length) return 0;
  const effBudget = Math.max(1, Number(budget) || Number(loadStudyPlan().srsDailyBudget) || 80);
  const picked = sorted.slice(0, effBudget);
  const backlog = sorted.slice(effBudget);
  return launchVirtualSession({
    mode: 'srs_global',
    scope: 'global',
    title: '🔁 SRS toàn bộ môn',
    targetItems: picked,
    totalDue: sorted.length,
    blindHeaders: false,
    returnHash,
    srsBudget: effBudget,
    srsBacklogItems: backlog,
    srsQuotaPopupShown: true
  });
}

export async function startGlobalFsrsSession() {
  const now = Date.now();
  const plan = loadStudyPlan();
  const todayKey = getStudyDayKey(now);
  const sorted = collectGlobalDueSrsCandidates(now);

  if (!sorted.length) {
    toast('Không có thẻ SRS nào đến hạn ở các môn đang bật');
    return 0;
  }

  const budget = Math.max(1, Number(plan.srsDailyBudget) || 80);
  const used = getGlobalSrsDailyUsed(todayKey);
  const remaining = Math.max(0, budget - used);
  const cap = remaining > 0 ? remaining : budget;

  const picked = sorted.slice(0, cap);
  const backlog = sorted.slice(cap);
  const returnHash = window.location.hash === '#dashboard' ? '#dashboard' : '#library';
  const shown = await launchVirtualSession({
    mode: 'srs_global',
    scope: 'global',
    title: '🔁 SRS toàn bộ môn',
    targetItems: picked,
    totalDue: sorted.length,
    blindHeaders: false,
    returnHash,
    srsBudget: budget,
    srsBacklogItems: backlog,
    srsQuotaPopupShown: remaining === 0
  });
  if (!shown) {
    toast('Không tải được thẻ SRS đến hạn');
    return 0;
  }
  toast(`${shown}/${sorted.length} thẻ SRS toàn bộ môn (ưu tiên dễ quên nhất)`);
  return shown;
}

export async function startReQueueSession({ deckId = null } = {}) {
  const uid = state.activeUser?.id || 'anon';
  const now = Date.now();
  const plan = loadStudyPlan(uid);
  const candidates = [];

  if (deckId) {
    const id = String(deckId);
    const prog = (state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta.id === id)
      ? state.currentProg
      : await loadProgAsync(id, uid);
    const deck = (state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta.id === id)
      ? state.currentDeck
      : await idbGetDeck(id).catch(() => null);
    if (deck && prog) {
      (deck.questions || []).forEach(q => {
        if (q.type === 'theory') return;
        if (prog.tags?.[q.id] !== 're') return;
        const reEntry = prog.reMeta?.[q.id] || null;
        const tagTs = prog.tagTs?.[q.id] || 0;
        if (isReCardDue(reEntry, tagTs, now)) {
          const tKey = String(Array.isArray(q.secs) && q.secs.length ? q.secs[0] : (q.sec ?? ''));
          candidates.push({
            deckId: id,
            qId: q.id,
            topicKey: tKey,
            cooldownUntil: reEntry?.cooldownUntil ?? 0,
            streak: Number(reEntry?.streak) || 0
          });
        }
      });
    }
  } else {
    const activeStats = getActiveDeckStatEntries(uid, plan);
    activeStats.forEach(({ meta, st }) => {
      const arr = Array.isArray(st.reDueMeta) ? st.reDueMeta : [];
      arr.forEach(entry => {
        if (!entry) return;
        const cd = Number(entry.cooldownUntil) || 0;
        if (cd <= now) {
          candidates.push({
            deckId: meta.id,
            qId: entry.qId,
            topicKey: String(entry.topicKey ?? ''),
            cooldownUntil: cd,
            streak: Number(entry.streak) || 0
          });
        }
      });
    });
  }

  if (!candidates.length) {
    toast(deckId ? 'Không có câu lỗi suy luận (RE) nào đến hạn trong môn này' : 'Không có câu lỗi suy luận (RE) nào đến hạn');
    return 0;
  }

  const interleaved = interleaveReCandidates(candidates);
  const returnHash = window.location.hash === '#dashboard' ? '#dashboard' : '#library';
  const scope = deckId ? String(deckId) : 'global';
  const title = deckId ? '🧠 Lỗi suy luận (RE) · Chế độ ẩn chủ đề' : '🧠 Lỗi suy luận (RE) toàn bộ môn';
  const shown = await launchVirtualSession({
    mode: 're_queue',
    scope,
    title,
    targetItems: interleaved,
    totalDue: interleaved.length,
    blindHeaders: true,
    returnHash
  });
  if (!shown) {
    toast('Không tải được câu lỗi suy luận (RE) đến hạn');
    return 0;
  }
  toast(`${shown} câu lỗi suy luận (RE) · Chủ đề đã ẩn để làm lại khách quan`);
  return shown;
}

export async function startKgQueueSession({ deckId = null, returnHash = null } = {}) {
  const uid = state.activeUser?.id || 'anon';
  const plan = loadStudyPlan(uid);
  const candidates = [];

  const targetDeckIds = deckId
    ? [String(deckId)]
    : (state.allDecksMeta || [])
        .filter(meta => {
          const st = caches.deckStatsCache.get(progressStoreKey(meta.id, uid));
          if (!st) return true;
          const effPlan = resolveDeckPlan(plan, st.deckPlan);
          return !effPlan.excludedFromGoal && (Number(st.kgCount) || 0) > 0;
        })
        .map(m => String(m.id));

  for (const id of targetDeckIds) {
    const prog = (state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta.id === id)
      ? state.currentProg
      : await loadProgAsync(id, uid);
    const deck = (state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta.id === id)
      ? state.currentDeck
      : await idbGetDeck(id).catch(() => null);
    if (!deck || !prog) continue;
    (deck.questions || []).forEach(q => {
      if (q.type === 'theory') return;
      if (prog.tags?.[q.id] === 'kg') {
        candidates.push({ deckId: id, qId: q.id });
      }
    });
  }

  if (!candidates.length) {
    toast(deckId ? 'Không có câu Knowledge Gap nào trong môn này' : 'Không có câu Knowledge Gap nào');
    return 0;
  }

  const resolvedReturn = returnHash || (deckId ? '#dashboard' : '#library');
  const scope = deckId ? String(deckId) : 'global';
  const title = deckId ? 'Knowledge Gap' : 'Knowledge Gap toàn bộ môn';
  const shown = await launchVirtualSession({
    mode: 'kg_queue',
    scope,
    title,
    targetItems: candidates,
    totalDue: candidates.length,
    blindHeaders: false,
    returnHash: resolvedReturn
  });
  if (!shown) {
    toast('Không tải được câu Knowledge Gap');
    return 0;
  }
  toast(`${shown} câu Knowledge Gap`);
  return shown;
}

export async function startTriageQueueSession({ returnHash = '#library', fromRoute = false } = {}) {
  const uid = state.activeUser?.id || 'anon';
  const allMetas = state.allDecksMeta || [];
  if (!allMetas.length) {
    toast('Không có câu nào cần đối chiếu sách');
    return 0;
  }

  // Scan ALL decks (NEVER skip excludedFromGoal for Triage)
  const fastDeckIds = new Set();
  allMetas.forEach(meta => {
    const sk = progressStoreKey(meta.id, uid);
    const st = caches.deckStatsCache.get(sk);
    if (st && (Number(st.triageOpenCount) || 0) > 0) {
      fastDeckIds.add(String(meta.id));
      return;
    }
    const cachedProg = caches.progCache.get(sk);
    if (cachedProg?.edits && typeof cachedProg.edits === 'object') {
      if (Object.values(cachedProg.edits).some(ed => ed?.triage?.status === 'open')) {
        fastDeckIds.add(String(meta.id));
      }
    }
  });

  const collectFromDeckIds = async deckIds => {
    const out = [];
    for (const id of deckIds) {
      const prog = (state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta.id === id)
        ? state.currentProg
        : await loadProgAsync(id, uid);
      const deck = (state.currentDeck && !state.currentDeck.isVirtual && state.currentDeck.meta.id === id)
        ? state.currentDeck
        : await idbGetDeck(id).catch(() => null);
      if (!deck || !prog) continue;
      (deck.questions || []).forEach(q => {
        if (q.type === 'theory') return;
        const effEdit = appHooks.getEffectiveEditForQ(deck, prog, q.id);
        if (effEdit?.triage?.status === 'open') {
          out.push({ deckId: id, qId: q.id });
        }
      });
    }
    return out;
  };

  let candidates = await collectFromDeckIds([...fastDeckIds]);
  // Fallback scan across all decks if caches missed a flagged card
  if (!candidates.length) {
    const remainingIds = allMetas.map(m => String(m.id)).filter(id => !fastDeckIds.has(id));
    if (remainingIds.length) {
      candidates = await collectFromDeckIds(remainingIds);
    }
  }

  if (!candidates.length) {
    toast('Không có câu nào cần đối chiếu sách');
    return 0;
  }

  const shown = await launchVirtualSession({
    mode: 'triage_queue',
    scope: 'global',
    title: 'Textbook Triage',
    targetItems: candidates,
    totalDue: candidates.length,
    blindHeaders: false,
    returnHash: returnHash || '#library'
  });
  if (!shown) {
    toast('Không tải được câu cần đối chiếu sách');
    return 0;
  }
  toast(`${shown} câu cần đối chiếu sách`);
  return shown;
}
