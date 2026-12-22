/* === [js/fsrs.js — Pure-JS FSRS-5 scheduling engine (zero DOM, zero upward imports)] === */
import { SRS_STEPS, STUDY_DAY_CUTOFF_HOUR } from './config.js';
import { getStudyDayKey, getStudyDayBoundary, studyDayDiff } from './clock.js';

const DAY_MS = 86400000;
const REQUEST_RETENTION = 0.90;
const FSRS_FACTOR = 19 / 81;
const FSRS_DECAY = -0.5;

// Standard FSRS-5 default 19-weight parameters
const FSRS_W = [
  0.40255, 1.18385, 3.173, 15.69105,
  7.1949, 0.5345, 1.4604, 0.0046,
  1.54575, 0.1192, 1.01925,
  1.9395, 0.11, 0.29605, 2.2698,
  0.2315, 2.9898,
  0.51655, 0.6621
];

const RATING_META = [
  { rating: 1, key: 'again', name: 'Again' },
  { rating: 2, key: 'hard', name: 'Hard' },
  { rating: 3, key: 'good', name: 'Good' },
  { rating: 4, key: 'easy', name: 'Easy' }
];

const RATING_KEY_TO_NUM = {
  again: 1,
  hard: 2,
  good: 3,
  easy: 4
};

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function round2(val) {
  return Math.round(val * 100) / 100;
}

function initStability(rating) {
  return Math.max(0.1, FSRS_W[clamp(rating, 1, 4) - 1]);
}

function initDifficulty(rating) {
  const g = clamp(rating, 1, 4);
  return clamp(FSRS_W[4] - Math.exp(FSRS_W[5] * (g - 1)) + 1, 1, 10);
}

function nextDifficulty(d, rating) {
  const g = clamp(rating, 1, 4);
  const deltaD = -FSRS_W[6] * (g - 3);
  const dPrime = d + deltaD * ((10 - d) / 9);
  const d0Easy = initDifficulty(4);
  return clamp(FSRS_W[7] * d0Easy + (1 - FSRS_W[7]) * dPrime, 1, 10);
}

function shortTermStability(s, rating) {
  const g = clamp(rating, 1, 4);
  return Math.max(0.1, s * Math.exp(FSRS_W[17] * (g - 3 + FSRS_W[18])));
}

function nextRecallStability(d, s, r, rating) {
  const g = clamp(rating, 1, 4);
  const hardPenalty = g === 2 ? FSRS_W[15] : 1;
  const easyBonus = g === 4 ? FSRS_W[16] : 1;
  const inc = Math.exp(FSRS_W[8])
    * (11 - d)
    * Math.pow(Math.max(0.1, s), -FSRS_W[9])
    * (Math.exp((1 - r) * FSRS_W[10]) - 1)
    * hardPenalty
    * easyBonus
    + 1;
  return Math.max(0.1, s * inc);
}

function nextForgetStability(d, s, r) {
  const sPost = FSRS_W[11]
    * Math.pow(clamp(d, 1, 10), -FSRS_W[12])
    * (Math.pow(Math.max(0.1, s) + 1, FSRS_W[13]) - 1)
    * Math.exp((1 - r) * FSRS_W[14]);
  return Math.max(0.1, Math.min(Math.max(0.1, s), sPost));
}

function rawIntervalFromStability(s, retention = REQUEST_RETENTION) {
  const r = clamp(Number(retention) || REQUEST_RETENTION, 0.5, 0.99);
  const raw = (Math.max(0.1, s) / FSRS_FACTOR) * (Math.pow(r, 1 / FSRS_DECAY) - 1);
  return Math.max(1, Math.round(raw));
}

