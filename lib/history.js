// Pure bounded undo/restore history helpers. No chrome.* dependency.

import { HISTORY_LIMITS } from "./constants.js";

const BLANK_URLS = new Set(["", "chrome://newtab/", "about:blank"]);

function isBlankTab(tab) {
  return BLANK_URLS.has(tab.url) || tab.url == null;
}

/** Trim a history list to the batch/tab caps, newest first. */
function trimHistory(history, limits) {
  const kept = [];
  let total = 0;
  for (const batch of history) {
    if (kept.length >= limits.maxBatches) break;
    const room = limits.maxTabs - total;
    if (room <= 0) break;
    if (batch.tabs.length > room) {
      kept.push({ ...batch, tabs: batch.tabs.slice(0, room) });
      total += room;
      break;
    }
    kept.push(batch);
    total += batch.tabs.length;
  }
  return kept;
}

/**
 * Prepend a batch of closed tabs (dropping blank/internal-only entries) and
 * trim the tail until both the batch and tab caps hold. Returns the new list.
 */
export function pushBatch(history, newBatch, limits = HISTORY_LIMITS) {
  const base = Array.isArray(history) ? history : [];
  const tabs = ((newBatch && newBatch.tabs) || []).filter((t) => !isBlankTab(t));
  if (tabs.length === 0) return base;
  const batch = { ...newBatch, tabs };
  return trimHistory([batch, ...base], limits);
}

/**
 * Remove a single restored tab entry. Drops the parent batch when it becomes
 * empty. Returns the new list.
 */
export function removeTabFromHistory(history, batchId, tabEntryId) {
  const base = Array.isArray(history) ? history : [];
  const next = [];
  for (const batch of base) {
    if (batch.id === batchId) {
      const tabs = batch.tabs.filter((t) => t.id !== tabEntryId);
      if (tabs.length > 0) next.push({ ...batch, tabs });
    } else {
      next.push(batch);
    }
  }
  return next;
}

/** Return the newest batch (for one-click undo) plus the remaining history. */
export function popLatestBatch(history) {
  const base = Array.isArray(history) ? history : [];
  if (base.length === 0) return { batch: null, remaining: [] };
  return { batch: base[0], remaining: base.slice(1) };
}
