/* === [js/re-queue.js — Blind Interleaved Reasoning Error (RE) Cooldown Engine (zero DOM)] === */
import { getStudyDayBoundary } from './clock.js';
import { shuffleArray } from './utils.js';

export const RE_COOLDOWN_INIT_DAYS = 3;
export const RE_COOLDOWN_STEP1_DAYS = 5;
export const RE_GRADUATE_STREAK = 2;

export function initReMeta(nowTs = Date.now()) {
  const ts = Number.isFinite(Number(nowTs)) ? Number(nowTs) : Date.now();
  return {
    streak: 0,
    cooldownUntil: getStudyDayBoundary(ts, RE_COOLDOWN_INIT_DAYS, 4),
    lastReviewedAt: 0,
    _ts: ts
  };
}

export function getEffectiveReCooldown(reEntry, tagTs = 0) {
  if (reEntry && typeof reEntry.cooldownUntil === 'number' && Number.isFinite(reEntry.cooldownUntil)) {
    return reEntry.cooldownUntil;
  }
  const ts = Number(tagTs) || 0;
  if (ts > 0) return getStudyDayBoundary(ts, RE_COOLDOWN_INIT_DAYS, 4);
  return 0;
}

export function isReCardDue(reEntry, tagTs = 0, nowTs = Date.now()) {
  const now = Number.isFinite(Number(nowTs)) ? Number(nowTs) : Date.now();
  return getEffectiveReCooldown(reEntry, tagTs) <= now;
}

export function gradeReColdAnswer(reEntry, isCorrect, nowTs = Date.now()) {
  const ts = Number.isFinite(Number(nowTs)) ? Number(nowTs) : Date.now();
  if (isCorrect === true) {
    const nextStreak = (Number(reEntry?.streak) || 0) + 1;
    if (nextStreak >= RE_GRADUATE_STREAK) {
      return {
        graduated: true,
        nextMeta: {
          streak: RE_GRADUATE_STREAK,
          cooldownUntil: 0,
          lastReviewedAt: ts,
          graduatedAt: ts,
          _ts: ts
        },
        statusText: '✓ Tốt nghiệp lỗi suy luận (2/2)'
      };
    }
    return {
      graduated: false,
      nextMeta: {
        streak: 1,
        cooldownUntil: getStudyDayBoundary(ts, RE_COOLDOWN_STEP1_DAYS, 4),
        lastReviewedAt: ts,
        _ts: ts
      },
      statusText: `Đúng 1/${RE_GRADUATE_STREAK} · Hẹn lại sau ${RE_COOLDOWN_STEP1_DAYS} ngày`
    };
  }
  return {
    graduated: false,
    nextMeta: {
      streak: 0,
      cooldownUntil: getStudyDayBoundary(ts, RE_COOLDOWN_INIT_DAYS, 4),
      lastReviewedAt: ts,
      _ts: ts
    },
    statusText: `Sai · Reset 0/${RE_GRADUATE_STREAK} · Hẹn lại sau ${RE_COOLDOWN_INIT_DAYS} ngày`
  };
}

export function interleaveReCandidates(items) {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? items.slice() : [];

  // Group into deckId -> topicKey -> shuffled items
  const deckMap = new Map();
  items.forEach(item => {
    const dKey = String(item?.deckId ?? '');
    const tKey = String(item?.topicKey ?? '');
    let tMap = deckMap.get(dKey);
    if (!tMap) { tMap = new Map(); deckMap.set(dKey, tMap); }
    let arr = tMap.get(tKey);
    if (!arr) { arr = []; tMap.set(tKey, arr); }
    arr.push(item);
  });

  const deckEntries = shuffleArray([...deckMap.entries()].map(([deckId, tMap]) => ({
    deckId,
    topics: shuffleArray([...tMap.entries()].map(([topicKey, list]) => ({
      topicKey,
      items: shuffleArray(list)
    }))),
    remaining: [...tMap.values()].reduce((s, a) => s + a.length, 0)
  })));

  const out = [];
  let prevDeckId = null;
  let prevTopicKey = null;

  while (out.length < items.length) {
    const aliveDecks = deckEntries.filter(d => d.remaining > 0);
    if (!aliveDecks.length) break;

    let deckPool = aliveDecks;
    if (prevDeckId !== null && aliveDecks.length >= 2) {
      const diffDecks = aliveDecks.filter(d => d.deckId !== prevDeckId);
      if (diffDecks.length) deckPool = diffDecks;
    }
    // Prefer largest remaining deck to prevent trailing clusters (array is pre-shuffled for ties)
    let chosenDeck = deckPool[0];
    for (let i = 1; i < deckPool.length; i++) {
      if (deckPool[i].remaining > chosenDeck.remaining) chosenDeck = deckPool[i];
    }

    const aliveTopics = chosenDeck.topics.filter(t => t.items.length > 0);
    let topicPool = aliveTopics;
    if (prevTopicKey !== null && aliveTopics.length >= 2) {
      const diffTopics = aliveTopics.filter(t => t.topicKey !== prevTopicKey);
      if (diffTopics.length) topicPool = diffTopics;
    }
    let chosenTopic = topicPool[0];
    for (let i = 1; i < topicPool.length; i++) {
      if (topicPool[i].items.length > chosenTopic.items.length) chosenTopic = topicPool[i];
    }

    const picked = chosenTopic.items.pop();
    chosenDeck.remaining--;
    out.push(picked);
    prevDeckId = chosenDeck.deckId;
    prevTopicKey = chosenTopic.topicKey;
  }

  return out;
}
