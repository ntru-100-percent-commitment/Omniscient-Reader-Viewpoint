/* === [js/plan.js — StudyPlan, DeckPlan, resolveDeckPlan, computeNodeStatus, deck_stats & pace bars] === */
import { lsKey } from './config.js';
import { icon } from './icons.js';
import { state, caches, appHooks } from './state.js';
import { $, escHtml, fmtDMY, toast } from './utils.js';
import { getStudyDayKey, studyDayDiff, addDaysToDateKey } from './clock.js';
import { normalizeFsrsCard } from './fsrs.js';
import { getEffectiveReCooldown } from './re-queue.js';
import { getDeckTopicTree, splitQuestionContentTags } from './parser.js';
import { idbGetDeck, idbPutDeckStat, idbPutProgress, loadProgAsync, normalizeProgObj, progressStoreKey, saveProgRecord, scheduleSaveProg, sumDayEntry, getDueSrsIds } from './storage.js';

function defaultStudyPlan() {
  const todayKey = getStudyDayKey(Date.now());
  return {
    examDate: addDaysToDateKey(todayKey, 180),
    targetTopics: 205,
    targetMcqsPerDay: 150,
    srsDailyBudget: 80,
    minCoveragePct: 80,
    minAccuracyPct: 75
  };
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeStudyPlan(p) {
  const d = defaultStudyPlan();
  if (!p || typeof p !== 'object') return d;
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(String(p.examDate || ''));
  return {
    examDate: dateOk ? String(p.examDate) : d.examDate,
    targetTopics: clampInt(p.targetTopics, 1, 5000, d.targetTopics),
    targetMcqsPerDay: clampInt(p.targetMcqsPerDay, 1, 2000, d.targetMcqsPerDay),
    srsDailyBudget: clampInt(p.srsDailyBudget, 1, 2000, d.srsDailyBudget),
    minCoveragePct: clampInt(p.minCoveragePct, 1, 100, d.minCoveragePct),
    minAccuracyPct: clampInt(p.minAccuracyPct, 1, 100, d.minAccuracyPct)
  };
}

function loadStudyPlan(userId = state.activeUser?.id) {
  try {
    const raw = localStorage.getItem(lsKey(`study_plan_${userId || 'anon'}`));
    if (!raw) return defaultStudyPlan();
    return normalizeStudyPlan(JSON.parse(raw));
  } catch {
    return defaultStudyPlan();
  }
}

function saveStudyPlan(plan, userId = state.activeUser?.id) {
  const clean = normalizeStudyPlan(plan);
  try {
    localStorage.setItem(lsKey(`study_plan_${userId || 'anon'}`), JSON.stringify(clean));
  } catch {}
  return clean;
}

function defaultDeckPlan() {
  return {
    excludedFromGoal: false,
    targetFinishDate: null,
    targetMcqsPerDay: null,
    srsDailyBudget: null,
    minCoveragePct: null,
    minAccuracyPct: null,
    _ts: 0
  };
}

function clampOptionalInt(val, min, max) {
  if (val === null || val === undefined || val === '') return null;
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function normalizeDeckPlan(dp) {
  const base = defaultDeckPlan();
  if (!dp || typeof dp !== 'object') return base;
  const dateStr = dp.targetFinishDate != null ? String(dp.targetFinishDate).trim() : '';
  return {
    excludedFromGoal: !!dp.excludedFromGoal,
    targetFinishDate: /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : null,
    targetMcqsPerDay: clampOptionalInt(dp.targetMcqsPerDay, 1, 2000),
    srsDailyBudget: clampOptionalInt(dp.srsDailyBudget, 1, 2000),
    minCoveragePct: clampOptionalInt(dp.minCoveragePct, 1, 100),
    minAccuracyPct: clampOptionalInt(dp.minAccuracyPct, 1, 100),
    _ts: Number.isFinite(Number(dp._ts)) ? Number(dp._ts) : 0
  };
}

function hasCustomDeckPlanOverrides(dp) {
  const n = normalizeDeckPlan(dp);
  return n.targetFinishDate !== null || n.targetMcqsPerDay !== null || n.srsDailyBudget !== null || n.minCoveragePct !== null || n.minAccuracyPct !== null;
}

function resolveDeckPlan(globalPlan, deckPlan) {
  const gp = normalizeStudyPlan(globalPlan);
  const dp = normalizeDeckPlan(deckPlan);
  return {
    examDate: gp.examDate,
    targetTopics: gp.targetTopics,
    excludedFromGoal: dp.excludedFromGoal,
    targetFinishDate: dp.targetFinishDate,
    targetMcqsPerDay: dp.targetMcqsPerDay !== null ? dp.targetMcqsPerDay : gp.targetMcqsPerDay,
    srsDailyBudget: dp.srsDailyBudget !== null ? dp.srsDailyBudget : gp.srsDailyBudget,
    minCoveragePct: dp.minCoveragePct !== null ? dp.minCoveragePct : gp.minCoveragePct,
    minAccuracyPct: dp.minAccuracyPct !== null ? dp.minAccuracyPct : gp.minAccuracyPct,
    hasOverrides: hasCustomDeckPlanOverrides(dp)
  };
}

function getNodeMetaEntry(prog, nodeKey) {
  const m = prog?.topicMeta?.[nodeKey];
  if (!m || typeof m !== 'object') return { manualStatus: null, diagPassedAt: null, doneAt: null, _ts: 0 };
  return {
    manualStatus: (m.manualStatus === 'done' || m.manualStatus === 'skip' || m.manualStatus === 'active') ? m.manualStatus : null,
    diagPassedAt: (m.diagPassedAt != null && Number.isFinite(Number(m.diagPassedAt))) ? Number(m.diagPassedAt) : null,
    doneAt: (m.doneAt != null && Number.isFinite(Number(m.doneAt))) ? Number(m.doneAt) : null,
    _ts: Number(m._ts) || 0
  };
}

function ensureNodeMetaEntry(prog, nodeKey) {
  if (!prog.topicMeta || typeof prog.topicMeta !== 'object') prog.topicMeta = {};
  const cur = getNodeMetaEntry(prog, nodeKey);
  prog.topicMeta[nodeKey] = cur;
  return cur;
}

function computeNodeStatus(nodeCounters, nodeMeta, studyPlan, childResults = null) {
  const total = Number(nodeCounters?.total) || 0;
  const answered = Number(nodeCounters?.answered) || 0;
  const ok = Number(nodeCounters?.ok) || 0;
  const kgCount = Number(nodeCounters?.kgCount) || 0;
  const meta = nodeMeta && typeof nodeMeta === 'object' ? nodeMeta : {};
  const plan = normalizeStudyPlan(studyPlan);
  const manual = (meta.manualStatus === 'done' || meta.manualStatus === 'skip' || meta.manualStatus === 'active') ? meta.manualStatus : null;
  const diagPass = meta.diagPassedAt != null;
  const coverageAccuracyPass = (total > 0) && (answered > 0)
    && (answered / total >= plan.minCoveragePct / 100)
    && (ok / answered >= plan.minAccuracyPct / 100);
  const autoDone = (kgCount === 0) && (coverageAccuracyPass || diagPass);

  // Leaf node (subtopic, or mother topic without subtopics)
  if (!Array.isArray(childResults) || childResults.length === 0) {
    if (manual === 'skip') return { status: 'skipped', isDone: false, isSkipped: true, isAuto: false, manual, diagPass, autoDone, source: 'manual-skip' };
    if (manual === 'done') return { status: 'done', isDone: true, isSkipped: false, isAuto: false, manual, diagPass, autoDone, source: 'manual-done' };
    if (manual === 'active') return { status: answered >= 1 ? 'in_progress' : 'not_started', isDone: false, isSkipped: false, isAuto: false, manual, diagPass, autoDone, source: 'manual-active' };
    if (autoDone) return { status: 'done', isDone: true, isSkipped: false, isAuto: true, manual: null, diagPass, autoDone, source: diagPass ? 'auto-diag' : 'auto-cov-acc' };
    return { status: answered >= 1 ? 'in_progress' : 'not_started', isDone: false, isSkipped: false, isAuto: false, manual: null, diagPass, autoDone, source: 'fallback' };
  }

  // Parent topic with subtopics
  const nonSkippedKids = childResults.filter(c => !c.isSkipped);
  const doneKids = nonSkippedKids.filter(c => c.isDone).length;
  const anyChildManualActive = childResults.some(c => c.manual === 'active');
  const allNonSkippedKidsDone = nonSkippedKids.length > 0 && doneKids === nonSkippedKids.length;

  if (manual === 'skip') return { status: 'skipped', isDone: false, isSkipped: true, isAuto: false, manual, diagPass, autoDone, doneKids, activeKidsTotal: nonSkippedKids.length, source: 'manual-skip' };
  if (manual === 'done') return { status: 'done', isDone: true, isSkipped: false, isAuto: false, manual, diagPass, autoDone, doneKids, activeKidsTotal: nonSkippedKids.length, source: 'manual-done' };
  if (manual === 'active') return { status: answered >= 1 ? 'in_progress' : 'not_started', isDone: false, isSkipped: false, isAuto: false, manual, diagPass, autoDone, doneKids, activeKidsTotal: nonSkippedKids.length, source: 'manual-active' };

  if (allNonSkippedKidsDone || (autoDone && !anyChildManualActive)) {
    return {
      status: 'done', isDone: true, isSkipped: false, isAuto: true, manual: null, diagPass, autoDone,
      doneKids, activeKidsTotal: nonSkippedKids.length,
      source: allNonSkippedKidsDone ? 'auto-children' : (diagPass ? 'auto-diag' : 'auto-cov-acc')
    };
  }
  return {
    status: answered >= 1 ? 'in_progress' : 'not_started', isDone: false, isSkipped: false, isAuto: false, manual: null, diagPass, autoDone,
    doneKids, activeKidsTotal: nonSkippedKids.length, source: 'fallback'
  };
}

function aggregateDeckTopicCounters(deck, prog) {
  const tree = getDeckTopicTree(deck);
  const rawSecToNodes = new Map();
  const countersByKey = new Map();
  const now = Date.now();
  const register = node => {
    countersByKey.set(node.nodeKey, {
      key: node.nodeKey, id: node.id, total: 0, answered: 0, ok: 0,
      kgCount: 0, reCount: 0, mfCount: 0, dueSrs: 0, totalAttempts: 0,
      tagCounts: new Map()
    });
    const ids = node.sectionIds ? [...node.sectionIds] : [String(node.id)];
    ids.forEach(sid => {
      const k = String(sid);
      let arr = rawSecToNodes.get(k);
      if (!arr) { arr = []; rawSecToNodes.set(k, arr); }
      arr.push(node.nodeKey);
    });
  };
  tree.mothers.forEach(m => { register(m); m.children.forEach(register); });

  let total = 0, answered = 0, ok = 0, kgCount = 0, reCount = 0, dueRe = 0, mfCount = 0, dueSrs = 0, triageOpenCount = 0, lastStudiedAt = 0;
  const deckTagCounts = new Map();
  const mfDueAts = [];
  const mfDueMeta = [];
  const reDueMeta = [];
  const answers = prog?.answers || {};
  const tags = prog?.tags || {};
  const tagTs = prog?.tagTs || {};
  const srs = prog?.srs || {};
  const reMeta = prog?.reMeta || {};

  (deck?.questions || []).forEach(q => {
    if (q.type === 'theory') return;
    total++;
    const a = answers[q.id];
    const tag = tags[q.id] || '';
    const effEdit = appHooks.getEffectiveEditForQ(deck, prog, q.id);
    if (effEdit?.triage?.status === 'open') triageOpenCount++;
    const isDue = tag === 'mf' && (!srs[q.id] || (Number(srs[q.id].dueAt) || 0) <= now);
    if (a) {
      answered++;
      if (a.ok) ok++;
      const ts = Number(a.ts) || 0;
      if (ts > lastStudiedAt) lastStudiedAt = ts;
    }
    if (tag === 'kg') kgCount++;
    else if (tag === 're') {
      reCount++;
      const reEntry = reMeta[q.id] || null;
      const cd = getEffectiveReCooldown(reEntry, tagTs[q.id] || 0);
      const tKey = String(Array.isArray(q.secs) && q.secs.length ? q.secs[0] : (q.sec ?? ''));
      reDueMeta.push({ qId: q.id, cooldownUntil: cd, streak: Number(reEntry?.streak) || 0, topicKey: tKey });
      if (cd <= now) dueRe++;
    }
    else if (tag === 'mf') {
      mfCount++;
      const sEntry = srs[q.id];
      const dAt = sEntry?.dueAt != null ? Number(sEntry.dueAt) || 0 : 0;
      const fc = normalizeFsrsCard(sEntry, now);
      mfDueAts.push(dAt);
      mfDueMeta.push({ qId: q.id, dueAt: dAt, s: fc.s, lastReview: fc.lastReview });
      if (isDue) dueSrs++;
    }

    const qSecs = Array.isArray(q.secs) && q.secs.length ? q.secs : [String(q.sec)];
    const contentTags = splitQuestionContentTags(q).primary;
    for (let tIdx = 0; tIdx < contentTags.length; tIdx++) {
      const ct = contentTags[tIdx];
      deckTagCounts.set(ct, (deckTagCounts.get(ct) || 0) + 1);
    }
    const hitKeys = qSecs.length > 1 ? new Set() : null;
    for (let i = 0; i < qSecs.length; i++) {
      const targets = rawSecToNodes.get(String(qSecs[i]));
      if (!targets) continue;
      for (let j = 0; j < targets.length; j++) {
        const nk = targets[j];
        if (hitKeys) {
          if (hitKeys.has(nk)) continue;
          hitKeys.add(nk);
        }
        const st = countersByKey.get(nk);
        st.total++;
        if (a) { st.answered++; if (a.ok) st.ok++; st.totalAttempts += (a.attempts || 1); }
        if (tag === 'kg') st.kgCount++;
        else if (tag === 're') st.reCount++;
        else if (tag === 'mf') { st.mfCount++; if (isDue) st.dueSrs++; }
        for (let tIdx = 0; tIdx < contentTags.length; tIdx++) {
          const ct = contentTags[tIdx];
          st.tagCounts.set(ct, (st.tagCounts.get(ct) || 0) + 1);
        }
      }
    }
  });

  // Also capture mf/re tags whose qId may be orphaned or outside current sections
  const deckQIds = new Set((deck?.questions || []).filter(q => q.type !== 'theory').map(q => String(q.id)));
  Object.keys(tags).forEach(k => {
    if (tags[k] === 'mf' && !deckQIds.has(String(k))) {
      const sEntry = srs[k];
      const dAt = sEntry?.dueAt != null ? Number(sEntry.dueAt) || 0 : 0;
      const fc = normalizeFsrsCard(sEntry, now);
      mfDueAts.push(dAt);
      mfDueMeta.push({ qId: Number(k), dueAt: dAt, s: fc.s, lastReview: fc.lastReview });
      if (dAt <= now) dueSrs++;
    } else if (tags[k] === 're' && !deckQIds.has(String(k))) {
      const reEntry = reMeta[k] || null;
      const cd = getEffectiveReCooldown(reEntry, tagTs[k] || 0);
      reDueMeta.push({ qId: Number(k), cooldownUntil: cd, streak: Number(reEntry?.streak) || 0, topicKey: '' });
      if (cd <= now) dueRe++;
    }
  });

  return { tree, countersByKey, deckTagCounts, total, answered, ok, kgCount, reCount, dueRe, mfCount, dueSrs, triageOpenCount, mfDueAts, mfDueMeta, reDueMeta, lastStudiedAt };
}

function evaluateTopicsFromSummary(topicsSummary, topicMeta, studyPlan) {
  let totalTopics = 0, doneTopics = 0, skippedTopics = 0;
  const doneTopicTimestamps = [];
  const metaMap = topicMeta && typeof topicMeta === 'object' ? topicMeta : {};
  (topicsSummary || []).forEach(m => {
    totalTopics++;
    const childResults = Array.isArray(m.subtopics) && m.subtopics.length
      ? m.subtopics.map(sub => computeNodeStatus(sub, metaMap[sub.key], studyPlan, null))
      : null;
    const mRes = computeNodeStatus(m, metaMap[m.key], studyPlan, childResults);
    if (mRes.isSkipped) skippedTopics++;
    else if (mRes.isDone) {
      doneTopics++;
      const dAt = metaMap[m.key]?.doneAt;
      if (dAt != null && Number.isFinite(Number(dAt))) doneTopicTimestamps.push(Number(dAt));
    }
  });
  return { totalTopics, doneTopics, skippedTopics, doneTopicTimestamps };
}

function buildDeckStatsRecord(deck, prog, userId = state.activeUser?.id, studyPlan = null) {
  const uid = userId || 'anon';
  const deckPlanCopy = normalizeDeckPlan(prog?.deckPlan);
  const effPlan = resolveDeckPlan(studyPlan || loadStudyPlan(uid), deckPlanCopy);
  const agg = aggregateDeckTopicCounters(deck, prog);
  const topicsSummary = agg.tree.mothers.map(m => {
    const mc = agg.countersByKey.get(m.nodeKey) || { total: 0, answered: 0, ok: 0, kgCount: 0 };
    return {
      key: m.nodeKey,
      total: mc.total,
      answered: mc.answered,
      ok: mc.ok,
      kgCount: mc.kgCount,
      subtopics: m.children.map(sub => {
        const sc = agg.countersByKey.get(sub.nodeKey) || { total: 0, answered: 0, ok: 0, kgCount: 0 };
        return { key: sub.nodeKey, total: sc.total, answered: sc.answered, ok: sc.ok, kgCount: sc.kgCount };
      })
    };
  });
  const topicMetaCopy = {};
  if (prog?.topicMeta && typeof prog.topicMeta === 'object') {
    Object.keys(prog.topicMeta).forEach(k => {
      if (prog.topicMeta[k] && typeof prog.topicMeta[k] === 'object') {
        topicMetaCopy[k] = Object.assign({}, prog.topicMeta[k]);
      }
    });
  }
  const ev = evaluateTopicsFromSummary(topicsSummary, topicMetaCopy, effPlan);
  const dailyTotals = {};
  Object.keys(prog?.daily || {}).forEach(day => {
    const s = sumDayEntry(prog.daily[day]);
    dailyTotals[day] = { n: s.n, ok: s.ok, srs: s.srs };
  });
  const srsDailyTotals = {};
  Object.keys(prog?.srsDaily || {}).forEach(day => {
    const cnt = Math.max(0, Math.round(Number(prog.srsDaily[day]) || 0));
    if (cnt > 0) srsDailyTotals[day] = cnt;
  });
  const examHist = Array.isArray(prog?.examHistory) ? prog.examHistory : [];
  const lastExamRaw = examHist[0] || null;
  const lastExam = lastExamRaw && typeof lastExamRaw === 'object'
    ? { submittedAt: Number(lastExamRaw.submittedAt) || 0, accuracy: Number(lastExamRaw.accuracy) || 0, correct: Number(lastExamRaw.correct) || 0, total: Number(lastExamRaw.total) || 0 }
    : null;
  const now = Date.now();
  return {
    key: progressStoreKey(deck.meta.id, uid),
    userId: uid,
    deckId: deck.meta.id,
    total: agg.total,
    answered: agg.answered,
    ok: agg.ok,
    dueSrs: agg.dueSrs,
    dueRe: agg.dueRe,
    kgCount: agg.kgCount,
    reCount: agg.reCount,
    mfCount: agg.mfCount,
    triageOpenCount: agg.triageOpenCount,
    totalTopics: ev.totalTopics,
    doneTopics: ev.doneTopics,
    skippedTopics: ev.skippedTopics,
    doneTopicTimestamps: ev.doneTopicTimestamps,
    topicsSummary,
    topicMeta: topicMetaCopy,
    deckPlan: deckPlanCopy,
    mfDueAts: agg.mfDueAts,
    mfDueMeta: agg.mfDueMeta,
    reDueMeta: agg.reDueMeta,
    dailyTotals,
    srsDailyTotals,
    examCount: examHist.length,
    lastExam,
    lastStudiedAt: agg.lastStudiedAt,
    updatedAt: now
  };
}

function reconcileWriteOnceDoneAt(deck, prog, studyPlan) {
  if (!deck || !prog) return false;
  const plan = resolveDeckPlan(studyPlan || loadStudyPlan(), prog?.deckPlan);
  const agg = aggregateDeckTopicCounters(deck, prog);
  const now = Date.now();
  let changed = false;
  agg.tree.mothers.forEach(m => {
    const childResults = m.children.length ? m.children.map(sub => {
      const sc = agg.countersByKey.get(sub.nodeKey);
      const sm = getNodeMetaEntry(prog, sub.nodeKey);
      const res = computeNodeStatus(sc, sm, plan, null);
      if (res.isDone && sm.doneAt == null) {
        const target = ensureNodeMetaEntry(prog, sub.nodeKey);
        target.doneAt = now;
        if (!target._ts) target._ts = now;
        changed = true;
      }
      return res;
    }) : null;
    const mc = agg.countersByKey.get(m.nodeKey);
    const mm = getNodeMetaEntry(prog, m.nodeKey);
    const mRes = computeNodeStatus(mc, mm, plan, childResults);
    if (mRes.isDone && mm.doneAt == null) {
      const target = ensureNodeMetaEntry(prog, m.nodeKey);
      target.doneAt = now;
      if (!target._ts) target._ts = now;
      changed = true;
    }
  });
  return changed;
}

function toggleTopicDone(nodeKey, willCheck) {
  if (!state.currentDeck || !state.currentProg) return;
  const tree = state.currentDeckTree || getDeckTopicTree(state.currentDeck);
  const node = tree.nodeByKey.get(nodeKey);
  if (!node) return;
  const now = Date.now();
  const plan = resolveDeckPlan(loadStudyPlan(), state.currentProg?.deckPlan);

  if (!node.isSub) {
    // Parent topic (or flat topic)
    const mMeta = ensureNodeMetaEntry(state.currentProg, node.nodeKey);
    if (willCheck) {
      mMeta.manualStatus = 'done';
      mMeta.doneAt = mMeta.doneAt || now;
      mMeta._ts = now;
      node.children.forEach(sub => {
        const sm = ensureNodeMetaEntry(state.currentProg, sub.nodeKey);
        if (sm.manualStatus === 'skip') return;
        sm.manualStatus = 'done';
        sm.doneAt = sm.doneAt || now;
        sm._ts = now;
      });
    } else {
      mMeta.manualStatus = 'active';
      mMeta.doneAt = null;
      mMeta.diagPassedAt = null;
      mMeta._ts = now;
      if (node.children.length) {
        const agg = aggregateDeckTopicCounters(state.currentDeck, state.currentProg);
        node.children.forEach(sub => {
          const sm = ensureNodeMetaEntry(state.currentProg, sub.nodeKey);
          if (sm.manualStatus === 'skip') return;
          const sc = agg.countersByKey.get(sub.nodeKey);
          const sr = computeNodeStatus(sc, sm, plan, null);
          if (sr.isDone) {
            sm.manualStatus = 'active';
            sm.doneAt = null;
            sm.diagPassedAt = null;
            sm._ts = now;
          }
        });
      }
    }
  } else {
    // Child subtopic
    const cMeta = ensureNodeMetaEntry(state.currentProg, node.nodeKey);
    const parent = node.parentKey ? tree.nodeByKey.get(node.parentKey) : null;
    if (willCheck) {
      cMeta.manualStatus = 'done';
      cMeta.doneAt = cMeta.doneAt || now;
      cMeta._ts = now;
      if (parent) {
        const pMeta = ensureNodeMetaEntry(state.currentProg, parent.nodeKey);
        if (pMeta.manualStatus !== 'skip') {
          const agg = aggregateDeckTopicCounters(state.currentDeck, state.currentProg);
          const nonSkipped = parent.children.filter(sub => getNodeMetaEntry(state.currentProg, sub.nodeKey).manualStatus !== 'skip');
          const allDone = nonSkipped.length > 0 && nonSkipped.every(sub => {
            const sm = getNodeMetaEntry(state.currentProg, sub.nodeKey);
            return computeNodeStatus(agg.countersByKey.get(sub.nodeKey), sm, plan, null).isDone;
          });
          if (allDone) {
            if (pMeta.manualStatus === 'active') pMeta.manualStatus = null;
            pMeta.doneAt = pMeta.doneAt || now;
            pMeta._ts = now;
          }
        }
      }
    } else {
      cMeta.manualStatus = 'active';
      cMeta.doneAt = null;
      cMeta.diagPassedAt = null;
      cMeta._ts = now;
      if (parent) {
        const pMeta = ensureNodeMetaEntry(state.currentProg, parent.nodeKey);
        const agg = aggregateDeckTopicCounters(state.currentDeck, state.currentProg);
        const childRes = parent.children.map(sub => computeNodeStatus(agg.countersByKey.get(sub.nodeKey), getNodeMetaEntry(state.currentProg, sub.nodeKey), plan, null));
        const pRes = computeNodeStatus(agg.countersByKey.get(parent.nodeKey), pMeta, plan, childRes);
        if (pRes.isDone || pMeta.manualStatus === 'done') {
          pMeta.manualStatus = 'active';
          pMeta.doneAt = null;
          pMeta._ts = now;
        }
      }
    }
  }

  reconcileWriteOnceDoneAt(state.currentDeck, state.currentProg, plan);
  saveProgRecord(state.currentDeck.meta.id, state.currentProg, state.currentDeck);
  appHooks.markSyncDirty();
  appHooks.scheduleBackgroundSync();
  appHooks.renderDashboard();
}

function toggleTopicSkip(nodeKey) {
  if (!state.currentDeck || !state.currentProg) return;
  const meta = ensureNodeMetaEntry(state.currentProg, nodeKey);
  const now = Date.now();
  if (meta.manualStatus === 'skip') {
    meta.manualStatus = null;
  } else {
    meta.manualStatus = 'skip';
  }
  meta._ts = now;
  reconcileWriteOnceDoneAt(state.currentDeck, state.currentProg, loadStudyPlan());
  saveProgRecord(state.currentDeck.meta.id, state.currentProg, state.currentDeck);
  appHooks.markSyncDirty();
  appHooks.scheduleBackgroundSync();
  appHooks.renderDashboard();
}

function getLiveDeckStatSnapshot(deckId, studyPlan = null) {
  const uid = state.activeUser?.id || 'anon';
  const st = caches.deckStatsCache.get(progressStoreKey(deckId, uid));
  if (!st) return null;
  const deckPlan = normalizeDeckPlan(st.deckPlan);
  const effPlan = resolveDeckPlan(studyPlan || loadStudyPlan(uid), deckPlan);
  const ev = evaluateTopicsFromSummary(st.topicsSummary, st.topicMeta, effPlan);
  const now = Date.now();
  const dueSrs = Array.isArray(st.mfDueAts)
    ? st.mfDueAts.filter(ts => (Number(ts) || 0) <= now).length
    : (Number(st.dueSrs) || 0);
  const dueRe = Array.isArray(st.reDueMeta)
    ? st.reDueMeta.filter(x => (Number(x?.cooldownUntil) || 0) <= now).length
    : (Number(st.dueRe) || 0);
  const reTotalTracked = Array.isArray(st.reDueMeta) ? st.reDueMeta.length : (Number(st.reCount) || 0);
  const activeTotalTopics = Math.max(0, ev.totalTopics - ev.skippedTopics);
  return {
    total: Number(st.total) || 0,
    answered: Number(st.answered) || 0,
    ok: Number(st.ok) || 0,
    dueSrs,
    dueRe,
    kgCount: Number(st.kgCount) || 0,
    reCount: Number(st.reCount) || 0,
    reWaitingCount: Math.max(0, reTotalTracked - dueRe),
    mfCount: Number(st.mfCount) || 0,
    triageOpenCount: Number(st.triageOpenCount) || 0,
    totalTopics: ev.totalTopics,
    activeTotalTopics,
    doneTopics: ev.doneTopics,
    skippedTopics: ev.skippedTopics,
    doneTopicTimestamps: ev.doneTopicTimestamps,
    excludedFromGoal: effPlan.excludedFromGoal,
    hasOverrides: effPlan.hasOverrides,
    deckPlan,
    dailyTotals: st.dailyTotals || {},
    srsDailyTotals: st.srsDailyTotals || {}
  };
}

function getPaceMetricsFromStats(studyPlan = null) {
  const plan = normalizeStudyPlan(studyPlan || loadStudyPlan());
  const todayKey = getStudyDayKey(Date.now());
  const rawDaysLeft = studyDayDiff(todayKey, plan.examDate);
  const daysLeft = Math.max(0, rawDaysLeft);
  const weeksLeft = Math.max(1 / 7, daysLeft / 7);

  let activeDoneTopics = 0, activeTotalTopics = 0, globalDueSrs = 0;
  let globalKgCount = 0, globalKgDeckCount = 0, globalDueRe = 0, globalReWaiting = 0, globalSrsDailyUsed = 0, globalTriageOpen = 0;
  let globalTotalMcqs = 0, globalAnsweredMcqs = 0;
  let activeDeckCount = 0, excludedDeckCount = 0;
  const allDoneTs = [];
  const aggDaily = new Map();
  const globalDailyMap = new Map();
  const deckSnaps = new Map();
  state.allDecksMeta.forEach(meta => {
    const snap = getLiveDeckStatSnapshot(meta.id, plan);
    if (!snap) return;
    deckSnaps.set(meta.id, snap);
    globalTotalMcqs += snap.total;
    globalAnsweredMcqs += snap.answered;
    Object.keys(snap.dailyTotals).forEach(day => {
      const entry = snap.dailyTotals[day] || {};
      const n = Number(entry.n) || 0;
      const ok = Number(entry.ok) || 0;
      const srs = Number(entry.srs) || 0;
      const cur = aggDaily.get(day) || 0;
      aggDaily.set(day, cur + n);
      const gm = globalDailyMap.get(day) || { n: 0, ok: 0, srs: 0 };
      gm.n += n; gm.ok += ok; gm.srs += srs;
      globalDailyMap.set(day, gm);
    });
    globalTriageOpen += snap.triageOpenCount;
    if (snap.excludedFromGoal) {
      excludedDeckCount++;
      return;
    }
    activeDeckCount++;
    activeDoneTopics += snap.doneTopics;
    activeTotalTopics += snap.activeTotalTopics;
    globalDueSrs += snap.dueSrs;
    globalKgCount += snap.kgCount;
    if (snap.kgCount > 0) globalKgDeckCount++;
    globalDueRe += snap.dueRe;
    globalReWaiting += snap.reWaitingCount;
    globalSrsDailyUsed += Math.max(0, Math.round(Number(snap.srsDailyTotals?.[todayKey]) || 0));
    snap.doneTopicTimestamps.forEach(ts => allDoneTs.push(ts));
  });

  const todayMcqs = aggDaily.get(todayKey) || 0;
  let last7Sum = 0;
  for (let i = 0; i < 7; i++) {
    last7Sum += aggDaily.get(addDaysToDateKey(todayKey, -i)) || 0;
  }
  const avg7Mcqs = last7Sum / 7;

  const cutoff14Key = addDaysToDateKey(todayKey, -13);
  const doneIn14d = allDoneTs.filter(ts => getStudyDayKey(ts) >= cutoff14Key && getStudyDayKey(ts) <= todayKey).length;
  const velocity14PerWeek = doneIn14d / 2;
  const requiredPerWeek = Math.max(0, activeTotalTopics - activeDoneTopics) / weeksLeft;

  return {
    plan, todayKey, daysLeft, weeksLeft,
    activeDeckCount, excludedDeckCount,
    activeDoneTopics, activeTotalTopics,
    totalDoneTopics: activeDoneTopics, totalInstalledTopics: activeTotalTopics,
    globalDueSrs, globalSrsDailyUsed,
    globalKgCount, globalKgDeckCount,
    globalDueRe, globalReWaiting,
    globalTriageOpen,
    globalTotalMcqs, globalAnsweredMcqs, globalDailyMap, deckSnaps,
    todayMcqs, avg7Mcqs, doneIn14d, velocity14PerWeek, requiredPerWeek
  };
}

function renderLibraryPaceCommandBar(precomputed = null) {
  const container = $('lib-pace-metrics') || $('lib-pace-bar');
  if (!container) return;
  const m = precomputed || getPaceMetricsFromStats();
  const aheadOrOn = m.velocity14PerWeek >= m.requiredPerWeek;
  const topicsPct = m.activeTotalTopics > 0 ? Math.min(100, Math.round((m.activeDoneTopics / m.activeTotalTopics) * 100)) : 0;
  container.innerHTML = `
    <div class="lib-prog-stats">
      <div class="lib-prog-cell" title="Target: ${escHtml(fmtDMY(m.plan.examDate))}">
        <span class="lib-pace-k">Countdown</span>
        <div class="lib-pace-v"><strong class="lib-pace-main">${m.daysLeft}d</strong></div>
      </div>
      <div class="lib-prog-cell">
        <span class="lib-pace-k">Topics</span>
        <div class="lib-pace-v"><strong class="lib-pace-main">${m.activeDoneTopics} / ${m.activeTotalTopics}</strong> <span class="lib-pace-sub">(${topicsPct}%)</span></div>
      </div>
      <div class="lib-prog-cell">
        <span class="lib-pace-k">Pace</span>
        <div class="lib-pace-v${aheadOrOn ? ' pace-ok' : ' pace-warn'}"><strong class="lib-pace-main">${m.velocity14PerWeek.toFixed(1)}/${m.requiredPerWeek.toFixed(1)}</strong> <span class="lib-pace-sub">/wk</span></div>
      </div>
      <div class="lib-prog-cell">
        <span class="lib-pace-k">7d Avg</span>
        <div class="lib-pace-v"><strong class="lib-pace-main">${Math.round(m.avg7Mcqs)}/${m.plan.targetMcqsPerDay}</strong> <span class="lib-pace-sub">MCQs</span></div>
      </div>
    </div>
  `;
  const triageBtn = $('lib-triage-btn');
  if (triageBtn) {
    triageBtn.innerHTML = `${icon('flag')} ${m.globalTriageOpen}`;
    triageBtn.classList.toggle('is-active', m.globalTriageOpen > 0);
    triageBtn.classList.toggle('is-muted', m.globalTriageOpen <= 0);
  }
}

function renderDashboardPaceStrip() {
  const el = $('dash-pace-strip');
  if (!el || !state.currentDeck) return;
  const m = getPaceMetricsFromStats();
  const effPlan = resolveDeckPlan(m.plan, state.currentProg?.deckPlan);
  const snap = getLiveDeckStatSnapshot(state.currentDeck.meta.id, m.plan);
  const doneT = snap ? snap.doneTopics : 0;
  const totT = snap ? snap.activeTotalTopics : 0;
  const deckDue = snap ? snap.dueSrs : getDueSrsIds().length;
  const planBadge = effPlan.excludedFromGoal
    ? `<span class="dash-plan-badge excluded">Ngoài mục tiêu BSNT</span>`
    : (effPlan.hasOverrides ? `<span class="dash-plan-badge custom">Kế hoạch riêng</span>` : '');
  el.innerHTML = `
    <div class="dash-pace-items">
      <span>${icon('countdown', 'ic-lg')} Còn <strong>${m.daysLeft} ngày</strong></span>
      <span class="dash-pace-sep">·</span>
      <span>${icon('note', 'ic-lg')} Hôm nay: <strong>${m.todayMcqs}</strong> câu</span>
      <span class="dash-pace-sep">·</span>
      <span>${icon('books', 'ic-lg')} Môn này: <strong>${doneT}/${totT}</strong> chủ đề</span>
      <span class="dash-pace-sep">·</span>
      <span>${icon('srs-due', 'ic-lg')} SRS đến hạn: <strong>${deckDue}</strong></span>
    </div>
    <div class="dash-pace-actions">
      ${planBadge}
      <button type="button" id="dash-open-plan-btn" class="dash-pace-plan-btn">${icon('settings')} Kế hoạch</button>
    </div>
  `;
}

function openStudyPlanModal() {
  const p = loadStudyPlan();
  const m = getPaceMetricsFromStats(p);
  $('plan-exam-date').value = p.examDate;
  $('plan-auto-topics-summary').textContent = `Đang tính tự động từ ${m.activeDeckCount} bộ đề đang bật (${m.activeTotalTopics} chủ đề)`;
  $('plan-target-mcqs').value = p.targetMcqsPerDay;
  if ($('plan-srs-budget')) $('plan-srs-budget').value = p.srsDailyBudget;
  $('plan-min-cov').value = p.minCoveragePct;
  $('plan-min-acc').value = p.minAccuracyPct;
  $('study-plan-modal').classList.remove('hidden');
  requestAnimationFrame(() => $('plan-exam-date').focus());
}

function saveStudyPlanFromModal(e) {
  e.preventDefault();
  saveStudyPlan({
    examDate: $('plan-exam-date').value,
    targetMcqsPerDay: $('plan-target-mcqs').value,
    srsDailyBudget: $('plan-srs-budget')?.value,
    minCoveragePct: $('plan-min-cov').value,
    minAccuracyPct: $('plan-min-acc').value
  });
  $('study-plan-modal').classList.add('hidden');
  renderLibraryPaceCommandBar();
  appHooks.renderLibrary();
  if (state.currentDeck && $('page-dashboard').classList.contains('active')) appHooks.renderDashboard();
  toast('Đã cập nhật kế hoạch ôn thi chung');
}

function openDeckPlanModal() {
  if (!state.currentDeck || !state.currentProg) return;
  const gp = loadStudyPlan();
  const dp = normalizeDeckPlan(state.currentProg.deckPlan);
  $('dplan-deck-title').textContent = state.currentDeck.meta.title;
  $('dplan-excluded').checked = !!dp.excludedFromGoal;
  $('dplan-mcqs').value = dp.targetMcqsPerDay !== null ? String(dp.targetMcqsPerDay) : '';
  $('dplan-mcqs').placeholder = `Mặc định chung: ${gp.targetMcqsPerDay}`;
  if ($('dplan-srs-budget')) {
    $('dplan-srs-budget').value = dp.srsDailyBudget !== null ? String(dp.srsDailyBudget) : '';
    $('dplan-srs-budget').placeholder = `Mặc định chung: ${gp.srsDailyBudget}`;
  }
  $('dplan-cov').value = dp.minCoveragePct !== null ? String(dp.minCoveragePct) : '';
  $('dplan-cov').placeholder = `Mặc định chung: ${gp.minCoveragePct}%`;
  $('dplan-acc').value = dp.minAccuracyPct !== null ? String(dp.minAccuracyPct) : '';
  $('dplan-acc').placeholder = `Mặc định chung: ${gp.minAccuracyPct}%`;
  $('dplan-finish').value = dp.targetFinishDate || '';
  $('deck-plan-modal').classList.remove('hidden');
  requestAnimationFrame(() => $('dplan-mcqs').focus());
}

function saveDeckPlanFromModal(e) {
  e.preventDefault();
  if (!state.currentDeck || !state.currentProg) return;
  const now = Date.now();
  state.currentProg.deckPlan = normalizeDeckPlan({
    excludedFromGoal: !!$('dplan-excluded').checked,
    targetMcqsPerDay: $('dplan-mcqs').value,
    srsDailyBudget: $('dplan-srs-budget')?.value,
    minCoveragePct: $('dplan-cov').value,
    minAccuracyPct: $('dplan-acc').value,
    targetFinishDate: $('dplan-finish').value || null,
    _ts: now
  });
  reconcileWriteOnceDoneAt(state.currentDeck, state.currentProg, loadStudyPlan());
  saveProgRecord(state.currentDeck.meta.id, state.currentProg, state.currentDeck);
  scheduleSaveProg(true);
  $('deck-plan-modal').classList.add('hidden');
  appHooks.renderDashboard();
  toast('Đã lưu kế hoạch môn: ' + state.currentDeck.meta.title);
}

function resetDeckPlanOverrides() {
  if (!state.currentDeck || !state.currentProg) return;
  state.currentProg.deckPlan = Object.assign(defaultDeckPlan(), { _ts: Date.now() });
  reconcileWriteOnceDoneAt(state.currentDeck, state.currentProg, loadStudyPlan());
  saveProgRecord(state.currentDeck.meta.id, state.currentProg, state.currentDeck);
  scheduleSaveProg(true);
  $('deck-plan-modal').classList.add('hidden');
  appHooks.renderDashboard();
  toast('Đã khôi phục mặc định chung cho môn này');
}

async function toggleDeckExcludedFromLibrary(deckId) {
  if (!deckId) return;
  const uid = state.activeUser?.id || 'anon';
  const isCurrent = state.currentDeck && state.currentDeck.meta.id === deckId;
  const prog = isCurrent ? state.currentProg : await loadProgAsync(deckId, uid);
  const dp = normalizeDeckPlan(prog.deckPlan);
  dp.excludedFromGoal = !dp.excludedFromGoal;
  dp._ts = Date.now();
  prog.deckPlan = dp;

  const statKey = progressStoreKey(deckId, uid);
  const existingStat = caches.deckStatsCache.get(statKey);
  if (isCurrent) {
    saveProgRecord(deckId, prog, state.currentDeck, uid);
  } else if (existingStat && Array.isArray(existingStat.topicsSummary)) {
    // Update IDB progress & mirror deckPlan directly into cached deck_stats (zero full-deck load)
    caches.progCache.set(statKey, normalizeProgObj(prog));
    await idbPutProgress(deckId, prog, uid).catch(() => {});
    const gp = loadStudyPlan(uid);
    const effPlan = resolveDeckPlan(gp, dp);
    const ev = evaluateTopicsFromSummary(existingStat.topicsSummary, existingStat.topicMeta, effPlan);
    const nextStat = Object.assign({}, existingStat, {
      deckPlan: dp,
      totalTopics: ev.totalTopics,
      doneTopics: ev.doneTopics,
      skippedTopics: ev.skippedTopics,
      doneTopicTimestamps: ev.doneTopicTimestamps,
      updatedAt: Date.now()
    });
    caches.deckStatsCache.set(statKey, nextStat);
    await idbPutDeckStat(nextStat).catch(() => {});
  } else {
    const deckObj = await idbGetDeck(deckId).catch(() => null);
    saveProgRecord(deckId, prog, deckObj, uid);
  }

  appHooks.markSyncDirty();
  if (state.activeUser && navigator.onLine && !state.syncInFlight) {
    appHooks.syncDeckWithSupabase(deckId, { silent: true });
  }
  renderLibraryPaceCommandBar();
  appHooks.renderLibrary();
  toast(dp.excludedFromGoal ? 'Đã bỏ qua bộ đề khỏi mục tiêu BSNT' : 'Đã đưa bộ đề vào mục tiêu BSNT');
}

export {
  defaultStudyPlan,
  clampInt,
  normalizeStudyPlan,
  loadStudyPlan,
  saveStudyPlan,
  defaultDeckPlan,
  clampOptionalInt,
  normalizeDeckPlan,
  hasCustomDeckPlanOverrides,
  resolveDeckPlan,
  getNodeMetaEntry,
  ensureNodeMetaEntry,
  computeNodeStatus,
  aggregateDeckTopicCounters,
  evaluateTopicsFromSummary,
  buildDeckStatsRecord,
  reconcileWriteOnceDoneAt,
  toggleTopicDone,
  toggleTopicSkip,
  getLiveDeckStatSnapshot,
  getPaceMetricsFromStats,
  renderLibraryPaceCommandBar,
  renderDashboardPaceStrip,
  openStudyPlanModal,
  saveStudyPlanFromModal,
  openDeckPlanModal,
  saveDeckPlanFromModal,
  resetDeckPlanOverrides,
  toggleDeckExcludedFromLibrary
};
