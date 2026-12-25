/* === [js/parser.js — Deck parsers, search index, tag hierarchy & getDeckTopicTree] === */
import { READER_STATE_TAGS, CONTENT_TAG_CANONICAL, CONTENT_TAG_ORDER, CONTENT_TAG_VARIANTS } from './config.js';
import { state } from './state.js';
import { cleanZws, normVN, stripHtml, slugify } from './utils.js';

function buildSearchIndexItem(q) {
  const parts = [q.q, q.html ? stripHtml(q.html) : ''];
  if (q.opts) q.opts.forEach(o => parts.push(o.t));
  if (q.notes) q.notes.forEach(n => parts.push(n));
  if (q.vi) {
    parts.push(q.vi.q);
    if (q.vi.opts) q.vi.opts.forEach(o => parts.push(o.t));
    if (q.vi.notes) q.vi.notes.forEach(n => parts.push(n));
  }
  return {
    id: q.id, sec: String(q.sec), secs: q.secs ? q.secs.map(String) : [String(q.sec)],
    text: normVN(parts.join(' ')), preview: (stripHtml(q.q) || stripHtml(q.html) || '').slice(0, 90)
  };
}

function buildSearchIndex(deck) {
  return deck.questions.map(buildSearchIndexItem);
}

function updateSearchIndexEntry(deck, qId, qObj = null) {
  if (!deck) return;
  if (!Array.isArray(deck._searchIndex)) { deck._searchIndex = buildSearchIndex(deck); return; }
  const idx = deck._searchIndex.findIndex(it => it.id === qId);
  if (!qObj) {
    if (idx !== -1) deck._searchIndex.splice(idx, 1);
    return;
  }
  const next = buildSearchIndexItem(qObj);
  if (idx !== -1) deck._searchIndex[idx] = next;
  else deck._searchIndex.push(next);
}

function validateDeckSchema(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (!obj.meta || typeof obj.meta.title !== 'string' || !obj.meta.title.trim()) return false;
  if (!Array.isArray(obj.sections) || obj.sections.length === 0) return false;
  if (!Array.isArray(obj.questions) || obj.questions.length === 0) return false;
  if (!obj.meta.id) obj.meta.id = slugify(obj.meta.title);
  for (const q of obj.questions) {
    if (q.id === undefined || q.sec === undefined || !q.type) return false;
    if (!['theory', 'mc', 'tf', 'short'].includes(q.type)) return false;
  }
  return true;
}

function parseLegacyHTML(htmlText, fallbackName) {
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  const cards = doc.querySelectorAll('.question-card, .source-h1, .source-h2, .source-h3, .source-h4, .source-paragraph, .source-table-block');
  if (!cards.length) return null;
  const title = (doc.querySelector('title')?.textContent || fallbackName || 'Bộ đề Legacy').trim();
  const sections = [], questions = [];
  let curSecId = '1', qId = 1;
  const curH = { h1: '', h2: '', h3: '', h4: '' };
  const ensureSec = name => {
    let s = sections.find(x => x.name === name);
    if (!s) { s = { id: String(sections.length + 1), name }; sections.push(s); }
    curSecId = s.id;
  };
  const setHeading = (lvl, text) => {
    curH['h' + lvl] = text;
    for (let i = lvl + 1; i <= 4; i++) curH['h' + i] = '';
    ensureSec(text);
  };
  const snapshotHeadings = () => {
    const out = {};
    for (let i = 1; i <= 4; i++) if (curH['h' + i]) out['h' + i] = curH['h' + i];
    return Object.keys(out).length ? out : null;
  };
  doc.querySelectorAll('h1, h2, h3, h4, .source-h1, .source-h2, .source-h3, .source-h4, .source-paragraph, .source-table-block, .question-card').forEach(el => {
    if (el.closest('.question-card') && !el.matches('.question-card')) return;
    if (el.closest('.source-paragraph, .source-table-block') && !el.matches('.source-paragraph, .source-table-block')) return;
    if (el.matches('.source-h1, h1')) { const t = el.textContent.trim(); if (t) setHeading(1, t); }
    else if (el.matches('.source-h2, h2')) { const t = el.textContent.trim(); if (t) setHeading(2, t); }
    else if (el.matches('.source-h3, h3')) { const t = el.textContent.trim(); if (t) setHeading(3, t); }
    else if (el.matches('.source-h4, h4')) { const t = el.textContent.trim(); if (t) setHeading(4, t); }
    else if (el.matches('.source-paragraph, .source-table-block')) {
      if (!sections.length) ensureSec('Phần 1');
      const item = { id: qId++, sec: curSecId, type: 'theory', html: el.outerHTML };
      const h = snapshotHeadings(); if (h) item._headings = h;
      questions.push(item);
    }
    else if (el.matches('.question-card')) {
      if (!sections.length) ensureSec('Phần 1');
      const stemEl = el.querySelector('.question-text, .q-stem, h4, p');
      const qText = stemEl ? stemEl.innerHTML.trim() : el.textContent.trim().slice(0, 200);
      const opts = [], correct = [];
      el.querySelectorAll('.option, .choice, li').forEach((oe, idx) => {
        opts.push({ t: oe.innerHTML.trim() });
        if (oe.classList.contains('correct') || oe.dataset.correct === 'true') correct.push(idx);
      });
      const noteEl = el.querySelector('.explanation, .notes, .answer-note');
      const notes = noteEl ? [noteEl.innerHTML.trim()] : [];
      const item = opts.length
        ? { id: qId++, sec: curSecId, type: 'mc', q: qText, opts, correct: correct.length ? correct : [0], notes }
        : { id: qId++, sec: curSecId, type: 'short', q: qText, notes };
      const h = snapshotHeadings(); if (h) item._headings = h;
      const dt = el.dataset.tags || el.dataset.topics || el.dataset.topic || el.dataset.category || '';
      if (dt.trim()) item.tags = dt.split(/[,;]/).map(x => x.trim()).filter(Boolean);
      questions.push(item);
    }
  });
  return questions.length ? { meta: { id: slugify(title), title }, sections, questions } : null;
}

