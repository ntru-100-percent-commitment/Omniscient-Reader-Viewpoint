# Quiz CD Reader v6.0 — Sandbox Architecture & Guardrails

> **Scope:** `d:\Onedrive\CLOUDFARE\sandbox-v6\` (isolated local testing sandbox).
> **Production Repo (DO NOT MODIFY):** `d:\Onedrive\CLOUDFARE\Omniscient-Reader-Viewpoint\`

---

## Non-Negotiable Sandbox, Structural & Design Guardrails

1. **Production Repo Read-Only:**
   - **NEVER** modify any file inside `d:\Onedrive\CLOUDFARE\Omniscient-Reader-Viewpoint\`. Work exclusively inside `d:\Onedrive\CLOUDFARE\sandbox-v6\`.

2. **Clean Sibling Sandbox & Strict-MIME Local Launcher:**
   - Keep `index.html`, `css/`, `js/`, `sw.js`, `manifest.json`, and `decks/` inside `d:\Onedrive\CLOUDFARE\sandbox-v6\`.
   - Launch locally with `.\start-sandbox.ps1` (default `http://localhost:4173`), which forces explicit MIME types (`.js`/`.mjs` → `application/javascript; charset=utf-8`, `.css` → `text/css; charset=utf-8`).

3. **Zero-Build Native ES Modules Architecture (Approved Phase 1.5):**
   - Vanilla HTML5 + CSS3 + native ES6+ Modules (`<script type="module" src="./js/main.js">`) only.
   - **Zero** npm, Node build step, TypeScript, Vite/Webpack, or React/Vue. Deploys directly as plain static files on Vercel/GitHub.
   - **Cascade-preserving CSS load order** in `index.html`:
     1. `css/base.css`
     2. `css/library.css`
     3. `css/dashboard.css`
     4. `css/study.css`
     5. `css/overrides.css` *(always loaded last: Neo-Brutalist layer, `#sandbox-banner` offsets, dark overrides, Phase 1/1.1 styles)*
   - **Zero-cycle JS import DAG** under `js/`:
     - `config.js`, `state.js` (single exported `state`, `caches`, and `appHooks`), `clock.js`, `fsrs.js` (pure-JS FSRS-5 engine), `re-queue.js` (pure-JS blind interleaved `re` cooldown engine), `utils.js`
     - `parser.js`, `storage.js`
     - `plan.js`
     - `sync.js`
     - `ingest.js`
     - `virtual-session.js` (composite cross-deck session engine for `srs_global` & `re_queue`)
     - `merge-export.js`, `library.js`, `study-core.js`
     - `study-editor.js`, `diagnostic.js`
     - `dashboard.js`, `kg-queue.js` *(grouped textbook reading & shared note resolution queue for `kg` cards)*, `coop-triage.js` *(co-op textbook triage queue for `deck_edits` `triage` flags)*
     - `main.js` *(wires all `appHooks` callbacks once before `boot()`)*
   - **Mandatory `sw.js` precache rule:** Any new `./css/*.css` or `./js/*.js` file added in Phase 2/3 **must** be added to `ASSETS` in `sw.js` (atomic `Promise.all` precache when `SANDBOX_BYPASS_CACHE = false`).

4. **Existing Neo-Brutalist Design System Only:**
   - Match `Quiz CD Reader v5.35` visual language: existing CSS custom properties, hard borders (`2px–3px solid #0A0A0A`), flat hard offset shadows (`0` blur), and Google Fonts (`Space Grotesk`, `Space Mono`, `Montserrat`, `Be Vietnam Pro`).
   - No rounded SaaS cards, glassmorphism, soft gradients, or external UI/CSS libraries. Match the Vietnamese/bilingual UI tone.

5. **Keep Existing Study Controls 100% Untouched:**
   - Do **NOT** alter mouse-oriented controls, option clicks, `<s>ABCD</s>` elimination toggles, `short`/fragment reveal flow, error tagging controls (`kg`/`mf`/`re`), SRS radios, scrolling/jump buttons, `#right-rail`, or existing shortcuts (`Ctrl+Z`, `Ctrl+Enter`, `Ctrl+Wheel`, `Enter` in notes).

