/* === [js/mock-history.js — Durable #exam draft storage, attempt history & compact UI renderers] === */
import { lsKey } from './config.js';
import { caches } from './state.js';
import { escHtml } from './utils.js';

export const MAX_EXAM_HISTORY = 50;
const DRAFT_KEY = () => lsKey('exam_draft');

function readDraftMap() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY());
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  } catch {
    return {};
  }
}

function writeDraftMap(map) {
  try {
    if (!map || typeof map !== 'object' || !Object.keys(map).length) {
      localStorage.removeItem(DRAFT_KEY());
      return true;
    }
    localStorage.setItem(DRAFT_KEY(), JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function fmtExamMMSS(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function fmtAttemptDate(ts) {
  const d = new Date(Number(ts) || Date.now());
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi}`;
}

export function saveExamDraft(uid, deck, examState) {
  if (!uid || !deck?.meta?.id || !examState || examState.submitted) return null;
  const now = Date.now();
  const units = Array.isArray(examState.units) && examState.units.length
    ? examState.units
    : (examState.questions || []).map(q => ({ type: 'single', questions: [q] }));
  const unitSpec = [];
  const qIds = [];
  units.forEach(u => {
    if (u.type === 'case' && Array.isArray(u.questions) && u.questions.length) {
      const ids = u.questions.map(q => q.id);
      ids.forEach(id => qIds.push(id));
      unitSpec.push({ kind: 'case', caseId: u.caseId, qIds: ids });
    } else if (u.questions && u.questions[0]) {
      const id = u.questions[0].id;
      qIds.push(id);
      unitSpec.push({ kind: 'q', qId: id });
    }
  });
  const optOrders = {};
  qIds.forEach(id => {
    const ord = caches.shuffledOptOrders.get(id);
    if (Array.isArray(ord) && ord.length > 0) optOrders[String(id)] = ord.slice();
  });
  const answers = {};
  if (examState.answers instanceof Map) {
    examState.answers.forEach((val, id) => {
      if (val && typeof val === 'object') {
        answers[String(id)] = {
          chosen: Array.isArray(val.chosen) ? val.chosen.slice() : val.chosen,
          ok: !!val.ok,
          ts: Number(val.ts) || now
        };
      }
    });
  }
  const elims = {};
  if (examState.elims instanceof Map) {
    examState.elims.forEach((list, id) => {
      if (Array.isArray(list) && list.length) elims[String(id)] = list.slice();
    });
  }
  const elapsedSec = Math.max(0, Math.floor(
    Number.isFinite(examState.elapsedSec)
      ? examState.elapsedSec
      : (now - (Number(examState.startTime) || now)) / 1000
  ));
  const clockMode = examState.mode || 'none';
  const durationSec = clockMode === 'countdown' ? Math.max(0, Math.floor(Number(examState.limitSec) || 0)) : 0;
  const remainingSec = durationSec > 0 ? Math.max(0, durationSec - elapsedSec) : 0;
  const draft = {
    uid: String(uid),
    deckId: String(deck.meta.id),
    deckName: String(deck.meta.title || deck.meta.id),
    title: `Thi thử ${deck.meta.title || ''}`.trim(),
    clockMode,
    durationSec,
    remainingSec,
    elapsedSec,
    startedAt: Number(examState.startTime) || now,
    savedAt: now,
    unitSpec,
    optOrders,
    answers,
    elims
  };
  const map = readDraftMap();
  map[String(uid)] = draft;
  writeDraftMap(map);
  return draft;
}

export function loadExamDraft(uid, deckId = null) {
  if (!uid) return null;
  const map = readDraftMap();
  const draft = map[String(uid)];
  if (!draft || typeof draft !== 'object') return null;
  if (!draft.deckId || !Array.isArray(draft.unitSpec) || !draft.unitSpec.length) return null;
  if (draft.uid && String(draft.uid) !== String(uid)) return null;
  if (deckId != null && String(draft.deckId) !== String(deckId)) return null;
  return draft;
}

export function clearExamDraft(uid, deckId = null) {
  if (!uid) return false;
  const map = readDraftMap();
  const key = String(uid);
  const existing = map[key];
  if (!existing) return false;
  if (deckId != null && String(existing.deckId) !== String(deckId)) return false;
  delete map[key];
  writeDraftMap(map);
  return true;
}

export function hydrateExamUnitsFromDraft(deck, unitSpec, optOrders = null) {
  const qById = new Map();
  (deck?.questions || []).forEach(q => qById.set(String(q.id), q));
  const units = [];
  (Array.isArray(unitSpec) ? unitSpec : []).forEach(entry => {
    if (!entry || typeof entry !== 'object') return;
    if (entry.kind === 'case' && Array.isArray(entry.qIds)) {
      const qs = entry.qIds.map(id => qById.get(String(id))).filter(Boolean);
      if (qs.length) units.push({ type: 'case', caseId: entry.caseId, questions: qs });
    } else if (entry.kind === 'q' && entry.qId != null) {
      const q = qById.get(String(entry.qId));
      if (q) units.push({ type: 'single', questions: [q] });
    }
  });
  if (optOrders && typeof optOrders === 'object') {
    Object.keys(optOrders).forEach(k => {
      const ord = optOrders[k];
      const q = qById.get(String(k));
      if (q && Array.isArray(ord) && ord.length > 0) {
        caches.shuffledOptOrders.set(q.id, ord.slice());
      }
    });
  }
  return { units, questions: units.flatMap(u => u.questions) };
}

export function buildExamAttemptRecord({ deck, examState, correct, total, answered, elapsedSec, nowTs = Date.now() }) {
  const secTitleMap = new Map();
  (deck?.sections || []).forEach(s => secTitleMap.set(String(s.id), s.name || String(s.id)));
  const topicBuckets = new Map();
  const qs = Array.isArray(examState?.questions) ? examState.questions : [];
  qs.forEach(q => {
    const tid = String(q.sec ?? 'other');
    const b = topicBuckets.get(tid) || { topicId: tid, topicTitle: secTitleMap.get(tid) || tid, correct: 0, total: 0 };
    b.total++;
    const a = examState?.answers?.get?.(q.id);
    if (a && a.ok) b.correct++;
    topicBuckets.set(tid, b);
  });
  const byTopic = [...topicBuckets.values()]
    .map(b => ({
      topicId: b.topicId,
      topicTitle: b.topicTitle,
      correct: b.correct,
      total: b.total,
      accuracy: b.total > 0 ? Math.round((b.correct / b.total) * 1000) / 10 : 0
    }))
    .sort((a, b) => a.accuracy - b.accuracy || b.total - a.total);
  const safeTotal = Math.max(0, Math.round(Number(total) || qs.length));
  const safeCorrect = Math.max(0, Math.min(safeTotal, Math.round(Number(correct) || 0)));
  const safeAnswered = Math.max(0, Math.min(safeTotal, Math.round(Number(answered) || 0)));
  const safeElapsed = Math.max(0, Math.round(Number(elapsedSec) || 0));
  const durationSec = examState?.mode === 'countdown' ? Math.max(0, Math.round(Number(examState.limitSec) || 0)) : 0;
  const rand = Math.random().toString(36).slice(2, 6);
  return {
    id: `ex_${nowTs}_${rand}`,
    submittedAt: nowTs,
    durationSec,
    elapsedSec: safeElapsed,
    total: safeTotal,
    answered: safeAnswered,
    correct: safeCorrect,
    accuracy: safeTotal > 0 ? Math.round((safeCorrect / safeTotal) * 1000) / 10 : 0,
    byTopic
  };
}

export function normalizeExamHistory(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(a => a && typeof a === 'object' && Number.isFinite(Number(a.submittedAt)))
    .sort((a, b) => (Number(b.submittedAt) || 0) - (Number(a.submittedAt) || 0))
    .slice(0, MAX_EXAM_HISTORY);
}

export function mergeExamHistory(localArr = [], remoteArr = []) {
  const byKey = new Map();
  const addAll = list => {
    if (!Array.isArray(list)) return;
    list.forEach(a => {
      if (!a || typeof a !== 'object') return;
      const key = a.id || `${a.submittedAt}_${a.total}_${a.correct}`;
      if (!byKey.has(key)) byKey.set(key, a);
    });
  };
  addAll(localArr);
  addAll(remoteArr);
  return [...byKey.values()]
    .sort((a, b) => (Number(b.submittedAt) || 0) - (Number(a.submittedAt) || 0))
    .slice(0, MAX_EXAM_HISTORY);
}

export function renderExamResumeBanner(containerEl, draft, handlers = {}) {
  if (!containerEl) return;
  if (!draft) {
    containerEl.innerHTML = '';
    containerEl.classList.add('hidden');
    return;
  }
  const timeText = draft.durationSec > 0
    ? `còn ${fmtExamMMSS(draft.remainingSec)}`
    : `đã làm ${fmtExamMMSS(draft.elapsedSec)}`;
  const ansCount = Object.keys(draft.answers || {}).length;
  const totalCount = (draft.unitSpec || []).reduce((s, u) => s + (u?.kind === 'case' ? (u.qIds?.length || 0) : 1), 0);
  containerEl.innerHTML = `
    <div class="exam-resume-banner">
      <div class="exam-resume-info">
        <span class="exam-resume-title">Bài thi đang làm dở</span>
        <span class="exam-resume-meta">${timeText} · ${ansCount}/${totalCount} câu</span>
      </div>
      <div class="exam-resume-actions">
        <button type="button" class="brutal-btn primary exam-resume-btn" data-exam-resume>Tiếp tục</button>
        <button type="button" class="brutal-btn exam-discard-btn" data-exam-discard>Hủy bài</button>
      </div>
    </div>
  `;
  containerEl.classList.remove('hidden');
  containerEl.querySelector('[data-exam-resume]')?.addEventListener('click', () => handlers.onResume?.(draft));
  containerEl.querySelector('[data-exam-discard]')?.addEventListener('click', () => handlers.onDiscard?.(draft));
}

export function renderExamHistoryPanel(containerEl, historyArr) {
  if (!containerEl) return;
  const list = normalizeExamHistory(historyArr);
  if (!list.length) {
    containerEl.innerHTML = '';
    containerEl.classList.add('hidden');
    return;
  }
  const renderRows = showAll => {
    const visible = showAll ? list : list.slice(0, 5);
    const hasMore = list.length > 5;
    containerEl.innerHTML = `
      <div class="exam-hist-wrap">
        <div class="exam-hist-head">
          <span>Lịch sử thi thử (${list.length})</span>
          ${hasMore ? `<button type="button" class="exam-hist-more-btn" data-exam-hist-toggle>${showAll ? 'Thu gọn' : `Xem thêm (${list.length - 5})`}</button>` : ''}
        </div>
        <div class="exam-hist-list">
          ${visible.map((a, idx) => {
            const acc = Number(a.accuracy) || 0;
            const accCls = acc < 50 ? 'is-bad' : (acc < 70 ? 'is-weak' : 'is-ok');
            const topics = Array.isArray(a.byTopic) ? a.byTopic : [];
            const topicHtml = topics.length ? `
              <div class="exam-hist-topics hidden" data-hist-topics="${idx}">
                ${topics.map(t => {
                  const tAcc = Number(t.accuracy) || 0;
                  const tCls = tAcc < 70 ? 'is-weak' : '';
                  return `<div class="exam-hist-topic-row ${tCls}">
                    <span class="exam-hist-topic-name">${escHtml(t.topicTitle || t.topicId)}</span>
                    <span class="exam-hist-topic-val">${t.correct}/${t.total} (${tAcc}%)</span>
                  </div>`;
                }).join('')}
              </div>
            ` : '';
            return `
              <div class="exam-hist-item">
                <button type="button" class="exam-hist-row" data-hist-idx="${idx}" title="Xem chi tiết theo chủ đề">
                  <span class="exam-hist-date">${fmtAttemptDate(a.submittedAt)}</span>
                  <span class="exam-hist-score">${a.correct}/${a.total}</span>
                  <span class="exam-hist-acc ${accCls}">${acc}%</span>
                  <span class="exam-hist-time">${fmtExamMMSS(a.elapsedSec)}</span>
                </button>
                ${topicHtml}
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
    containerEl.classList.remove('hidden');
    containerEl.querySelectorAll('[data-hist-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const panel = containerEl.querySelector(`[data-hist-topics="${btn.dataset.histIdx}"]`);
        if (panel) panel.classList.toggle('hidden');
      });
    });
    containerEl.querySelector('[data-exam-hist-toggle]')?.addEventListener('click', () => renderRows(!showAll));
  };
  renderRows(false);
}
