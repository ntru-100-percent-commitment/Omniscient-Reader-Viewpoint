/* === [js/merge-export.js — Merge/split modal, DOCX/ZIP exporter, HTML/JSON backups & bundle restore] === */
import { CRC32_TABLE } from './config.js';
import { state, caches, appHooks } from './state.js';
import { $, cleanZws, normVN, escHtml, safeJsonScript, toast, slugify, toDateKey, downloadFile } from './utils.js';
import { buildSearchIndex, validateDeckSchema, ingestRawContent, toTagList, detectImportTagSources, computeGroupCounts } from './parser.js';
import { idbPutDeck, idbGetDeck, idbGetAllDecks, idbPutMedia, idbGetMedia, blobToDataUrl, dataUrlToBlob, collectMediaIdsFromObj, stripSearchIndex, flushPendingProgSave, flushPendingDeckSave, inlineMediaForExport, defaultProg, loadProg, loadProgAsync, saveProgRecord, smartMergeProgress } from './storage.js';
import { loadStudyPlan, reconcileWriteOnceDoneAt } from './plan.js';
import { selectDeck } from './ingest.js';

const escXml = s => String(s || '')
  .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF\u200B]/g, '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

function syncMergeFormatUI() {
  const isDocx = $('merge-format').value === 'docx';
  $('merge-prog-row')?.classList.toggle('hidden', isDocx);
  $('merge-docx-note')?.classList.toggle('hidden', !isDocx);
}

async function openMergeModal() {
  const decksById = new Map();
  for (const d of state.allDecksMeta) {
    const full = await idbGetDeck(d.id);
    if (full) decksById.set(d.id, full);
  }
  state.mergeState = { decksById, combinedDeck: null, sources: [], groups: [] };
  $('merge-deck-list').innerHTML = state.allDecksMeta.map(d => `
    <label><input type="checkbox" class="merge-cb" value="${escHtml(d.id)}" checked> ${escHtml(d.title)} (${d.count} câu)</label>
  `).join('');
  $('merge-title-input').value = state.allDecksMeta.length === 1 ? state.allDecksMeta[0].title + ' (Tối ưu)' : 'Bộ đề tổng hợp';
  $('merge-topic-filter').value = '';
  $('merge-output-mode').value = 'single';
  document.querySelector('input[name="merge-multi"][value="primary"]').checked = true;
  syncMergeFormatUI();
  refreshMergeSources();
  $('merge-modal').classList.remove('hidden');
}

function buildCombinedMergeDeck(deckIds) {
  const secNameMap = new Map(), unifiedSections = [], combinedQuestions = [];
  const getUnifiedSecId = (name, level) => {
    const key = normVN(name);
    if (!secNameMap.has(key)) {
      const id = 'm-' + (unifiedSections.length + 1);
      const secObj = { id, name: (name || 'Khác').trim() };
      if (level !== undefined && level !== null) secObj.level = level;
      secNameMap.set(key, id);
      unifiedSections.push(secObj);
    }
    return secNameMap.get(key);
  };
  let tempId = 1;
  deckIds.forEach(deckId => {
    const deck = state.mergeState?.decksById.get(deckId); if (!deck) return;
    const oldSecMap = new Map((deck.sections || []).map(s => [String(s.id), s]));
    (deck.sections || []).forEach(s => getUnifiedSecId(s.name, s.level));
    (deck.questions || []).forEach(q => {
      const oldSecs = Array.isArray(q.secs) && q.secs.length ? q.secs : [String(q.sec)];
      const mapped = [...new Set(oldSecs.map(sid => {
        const s = oldSecMap.get(String(sid));
        return getUnifiedSecId(s ? s.name : 'Khác', s?.level);
      }))];
      const clone = Object.assign({}, q, {
        id: tempId++,
        sec: mapped[0],
        secs: mapped,
        _mergeDeckId: deckId,
        _mergeRawId: q.id
      });
      combinedQuestions.push(clone);
    });
  });
  return { meta: { id: 'merge-preview', title: 'Merge Preview' }, sections: unifiedSections, questions: combinedQuestions };
}

function refreshMergeSources() {
  if (!state.mergeState) return;
  const ids = [...document.querySelectorAll('.merge-cb:checked')].map(c => c.value);
  const prevSelId = document.querySelector('input[name="merge-source"]:checked')?.value || 'original';
  if (!ids.length) {
    state.mergeState.combinedDeck = null; state.mergeState.sources = []; state.mergeState.groups = [];
    $('merge-source-list').innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);padding:4px;">Chọn ít nhất 1 bộ đề nguồn ở trên.</div>';
    $('merge-multi-box').classList.add('hidden');
    $('merge-topic-list').innerHTML = '';
    $('merge-topic-summary').textContent = '3. Chọn chủ đề xuất (0 nhóm):';
    return;
  }
  const combinedDeck = buildCombinedMergeDeck(ids);
  const detected = detectImportTagSources(combinedDeck);
  const origIdx = detected.findIndex(s => s.isOriginal);
  if (origIdx > 0) {
    const [orig] = detected.splice(origIdx, 1);
    orig.label = 'Giữ nguyên chủ đề hiện tại của bộ đề (gộp trùng tên)';
    detected.unshift(orig);
  } else if (origIdx === 0) {
    detected[0].label = 'Giữ nguyên chủ đề hiện tại của bộ đề (gộp trùng tên)';
  }
  state.mergeState.combinedDeck = combinedDeck;
  state.mergeState.sources = detected;
  const activeId = detected.some(s => s.id === prevSelId) ? prevSelId : detected[0].id;
  $('merge-source-list').innerHTML = detected.map(s => `
    <label class="radio-opt">
      <input type="radio" name="merge-source" value="${escHtml(s.id)}" ${s.id === activeId ? 'checked' : ''}>
      <div><strong>${escHtml(s.label)}</strong><br><span style="font-size:12px;color:var(--text-muted);">${escHtml(s.sub)}</span></div>
    </label>
  `).join('');
  renderMergeTopicPreview();
}

