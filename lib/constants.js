// Central constants: storage keys, alarm names, defaults, schema version, and
// history caps. Imported by the service worker, the popup, and the unit tests.

export const SCHEMA_VERSION = 2;

export const SETTINGS_KEY = "settings";
export const WHITELIST_KEY = "whitelist";
export const HISTORY_KEY = "closedHistory";
export const STATS_KEY = "stats";
export const SCHEMA_VERSION_KEY = "schemaVersion";

// Runtime activity lives in chrome.storage.session so it survives service-worker
// termination (MV3 workers are killed after ~30s of idle).
export const RUNTIME_STATE_KEY = "runtimeState";

export const SWEEP_ALARM = "auto-close-sweep";
export const RESUME_ALARM = "auto-close-resume";
export const LEGACY_SWEEP_ALARM = "tab-cycler-sweep";
export const LEGACY_UNDO_KEY = "undoBatch";

export const MIN_TIMEOUT_MINUTES = 1;
export const MAX_TIMEOUT_MINUTES = 10080; // 7 days

export const DEFAULTS = Object.freeze({
  enabled: true,
  pausedUntil: null, // epoch ms; null = not snoozed
  timeoutMinutes: 15,
  checkIntervalMinutes: 1, // MV3 safe minimum
  protectAudible: true,
  protectGrouped: false, // opt-in: never close tabs in Tab Groups
  protectInternal: true,
  minTabsPerWindow: 1,
  showBadge: true,
  graceMinutesAfterRestore: 5
});

// Bounded undo/restore history.
export const HISTORY_LIMITS = Object.freeze({
  maxBatches: 20,
  maxTabs: 100
});

// How long a freshly restored tab is forgiven for (ms) before it can be swept.
export const BADGE_RECENT_MS = 30 * 60 * 1000;
