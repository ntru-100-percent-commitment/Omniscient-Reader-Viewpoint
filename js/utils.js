/* === [js/utils.js — Shared DOM, string, formatting, dialog & collection utilities] === */
const $ = id => document.getElementById(id);
const cleanZws = s => String(s || '').replace(/\u200B/g, '');
const normVN = s => cleanZws(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
const _stripDiv = document.createElement('div');
const stripHtml = html => {
  if (!html) return '';
  const str = String(html);
  if (!str.includes('<')) return cleanZws(str);
  _stripDiv.innerHTML = str;
  const out = cleanZws(_stripDiv.textContent || '');
  _stripDiv.textContent = '';
  return out;
};
const _normPlainCache = new Map();
function normPlainText(html) {
  const key = String(html || '');
  const hit = _normPlainCache.get(key);
  if (hit !== undefined) return hit;
  const val = normVN(stripHtml(key));
  if (_normPlainCache.size >= 2000) _normPlainCache.clear();
  _normPlainCache.set(key, val);
  return val;
}
const escHtml = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const safeJsonScript = obj => JSON.stringify(obj).replace(/<\//g, '<\\/');
const toast = msg => {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._tid); t._tid = setTimeout(() => t.classList.remove('show'), 2200);
};
function openWindowDialog({ title = 'Xác nhận', message = '', isPrompt = false, defaultValue = '', okText = 'Xác nhận', cancelText = 'Hủy', danger = false }) {
  return new Promise(resolve => {
    const overlay = $('dialog-modal');
    const titleEl = $('dlg-title');
    const msgEl = $('dlg-msg');
    const inp = $('dlg-input');
    const okBtn = $('dlg-ok-btn');
    const cancelBtn = $('dlg-cancel-btn');

    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = okText;
    cancelBtn.textContent = cancelText;
    okBtn.classList.toggle('nb-win-btn-danger', !!danger);

    if (isPrompt) {
      inp.value = defaultValue || '';
      inp.classList.remove('hidden');
    } else {
      inp.value = '';
      inp.classList.add('hidden');
    }

    const cleanup = val => {
      overlay.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      overlay.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onOk = () => cleanup(isPrompt ? inp.value : true);
    const onCancel = () => cleanup(isPrompt ? null : false);
    const onBackdrop = e => { if (e.target === overlay) onCancel(); };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      else if (e.key === 'Enter' && isPrompt) { e.preventDefault(); onOk(); }
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    overlay.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
    overlay.classList.remove('hidden');

    if (isPrompt) {
      requestAnimationFrame(() => { inp.focus(); inp.select(); });
    } else {
      requestAnimationFrame(() => okBtn.focus());
    }
  });
}
const showConfirmDialog = (title, message, okText = 'Xác nhận', danger = false) =>
  openWindowDialog({ title, message, isPrompt: false, okText, danger });
const showPromptDialog = (title, message, defaultValue = '', okText = 'Lưu') =>
  openWindowDialog({ title, message, isPrompt: true, defaultValue, okText });
const slugify = s => normVN(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || ('deck-' + Date.now());
const toDateKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtDMY = key => { const [y, m, d] = key.split('-'); return `${d}/${m}/${y}`; };

function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sortBilingual(list) {
  const groups = [];
  const seenCases = new Map();
  list.forEach((q, idx) => {
    if (q.caseId) {
      let g = seenCases.get(q.caseId);
      if (!g) { g = { i: idx, items: [], bi: 0 }; seenCases.set(q.caseId, g); groups.push(g); }
      g.items.push(q);
      if (q.vi) g.bi = 1;
    } else {
      groups.push({ i: idx, items: [q], bi: q.vi ? 1 : 0 });
    }
  });
  groups.sort((a, b) => (a.bi - b.bi) || (a.i - b.i));
  return groups.flatMap(g => g.items);
}

function deepCloneSafe(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

function downloadFile(filename, content, mime) {
  const parts = Array.isArray(content) ? content : [content];
  const blob = new Blob(parts, { type: mime });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export {
  $,
  cleanZws,
  normVN,
  stripHtml,
  normPlainText,
  escHtml,
  safeJsonScript,
  toast,
  openWindowDialog,
  showConfirmDialog,
  showPromptDialog,
  slugify,
  toDateKey,
  fmtDMY,
  shuffleArray,
  sortBilingual,
  deepCloneSafe,
  downloadFile
};