function updateMergeTopicSummary() {
  if (!state.mergeState || !state.mergeState.combinedDeck) return;
  const cbs = [...document.querySelectorAll('.merge-topic-cb')];
  const picked = new Set(cbs.filter(c => c.checked).map(c => c.value));
  const selId = document.querySelector('input[name="merge-source"]:checked')?.value || state.mergeState.sources[0]?.id;
  const source = state.mergeState.sources.find(s => s.id === selId) || state.mergeState.sources[0];
  const multiMode = source?.hasMulti ? (document.querySelector('input[name="merge-multi"]:checked')?.value || 'primary') : 'primary';
  let qCount = 0;
  if (source && picked.size) {
    const qs = state.mergeState.combinedDeck.questions.filter(q => q.type !== 'theory');
    const list = qs.length ? qs : state.mergeState.combinedDeck.questions;
    list.forEach(q => {
      const raw = source.getTags(q);
      const tags = raw.length ? (multiMode === 'all' ? raw : [raw[0]]) : ['Khác'];
      if (tags.some(t => picked.has(t))) qCount++;
    });
  }
  $('merge-topic-summary').textContent = `3. Chọn chủ đề xuất (${picked.size}/${cbs.length} nhóm · ${qCount} câu):`;
}

function filterMergeTopicList() {
  const q = normVN($('merge-topic-filter').value);
  document.querySelectorAll('#merge-topic-list label').forEach(lbl => {
    lbl.style.display = !q || (lbl.dataset.norm || '').includes(q) ? '' : 'none';
  });
}

function renderMergeTopicPreview() {
  if (!state.mergeState || !state.mergeState.combinedDeck || !state.mergeState.sources.length) return;
  const selId = document.querySelector('input[name="merge-source"]:checked')?.value || state.mergeState.sources[0].id;
  const source = state.mergeState.sources.find(s => s.id === selId) || state.mergeState.sources[0];
  $('merge-multi-box').classList.toggle('hidden', !source.hasMulti);
  const multiMode = source.hasMulti ? (document.querySelector('input[name="merge-multi"]:checked')?.value || 'primary') : 'primary';
  const groups = computeGroupCounts(state.mergeState.combinedDeck, source, multiMode);
  state.mergeState.groups = groups;
  $('merge-topic-list').innerHTML = groups.map(([name, cnt]) => `
    <label data-norm="${escHtml(normVN(name))}">
      <input type="checkbox" class="merge-topic-cb" value="${escHtml(name)}" checked>
      <span>${escHtml(name)}</span>
      <span class="grp-badge">${cnt} câu</span>
    </label>
  `).join('');
  filterMergeTopicList();
  updateMergeTopicSummary();
}

function extractOriginalQuestionTags(rawQ) {
  if (!rawQ || typeof rawQ !== 'object') return [];
  const NOISE_KEYS = new Set(['confidence', 'score', 'reason', 'reasoning', 'rationale', 'explanation', 'id', 'model', 'prompt', 'raw', 'notes', 'timestamp', '_ts', 'ts', 'createdat', 'updatedat', 'date', 'time']);
  const TOP_KEYS = ['tags', 'tag', 'topics', 'topic', 'subtopics', 'subtopic', 'categories', 'category', 'system', 'systems', 'organ', 'organs', 'domain', 'domains', 'subject', 'subjects', 'chapter', 'chapters', 'module', 'modules', 'unit', 'units', 'group', 'groups', 'difficulty', 'level', 'level1', 'level2', 'level3', 'l1', 'l2', 'l3', 'tier1', 'tier2', 'tier3', 'bloom', 'skill', 'skills', 'specialty', 'label', 'labels', 'keywords'];
  const PATH_KEYS = new Set(['hierarchy', 'path', 'levels', 'breadcrumb', 'breadcrumbs']);
  const out = [], seen = new Set();
  const pushTag = val => {
    const s = cleanZws(String(val || '')).replace(/\s+/g, ' ').trim();
    if (!s) return;
    const k = normVN(s);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(s);
  };
  if (rawQ.classification && typeof rawQ.classification === 'object') {
    Object.keys(rawQ.classification).forEach(k => {
      if (NOISE_KEYS.has(k.toLowerCase())) return;
      const v = rawQ.classification[k];
      if (PATH_KEYS.has(k.toLowerCase()) && Array.isArray(v)) {
        const joined = v.map(x => cleanZws(String(x || '')).trim()).filter(Boolean).join(' › ');
        if (joined) pushTag(joined);
      } else {
        toTagList(v).forEach(pushTag);
      }
    });
  }
  TOP_KEYS.forEach(k => {
    if (rawQ[k] !== undefined) toTagList(rawQ[k]).forEach(pushTag);
  });
  if (rawQ._headings && typeof rawQ._headings === 'object') {
    const parts = [rawQ._headings.h1, rawQ._headings.h2, rawQ._headings.h3, rawQ._headings.h4]
      .map(x => cleanZws(String(x || '')).trim()).filter(Boolean);
    if (parts.length) pushTag(parts.join(' › '));
  }
  return out;
}

function htmlToWordBlocks(html) {
  if (!html) return [];
  const root = document.createElement('div');
  root.innerHTML = String(html);
  root.querySelectorAll('img, svg, picture, video, audio, script, style, iframe, canvas').forEach(el => el.remove());

  const blocks = [];
  let textBuf = '';
  const flushBuf = () => {
    const lines = cleanZws(textBuf).replace(/\r\n?/g, '\n').split('\n');
    lines.forEach(line => {
      const clean = line.replace(/[ \t]+/g, ' ').trim();
      if (clean) blocks.push({ type: 'p', text: clean });
    });
    textBuf = '';
  };
  const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER']);
  const walk = node => {
    if (node.nodeType === 3) {
      textBuf += node.nodeValue || '';
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName;
    if (tag === 'BR') { textBuf += '\n'; return; }
    if (tag === 'TABLE') {
      flushBuf();
      const rows = [];
      node.querySelectorAll('tr').forEach(tr => {
        const cells = [];
        tr.querySelectorAll(':scope > th, :scope > td').forEach(cell => {
          const txt = cleanZws(cell.textContent || '').replace(/\s+/g, ' ').trim();
          cells.push({ text: txt, isHeader: cell.tagName === 'TH' });
        });
        if (cells.length) rows.push(cells);
      });
      if (rows.length) blocks.push({ type: 'table', rows });
      return;
    }
    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock && textBuf && !textBuf.endsWith('\n')) textBuf += '\n';
    if (tag === 'LI') textBuf += '• ';
    node.childNodes.forEach(walk);
    if (isBlock && textBuf && !textBuf.endsWith('\n')) textBuf += '\n';
  };
  root.childNodes.forEach(walk);
  flushBuf();
  return blocks;
}

