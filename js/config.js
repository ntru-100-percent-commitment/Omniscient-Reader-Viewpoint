/* === [js/config.js] Sandbox guard, DB/storage namespaces & app constants === */
export const SANDBOX_MODE = false;
export const DB_NAME = SANDBOX_MODE ? 'N3ON_QuizCD_v6_sandbox' : 'N3ON_QuizCD_v5';
export const DB_VER = 3;
export const STORE_DECKS = 'decks';
export const STORE_MEDIA = 'media';
export const STORE_PROGRESS = 'progress';
export const STORE_DECK_STATS = 'deck_stats';
export const LS_PREFIX = SANDBOX_MODE ? 'cdv6sb_' : 'cdv5_';
export const lsKey = suffix => LS_PREFIX + suffix;
export const STUDY_DAY_CUTOFF_HOUR = 4;
export const FIRST_CHUNK_SIZE = 12;
export const CHUNK_SIZE = 16;
export const SRS_STEPS = [1, 3, 7, 14, 30];
export const HL_CLASSES = ['hl-y', 'hl-p', 'hl-b', 'hl-cloze'];
export const HM_WEEKS = 16;
export const SUPABASE_URL = 'https://uonmbdggniesdxfsjyjo.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_C8gGxKr1JJnDAk0ITHPuqQ_uTPdvpXH';
export const MAX_UNDO_STEPS = 30;
export const UNDO_SESSION_KEY = lsKey('edit_undo_tmp');
export const PATCH_FIELDS = ['q', 'html', 'opts', 'correct', 'multiSelect', 'tfAnswers', 'notes', 'triage', '_deleted'];
export const FACET_NOISE_KEYS = new Set(['confidence', 'score', 'reason', 'reasoning', 'rationale', 'explanation', 'id', 'model', 'prompt', 'raw', 'notes', 'timestamp', '_ts', 'ts', 'createdat', 'updatedat', 'date', 'time']);
export const FACET_EXTRA_TOP_KEYS = ['tags', 'tag', 'topics', 'topic', 'subtopics', 'subtopic', 'categories', 'category', 'system', 'systems', 'organ', 'organs', 'domain', 'domains', 'subject', 'subjects', 'chapter', 'chapters', 'module', 'modules', 'unit', 'units', 'group', 'groups', 'difficulty', 'level', 'bloom', 'skill', 'skills', 'specialty', 'label', 'labels', 'keywords'];
export const FACET_PATH_KEYS = new Set(['hierarchy', 'path', 'levels', 'breadcrumb', 'breadcrumbs']);
export const READER_STATE_TAGS = new Set(['kg', 'mf', 're', 'untagged', 'knowledge gap', 'memory failure', 'reasoning error']);
export const CONTENT_TAG_CANONICAL = { ntru: 'NTRU', cchn: 'CCHN' };
export const CONTENT_TAG_ORDER = ['NTRU', 'CCHN'];
export const CONTENT_TAG_VARIANTS = { NTRU: 'ntru', CCHN: 'cchn' };

export const NB_CLOUD_SVG_SM = `<svg class="nb-cloud-ico nb-cloud-ico-sm" viewBox="0 0 320 215" aria-hidden="true"><use href="#nb-cloud-shape" transform="translate(3, 12)" fill="#000000" stroke="#000000" stroke-width="6" stroke-linejoin="round"></use><g clip-path="url(#nb-cloud-clip)"><use href="#nb-cloud-shape" fill="#FFFFFF"></use><use href="#nb-cloud-shape" fill="none" stroke="#000000" stroke-width="35" stroke-linejoin="round"></use><use href="#nb-cloud-shape" fill="none" stroke="#A2D9F7" stroke-width="25" stroke-linejoin="round"></use></g><use href="#nb-cloud-shape" fill="none" stroke="#000000" stroke-width="6" stroke-linejoin="round"></use></svg>`;

export const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

export const DEVICE_ID = (() => {
  let id = localStorage.getItem(lsKey('device_id'));
  if (!id) {
    id = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    localStorage.setItem(lsKey('device_id'), id);
  }
  return id;
})();