function parseTxtCD(text, fallbackName) {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) { try { const j = JSON.parse(trimmed); if (validateDeckSchema(j)) return j; } catch {} }
  const lines = trimmed.split(/\r?\n/), sections = [], questions = [];
  let curSec = '1', qId = 1, curQ = null;
  const curH = { h1: '', h2: '', h3: '', h4: '' };
  const snapshotHeadings = () => {
    const out = {};
    for (let i = 1; i <= 4; i++) if (curH['h' + i]) out['h' + i] = curH['h' + i];
    return Object.keys(out).length ? out : null;
  };
  const pushQ = () => { if (curQ && curQ.q) { if (!curQ.opts.length) curQ.type = 'short'; questions.push(curQ); } curQ = null; };
  for (const raw of lines) {
    const l = raw.trim(); if (!l) continue;
    if (l.startsWith('#')) {
      pushQ();
      const lvl = Math.min(4, (l.match(/^(#+)/)?.[1].length) || 1);
      const name = l.replace(/^#+\s*/, '').trim();
      if (name) {
        curH['h' + lvl] = name;
        for (let i = lvl + 1; i <= 4; i++) curH['h' + i] = '';
        sections.push({ id: String(sections.length + 1), name });
        curSec = String(sections.length);
      }
    }
    else if (/^(Q:|Câu\s*\d+[:.)])/i.test(l)) {
      pushQ();
      if (!sections.length) { sections.push({ id: '1', name: 'Chủ đề 1' }); curSec = '1'; }
      curQ = { id: qId++, sec: curSec, type: 'mc', q: l.replace(/^(Q:|Câu\s*\d+[:.)])\s*/i, ''), opts: [], correct: [], notes: [] };
      const h = snapshotHeadings(); if (h) curQ._headings = h;
    }
    else if (curQ && /^(\*?[A-H][.)]\s+)/.test(l)) { if (l.startsWith('*')) curQ.correct.push(curQ.opts.length); curQ.opts.push({ t: l.replace(/^\*?[A-H][.)]\s+/, '') }); }
    else if (curQ && /^(Note:|Giải thích:)/i.test(l)) { curQ.notes.push(l.replace(/^(Note:|Giải thích:)\s*/i, '')); }
  }
  pushQ();
  if (!questions.length) return null;
  const title = (fallbackName || 'TXT Deck').replace(/\.[^.]+$/, '');
  return { meta: { id: slugify(title), title }, sections, questions };
}