function nearestLegacyStep(intervalDays) {
  if (!(intervalDays > 0)) return 0;
  let bestIdx = 0;
  let bestDiff = Math.abs(SRS_STEPS[0] - intervalDays);
  for (let i = 1; i < SRS_STEPS.length; i++) {
    const diff = Math.abs(SRS_STEPS[i] - intervalDays);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function normalizeFsrsCard(srsEntry, nowTs = Date.now()) {
  if (!srsEntry || typeof srsEntry !== 'object') {
    return { s: 0, d: 0, reps: 0, lapses: 0, state: 0, lastReview: 0 };
  }
  const f = srsEntry.fsrs;
  if (f && typeof f === 'object' && Number.isFinite(Number(f.s)) && Number(f.s) > 0 && Number.isFinite(Number(f.d))) {
    return {
      s: round2(Math.max(0.1, Number(f.s))),
      d: round2(clamp(Number(f.d), 1, 10)),
      reps: Math.max(0, Math.round(Number(f.reps) || 0)),
      lapses: Math.max(0, Math.round(Number(f.lapses) || 0)),
      state: clamp(Math.round(Number(f.state) || 0), 0, 3),
      lastReview: Number.isFinite(Number(f.lastReview)) ? Number(f.lastReview) : 0
    };
  }
  // Treat freshly tagged mf entries ({ reps: 0, intervalDays: 0, dueAt } with no step) as New cards
  const hasExplicitStep = srsEntry.step !== undefined && srsEntry.step !== null && Number.isFinite(Number(srsEntry.step));
  const legacyReps = Number(srsEntry.reps);
  const legacyInterval = Number(srsEntry.intervalDays);
  if (!hasExplicitStep && Number.isFinite(legacyReps) && legacyReps === 0 && !(legacyInterval > 0)) {
    return { s: 0, d: 0, reps: 0, lapses: 0, state: 0, lastReview: 0 };
  }
  // Legacy v5.35 record seeding ({ step, dueAt } without fsrs)
  const rawStep = hasExplicitStep ? Math.round(Number(srsEntry.step)) : (Number.isFinite(legacyReps) && legacyReps > 0 ? Math.round(legacyReps) - 1 : 0);
  const stepIdx = clamp(rawStep, 0, SRS_STEPS.length - 1);
  const s = SRS_STEPS[stepIdx];
  const dueAtNum = Number(srsEntry.dueAt);
  const lastReview = Number(srsEntry.lastRated)
    || (Number.isFinite(dueAtNum) && dueAtNum > 0 ? dueAtNum - s * DAY_MS : nowTs);
  return {
    s,
    d: 5.0,
    reps: Math.max(1, stepIdx + 1),
    lapses: 0,
    state: 2,
    lastReview
  };
}

function computeRetrievability(fsrsCard, nowTs = Date.now()) {
  if (!fsrsCard || fsrsCard.state === 0 || !(Number(fsrsCard.s) > 0)) return 0;
  const elapsedDays = fsrsCard.lastReview > 0
    ? Math.max(0, (Number(nowTs) - Number(fsrsCard.lastReview)) / DAY_MS)
    : 0;
  return Math.pow(1 + FSRS_FACTOR * (elapsedDays / Number(fsrsCard.s)), FSRS_DECAY);
}

function getExamMaxIntervalDays(examDateStr, nowTs = Date.now()) {
  const s = String(examDateStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 365;
  const daysUntilExam = studyDayDiff(getStudyDayKey(nowTs, STUDY_DAY_CUTOFF_HOUR), s);
  return Math.max(1, daysUntilExam - 3);
}

function stepFsrsState(card, rating, nowTs) {
  if (card.state === 0) {
    const s = initStability(rating);
    const d = initDifficulty(rating);
    return {
      s: round2(s),
      d: round2(d),
      reps: 1,
      lapses: 0,
      state: rating === 1 ? 1 : 2,
      lastReview: nowTs
    };
  }
  const elapsedDays = card.lastReview > 0
    ? Math.max(0, (nowTs - card.lastReview) / DAY_MS)
    : 0;
  const r = computeRetrievability(card, nowTs);
  const d = nextDifficulty(card.d, rating);
  if (rating === 1) {
    const s = card.state === 2
      ? nextForgetStability(card.d, card.s, r)
      : shortTermStability(card.s, 1);
    return {
      s: round2(s),
      d: round2(d),
      reps: card.reps + 1,
      lapses: card.lapses + (card.state === 2 ? 1 : 0),
      state: 3,
      lastReview: nowTs
    };
  }
  const s = (card.state === 1 || card.state === 3 || elapsedDays < 1)
    ? shortTermStability(card.s, rating)
    : nextRecallStability(card.d, card.s, r, rating);
  return {
    s: round2(s),
    d: round2(d),
    reps: card.reps + 1,
    lapses: card.lapses,
    state: 2,
    lastReview: nowTs
  };
}

function previewFsrsRatings(srsEntry, opts = {}) {
  const nowTs = Number.isFinite(Number(opts.nowTs)) ? Number(opts.nowTs) : Date.now();
  const retention = Number.isFinite(Number(opts.retention)) ? Number(opts.retention) : REQUEST_RETENTION;
  const maxIntervalDays = getExamMaxIntervalDays(opts.examDate, nowTs);
  const baseCard = normalizeFsrsCard(srsEntry, nowTs);

  const out = { maxIntervalDays };
  const byRating = {};
  for (const meta of RATING_META) {
    const nextFsrs = stepFsrsState(baseCard, meta.rating, nowTs);
    if (meta.rating === 1) {
      byRating[1] = {
        rating: 1,
        key: 'again',
        name: 'Again',
        intervalDays: 0,
        dueAt: nowTs,
        label: 'Now',
        fsrs: nextFsrs
      };
    } else {
      const rawDays = rawIntervalFromStability(nextFsrs.s, retention);
      byRating[meta.rating] = {
        rating: meta.rating,
        key: meta.key,
        name: meta.name,
        intervalDays: clamp(rawDays, 1, maxIntervalDays),
        dueAt: 0,
        label: '',
        fsrs: nextFsrs
      };
    }
  }

  // Ensure monotonic sanity: Hard <= Good <= Easy, capped at maxIntervalDays
  byRating[2].intervalDays = clamp(byRating[2].intervalDays, 1, maxIntervalDays);
  byRating[3].intervalDays = clamp(Math.max(byRating[3].intervalDays, byRating[2].intervalDays), 1, maxIntervalDays);
  byRating[4].intervalDays = clamp(Math.max(byRating[4].intervalDays, byRating[3].intervalDays), 1, maxIntervalDays);

  for (const r of [2, 3, 4]) {
    const days = byRating[r].intervalDays;
    byRating[r].dueAt = getStudyDayBoundary(nowTs, days, STUDY_DAY_CUTOFF_HOUR);
    byRating[r].label = `${days}d`;
  }

  for (const meta of RATING_META) {
    const entry = byRating[meta.rating];
    out[meta.rating] = entry;
    out[meta.key] = entry;
  }
  return out;
}

function rateFsrsCard(srsEntry, rating, opts = {}) {
  const nowTs = Number.isFinite(Number(opts.nowTs)) ? Number(opts.nowTs) : Date.now();
  const rNum = typeof rating === 'string'
    ? (RATING_KEY_TO_NUM[rating.toLowerCase()] || 1)
    : clamp(Math.round(Number(rating) || 1), 1, 4);
  const preview = previewFsrsRatings(srsEntry, { ...opts, nowTs });
  const chosen = preview[rNum];
  const step = rNum === 1 ? 0 : nearestLegacyStep(chosen.intervalDays);
  return {
    step,
    dueAt: chosen.dueAt,
    lastRated: nowTs,
    ts: nowTs,
    reps: chosen.fsrs.reps,
    intervalDays: chosen.intervalDays,
    fsrs: chosen.fsrs
  };
}

function seedTomorrowFsrsCard(nowTs = Date.now()) {
  const ts = Number.isFinite(Number(nowTs)) ? Number(nowTs) : Date.now();
  return {
    step: 0,
    dueAt: getStudyDayBoundary(ts, 1, STUDY_DAY_CUTOFF_HOUR),
    lastRated: ts,
    ts,
    reps: 0,
    intervalDays: 1,
    fsrs: {
      s: 1.0,
      d: 5.0,
      reps: 0,
      lapses: 0,
      state: 1,
      lastReview: ts
    }
  };
}

function sortDueItemsLowestRetrievability(items, nowTs = Date.now()) {
  const list = Array.isArray(items) ? items.slice() : [];
  return list
    .map(item => {
      const srsEntry = item?.srsEntry || null;
      const fsrsCard = normalizeFsrsCard(srsEntry, nowTs);
      const r = computeRetrievability(fsrsCard, nowTs);
      const dueAt = Number(srsEntry?.dueAt) || 0;
      return { item, r, dueAt };
    })
    .sort((a, b) => {
      if (a.r !== b.r) return a.r - b.r;
      if (a.dueAt !== b.dueAt) return a.dueAt - b.dueAt;
      const aId = a.item?.qId;
      const bId = b.item?.qId;
      if (typeof aId === 'number' && typeof bId === 'number') return aId - bId;
      return String(aId ?? '').localeCompare(String(bId ?? ''));
    })
    .map(x => x.item);
}

export {
  FSRS_W,
  REQUEST_RETENTION,
  RATING_META,
  normalizeFsrsCard,
  computeRetrievability,
  getExamMaxIntervalDays,
  previewFsrsRatings,
  rateFsrsCard,
  seedTomorrowFsrsCard,
  sortDueItemsLowestRetrievability
};
