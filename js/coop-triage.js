/* === [js/coop-triage.js — Unified Textbook Triage launcher routing into #page-study (triage_queue mode)] === */
import { startTriageQueueSession } from './virtual-session.js';

export async function openCoopTriagePage({ returnHash = '#library', fromRoute = false } = {}) {
  const shown = await startTriageQueueSession({ returnHash, fromRoute });
  return shown > 0;
}
