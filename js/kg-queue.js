/* === [js/kg-queue.js — Unified Knowledge Gap launcher routing into #page-study (kg_queue mode)] === */
import { startKgQueueSession } from './virtual-session.js';

export async function openKgBatchQueue({ deckId = null, returnHash = null, fromRoute = false } = {}) {
  const shown = await startKgQueueSession({ deckId, returnHash });
  if (fromRoute) return shown > 0;
  return shown > 0;
}

export function renderKgPage() {
  // Retired dedicated #page-kg view: KG now renders inside #page-study (kg_queue mode).
}