6. **Backwards-Compatible Data & Digital-Paper Integrity:**
   - Never break `public.user_progress` or `public.deck_edits` Supabase schemas or `v5.35` sync compatibility.
   - Never alter, auto-rewrite, or inject AI-generated explanations into textbook-sourced content.

7. **Strict Sandbox Isolation Guard (`SANDBOX_MODE = true` in `js/config.js`):**
   - While `SANDBOX_MODE === true`:
     - IndexedDB: `N3ON_QuizCD_v6_sandbox` (production: `N3ON_QuizCD_v5`).
     - `localStorage` prefix: `cdv6sb_` via `lsKey()` (production: `cdv5_`).
     - Service Worker: `cd-reader-v6-sandbox` with `SANDBOX_BYPASS_CACHE = true`.
     - **BLOCK all mutating Supabase writes (`POST`, `PATCH`, `PUT`, `DELETE`)** in `sbRest()` and `sbUploadMedia()`, logging `[SANDBOX BLOCKED WRITE]`. Allow read-only `GET` pulls.
     - Keep slim non-overlapping top `#sandbox-banner` visible.

---

## Domain Hierarchy & Phase 1 / 1.1 Data Contracts

- **Deck = Subject**, **Topics & Subtopics = Syllabus nodes inside each Subject Deck** (`getDeckTopicTree(deck)` assigns `nodeKey = String(section.id)` for real sections and `'vm:' + slugify(motherName)` for auto-grouped virtual mothers).
- **Unified `04:00 AM` Study-Day Rollover Clock (`js/clock.js`):** Governs SRS due dates (`SRS_STEPS` intact), `daily` activity keys, `dueSrs`, Today's MCQs, 7-day rolling avg, 14-day velocity, and Exam Countdown.
- **IndexedDB v3 Stores (`progress` & `deck_stats`):**
  - `progress` (`${userId}::${deckId}`): full `progObj` including `topicMeta` and `deckPlan`.
  - `deck_stats` (`${userId}::${deckId}`): lightweight raw counters, `topicsSummary`, `topicMeta`, `deckPlan`, `mfDueAts`, `mfDueMeta` (`{ qId, dueAt, s, lastReview }[]`), `reDueMeta` (`{ qId, cooldownUntil, streak, topicKey }[]`), `dailyTotals`, `srsDailyTotals`. `#library` reads **exclusively** from `deck_stats` + global plan.
- **Per-Subject `deckPlan` & `resolveDeckPlan()` (`js/plan.js`):**
  ```json
  { "excludedFromGoal": false, "targetFinishDate": null, "targetMcqsPerDay": null, "minCoveragePct": null, "minAccuracyPct": null, "_ts": 0 }
  ```
  Global Study Plan also includes `srsDailyBudget` (default `80`, clamp `1–500`, UI label `Giới hạn thẻ SRS / ngày` in `#study-plan-modal`).
  Synced via `user_progress` (LWW on `_ts`), mirrored in `deck_stats`, and evaluated identically on `#dashboard` and `#library`.
- **FSRS-5 Pure-JS Engine & Additive `srs[qId].fsrs` (`js/fsrs.js`, Phase 2A):**
  - Default 19-weight FSRS-5 (`REQUEST_RETENTION = 0.90`), exam-capped intervals (`max(1, daysUntilExam - 3)`), 4 English SRS radios (`Again` / `Hard` / `Good` / `Easy`) with live projected intervals (`Now`, `1d`, `4d`, …).
  - Keeps `v5.35` fields (`step`, `dueAt`, `reps`, `intervalDays`, `ts`) alongside `lastRated` and additive `fsrs`:
    ```json
    { "s": 3.17, "d": 5.12, "reps": 1, "lapses": 0, "state": 2, "lastReview": 1766437200000 }
    ```
  - Tracks daily SRS reviews in `currentProg.srsDaily` (`{ [studyDayKey]: count }`, merged via `Math.max` per day key in `smartMergeProgress()`, mirrored in `deck_stats.srsDailyTotals`).
  - `getDueSrsIds()` / `getDueSrsIdsSorted()` sort due `mf` cards by lowest retrievability first (`sortDueItemsLowestRetrievability()`).
  - Double-rating protection (`caches.srsSessionBase` / `caches.srsSessionCounted`): radio preview and `rateFsrsCard()` both evaluate against the pre-session base snapshot, and `incrementSrsDaily()` runs at most once per card per session.