function wRun(text, opts = {}) {
  const rPr = [];
  if (opts.bold) rPr.push('<w:b/>');
  if (opts.italic) rPr.push('<w:i/>');
  if (opts.color) rPr.push(`<w:color w:val="${opts.color}"/>`);
  if (opts.size) rPr.push(`<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>`);
  const rPrXml = rPr.length ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
  return `<w:r>${rPrXml}<w:t xml:space="preserve">${escXml(text)}</w:t></w:r>`;
}

function wPara(runsXml, opts = {}) {
  const pPr = [];
  if (opts.before !== undefined || opts.after !== undefined || opts.line !== undefined) {
    const attrs = [];
    if (opts.before !== undefined) attrs.push(`w:before="${opts.before}"`);
    if (opts.after !== undefined) attrs.push(`w:after="${opts.after}"`);
    if (opts.line !== undefined) attrs.push(`w:line="${opts.line}" w:lineRule="auto"`);
    pPr.push(`<w:spacing ${attrs.join(' ')}/>`);
  }
  if (opts.leftIndent) pPr.push(`<w:ind w:left="${opts.leftIndent}"/>`);
  if (opts.shd) pPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${opts.shd}"/>`);
  if (opts.leftBorder || opts.bottomBorder) {
    const bdr = [];
    if (opts.leftBorder) bdr.push(`<w:left w:val="single" w:sz="18" w:space="8" w:color="${opts.leftBorder}"/>`);
    if (opts.bottomBorder) bdr.push(`<w:bottom w:val="single" w:sz="6" w:space="6" w:color="${opts.bottomBorder}"/>`);
    pPr.push(`<w:pBdr>${bdr.join('')}</w:pBdr>`);
  }
  if (opts.keepNext) pPr.push('<w:keepNext/>');
  const pPrXml = pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : '';
  return `<w:p>${pPrXml}${runsXml}</w:p>`;
}

function wTable(rows) {
  const maxCols = Math.max(1, ...rows.map(r => r.length));
  const tblPr = `<w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>` +
    `<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
    `</w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
  const trs = rows.map(row => {
    const cells = [];
    for (let c = 0; c < maxCols; c++) {
      const cell = row[c] || { text: '', isHeader: false };
      const shd = cell.isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>' : '';
      const p = wPara(wRun(cell.text, { bold: cell.isHeader, size: 20, color: '111827' }), { before: 20, after: 20 });
      cells.push(`<w:tc><w:tcPr>${shd}</w:tcPr>${p}</w:tc>`);
    }
    return `<w:tr>${cells.join('')}</w:tr>`;
  }).join('');
  return `<w:tbl>${tblPr}${trs}</w:tbl>`;
}

function formatWordCorrectAnswer(q) {
  if (q.type === 'tf' && Array.isArray(q.tfAnswers) && q.tfAnswers.length) {
    return q.tfAnswers.map((v, i) => `${String.fromCharCode(65 + i)}-${v ? 'Đúng' : 'Sai'}`).join(', ');
  }
  if (q.type === 'tf') {
    const isTrue = String(q.correct?.[0]).toUpperCase() === 'ĐÚNG' || q.correct?.[0] === 0;
    return isTrue ? 'ĐÚNG' : 'SAI';
  }
  if (q.type === 'mc' && Array.isArray(q.correct) && q.correct.length) {
    const sorted = [...new Set(q.correct.map(Number).filter(n => Number.isFinite(n) && n >= 0))].sort((a, b) => a - b);
    return sorted.map(i => String.fromCharCode(65 + i)).join(', ');
  }
  return '';
}