function ingestRawContent(content, filename = '') {
  const txt = (content || '').trim();
  if (!txt) return { error: 'Wrong format' };
  let deck = null, embeddedProg = null;
  if (txt.includes('id="app-data"') || txt.includes("id='app-data'")) {
    const doc = new DOMParser().parseFromString(txt, 'text/html');
    const el = doc.getElementById('app-data');
    if (el) { try { const p = JSON.parse(el.textContent); if (validateDeckSchema(p)) deck = p; } catch {} }
    const pe = doc.getElementById('embedded-progress');
    if (pe) { try { embeddedProg = JSON.parse(pe.textContent); } catch {} }
  }
  if (!deck && txt.startsWith('{')) { try { const p = JSON.parse(txt); if (validateDeckSchema(p)) deck = p; } catch {} }
  if (!deck && (txt.includes('<html') || txt.includes('question-card') || txt.includes('source-h'))) { const p = parseLegacyHTML(txt, filename); if (p && validateDeckSchema(p)) deck = p; }
  if (!deck) { const p = parseTxtCD(txt, filename); if (p && validateDeckSchema(p)) deck = p; }
  if (!deck) return { error: 'Wrong format' };
  normalizeDeckContentTags(deck);
  return { deck, embeddedProg };
}

function toTagList(val) {
  if (Array.isArray(val)) return val.map(v => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '').filter(Boolean);
  if (typeof val === 'string' || typeof val === 'number') { const s = String(val).trim(); return s ? [s] : []; }
  return [];
}

function normalizeContentTag(raw) {
  const cleaned = cleanZws(String(raw ?? '')).replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const low = cleaned.toLowerCase();
  if (READER_STATE_TAGS.has(low)) return '';
  return CONTENT_TAG_CANONICAL[low] || cleaned;
}

function sortContentTags(tags) {
  return [...tags].sort((a, b) => {
    const ia = CONTENT_TAG_ORDER.indexOf(a);
    const ib = CONTENT_TAG_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) {
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    }
    return String(a).localeCompare(String(b), 'vi');
  });
}

function getContentTagVariant(tag) {
  const norm = normalizeContentTag(tag);
  return CONTENT_TAG_VARIANTS[norm] || 'other';
}

function isPrimaryTrackTag(tag) {
  const norm = normalizeContentTag(tag);
  return Boolean(norm && Object.prototype.hasOwnProperty.call(CONTENT_TAG_VARIANTS, norm));
}

function getQuestionContentTags(q) {
  if (!q || typeof q !== 'object') return [];
  const rawList = [...toTagList(q.tags), ...toTagList(q.tag)];
  if (!rawList.length) return [];
  const seen = new Map();
  for (const raw of rawList) {
    const norm = normalizeContentTag(raw);
    if (!norm) continue;
    const key = normVN(norm);
    if (!seen.has(key)) seen.set(key, norm);
  }
  return sortContentTags(seen.values());
}

function splitQuestionContentTags(q) {
  const all = getQuestionContentTags(q);
  const primary = [];
  const extra = [];
  for (const t of all) {
    if (isPrimaryTrackTag(t)) primary.push(t);
    else extra.push(t);
  }
  return { primary, extra };
}

function normalizeDeckContentTags(deck) {
  if (!deck || !Array.isArray(deck.questions)) return deck;
  for (const q of deck.questions) {
    const normTags = getQuestionContentTags(q);
    if (normTags.length) q.tags = normTags;
    else if ('tags' in q) delete q.tags;
    if ('tag' in q) delete q.tag;
  }
  return deck;
}