- **Blind Interleaved `re` Queue & Additive `currentProg.reMeta` (`js/re-queue.js`, Phase 2B):**
  - Tracks per-card reasoning-error cooldowns (`{ streak, cooldownUntil, lastReviewedAt, _ts }`, plus `graduatedAt` when graduating at `2/2`), merged per `qId` via LWW on `_ts || lastReviewedAt || 0` in `smartMergeProgress()`. Zero autopsy pills.
  - Cooldown schedule on `04:00 AM` study-day boundary: initial tag / wrong reset = `+3` days (`0/2`), 1st correct = `+5` days (`1/2`), 2nd consecutive correct = graduate (`2/2`, deletes `tags[qId]` and mirrors deletion to `originProg.tags[realQId]`).
  - `interleaveReCandidates()` shuffles within buckets and interleaves round-robin across `(deckId, topicKey)`.
  - Mirrored in `deck_stats.reDueMeta` (`{ qId, cooldownUntil, streak, topicKey }[]`) with automatic backfill in `hydrateUserProgressCache()`.
- **Virtual Cross-Deck Session Engine (`js/virtual-session.js`, Phase 2B):**
  - Builds a synthetic deck (`isVirtual: true`) with collision-free composite IDs (`${deckId}::${qId}` and composite `caseId`, pulling only the target sub-question + parent vignette).
  - Supports `srs_global` (lowest retrievability first, global daily budget via `getGlobalSrsDailyUsed()` with `+20` override confirm) and `re_queue` (blind headers masking subject/topic/rail labels until cold answer is graded; `originProg.answers[realQId]` is never copied into the cold view).
  - Flushes modifications (`answers` only if answered in-session, `elims`, `tags` incl. graduation deletions, `tagTs`, `srs`, `highlights`, `reMeta`, `noShuffle`, plus incremental `daily` / `srsDaily` deltas) back to owning origin decks on `scheduleSaveProg()`, route exit, and `pagehide`.
  - Cold-launch safe from `#library` (preserves `prevDeck`/`prevProg`/`prevDeckTree` and `returnHash`).
  - Inline card edits are blocked cleanly in virtual mode with a toast directing users to the origin deck.