function buildDocxDocumentXml(outDeck, wordMeta) {
  const secMap = new Map((outDeck.sections || []).map(s => [String(s.id), s.name]));
  const parts = [];
  parts.push(wPara(wRun(outDeck.meta?.title || 'Bộ đề ôn tập', { bold: true, size: 32, color: '1E3A8A' }), { before: 0, after: 220, bottomBorder: '2563EB' }));

  const caseTheoryMap = new Map();
  outDeck.questions.forEach(q => {
    if (q.type === 'theory' && q.caseId && !caseTheoryMap.has(q.caseId)) caseTheoryMap.set(q.caseId, q);
  });
  const units = [], seenCases = new Map();
  outDeck.questions.forEach(q => {
    if (q.caseId) {
      let u = seenCases.get(q.caseId);
      if (!u) {
        u = { type: 'case', caseId: q.caseId, caseQ: caseTheoryMap.get(q.caseId) || (q.type === 'theory' ? q : null), questions: [] };
        seenCases.set(q.caseId, u);
        units.push(u);
      }
      if (q.type !== 'theory') u.questions.push(q);
    } else {
      units.push({ type: 'single', q });
    }
  });

  const emitBlocks = (blocks, firstPrefix, pOpts, rOpts) => {
    if (!blocks.length && firstPrefix) {
      parts.push(wPara(wRun(firstPrefix, Object.assign({}, rOpts, { bold: true })), pOpts));
      return;
    }
    let usedPrefix = false;
    blocks.forEach((b, idx) => {
      if (b.type === 'table') {
        if (firstPrefix && !usedPrefix) {
          parts.push(wPara(wRun(firstPrefix.trim(), Object.assign({}, rOpts, { bold: true })), Object.assign({}, pOpts, { after: 40 })));
          usedPrefix = true;
        }
        parts.push(wTable(b.rows));
      } else {
        const runs = (firstPrefix && !usedPrefix)
          ? wRun(firstPrefix, Object.assign({}, rOpts, { bold: true })) + wRun(b.text, rOpts)
          : wRun(b.text, rOpts);
        usedPrefix = true;
        parts.push(wPara(runs, idx === 0 ? pOpts : Object.assign({}, pOpts, { before: 20 })));
      }
    });
  };

  const getHeaderText = q => {
    const meta = wordMeta?.get(q.id);
    const deckName = meta?.deckTitle || outDeck.meta?.title || '';
    const topicName = meta?.topicName || secMap.get(String(q.sec)) || '';
    return [deckName, topicName].filter(Boolean).join(' › ');
  };

  const emitQuestionBody = (q, labelPrefix, showHeader, isLastInGroup) => {
    if (showHeader) {
      const hdr = getHeaderText(q);
      if (hdr) parts.push(wPara(wRun(hdr, { bold: true, size: 19, color: '475569' }), { before: 160, after: 40, keepNext: true }));
    }
    const stemBlocks = htmlToWordBlocks(q.q || '');
    emitBlocks(stemBlocks, `${labelPrefix}: `, { before: showHeader ? 20 : 100, after: 60, line: 276 }, { size: 22, color: '111827' });

    const isMultiTF = q.type === 'tf' && Array.isArray(q.tfAnswers) && q.tfAnswers.length > 0;
    if (q.type === 'mc' || isMultiTF) {
      (q.opts || []).forEach((o, idx) => {
        const letter = `${String.fromCharCode(65 + idx)}. `;
        const optBlocks = htmlToWordBlocks(o?.t || '');
        if (!optBlocks.length) {
          parts.push(wPara(wRun(letter, { size: 22, color: '111827' }), { before: 20, after: 30, leftIndent: 360 }));
        } else {
          let prefixed = false;
          optBlocks.forEach(b => {
            if (b.type === 'table') {
              if (!prefixed) { parts.push(wPara(wRun(letter.trim(), { size: 22, color: '111827' }), { before: 20, after: 20, leftIndent: 360 })); prefixed = true; }
              parts.push(wTable(b.rows));
            } else {
              const txt = !prefixed ? (letter + b.text) : b.text;
              prefixed = true;
              parts.push(wPara(wRun(txt, { size: 22, color: '111827' }), { before: 20, after: 30, leftIndent: 360, line: 264 }));
            }
          });
        }
      });
    } else if (q.type === 'tf') {
      parts.push(wPara(wRun('A. ĐÚNG', { size: 22, color: '111827' }), { before: 20, after: 30, leftIndent: 360 }));
      parts.push(wPara(wRun('B. SAI', { size: 22, color: '111827' }), { before: 20, after: 30, leftIndent: 360 }));
    }

    const corText = formatWordCorrectAnswer(q);
    if (corText) {
      parts.push(wPara(wRun('Đáp án đúng: ', { bold: true, size: 22, color: '111827' }) + wRun(corText, { size: 22, color: '111827' }), { before: 70, after: 40 }));
    }

    const notesHtml = (q.notes || []).filter(Boolean).join('\n');
    const noteBlocks = htmlToWordBlocks(notesHtml);
    if (noteBlocks.length) {
      emitBlocks(noteBlocks, 'Giải thích: ', { before: 30, after: 50, line: 264 }, { size: 21, color: '1F2937' });
    }

    const origTags = wordMeta?.get(q.id)?.origTags || [];
    const footerOpts = { before: 40, after: isLastInGroup ? 140 : 80 };
    if (isLastInGroup) footerOpts.bottomBorder = 'CBD5E1';
    if (origTags.length) {
      parts.push(wPara(wRun('Tag gốc: ', { bold: true, italic: true, size: 18, color: '64748B' }) + wRun(origTags.join(' · '), { italic: true, size: 18, color: '64748B' }), footerOpts));
    } else if (isLastInGroup) {
      parts.push(wPara('', { before: 20, after: 120, bottomBorder: 'CBD5E1' }));
    }
  };

  let qNum = 0, caseNum = 0;
  units.forEach(u => {
    if (u.type === 'case' && u.questions.length > 0) {
      caseNum++;
      const refQ = u.questions[0] || u.caseQ;
      const hdr = refQ ? getHeaderText(refQ) : '';
      if (hdr) parts.push(wPara(wRun(hdr, { bold: true, size: 19, color: '475569' }), { before: 180, after: 40, keepNext: true }));
      if (u.caseQ) {
        const vigBlocks = htmlToWordBlocks(u.caseQ.html || '');
        parts.push(wPara(wRun(`Ca lâm sàng #${caseNum}`, { bold: true, size: 22, color: '1D4ED8' }), { before: 40, after: 40, shd: 'F1F5F9', leftBorder: '2563EB', keepNext: true }));
        vigBlocks.forEach(b => {
          if (b.type === 'table') parts.push(wTable(b.rows));
          else parts.push(wPara(wRun(b.text, { size: 21, color: '111827' }), { before: 20, after: 40, shd: 'F8FAFC', leftBorder: '2563EB', line: 264 }));
        });
      } else {
        parts.push(wPara(wRun(`Ca lâm sàng #${caseNum}`, { bold: true, size: 22, color: '1D4ED8' }), { before: 40, after: 40, leftBorder: '2563EB', keepNext: true }));
      }
      const k = u.questions.length;
      u.questions.forEach((cq, idx) => {
        emitQuestionBody(cq, `Câu ${idx + 1}/${k}`, false, idx === k - 1);
      });
    } else {
      const q = u.type === 'case' ? u.caseQ : u.q;
      if (!q) return;
      if (q.type === 'theory') {
        const hdr = getHeaderText(q);
        if (hdr) parts.push(wPara(wRun(hdr, { bold: true, size: 19, color: '475569' }), { before: 160, after: 40, keepNext: true }));
        const thBlocks = htmlToWordBlocks(q.html || '');
        emitBlocks(thBlocks, 'Lý thuyết: ', { before: 20, after: 80, shd: 'F8FAFC', leftBorder: '2563EB', line: 264 }, { size: 21, color: '111827' });
        const origTags = wordMeta?.get(q.id)?.origTags || [];
        if (origTags.length) {
          parts.push(wPara(wRun('Tag gốc: ', { bold: true, italic: true, size: 18, color: '64748B' }) + wRun(origTags.join(' · '), { italic: true, size: 18, color: '64748B' }), { before: 40, after: 140, bottomBorder: 'CBD5E1' }));
        } else {
          parts.push(wPara('', { before: 20, after: 120, bottomBorder: 'CBD5E1' }));
        }
      } else {
        qNum++;
        emitQuestionBody(q, `Câu ${qNum}`, true, true);
      }
    }
  });

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    parts.join('') +
    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>` +
    `</w:body></w:document>`;
}

function crc32Bytes(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function makeZipStore(entries) {
  const enc = new TextEncoder();
  const localParts = [], centralParts = [];
  let offset = 0;
  entries.forEach(({ name, text }) => {
    const nameBytes = enc.encode(name);
    const dataBytes = enc.encode(text);
    const crc = crc32Bytes(dataBytes);
    const lh = new ArrayBuffer(30 + nameBytes.length);
    const lhv = new DataView(lh);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(6, 0x0800, true);
    lhv.setUint16(8, 0, true);
    lhv.setUint16(10, 0, true);
    lhv.setUint16(12, 0, true);
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, dataBytes.length, true);
    lhv.setUint32(22, dataBytes.length, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    new Uint8Array(lh, 30).set(nameBytes);
    localParts.push(new Uint8Array(lh), dataBytes);

    const ch = new ArrayBuffer(46 + nameBytes.length);
    const chv = new DataView(ch);
    chv.setUint32(0, 0x02014b50, true);
    chv.setUint16(4, 20, true);
    chv.setUint16(6, 20, true);
    chv.setUint16(8, 0x0800, true);
    chv.setUint16(10, 0, true);
    chv.setUint16(12, 0, true);
    chv.setUint16(14, 0, true);
    chv.setUint32(16, crc, true);
    chv.setUint32(20, dataBytes.length, true);
    chv.setUint32(24, dataBytes.length, true);
    chv.setUint16(28, nameBytes.length, true);
    chv.setUint16(30, 0, true);
    chv.setUint16(32, 0, true);
    chv.setUint16(34, 0, true);
    chv.setUint16(36, 0, true);
    chv.setUint32(38, 0, true);
    chv.setUint32(42, offset, true);
    new Uint8Array(ch, 46).set(nameBytes);
    centralParts.push(new Uint8Array(ch));

    offset += 30 + nameBytes.length + dataBytes.length;
  });
  const cdSize = centralParts.reduce((s, a) => s + a.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const all = [...localParts, ...centralParts, new Uint8Array(eocd)];
  const total = all.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  all.forEach(a => { out.set(a, pos); pos += a.length; });
  return out;
}

function buildDocxBytes(outDeck, wordMeta) {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults><w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/>` +
    `<w:sz w:val="22"/><w:szCs w:val="22"/>` +
    `</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`;
  const docXml = buildDocxDocumentXml(outDeck, wordMeta);
  return makeZipStore([
    { name: '[Content_Types].xml', text: contentTypes },
    { name: '_rels/.rels', text: rels },
    { name: 'word/_rels/document.xml.rels', text: docRels },
    { name: 'word/styles.xml', text: styles },
    { name: 'word/document.xml', text: docXml }
  ]);
}