function collectDeckContentTagCounts(deck) {
  const counts = new Map();
  if (!deck || !Array.isArray(deck.questions)) return [];
  for (const q of deck.questions) {
    if (q.type === 'theory') continue;
    const tags = getQuestionContentTags(q);
    for (const t of tags) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return sortContentTags(counts.keys()).map(t => [t, counts.get(t)]);
}

function splitHierarchyTag(str) {
  const parts = String(str || '').split(/\s*(?:>|›|»|::|\|)\s*|\s+(?:\/|—|–)\s+/).map(s => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts : [String(str || '').trim()].filter(Boolean);
}

function detectImportTagSources(deck) {
  const sources = [];
  const sampleQs = deck.questions.filter(q => q.type !== 'theory');
  const inspectQs = sampleQs.length ? sampleQs : deck.questions;
  const NOISE_CLS_KEYS = new Set(['confidence', 'score', 'reason', 'reasoning', 'rationale', 'explanation', 'id', 'model', 'prompt', 'raw', 'notes', 'timestamp', '_ts']);
  const TOP_TAG_KEYS = ['tags', 'tag', 'topics', 'topic', 'subtopics', 'subtopic', 'categories', 'category', 'system', 'systems', 'organ', 'organs', 'domain', 'domains', 'subject', 'subjects', 'chapter', 'chapters', 'module', 'modules', 'unit', 'units', 'group', 'groups', 'difficulty', 'level', 'level1', 'level2', 'level3', 'l1', 'l2', 'l3', 'tier1', 'tier2', 'tier3', 'bloom', 'source'];
  const PATH_ARRAY_KEYS = new Set(['hierarchy', 'path', 'levels', 'breadcrumb', 'breadcrumbs']);

  const addSource = (id, label, getter, isOriginal = false) => {
    const uniq = new Set();
    let hasMulti = false, populated = 0;
    inspectQs.forEach(q => {
      const vals = getter(q);
      if (vals.length) populated++;
      if (vals.length > 1) hasMulti = true;
      (vals.length ? vals : ['Khác']).forEach(v => uniq.add(v));
    });
    if (!isOriginal && populated === 0) return;
    const preview = [...uniq].slice(0, 4).join(', ') + (uniq.size > 4 ? ` (+${uniq.size - 4})` : '');
    sources.push({ id, label, sub: `${uniq.size} nhóm · ${preview}`, hasMulti, isOriginal, getTags: getter });
  };

  const addHierarchicalLevels = (baseId, baseLabel, rawGetter) => {
    let maxDepth = 1;
    inspectQs.forEach(q => rawGetter(q).forEach(t => { const d = splitHierarchyTag(t).length; if (d > maxDepth) maxDepth = d; }));
    if (maxDepth > 1) {
      const cap = Math.min(maxDepth, 5);
      for (let lvl = 1; lvl <= cap; lvl++) {
        addSource(`${baseId}__lvl${lvl}`, `${baseLabel} — Cấp ${lvl} (Level ${lvl})`, q => {
          const vals = rawGetter(q).map(t => {
            const segs = splitHierarchyTag(t);
            return segs[Math.min(lvl, segs.length) - 1];
          }).filter(Boolean);
          return [...new Set(vals)];
        });
      }
      addSource(`${baseId}__path`, `${baseLabel} — Đường dẫn đầy đủ`, q => [...new Set(rawGetter(q))]);
    } else {
      addSource(baseId, baseLabel, q => [...new Set(rawGetter(q))]);
    }
  };

  // 1. Scan q.classification.* keys
  const clsKeys = [];
  inspectQs.forEach(q => {
    if (q.classification && typeof q.classification === 'object') {
      Object.keys(q.classification).forEach(k => {
        if (!NOISE_CLS_KEYS.has(k) && !clsKeys.includes(k)) clsKeys.push(k);
      });
    }
  });
  // Prioritize 'topics' first if present
  clsKeys.sort((a, b) => (a === 'topics' ? -1 : b === 'topics' ? 1 : 0));
  clsKeys.forEach(k => {
    if (PATH_ARRAY_KEYS.has(k.toLowerCase()) && inspectQs.some(q => Array.isArray(q.classification?.[k]) && q.classification[k].length > 1)) {
      let maxD = 0;
      inspectQs.forEach(q => { const a = toTagList(q.classification?.[k]); if (a.length > maxD) maxD = a.length; });
      const cap = Math.min(maxD, 5);
      for (let lvl = 1; lvl <= cap; lvl++) {
        addSource(`cls:${k}:lvl${lvl}`, `Phân loại (${k}) — Cấp ${lvl} (Level ${lvl})`, q => {
          const a = toTagList(q.classification?.[k]);
          return a.length ? [a[Math.min(lvl, a.length) - 1]] : [];
        });
      }
      addSource(`cls:${k}:full`, `Phân loại (${k}) — Toàn đường dẫn`, q => {
        const a = toTagList(q.classification?.[k]);
        return a.length ? [a.join(' › ')] : [];
      });
    } else {
      const label = k === 'topics' ? 'Nhóm chủ đề phân loại (classification.topics)' : `Nhóm tag: classification.${k}`;
      addHierarchicalLevels(`cls:${k}`, label, q => toTagList(q.classification?.[k]));
    }
  });

  // 2. Scan recognized top-level tag fields on q (keep orthogonal exam-track tags like NTRU/CCHN separate from topic groupings)
  const canonicalTrackSet = new Set(Object.values(CONTENT_TAG_CANONICAL));
  TOP_TAG_KEYS.forEach(k => {
    if (!inspectQs.some(q => toTagList(q[k]).length > 0)) return;
    if (k === 'tags' || k === 'tag') {
      const uniqNorm = new Set();
      inspectQs.forEach(q => getQuestionContentTags(q).forEach(t => uniqNorm.add(t)));
      if (uniqNorm.size > 0 && [...uniqNorm].every(t => canonicalTrackSet.has(t))) return;
    }
    addHierarchicalLevels(`field:${k}`, `Nhóm tag: ${k}`, q => toTagList(q[k]));
  });

  // 3. Scan HTML / Markdown heading levels (q._headings)
  const presentH = [1, 2, 3, 4].filter(lvl => inspectQs.some(q => q._headings && q._headings['h' + lvl]));
  presentH.forEach(lvl => {
    addSource(`heading:h${lvl}`, `Cấp tiêu đề HTML/MD: H${lvl}`, q => {
      if (!q._headings) return [];
      for (let i = lvl; i >= 1; i--) if (q._headings['h' + i]) return [q._headings['h' + i]];
      return [];
    });
  });
  if (presentH.includes(1) && presentH.includes(2)) {
    addSource('heading:h1h2', 'Cấp tiêu đề kết hợp: H1 › H2', q => {
      const h = q._headings; if (!h) return [];
      const parts = [h.h1, h.h2].filter(Boolean);
      return parts.length ? [parts.join(' › ')] : [];
    });
  }

  // 4. Scan deck.sections numeric level hierarchy if present
  const secLevels = [...new Set((deck.sections || []).map(s => Number(s.level)).filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  if (secLevels.length > 1) {
    const ancestorBySecId = new Map();
    const activeLvl = {};
    (deck.sections || []).forEach(s => {
      const lvl = Number(s.level) || secLevels[secLevels.length - 1];
      activeLvl[lvl] = s.name;
      secLevels.forEach(l => { if (l > lvl) delete activeLvl[l]; });
      ancestorBySecId.set(String(s.id), Object.assign({}, activeLvl));
    });
    secLevels.forEach(lvl => {
      addSource(`seclvl:${lvl}`, `Cấp chương gốc: Level ${lvl}`, q => {
        const anc = ancestorBySecId.get(String(q.sec));
        if (!anc) return [];
        for (let l = lvl; l >= secLevels[0]; l--) if (anc[l]) return [anc[l]];
        return [];
      });
    });
  }

  // 5. Explicit parentId tree or section-name hierarchy ("—", "›", etc.)
  const origSecById = new Map((deck.sections || []).map(s => [String(s.id), s]));
  const origSecName = new Map((deck.sections || []).map(s => [String(s.id), s.name]));
  const hasExplicitParent = (deck.sections || []).some(s => s.parentId && origSecById.has(String(s.parentId)));
  if (hasExplicitParent) {
    const getMotherNameOfSec = sid => {
      const s = origSecById.get(String(sid));
      if (!s) return String(sid);
      const p = s.parentId ? origSecById.get(String(s.parentId)) : null;
      return p ? p.name : s.name;
    };
    addSource('orig_tree', 'Giữ nguyên cấu trúc Chủ đề mẹ → Chủ đề con gốc (parentId)', q => {
      const sids = Array.isArray(q.secs) && q.secs.length ? q.secs : [String(q.sec)];
      return [...new Set(sids.map(getMotherNameOfSec).filter(Boolean))];
    }, true);
    sources[sources.length - 1].isOrigTree = true;
    addSource('orig_sub', 'Chủ đề con gốc của file (parentId children)', q => {
      const sids = Array.isArray(q.secs) && q.secs.length ? q.secs : [String(q.sec)];
      return [...new Set(sids.map(id => origSecName.get(String(id)) || String(id)).filter(Boolean))];
    });
  } else {
    const splitSecs = (deck.sections || []).map(s => ({ s, parts: splitHierarchyTag(s.name) }));
    if (splitSecs.some(x => x.parts.length >= 2)) {
      const l1ById = new Map(splitSecs.map(x => [String(x.s.id), x.parts[0]]));
      const l2ById = new Map(splitSecs.map(x => [String(x.s.id), x.parts.length >= 2 ? x.parts.slice(1).join(' › ') : x.parts[0]]));
      addSource('sec_hier_l1', 'Chương gốc — Cấp 1 (Chủ đề mẹ)', q => {
        const sids = Array.isArray(q.secs) && q.secs.length ? q.secs : [String(q.sec)];
        return [...new Set(sids.map(id => l1ById.get(String(id)) || origSecName.get(String(id))).filter(Boolean))];
      });
      addSource('sec_hier_l2', 'Chương gốc — Cấp 2 (Chủ đề con)', q => {
        const sids = Array.isArray(q.secs) && q.secs.length ? q.secs : [String(q.sec)];
        return [...new Set(sids.map(id => l2ById.get(String(id)) || origSecName.get(String(id))).filter(Boolean))];
      });
    }
  }

  // 6. Always include original flat sections
  addSource('original', 'Giữ nguyên danh sách chương gốc của file (sections)', q => {
    const sids = Array.isArray(q.secs) && q.secs.length ? q.secs : [String(q.sec)];
    return [...new Set(sids.map(id => origSecName.get(String(id)) || String(id)).filter(Boolean))];
  }, true);

  // Place explicit parentId tree first so structured Mother -> Sub-Topic decks are unmistakable
  const origTreeIdx = sources.findIndex(s => s.isOrigTree);
  if (origTreeIdx > 0) {
    const [treeSrc] = sources.splice(origTreeIdx, 1);
    sources.unshift(treeSrc);
  }

  return sources;
}

function getDeckTopicTree(deck) {
  const secs = (deck?.sections || []).map(s => ({
    id: String(s.id),
    name: String(s.name || 'Khác'),
    parentId: s.parentId ? String(s.parentId) : null
  }));
  const byId = new Map(secs.map(s => [s.id, s]));
  const hasExplicit = secs.some(s => s.parentId && byId.has(s.parentId) && s.parentId !== s.id);
  const mothers = [], nodeById = new Map(), nodeByKey = new Map();

  if (hasExplicit) {
    const childrenByParent = new Map();
    secs.forEach(s => {
      if (s.parentId && byId.has(s.parentId) && s.parentId !== s.id) {
        let arr = childrenByParent.get(s.parentId);
        if (!arr) { arr = []; childrenByParent.set(s.parentId, arr); }
        arr.push(s);
      }
    });
    secs.forEach(s => {
      if (s.parentId && byId.has(s.parentId) && s.parentId !== s.id) return;
      const kids = (childrenByParent.get(s.id) || []).map(c => {
        const childNode = { id: c.id, nodeKey: c.id, name: c.name, parentId: s.id, parentKey: s.id, isSub: true, sectionIds: new Set([c.id]), children: [] };
        nodeById.set(c.id, childNode);
        nodeByKey.set(c.id, childNode);
        return childNode;
      });
      const mNode = {
        id: s.id, nodeKey: s.id, name: s.name, parentId: null, parentKey: null, isSub: false,
        sectionIds: new Set([s.id, ...kids.map(k => k.id)]),
        children: kids
      };
      nodeById.set(s.id, mNode);
      nodeByKey.set(s.id, mNode);
      mothers.push(mNode);
    });
    return { hasSubTopics: mothers.some(m => m.children.length > 0), mothers, nodeById, nodeByKey };
  }

  // Fallback auto-grouping for decks with "—" / "›" / "::" hierarchy in section names
  const parsed = secs.map(s => ({ s, parts: splitHierarchyTag(s.name) }));
  const prefixCounts = new Map();
  parsed.forEach(x => {
    if (x.parts.length >= 2) {
      const k = normVN(x.parts[0]);
      prefixCounts.set(k, (prefixCounts.get(k) || 0) + 1);
    }
  });
  const canAutoGroup = [...prefixCounts.values()].some(c => c >= 2);
  if (canAutoGroup) {
    const vmByKey = new Map();
    parsed.forEach(({ s, parts }) => {
      if (parts.length >= 2) {
        const mName = parts[0], k = normVN(mName);
        let mNode = vmByKey.get(k);
        if (!mNode) {
          const vmId = 'vm-' + (mothers.length + 1);
          const vmKey = 'vm:' + slugify(mName);
          mNode = { id: vmId, nodeKey: vmKey, name: mName, parentId: null, parentKey: null, isSub: false, isVirtual: true, sectionIds: new Set(), children: [] };
          vmByKey.set(k, mNode);
          nodeById.set(vmId, mNode);
          nodeByKey.set(vmKey, mNode);
          mothers.push(mNode);
        }
        const subName = parts.slice(1).join(' › ');
        const cNode = { id: s.id, nodeKey: s.id, name: subName, fullName: s.name, parentId: mNode.id, parentKey: mNode.nodeKey, isSub: true, sectionIds: new Set([s.id]), children: [] };
        mNode.children.push(cNode);
        mNode.sectionIds.add(s.id);
        nodeById.set(s.id, cNode);
        nodeByKey.set(s.id, cNode);
      } else {
        const mNode = { id: s.id, nodeKey: s.id, name: s.name, parentId: null, parentKey: null, isSub: false, sectionIds: new Set([s.id]), children: [] };
        nodeById.set(s.id, mNode);
        nodeByKey.set(s.id, mNode);
        mothers.push(mNode);
      }
    });
    return { hasSubTopics: mothers.some(m => m.children.length > 0), mothers, nodeById, nodeByKey };
  }

  secs.forEach(s => {
    const mNode = { id: s.id, nodeKey: s.id, name: s.name, parentId: null, parentKey: null, isSub: false, sectionIds: new Set([s.id]), children: [] };
    nodeById.set(s.id, mNode);
    nodeByKey.set(s.id, mNode);
    mothers.push(mNode);
  });
  return { hasSubTopics: false, mothers, nodeById, nodeByKey };
}

function computeGroupCounts(deck, source, multiMode) {
  const counts = new Map();
  const sampleQs = deck.questions.filter(q => q.type !== 'theory');
  const list = sampleQs.length ? sampleQs : deck.questions;
  if (source.isOriginal) {
    (deck.sections || []).forEach(s => counts.set(s.name, 0));
  }
  list.forEach(q => {
    const raw = source.getTags(q);
    const tags = raw.length ? (multiMode === 'all' ? raw : [raw[0]]) : ['Khác'];
    tags.forEach(t => counts.set(t, (counts.get(t) || 0) + 1));
  });
  return [...counts.entries()];
}

function applyGroupingSelection(deck, source, multiMode, selectedNamesSet, subSource = null) {
  const filterActive = selectedNamesSet && selectedNamesSet.size > 0;
  deck._groupingMeta = { motherSourceId: source?.id || 'original', subSourceId: subSource?.id || '' };

  if (source.isOrigTree) {
    deck.sections = deck.sections.map(s => {
      const o = { id: String(s.id), name: s.name };
      if (s.parentId) o.parentId = String(s.parentId);
      return o;
    });
    deck.questions.forEach(q => {
      q.sec = String(q.sec);
      q.secs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [q.sec];
    });
    if (filterActive) {
      const secById = new Map(deck.sections.map(s => [s.id, s]));
      const keptMotherIds = new Set(deck.sections.filter(s => !s.parentId && selectedNamesSet.has(s.name)).map(s => s.id));
      const keptSecIds = new Set(deck.sections.filter(s => keptMotherIds.has(s.id) || (s.parentId && keptMotherIds.has(s.parentId))).map(s => s.id));
      if (keptSecIds.size < deck.sections.length) {
        const keptCaseIds = new Set();
        deck.questions.forEach(q => {
          if (q.type !== 'theory' && q.secs.some(id => keptSecIds.has(id)) && q.caseId) keptCaseIds.add(q.caseId);
        });
        deck.questions = deck.questions.filter(q => {
          if (q.type === 'theory' && q.caseId && keptCaseIds.has(q.caseId)) return true;
          const matched = q.secs.filter(id => keptSecIds.has(id));
          if (!matched.length) return false;
          q.secs = matched; q.sec = matched[0];
          return true;
        });
        deck.sections = deck.sections.filter(s => keptSecIds.has(s.id));
      }
    }
    return deck;
  }

  if (source.isOriginal && !subSource) {
    deck.sections = deck.sections.map(s => {
      const o = { id: String(s.id), name: s.name };
      if (s.parentId) o.parentId = String(s.parentId);
      return o;
    });
    deck.questions.forEach(q => {
      q.sec = String(q.sec);
      q.secs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [q.sec];
    });
    if (filterActive && selectedNamesSet.size < deck.sections.length) {
      const keptSecIds = new Set(deck.sections.filter(s => selectedNamesSet.has(s.name)).map(s => s.id));
      const keptCaseIds = new Set();
      deck.questions.forEach(q => {
        if (q.type !== 'theory' && q.secs.some(id => keptSecIds.has(id)) && q.caseId) keptCaseIds.add(q.caseId);
      });
      deck.questions = deck.questions.filter(q => {
        if (q.type === 'theory' && q.caseId && keptCaseIds.has(q.caseId)) return true;
        const matched = q.secs.filter(id => keptSecIds.has(id));
        if (!matched.length) return false;
        q.secs = matched; q.sec = matched[0];
        return true;
      });
      deck.sections = deck.sections.filter(s => keptSecIds.has(s.id));
    }
    return deck;
  }

  if (subSource && subSource.id !== source.id) {
    const motherIdMap = new Map(), subIdMap = new Map(), newSections = [];
    let mSeq = 1, sSeq = 1;
    const getMotherId = name => {
      const clean = (name || 'Khác').trim();
      const key = normVN(clean);
      if (!motherIdMap.has(key)) {
        const id = 'm-' + (mSeq++);
        motherIdMap.set(key, id);
        newSections.push({ id, name: clean });
      }
      return motherIdMap.get(key);
    };
    const getSubId = (motherId, subName) => {
      const clean = (subName || '').trim();
      if (!clean) return motherId;
      const key = motherId + '||' + normVN(clean);
      if (!subIdMap.has(key)) {
        const id = 's-' + (sSeq++);
        subIdMap.set(key, id);
        newSections.push({ id, name: clean, parentId: motherId });
      }
      return subIdMap.get(key);
    };

    const keptCaseMother = new Map();
    const qAssignments = [];
    deck.questions.forEach(q => {
      const mRaw = source.getTags(q);
      const mTags = mRaw.length ? (multiMode === 'all' ? mRaw : [mRaw[0]]) : ['Khác'];
      const sRaw = subSource.getTags(q);
      const sTags = sRaw.length ? (multiMode === 'all' ? sRaw : [sRaw[0]]) : [];
      const keptM = filterActive ? mTags.filter(t => selectedNamesSet.has(t)) : mTags;
      if (q.type !== 'theory' && keptM.length && q.caseId && !keptCaseMother.has(q.caseId)) {
        keptCaseMother.set(q.caseId, keptM[0]);
      }
      qAssignments.push({ q, keptM, sTags });
    });

    const keptQs = [];
    qAssignments.forEach(({ q, keptM, sTags }) => {
      if (q.type === 'theory' && q.caseId && keptCaseMother.has(q.caseId)) {
        const mId = getMotherId(keptCaseMother.get(q.caseId));
        q.sec = mId; q.secs = [mId];
        keptQs.push(q);
        return;
      }
      if (!keptM.length) return;
      const secIds = [];
      keptM.forEach(mName => {
        const mId = getMotherId(mName);
        if (sTags.length) {
          sTags.forEach(sName => {
            if (normVN(sName) === normVN(mName)) secIds.push(mId);
            else secIds.push(getSubId(mId, sName));
          });
        } else {
          secIds.push(mId);
        }
      });
      const uniq = [...new Set(secIds)];
      q.sec = uniq[0]; q.secs = uniq;
      keptQs.push(q);
    });
    deck.questions = keptQs;
    deck.sections = newSections;
    return deck;
  }

  const topicMap = new Map(), newSections = [];
  const getTopicId = name => {
    const clean = (name || 'Khác').trim();
    if (!topicMap.has(clean)) { const id = 'grp-' + (newSections.length + 1); topicMap.set(clean, id); newSections.push({ id, name: clean }); }
    return topicMap.get(clean);
  };
  const allGroups = new Set();
  deck.questions.forEach(q => {
    const raw = source.getTags(q);
    const tags = raw.length ? (multiMode === 'all' ? raw : [raw[0]]) : ['Khác'];
    tags.forEach(t => allGroups.add(t));
    const ids = [...new Set(tags.map(t => getTopicId(t)))];
    q.sec = ids[0]; q.secs = ids;
  });
  deck.sections = newSections;

  if (filterActive && selectedNamesSet.size < allGroups.size) {
    const keptSecIds = new Set(deck.sections.filter(s => selectedNamesSet.has(s.name)).map(s => s.id));
    const keptCaseIds = new Set();
    deck.questions.forEach(q => {
      if (q.type !== 'theory' && q.secs.some(id => keptSecIds.has(id)) && q.caseId) keptCaseIds.add(q.caseId);
    });
    deck.questions = deck.questions.filter(q => {
      if (q.type === 'theory' && q.caseId && keptCaseIds.has(q.caseId)) return true;
      const matched = q.secs.filter(id => keptSecIds.has(id));
      if (!matched.length) return false;
      q.secs = matched; q.sec = matched[0];
      return true;
    });
    deck.sections = deck.sections.filter(s => keptSecIds.has(s.id));
  }
  return deck;
}

function questionInSection(q, secId) {
  const sid = String(secId);
  const node = state.currentDeckTree?.nodeById?.get(sid);
  if (node && node.sectionIds) {
    const qSecs = Array.isArray(q.secs) && q.secs.length ? q.secs : [String(q.sec)];
    return qSecs.some(s => node.sectionIds.has(String(s)));
  }
  return Array.isArray(q.secs) ? q.secs.includes(sid) : String(q.sec) === sid;
}

export {
  buildSearchIndexItem,
  buildSearchIndex,
  updateSearchIndexEntry,
  validateDeckSchema,
  parseLegacyHTML,
  parseTxtCD,
  ingestRawContent,
  toTagList,
  normalizeContentTag,
  sortContentTags,
  getContentTagVariant,
  isPrimaryTrackTag,
  getQuestionContentTags,
  splitQuestionContentTags,
  normalizeDeckContentTags,
  collectDeckContentTagCounts,
  splitHierarchyTag,
  detectImportTagSources,
  getDeckTopicTree,
  computeGroupCounts,
  applyGroupingSelection,
  questionInSection
};