- **Field-Level Shared Edit Merge (`js/sync.js`):** Tracks `_fieldTs` alongside top-level `_ts` with fallback `patch._fieldTs?.[field] ?? patch._ts ?? rowUpdatedAtMs ?? 0`. `recordSharedEditPatchForDeck(deckId, prog, qId, fieldUpdates, opts)` writes cross-deck safely (no dependency on `state.currentDeck`) and updates `_sharedEdits` + `prog.edits` + `deck_stats` via `saveProgRecord()`. `getUserInitialsPrefix(activeUser)` formats a 2-letter uppercase prefix (`[HN] `) for collaborative notes.
- **Batch Textbook `kg` Queue (`js/kg-queue.js`, Phase 2C → Dedicated `#page-kg` in Phase 2D-2):** Dedicated flat monochrome hash route `#kg` (`<section id="page-kg" class="page">`, replacing the old modal) driven by `state.kgSession` (`{ deckId, returnHash, subjectFilter, items, groups }`) and `appHooks.openKgBatchQueue` / `appHooks.renderKgPage` (zero cycles). Organized **Subject Deck → Topic (`#kg-group-<idx>`) → Subtopic** with parent `type: "theory"` clinical vignettes rendered once above their `kg` child card(s). Keeps textbook stems/options strictly read-only; edited notes save exclusively to shared `notes` via `recordSharedEditPatchForDeck()`. Offers 1-tap `✓ Đã hiểu` (clears `'kg'`) and `🔁 Đưa vào SRS` (sets `'mf'` + `seedTomorrowFsrsCard()` due tomorrow `04:00 AM`), both invoking `reconcileWriteOnceDoneAt()` and updating `deck_stats`. Includes a curated `#kg-right-rail` (live remaining count, global subject filter when `>= 2` subjects exist, scrollable topic quick-jump list, `Next unresolved`, `↑ Top`/`↓ Bottom`, `← Back`) with `--sb-bar-h` (`30px`) top clearance and cold-`#kg`/`F5` fallback.
- **Condensed `#library` Progress Block & Terse Action Tiles (Phase 2C → Phase 2D-2):** Single-row slim `#lib-pace-bar` (Countdown, Topics, Pace, 7d Avg, `⚙ Kế hoạch`; zero redundant SRS card) directly above `#lib-overview-row` combining the compact `renderHeatmapInto()` global heatmap (via `appHooks.renderHeatmapInto`, strictly from `caches.deckStatsCache`) and 3 equal-width minimal Neo-Brutalist tiles aligned with `#dashboard`: **`Memory Failure`** (`Review`), **`Knowledge Gap`** (`Review`), and **`Reasoning Error`** (`Practice`).
- **Dev-Only Validator (`verify.py`, Phase 2D-2):** Permanent local validation script (excluded from `sw.js` `ASSETS` and production promotion) verifying JS balance, import/export/cycle-free DAG, `appHooks` parity, zero bare `caches.*` references, static `$('id')` coverage, zero stale `kg-queue-modal` refs, `sw.js` `ASSETS` completeness, `SANDBOX_MODE === true`, and clean production repo status.
- **Optional Diagnostic Sprint (`js/diagnostic.js`):** Stratified unit-intact sampler keeping `caseId` intact, excluding `short`/empty-`opts` from gradable accuracy denominators, writing directly to `currentProg`, and stamping `diagPassedAt` even when `kgCount > 0`.
- **Distraction-Free `#study` Header, Auto-SRS Rating, Multi-Select Verdict & Live Re-Tagging (Phase 2D-1):**
  - **Flat Monochrome `#page-study` Header:** `#page-study` overrides any colorful `#library`/`#dashboard` accent bleeds in `css/study.css` and `css/overrides.css` across normal study, single-deck SRS, `srs_global`, `re_queue`, `exam`, and `diagnostic` (`.study-banner`, `#study-mode-status`, subtle neutral `.v-origin-pill` / `.re-status-pill`, neutral `.mobile-header-wrap` / `.exam-clock` / `#exam-submit-btn`).
  - **Shared `applyFsrsRating(qId, rating, opts)` (`js/study-core.js`):** Used by both auto-default on answer commit (`Good`=`3` if correct, `Again`=`1` if wrong, gradable cards only, skipped once manually overridden via `state.srsState.manualRatings`) and manual `.srs-radio-input` clicks. Always schedules from `caches.srsSessionBase`, increments daily SRS count at most once per card per session via `caches.srsSessionCounted`, and never double-schedules or double-counts.
  - **Multi-Select Missed & Wrong Verdict:** Answered `multiSelect` cards keep chosen-correct green and chosen-wrong red, mark missed correct rows with `.opt-missed` + `<span class="opt-missed-badge">Thiếu</span>`, and render `.ms-verdict-bar` below `.q-opts` using rendered display letters from `getOptOrder()` (`Chọn sai: … · Bỏ sót: …`, omitted on 100% exact-set correct).
  - **Live In-Session `KG`/`MF`/`RE` Re-Tagging:** Tag buttons remain visible and active inside single-deck SRS, `srs_global`, and `re_queue` without removing cards from the DOM. `MF` seeds `seedTomorrowFsrsCard()` if `!srs[id]`; `RE` stamps `initReMeta()`; toggling active tag off deletes it (`allowDelete: true` back to origin deck + `deck_stats`). Re-tagging away from `'re'` inside `re_queue` adds `vKey` to `state.virtualSession.reGradedVKeys` so subsequent answers do not overwrite the new tag.
