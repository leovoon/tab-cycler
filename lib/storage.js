// Typed storage wrapper over chrome.storage.local (persistent) and
// chrome.storage.session (runtime activity, survives service-worker
// termination). Includes the v1.0.2 -> v2 migration.

import {
  DEFAULTS,
  HISTORY_KEY,
  LEGACY_UNDO_KEY,
  MAX_TIMEOUT_MINUTES,
  MIN_TIMEOUT_MINUTES,
  RUNTIME_STATE_KEY,
  SCHEMA_VERSION,
  SCHEMA_VERSION_KEY,
  SETTINGS_KEY,
  STATS_KEY,
  WHITELIST_KEY
} from "./constants.js";

const sessionStore = typeof chrome !== "undefined" && chrome.storage && chrome.storage.session
  ? chrome.storage.session
  : chrome.storage.local;

export const LOCAL = chrome.storage.local;

export async function getLocal(keys) {
  return LOCAL.get(keys);
}
export async function setLocal(obj) {
  return LOCAL.set(obj);
}
export async function removeLocal(keys) {
  return LOCAL.remove(keys);
}

export async function getSession(keys) {
  return sessionStore.get(keys);
}
export async function setSession(obj) {
  return sessionStore.set(obj);
}

export async function getSettings() {
  const { [SETTINGS_KEY]: s } = await getLocal(SETTINGS_KEY);
  return { ...DEFAULTS, ...(s || {}) };
}

export async function saveSettings(settings) {
  await setLocal({ [SETTINGS_KEY]: settings });
}

export async function getWhitelist() {
  const { [WHITELIST_KEY]: w } = await getLocal(WHITELIST_KEY);
  return Array.isArray(w) ? w : [];
}

export async function saveWhitelist(list) {
  await setLocal({ [WHITELIST_KEY]: list });
}

export async function getHistory() {
  const { [HISTORY_KEY]: h } = await getLocal(HISTORY_KEY);
  return Array.isArray(h) ? h : [];
}

export async function saveHistory(history) {
  await setLocal({ [HISTORY_KEY]: history });
}

export async function getStats() {
  const { [STATS_KEY]: s } = await getLocal(STATS_KEY);
  return {
    totalClosed: 0,
    totalRestored: 0,
    lastSweepAt: null,
    ...(s || {})
  };
}

export async function saveStats(stats) {
  await setLocal({ [STATS_KEY]: stats });
}

export async function getRuntimeState() {
  const { [RUNTIME_STATE_KEY]: rs } = await getSession(RUNTIME_STATE_KEY);
  return {
    lastActive: {},
    activeTabByWindow: {},
    lastHeartbeatAt: 0,
    graceUntilByTab: {},
    ...(rs || {})
  };
}

export async function saveRuntimeState(state) {
  await setSession({ [RUNTIME_STATE_KEY]: state });
}

// ---- v1.0.2 -> v2 migration ----

function migrateSettings(existing) {
  const next = { ...DEFAULTS, ...(existing || {}) };
  // Clamp (v1 used a 2-min default; v2 floor is 1).
  if (typeof next.checkIntervalMinutes !== "number" || next.checkIntervalMinutes < 1) {
    next.checkIntervalMinutes = 1;
  }
  if (typeof next.timeoutMinutes !== "number") {
    next.timeoutMinutes = DEFAULTS.timeoutMinutes;
  }
  next.timeoutMinutes = Math.min(
    MAX_TIMEOUT_MINUTES,
    Math.max(MIN_TIMEOUT_MINUTES, next.timeoutMinutes)
  );
  // Drop the experimental v1.0.5 includeTabGroups toggle (superseded by
  // protectGrouped).
  delete next.includeTabGroups;
  return next;
}

function migrateWhitelist(list) {
  if (!Array.isArray(list)) return [];
  return list.map((entry) => {
    if (entry && entry.type) return entry; // already v2-shaped
    const hasUrl = Boolean(entry && entry.url);
    return {
      id: crypto.randomUUID(),
      type: hasUrl ? "url" : "tab",
      value: hasUrl ? entry.url : String(entry && entry.id),
      label: (entry && (entry.title || entry.url)) || "Untitled tab",
      createdAt: (entry && entry.addedAt) || Date.now()
    };
  });
}

function migrateUndoBatch(undoBatch) {
  if (undoBatch && Array.isArray(undoBatch.tabs) && undoBatch.tabs.length > 0) {
    return {
      id: crypto.randomUUID(),
      closedAt: undoBatch.at || Date.now(),
      reason: "auto",
      tabs: undoBatch.tabs.map((t) => ({
        id: crypto.randomUUID(),
        url: t.url || "",
        title: t.title || "",
        favIconUrl: t.favIconUrl,
        windowId: t.windowId,
        index: t.index,
        groupId: t.groupId
      }))
    };
  }
  return null;
}

/**
 * Bring storage up to schema version 2. Safe to run repeatedly; it is a no-op
 * once schemaVersion === 2.
 */
export async function migrateIfNeeded() {
  const { [SCHEMA_VERSION_KEY]: version } = await getLocal(SCHEMA_VERSION_KEY);
  if (version === SCHEMA_VERSION) return;

  const { [SETTINGS_KEY]: s } = await getLocal(SETTINGS_KEY);
  const { [WHITELIST_KEY]: w } = await getLocal(WHITELIST_KEY);
  const { [HISTORY_KEY]: h } = await getLocal(HISTORY_KEY);
  const { [LEGACY_UNDO_KEY]: undo } = await getLocal(LEGACY_UNDO_KEY);

  const legacyBatch = migrateUndoBatch(undo);
  let history = Array.isArray(h) ? h : [];
  if (legacyBatch && !history.some((b) => b.id === legacyBatch.id)) {
    history = [legacyBatch, ...history];
  }

  await setLocal({
    [SETTINGS_KEY]: migrateSettings(s),
    [WHITELIST_KEY]: migrateWhitelist(w),
    [HISTORY_KEY]: history,
    [SCHEMA_VERSION_KEY]: SCHEMA_VERSION
  });
  await removeLocal(LEGACY_UNDO_KEY);
}
