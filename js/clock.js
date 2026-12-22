/* === [js/clock.js — Unified 04:00 AM local study-day rollover clock] === */
import { STUDY_DAY_CUTOFF_HOUR } from './config.js';
import { toDateKey } from './utils.js';

function getStudyDayDate(ts = Date.now(), cutoffHour = STUDY_DAY_CUTOFF_HOUR) {
  const d = new Date(Number(ts) - cutoffHour * 3600000);
  d.setHours(0, 0, 0, 0);
  return d;
}

function getStudyDayKey(ts = Date.now(), cutoffHour = STUDY_DAY_CUTOFF_HOUR) {
  return toDateKey(getStudyDayDate(ts, cutoffHour));
}

function getStudyDayBoundary(baseTs = Date.now(), addDays = 0, cutoffHour = STUDY_DAY_CUTOFF_HOUR) {
  const d = getStudyDayDate(baseTs, cutoffHour);
  d.setDate(d.getDate() + Number(addDays || 0));
  d.setHours(cutoffHour, 0, 0, 0);
  return d.getTime();
}

function studyDayDiff(fromKey, toKey) {
  const parse = k => {
    const [y, m, d] = String(k || '').split('-').map(Number);
    return (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) ? Date.UTC(y, m - 1, d) : NaN;
  };
  const a = parse(fromKey), b = parse(toKey);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86400000);
}

function addDaysToDateKey(key, addDays) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + Number(addDays || 0));
  return toDateKey(dt);
}

export {
  getStudyDayDate,
  getStudyDayKey,
  getStudyDayBoundary,
  studyDayDiff,
  addDaysToDateKey
};