- **3-Layer Zero-Loss `#study` Persistence & Silent Push Sync (`js/storage.js`, `js/sync.js`, `js/main.js`, Phase 2D-1):**
  - **Layer 1 (Local IDB `200ms`):** `scheduleSaveProg()` debounces IDB writes to `200ms`; `visibilitychange === 'hidden'` and `pagehide` immediately call `flushPendingProgSave({ onlyIfPending: true })` and `flushPendingDeckSave()`.
  - **Layer 2 (Real-Deck-Only `lsKey('dirty_decks')` Queue):** `getDirtyCloudDecks()`, `markDeckCloudDirty()`, and `clearDeckCloudDirty()` persist per-user dirty real `deckId` arrays in `localStorage`. `isRealCloudDeckId()` strictly excludes `__virtual_*` synthetic IDs; `flushVirtualSessionToOriginDecks()` marks only changed real origin `deckId`s. Entries are cleared **only** after Supabase returns `2xx` (never cleared when `SANDBOX_MODE === true`).
  - **Layer 3 (Silent Push-Only Checkpoints + Safe `pagehide` + Next-Open Catch-Up):** Cloud pulls remain paused during `#study`. `pushProgressOnlyQuiet(deckId, { useKeepalive })` pushes only `public.user_progress` (zero pulls, zero re-renders, zero toasts, sandbox-blocked) and attaches `keepalive: true` **only** when serialized UTF-8 byte length `< 60000`. Checkpoints run silently every `45s` or every `10` committed answers via `appHooks.noteStudyAnswerCommitted` while `#page-study` is active, plus keepalive flush on `pagehide`/`visibilitychange`. On app boot (online, outside `#study`), `reconcileDirtyCloudDecks()` reconciles any remaining dirty decks via `smartMergeProgress()`.
- **Durable `#exam` Draft & Synced `examHistory[]` (`js/mock-history.js`, Phase 3A):**
  - Synchronous per-user `localStorage` draft under `lsKey('exam_draft')` (`{ [uid]: draftObj }`), storing lightweight `unitSpec` IDs, `optOrders` (restored into `caches.shuffledOptOrders`), `answers`, `elims`, `clockMode`, `durationSec`, `remainingSec`, `elapsedSec`, `startedAt`, and `savedAt`.
  - Auto-saved on `startExamMode()`, every answer/elim change in `#exam`, every `5s` in `startExamClock()`, and on `visibilitychange === 'hidden'` / `pagehide`; cleared on `submitExam()` or discard.
  - Seamless `F5` recovery on `#exam` via `handleRoute()` → `appHooks.resumeExamFromDraft(draft)` (zero cycle), plus compact `#dash-exam-resume` banner (Continue/Discard) on `#dashboard`.
  - Synced `prog.examHistory[]` (capped at `MAX_EXAM_HISTORY = 50`, union-merged by `id` in `smartMergeProgress()` with zero SQL changes), per-topic breakdown rendered inside `#exam-summary` and `#dash-exam-history`, and lightweight `examCount` / `lastExam` mirrored in `deck_stats`.