async function buildExportBundle(deckIds, source, multiMode, allowedTopicsSet, bundleTitle, includeProg, forWord = false) {
  const combined = state.mergeState?.combinedDeck || buildCombinedMergeDeck(deckIds);
  const progByDeck = new Map();
  deckIds.forEach(id => progByDeck.set(id, (includeProg || forWord) ? loadProg(id) : defaultProg()));

  const resolveTags = q => {
    const raw = source.getTags(q);
    return raw.length ? (multiMode === 'all' ? raw : [raw[0]]) : ['Khác'];
  };

  const secNameMap = new Map(), mergedSections = [], mergedQuestions = [], mergedProg = defaultProg(), wordMeta = new Map();
  const getMergedSecId = name => {
    const key = normVN(name);
    if (!secNameMap.has(key)) { const id = 's-' + (mergedSections.length + 1); secNameMap.set(key, id); mergedSections.push({ id, name: (name || 'Khác').trim() }); }
    return secNameMap.get(key);
  };

  // Pre-scan kept non-theory questions so linked caseId theory cards stay attached
  const keptCaseSecMap = new Map();
  combined.questions.forEach(cq => {
    if (cq.type === 'theory') return;
    const matched = resolveTags(cq).filter(t => allowedTopicsSet.has(t));
    if (matched.length && cq.caseId) {
      const caseKey = cq._mergeDeckId + '_' + cq.caseId;
      if (!keptCaseSecMap.has(caseKey)) keptCaseSecMap.set(caseKey, matched[0]);
    }
  });

  let nextQId = 1;
  const usedDeckIds = new Set();
  for (const cq of combined.questions) {
    const deckId = cq._mergeDeckId, rawId = cq._mergeRawId;
    const deck = state.mergeState?.decksById.get(deckId); if (!deck) continue;
    const rawQ = deck.questions.find(x => x.id === rawId); if (!rawQ) continue;
    const prog = progByDeck.get(deckId) || defaultProg();
    const matchedTags = resolveTags(cq).filter(t => allowedTopicsSet.has(t));
    const caseKey = rawQ.caseId ? deckId + '_' + rawQ.caseId : '';
    const isLinkedTheory = rawQ.type === 'theory' && caseKey && keptCaseSecMap.has(caseKey);
    if (!matchedTags.length && !isLinkedTheory) continue;

    const finalTags = matchedTags.length ? matchedTags : [keptCaseSecMap.get(caseKey)];
    const newSecs = [...new Set(finalTags.map(t => getMergedSecId(t)))];
    const q = (includeProg || forWord) && prog.edits[rawQ.id] ? Object.assign({}, rawQ, prog.edits[rawQ.id]) : rawQ;
    const newId = nextQId++;
    usedDeckIds.add(deckId);

    const minQ = { id: newId, sec: newSecs[0], secs: newSecs, type: q.type };
    if (q.caseId) minQ.caseId = caseKey;
    if (q.multiSelect) minQ.multiSelect = true;
    if (forWord) {
      if (q.html) minQ.html = q.html;
      if (q.q) minQ.q = q.q;
      if (q.opts) minQ.opts = q.opts.map(o => ({ t: o?.t || '' }));
      if (q.correct && q.correct.length) minQ.correct = q.correct;
      if (q.tfAnswers && q.tfAnswers.length) minQ.tfAnswers = q.tfAnswers;
      if (q.notes && q.notes.length) minQ.notes = q.notes.filter(Boolean);
      wordMeta.set(newId, {
        deckTitle: deck.meta?.title || '',
        topicName: finalTags[0] || 'Khác',
        origTags: extractOriginalQuestionTags(rawQ)
      });
    } else {
      if (q.html) minQ.html = await inlineMediaForExport(q.html);
      if (q.q) minQ.q = await inlineMediaForExport(q.q);
      if (q.opts) { minQ.opts = []; for (const o of q.opts) minQ.opts.push({ t: await inlineMediaForExport(o.t) }); }
      if (q.correct && q.correct.length) minQ.correct = q.correct;
      if (q.tfAnswers && q.tfAnswers.length) minQ.tfAnswers = q.tfAnswers;
      if (q.notes && q.notes.length) { minQ.notes = []; for (const n of q.notes) if (n) minQ.notes.push(await inlineMediaForExport(n)); }
      if (q.images && q.images.length) minQ.images = q.images;
      if (q.explanationImages && q.explanationImages.length) minQ.explanationImages = q.explanationImages;
      if (q.vi) minQ.vi = q.vi;
      if (q.classification) minQ.classification = q.classification;
      if (q.tags && q.tags.length) minQ.tags = q.tags;
      if (q._headings) minQ._headings = q._headings;
    }
    mergedQuestions.push(minQ);

    if (includeProg && !forWord) {
      if (prog.answers[rawQ.id]) mergedProg.answers[newId] = prog.answers[rawQ.id];
      if (prog.elims[rawQ.id]) mergedProg.elims[newId] = prog.elims[rawQ.id];
      if (prog.tags[rawQ.id]) mergedProg.tags[newId] = prog.tags[rawQ.id];
      if (prog.tagTs && prog.tagTs[rawQ.id]) mergedProg.tagTs[newId] = prog.tagTs[rawQ.id];
      if (prog.srs[rawQ.id]) mergedProg.srs[newId] = prog.srs[rawQ.id];
    }
  }
  if (includeProg && !forWord) {
    usedDeckIds.forEach(deckId => {
      const prog = progByDeck.get(deckId);
      if (prog && prog.daily) mergedProg.daily = smartMergeProgress({ daily: mergedProg.daily }, { daily: prog.daily }).daily;
    });
  }
  const outDeck = { meta: { id: slugify(bundleTitle), title: bundleTitle }, sections: mergedSections, questions: mergedQuestions };
  return { outDeck, mergedProg, wordMeta };
}