- **Co-op Textbook Triage (`js/coop-triage.js`, Phase 3B):**
  - Additive `'triage'` field in `PATCH_FIELDS` (`js/config.js`), merged independently via `_fieldTs.triage` in `mergeSharedEditPatches()` (100% ignored by `v5.35`, zero SQL changes).
  - Never delete `triage` on resolve: writes an LWW tombstone `{ ...prev, status: 'resolved', resolvedBy, resolvedAt }` with fresh `_fieldTs.triage = now` via `recordSharedEditPatchForDeck()` so resolutions sync and never resurrect.
  - `getEffectiveEditForQ(deck, prog, qId)` returns LWW-merged edit across `deck?._sharedEdits?.[qId]` and `prog?.edits?.[qId]`; `deck_stats` caches `triageOpenCount` and `#library` aggregates `globalTriageOpen` in the slim `#lib-pace-bar` pill `#lib-triage-btn` (zero height increase).
  - Subtle `#study` flag button `.triage-flag-btn` resolves `{ deckId, realQId }` via `getVirtualMeta()` in virtual sessions (never writes composite `deckId::qId` keys).
  - Dedicated `#page-triage` (`#triage` route) with `#triage-right-rail`, cold-`F5` safety, read-only stems/options, shared `notes`, optional `Đổi đáp án` key fix (gradable MC/TF only, without touching stems), and `✓ Đã đối chiếu (Resolve)`.
- **Phase 3C Unification & Layout Updates:**
  - **Unified `#page-study` / `#srs` Layout for SRS, KG & RE:** Memory Failure (`srs`), Knowledge Gap (`kg_queue`), and Reasoning Error (`re_queue`) all render inside `#page-study` with the identical `.q-card`, `#right-rail`, and flat `.study-banner`, differing only in their bottom `.srs-rate-box` / `.srs-radio-inputs` tick-box (`Again`/`Hard`/`Good`/`Easy` for SRS, `✓ Đã hiểu`/`🔁 Đưa vào SRS` for KG with `add-note` allowed back to the origin deck, `✓ Đúng`/`✗ Sai` for RE). Dedicated `#page-kg` is retired; `#kg` routes straight into `kg_queue` inside `#page-study`.
  - **Triage Backfill & 1-Tap Flag:** `hydrateUserProgressCache()` treats any `deck_stats` record lacking numeric `triageOpenCount` as stale and rebuilds it; `openCoopTriagePage({ deckId: null })` also checks `caches.progCache` so `#library` never misses freshly flagged cards.
  - **`#library` & `#dashboard` Layouts:** `#library` features a dedicated Neo-Brutalist Study Progress card (`.lib-progress-card` with visual progress bar, `⚑ N` Triage button, and `⚙ Kế hoạch`) alongside an always-open global heatmap (`12px` cells) and the 3 review tiles. `#dashboard` displays Memory Failure, Knowledge Gap, and Reasoning Error side-by-side in `.dash-trio-row` directly above `"Tạo Đề Thi Thử"`.
- **Phase 3D Unification (All 4 Modes on `#page-study` + Heatmap Side Stats):**
  - **All 4 Review Modes Unified:** `srs`, `kg_queue`, `re_queue`, and `triage_queue` all render inside `#page-study` using the identical `.q-card`, `#right-rail`, and flat `.study-banner` with only their dedicated `.srs-bar.srs-rate-box` / `.srs-radio-inputs` tick-box changed. Both `#page-kg` and `#page-triage` are retired (`#kg` and `#triage` routes delegate into `#page-study`).
  - **Triage Root-Cause Fix:** `globalTriageOpen` counts open flags across **ALL** decks (including `excludedFromGoal` decks), `startTriageQueueSession()` scans `deckStatsCache` + `progCache` + IDB fallback, and `triage_queue` supports `add-note`/`edit` saving directly to origin decks via `recordSharedEditPatchForDeck()` using real IDs from `getVirtualMeta()`.
  - **`#dash-triage-btn` Removed & `#library` Side-by-Side Heatmap Stats:** `#dash-triage-btn` is removed from `#dashboard` (`#lib-triage-btn` remains on `#library`). `#lib-global-heatmap` uses a 2-column `.lib-hm-split` layout with always-visible 2×2 stats (`MCQs`, `Streak`, `Active Days`, `Today`) and larger `1.55rem` numbers beside the grid.