function downloadExportBundle(outDeck, mergedProg, fmt, includeProg, fileBase, wordMeta) {
  if (fmt === 'docx') {
    const docxBytes = buildDocxBytes(outDeck, wordMeta);
    downloadFile(`${fileBase}.docx`, [docxBytes], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  } else if (fmt === 'json') {
    if (includeProg) outDeck._embeddedProgress = mergedProg;
    downloadFile(`${fileBase}.json`, JSON.stringify(outDeck), 'application/json');
  } else {
    const html = `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>${escHtml(outDeck.meta.title)}</title></head><body>
<script id="app-data" type="application/json">${safeJsonScript(outDeck)}<\/script>
${includeProg ? `<script id="embedded-progress" type="application/json">${safeJsonScript(mergedProg)}<\/script>` : ''}
<p>File CD tối ưu từ Universal Quiz CD Reader v5.22.</p></body></html>`;
    downloadFile(`${fileBase}.html`, html, 'text/html');
  }
}

async function runMergeExport() {
  const ids = [...document.querySelectorAll('.merge-cb:checked')].map(c => c.value);
  if (!ids.length) { toast('Chọn ít nhất 1 bộ đề'); return; }
  const pickedList = [...document.querySelectorAll('.merge-topic-cb:checked')].map(c => c.value);
  if (!pickedList.length) { toast('Chọn ít nhất 1 chủ đề để xuất'); return; }

  const title = $('merge-title-input').value.trim() || 'Bộ đề tùy chỉnh';
  const fmt = $('merge-format').value;
  const forWord = fmt === 'docx';
  const outputMode = $('merge-output-mode').value;
  const includeProg = $('merge-include-prog').checked;
  const selId = document.querySelector('input[name="merge-source"]:checked')?.value || state.mergeState?.sources[0]?.id;
  const source = state.mergeState?.sources.find(s => s.id === selId) || state.mergeState?.sources[0];
  const multiMode = source?.hasMulti ? (document.querySelector('input[name="merge-multi"]:checked')?.value || 'primary') : 'primary';

  if (outputMode === 'split') {
    let exportedFiles = 0;
    for (let i = 0; i < pickedList.length; i++) {
      const topicName = pickedList[i];
      const bundleTitle = title ? `${title} - ${topicName}` : topicName;
      const { outDeck, mergedProg, wordMeta } = await buildExportBundle(ids, source, multiMode, new Set([topicName]), bundleTitle, includeProg, forWord);
      if (!outDeck.questions.length) continue;
      const base = `${slugify(title)}-${slugify(topicName)}`;
      downloadExportBundle(outDeck, mergedProg, fmt, includeProg, base, wordMeta);
      exportedFiles++;
      if (i < pickedList.length - 1) await new Promise(r => setTimeout(r, 180));
    }
    $('merge-modal').classList.add('hidden');
    toast(`Đã xuất ${exportedFiles} file riêng theo từng chủ đề`);
    return;
  }

  const { outDeck, mergedProg, wordMeta } = await buildExportBundle(ids, source, multiMode, new Set(pickedList), title, includeProg, forWord);
  if (!outDeck.questions.length) { toast('Không có câu hỏi nào trong các chủ đề đã chọn'); return; }
  const fileBase = forWord ? outDeck.meta.id : `${outDeck.meta.id}-minimal`;
  downloadExportBundle(outDeck, mergedProg, fmt, includeProg, fileBase, wordMeta);
  $('merge-modal').classList.add('hidden');
  toast(`Đã xuất file ${forWord ? 'Word (.docx)' : 'tùy chỉnh'} (${outDeck.sections.length} chủ đề · ${outDeck.questions.length} mục)`);
}

function parseMultiDeckBundle(content) {
  const txt = (content || '').trim();
  if (!txt) return null;
  if (!txt.includes('id="app-bundle-meta"') && !txt.includes("id='app-bundle-meta'") && !txt.includes('class="bundle-deck"') && !txt.includes("class='bundle-deck'")) return null;
  const doc = new DOMParser().parseFromString(txt, 'text/html');
  const deckEls = [...doc.querySelectorAll('script.bundle-deck')];
  if (!deckEls.length) return null;
  let meta = null;
  const metaEl = doc.getElementById('app-bundle-meta');
  if (metaEl) { try { meta = JSON.parse(metaEl.textContent); } catch {} }
  const decks = [];
  for (const el of deckEls) {
    try {
      const parsed = JSON.parse(el.textContent);
      const deckObj = parsed && parsed.deck ? parsed.deck : parsed;
      const progObj = parsed && parsed.prog ? parsed.prog : (deckObj?._embeddedProgress || null);
      if (validateDeckSchema(deckObj)) decks.push({ deck: deckObj, prog: progObj });
    } catch {}
  }
  if (!decks.length) return null;
  const media = [];
  for (const el of doc.querySelectorAll('script.bundle-media')) {
    const mid = el.dataset.mid || el.getAttribute('data-mid');
    const dataUrl = (el.textContent || '').trim();
    if (mid && dataUrl) media.push({ mid, dataUrl });
  }
  return { meta, decks, media };
}

async function restoreMultiDeckBundle(bundle, { fromStudyPage = false } = {}) {
  let restoredMedia = 0;
  for (const item of bundle.media) {
    const blob = dataUrlToBlob(item.dataUrl);
    if (!blob) continue;
    await idbPutMedia(item.mid, blob);
    if (caches.mediaUrlCache.has(item.mid)) {
      URL.revokeObjectURL(caches.mediaUrlCache.get(item.mid));
      caches.mediaUrlCache.delete(item.mid);
    }
    restoredMedia++;
  }

  const existingIds = new Set(state.allDecksMeta.map(d => d.id));
  const restoredIds = [];
  let addedCount = 0, updatedCount = 0;
  for (const { deck, prog } of bundle.decks) {
    deck.sections = deck.sections.map(s => {
      const o = { id: String(s.id), name: s.name };
      if (s.parentId) o.parentId = String(s.parentId);
      return o;
    });
    deck.questions.forEach(q => {
      q.sec = String(q.sec);
      q.secs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [q.sec];
    });
    deck._searchIndex = buildSearchIndex(deck);
    await idbPutDeck(deck);
    if (existingIds.has(deck.meta.id)) updatedCount++; else addedCount++;
    const baseProg = await loadProgAsync(deck.meta.id);
    const merged = (prog && typeof prog === 'object') ? smartMergeProgress(baseProg, prog) : baseProg;
    reconcileWriteOnceDoneAt(deck, merged, loadStudyPlan());
    saveProgRecord(deck.meta.id, merged, deck);
    restoredIds.push(deck.meta.id);
  }

  await appHooks.refreshDecksMeta();
  if (fromStudyPage) {
    if (state.currentDeck && state.allDecksMeta.some(d => d.id === state.currentDeck.meta.id)) {
      await selectDeck(state.currentDeck.meta.id);
    } else if (restoredIds.length) {
      await selectDeck(restoredIds[0]);
    }
    if (state.currentDeck) appHooks.renderStudyPage();
  } else {
    if (state.currentDeck && restoredIds.includes(state.currentDeck.meta.id)) {
      await selectDeck(state.currentDeck.meta.id);
    } else if (!state.currentDeck && restoredIds.length) {
      await selectDeck(restoredIds[0]);
    }
    appHooks.renderLibrary();
  }

  const detail = [addedCount ? `${addedCount} mới` : '', updatedCount ? `${updatedCount} cập nhật` : ''].filter(Boolean).join(', ');
  toast(`Đã khôi phục ${restoredIds.length} bộ đề${detail ? ` (${detail})` : ''}${restoredMedia ? ` & ${restoredMedia} ảnh` : ''}`);
}

async function exportAllDecksHTML() {
  flushPendingProgSave();
  await flushPendingDeckSave();
  const allDecks = await idbGetAllDecks();
  if (!allDecks.length) { toast('Chưa có bộ đề nào để xuất'); return; }
  toast('Đang đóng gói tất cả bộ đề & ảnh...');

  const entries = [];
  const referencedMids = new Set();
  for (const rawDeck of allDecks) {
    const cleanDeck = stripSearchIndex(rawDeck);
    const prog = (state.currentDeck && rawDeck.meta.id === state.currentDeck.meta.id) ? state.currentProg : loadProg(rawDeck.meta.id);
    collectMediaIdsFromObj(cleanDeck.questions, referencedMids);
    collectMediaIdsFromObj(prog.edits, referencedMids);
    entries.push({ deck: cleanDeck, prog });
  }

  const mediaEntries = [];
  for (const mid of referencedMids) {
    const blob = await idbGetMedia(mid);
    if (!blob) continue;
    mediaEntries.push({ mid, dataUrl: await blobToDataUrl(blob) });
  }

  const exportedAt = new Date().toISOString();
  const meta = { format: 'cdv5-bundle', version: 1, exportedAt, deckCount: entries.length, mediaCount: mediaEntries.length };
  const rowsHtml = entries.map((e, i) => {
    const totalQ = e.deck.questions.filter(q => q.type !== 'theory').length;
    const ansCount = Object.keys(e.prog?.answers || {}).length;
    return `<tr><td>${i + 1}</td><td>${escHtml(e.deck.meta.title)}</td><td>${e.deck.sections.length}</td><td>${totalQ}</td><td>${ansCount}</td></tr>`;
  }).join('');

  const chunks = [
    `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>Universal Quiz CD Reader — Full Backup (${entries.length} bộ đề)</title>` +
    `<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:32px auto;padding:0 16px;color:#1c2026;line-height:1.5}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #dfe3e8;padding:8px 10px;text-align:left;font-size:14px}th{background:#f0f2f5}.note{background:#eef4ff;border:1px solid #bfdbfe;padding:12px 14px;border-radius:8px;font-size:14px}</style>` +
    `</head><body><h2>Universal Quiz CD Reader v5 — Full Backup</h2>` +
    `<div class="note">File sao lưu gồm <strong>${entries.length} bộ đề</strong>, toàn bộ tiến độ và <strong>${mediaEntries.length} ảnh đính kèm</strong> (xuất lúc ${escHtml(exportedAt)}). Khi nạp lại vào ứng dụng (Trang Thư viện hoặc nút Nhập dữ liệu), mỗi bộ đề sẽ được khôi phục tách riêng như ban đầu.</div>` +
    `<table><thead><tr><th>#</th><th>Tên bộ đề</th><th>Chủ đề</th><th>Số câu</th><th>Đã làm</th></tr></thead><tbody>${rowsHtml}</tbody></table>\n`,
    `<script id="app-bundle-meta" type="application/json">${safeJsonScript(meta)}<\/script>\n`
  ];
  for (const e of entries) {
    chunks.push(`<script class="bundle-deck" data-deck-id="${escHtml(e.deck.meta.id)}" type="application/json">${safeJsonScript(e)}<\/script>\n`);
  }
  for (const m of mediaEntries) {
    chunks.push(`<script class="bundle-media" data-mid="${escHtml(m.mid)}" type="text/plain">${m.dataUrl}<\/script>\n`);
  }
  chunks.push('</body></html>');

  downloadFile(`cd-reader-all-decks-${toDateKey(new Date())}.html`, chunks, 'text/html;charset=utf-8');
  toast(`Đã xuất ${entries.length} bộ đề + tiến độ + ${mediaEntries.length} ảnh`);
}

async function exportFullHTML() {
  if (!state.currentDeck) return;
  flushPendingProgSave();
  await flushPendingDeckSave();
  const qs = [];
  for (const rawQ of state.currentDeck.questions) {
    const q = Object.assign({}, appHooks.getEffectiveQuestion(rawQ));
    if (q.html) q.html = await inlineMediaForExport(q.html);
    if (q.q) q.q = await inlineMediaForExport(q.q);
    if (q.opts) { const o2 = []; for (const o of q.opts) o2.push({ t: await inlineMediaForExport(o.t) }); q.opts = o2; }
    if (q.notes) { const n2 = []; for (const n of q.notes) n2.push(await inlineMediaForExport(n)); q.notes = n2; }
    qs.push(q);
  }
  const cleanDeck = { meta: state.currentDeck.meta, sections: state.currentDeck.sections, questions: qs };
  const cleanProg = Object.assign({}, state.currentProg, { edits: {} });
  const chunks = [
    `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>${escHtml(cleanDeck.meta.title)}</title></head><body>\n`,
    `<script id="app-data" type="application/json">${safeJsonScript(cleanDeck)}<\/script>\n`,
    `<script id="embedded-progress" type="application/json">${safeJsonScript(cleanProg)}<\/script>\n`,
    `<p>File CD độc lập xuất từ Universal Quiz CD Reader v5.22.</p></body></html>`
  ];
  downloadFile(`${cleanDeck.meta.id}-full.html`, chunks, 'text/html;charset=utf-8');
  toast('Đã xuất Full HTML bộ đề hiện tại');
}

async function importStudyDataFile(text, filename = '') {
  const bundle = parseMultiDeckBundle(text);
  if (bundle) {
    await restoreMultiDeckBundle(bundle, { fromStudyPage: true });
    return;
  }
  const trimmed = (text || '').trim();
  if (trimmed.startsWith('{')) {
    try {
      const data = JSON.parse(trimmed);
      if (data.decks && typeof data.decks === 'object') {
        for (const id of Object.keys(data.decks)) {
          const base = await loadProgAsync(id);
          const merged = smartMergeProgress(base, data.decks[id]);
          const deckObj = (state.currentDeck && state.currentDeck.meta.id === id) ? state.currentDeck : await idbGetDeck(id).catch(() => null);
          if (deckObj) reconcileWriteOnceDoneAt(deckObj, merged, loadStudyPlan());
          saveProgRecord(id, merged, deckObj);
        }
        state.currentProg = await loadProgAsync(state.currentDeck.meta.id); appHooks.renderStudyPage(); toast('Đã gộp tiến độ JSON thông minh'); return;
      }
      if (data.answers || data.flags || data.tags || data.daily || data.topicMeta) {
        const merged = smartMergeProgress(await loadProgAsync(state.currentDeck.meta.id), data);
        reconcileWriteOnceDoneAt(state.currentDeck, merged, loadStudyPlan());
        saveProgRecord(state.currentDeck.meta.id, merged, state.currentDeck);
        state.currentProg = merged; appHooks.renderStudyPage(); toast('Đã gộp tiến độ JSON thông minh'); return;
      }
    } catch {}
  }
  const res = ingestRawContent(text, filename);
  if (!res.error && res.deck) {
    const deck = res.deck;
    deck.sections = deck.sections.map(s => {
      const o = { id: String(s.id), name: s.name };
      if (s.parentId) o.parentId = String(s.parentId);
      return o;
    });
    deck.questions.forEach(q => {
      q.sec = String(q.sec);
      q.secs = Array.isArray(q.secs) && q.secs.length ? q.secs.map(String) : [q.sec];
    });
    deck._searchIndex = buildSearchIndex(deck);
    await idbPutDeck(deck);
    const progToSave = res.embeddedProg || deck._embeddedProgress;
    const base = await loadProgAsync(deck.meta.id);
    const merged = progToSave ? smartMergeProgress(base, progToSave) : base;
    reconcileWriteOnceDoneAt(deck, merged, loadStudyPlan());
    saveProgRecord(deck.meta.id, merged, deck);
    await appHooks.refreshDecksMeta();
    if (state.currentDeck && deck.meta.id === state.currentDeck.meta.id) {
      await selectDeck(deck.meta.id);
      appHooks.renderStudyPage();
    }
    toast(`Đã cập nhật bộ đề: ${deck.meta.title}`);
    return;
  }
  toast('File nhập không hợp lệ');
}

export {
  syncMergeFormatUI,
  openMergeModal,
  buildCombinedMergeDeck,
  refreshMergeSources,
  updateMergeTopicSummary,
  filterMergeTopicList,
  renderMergeTopicPreview,
  extractOriginalQuestionTags,
  htmlToWordBlocks,
  wRun,
  wPara,
  wTable,
  formatWordCorrectAnswer,
  buildDocxDocumentXml,
  crc32Bytes,
  makeZipStore,
  buildDocxBytes,
  buildExportBundle,
  downloadExportBundle,
  runMergeExport,
  parseMultiDeckBundle,
  restoreMultiDeckBundle,
  exportAllDecksHTML,
  exportFullHTML,
  importStudyDataFile
};
