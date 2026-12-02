// Auto Close Tabs — MV3 service worker (ES module).
//
// Reliability notes:
// - Runtime activity (lastActive, activeTabByWindow, grace timers) lives in
//   chrome.storage.session so it survives service-worker termination.
// - All state-mutating work runs through a serialized promise queue so
//   overlapping alarm/manual sweeps and rapid tab-switch events cannot race.
// - The sweep runs the pure sweep-engine over the session state, compensates
//   for sleep/suspend gaps, and writes bounded multi-batch undo history.

import { BADGE_RECENT_MS, LEGACY_SWEEP_ALARM, RESUME_ALARM, SWEEP_ALARM, SETTINGS_KEY } from "./lib/constants.js";
import { pushBatch, popLatestBatch, removeTabFromHistory } from "./lib/history.js";
import { extractDomain, extractHost, findMatchingRule } from "./lib/matcher.js";
import {
  getHistory,
  getRuntimeState,
  getSettings,
  getStats,
  getWhitelist,
  migrateIfNeeded,
  saveHistory,
  saveRuntimeState,
  saveSettings,
  saveStats,
  saveWhitelist
} from "./lib/storage.js";
import { compensateSleepDrift, evaluateTabs } from "./lib/sweep-engine.js";

const WINDOW_ID_NONE = -1;

// ---------- Serialized mutation queue ----------
let queue = Promise.resolve();
function enqueue(fn) {
  queue = queue.then(fn, fn);
  return queue;
}

// ---------- Badge ----------
function setBadge(text, color) {
  const ops = [chrome.action.setBadgeText({ text })];
  if (color) ops.push(chrome.action.setBadgeBackgroundColor({ color }));
  return Promise.all(ops);
}

async function updateBadge() {
  const settings = await getSettings();
  if (!settings.enabled) {
    return setBadge("OFF", "#6b7280");
  }
  if (settings.pausedUntil && settings.pausedUntil > Date.now()) {
    return setBadge("⏸", "#d97706");
  }
  if (settings.showBadge) {
    const history = await getHistory();
    const latest = history[0];
    if (latest && latest.tabs.length > 0 && Date.now() - latest.closedAt <= BADGE_RECENT_MS) {
      return setBadge(String(latest.tabs.length), "#4f8cff");
    }
  }
  return setBadge("", null);
}

// ---------- Activity tracking (all writes via enqueue) ----------
function markTabActive(state, tabId, now) {
  if (tabId != null && tabId > 0) state.lastActive[tabId] = now;
}

async function onTabActivated({ tabId, windowId }) {
  const now = Date.now();
  return enqueue(async () => {
    const rt = await getRuntimeState();
    const prev = rt.activeTabByWindow[windowId];
    if (prev != null && prev !== tabId) {
      // Stamp the tab we just left as well, so switching away restarts its
      // countdown instead of closing it on the very next sweep.
      markTabActive(rt, prev, now);
    }
    markTabActive(rt, tabId, now);
    rt.activeTabByWindow[windowId] = tabId;
    await saveRuntimeState(rt);
  });
}

async function onFocusChanged(windowId) {
  const now = Date.now();
  return enqueue(async () => {
    const rt = await getRuntimeState();
    if (windowId === WINDOW_ID_NONE) {
      // Focus left the browser for another OS app: stamp every window's active
      // tab so returning later doesn't penalize the tab you were referencing.
      for (const tid of Object.values(rt.activeTabByWindow)) {
        markTabActive(rt, tid, now);
      }
    } else {
      const [active] = await chrome.tabs.query({ active: true, windowId });
      if (active && active.id != null) {
        markTabActive(rt, active.id, now);
        rt.activeTabByWindow[windowId] = active.id;
      }
    }
    await saveRuntimeState(rt);
  });
}

async function onTabUpdated(tabId, changeInfo, tab) {
  if (changeInfo.url || "audible" in changeInfo) {
    // Navigation, or audio starting/stopping — all count as activity. Audio
    // *stopping* grants a full fresh timeout.
    return enqueue(async () => {
      const rt = await getRuntimeState();
      markTabActive(rt, tabId, Date.now());
      await saveRuntimeState(rt);
    });
  }
  if (changeInfo.status === "complete" && tab && !tab.active) {
    // Do *not* reset a background tab's idle timer on every load; only seed it
    // when it has no recorded activity yet (e.g. auto-refreshing news pages
    // must not keep extending their own timer forever).
    return enqueue(async () => {
      const rt = await getRuntimeState();
      if (rt.lastActive[tabId] == null) {
        rt.lastActive[tabId] = Date.now();
        await saveRuntimeState(rt);
      }
    });
  }
  return Promise.resolve();
}

async function onTabCreated(tab) {
  if (!tab || tab.id == null) return Promise.resolve();
  return enqueue(async () => {
    const rt = await getRuntimeState();
    markTabActive(rt, tab.id, Date.now());
    if (tab.active) rt.activeTabByWindow[tab.windowId] = tab.id;
    await saveRuntimeState(rt);
  });
}

async function onTabRemoved(tabId, removeInfo) {
  await enqueue(async () => {
    const rt = await getRuntimeState();
    delete rt.lastActive[tabId];
    delete rt.graceUntilByTab[tabId];
    const winId = removeInfo && removeInfo.windowId;
    if (winId != null && rt.activeTabByWindow[winId] === tabId) {
      delete rt.activeTabByWindow[winId];
    }
    await saveRuntimeState(rt);

    // Purge any session-only "tab" whitelist rule referencing this tab.
    const list = await getWhitelist();
    const filtered = list.filter((r) => !(r.type === "tab" && String(r.value) === String(tabId)));
    if (filtered.length !== list.length) await saveWhitelist(filtered);
  });
}

// ---------- Sweep ----------
async function sweepInactiveTabs(reason = "auto") {
  const settings = await getSettings();
  const now = Date.now();
  if (!settings.enabled) return { closedCount: 0, batch: null };
  if (settings.pausedUntil && settings.pausedUntil > now) {
    return { closedCount: 0, batch: null }; // snoozed
  }

  let rt = await getRuntimeState();

  // Wake-from-sleep compensation: shift timestamps forward across the sleep gap
  // so the whole session does not close at once.
  const drift = compensateSleepDrift(rt, now, settings.checkIntervalMinutes);
  rt = drift.state;

  const tabs = await chrome.tabs.query({});
  const rules = await getWhitelist();
  const { results, runtimeState } = evaluateTabs(tabs, rt, settings, rules, now);
  rt = runtimeState;

  const byId = new Map(tabs.map((t) => [t.id, t]));
  const closedEntries = [];
  for (const res of results) {
    if (res.status !== "eligible") continue;
    const tab = byId.get(res.tabId);
    if (!tab) continue;
    try {
      await chrome.tabs.remove(tab.id);
    } catch {
      continue; // closed concurrently
    }
    closedEntries.push({
      id: crypto.randomUUID(),
      url: tab.url || "",
      title: tab.title || "",
      favIconUrl: tab.favIconUrl,
      windowId: tab.windowId,
      index: tab.index,
      groupId: tab.groupId
    });
    delete rt.lastActive[tab.id];
    delete rt.graceUntilByTab[tab.id];
    if (rt.activeTabByWindow[tab.windowId] === tab.id) delete rt.activeTabByWindow[tab.windowId];
  }

  let batch = null;
  if (closedEntries.length) {
    const history = await getHistory();
    batch = { id: crypto.randomUUID(), closedAt: now, reason, tabs: closedEntries };
    await saveHistory(pushBatch(history, batch));
    const stats = await getStats();
    await saveStats({
      ...stats,
      totalClosed: stats.totalClosed + closedEntries.length,
      lastSweepAt: now
    });
  }

  await saveRuntimeState(rt);
  await updateBadge();
  return { closedCount: closedEntries.length, batch };
}

// ---------- Restore ----------
async function createTabForEntry(t, fallbackWindowId, settings) {
  const props = { url: t.url || undefined, active: false };
  try {
    const win = await chrome.windows.get(t.windowId, { populate: true });
    props.windowId = t.windowId;
    props.index = Math.min(t.index ?? win.tabs.length, win.tabs.length);
  } catch {
    let winId = fallbackWindowId;
    if (winId == null) {
      try {
        winId = (await chrome.windows.getLastFocused()).id;
      } catch {}
    }
    props.windowId = winId;
    if (winId != null) {
      try {
        const win = await chrome.windows.get(winId, { populate: true });
        props.index = Math.min(win.tabs.length, win.tabs.length);
      } catch {}
    }
  }
  const created = await chrome.tabs.create(props);
  const now = Date.now();
  const rt = await getRuntimeState();
  markTabActive(rt, created.id, now);
  rt.graceUntilByTab[created.id] = now + settings.graceMinutesAfterRestore * 60 * 1000;
  await saveRuntimeState(rt);
  return created;
}

async function restoreBatch(batchId, fallbackWindowId) {
  const history = await getHistory();
  const batch = history.find((b) => b.id === batchId);
  if (!batch) return { restored: 0, failed: 0 };

  const settings = await getSettings();
  const ordered = [...batch.tabs].sort(
    (a, b) => a.windowId - b.windowId || (a.index ?? 0) - (b.index ?? 0)
  );

  let restored = 0;
  let failed = 0;
  for (const t of ordered) {
    try {
      await createTabForEntry(t, fallbackWindowId, settings);
      restored++;
    } catch {
      failed++;
    }
  }

  await saveHistory(history.filter((b) => b.id !== batchId));
  const stats = await getStats();
  await saveStats({ ...stats, totalRestored: stats.totalRestored + restored });
  await updateBadge();
  return { restored, failed };
}

async function restoreSingleTab(batchId, entryId, fallbackWindowId) {
  let history = await getHistory();
  const batch = history.find((b) => b.id === batchId);
  const t = batch && batch.tabs.find((x) => x.id === entryId);
  if (!t) return { restored: 0 };

  const settings = await getSettings();
  let restored = 0;
  try {
    await createTabForEntry(t, fallbackWindowId, settings);
    restored = 1;
  } catch {}

  history = removeTabFromHistory(history, batchId, entryId);
  await saveHistory(history);
  const stats = await getStats();
  await saveStats({ ...stats, totalRestored: stats.totalRestored + restored });
  await updateBadge();
  return { restored };
}

// ---------- Pause / resume ----------
async function pauseFor(minutes) {
  const settings = await getSettings();
  const now = Date.now();
  if (minutes == null) {
    await saveSettings({ ...settings, pausedUntil: null });
    await chrome.alarms.clear(RESUME_ALARM);
    // Grant a grace so pre-existing idle tabs don't insta-close on resume.
    const rt = await getRuntimeState();
    for (const id of Object.keys(rt.lastActive)) rt.lastActive[id] = now;
    await saveRuntimeState(rt);
  } else {
    const until = now + minutes * 60 * 1000;
    await saveSettings({ ...settings, pausedUntil: until });
    await chrome.alarms.create(RESUME_ALARM, { when: until });
  }
  await updateBadge();
  const after = await getSettings();
  return { pausedUntil: after.pausedUntil };
}

// ---------- Whitelist rules ----------
function buildRuleFromInput(input, currentTab) {
  const base = { id: crypto.randomUUID(), createdAt: Date.now() };
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const looksLikeUrl = /^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed);
    if (looksLikeUrl) {
      const dom = extractDomain(trimmed);
      return { ...base, type: "url", value: trimmed, label: dom || trimmed };
    }
    return { ...base, type: "domain", value: trimmed, label: trimmed, includeSubdomains: true };
  }
  if (!input || !input.type) return null;
  const rule = { ...base, ...input };
  if (currentTab && rule.type === "tab") {
    rule.value = String(currentTab.id);
    rule.label = currentTab.title || "Current tab";
  }
  if (rule.type === "domain") {
    rule.value = String(rule.value).toLowerCase().replace(/^www\./, "");
    rule.label = rule.label || rule.value;
  }
  return rule;
}

async function addWhitelistRule(input, currentTab) {
  const rule = buildRuleFromInput(input, currentTab);
  if (!rule) return { added: false, rule: null, whitelist: [] };
  const list = await getWhitelist();
  const dup = list.some(
    (r) => r.type === rule.type && r.value === rule.value
  );
  if (dup) return { added: false, rule: null, whitelist: list };
  const next = [...list, rule];
  await saveWhitelist(next);
  return { added: true, rule, whitelist: next };
}

async function removeWhitelistRule(ruleId) {
  const list = await getWhitelist();
  const next = list.filter((r) => r.id !== ruleId);
  if (next.length !== list.length) await saveWhitelist(next);
  return { whitelist: next };
}

// ---------- Dashboard ----------
async function getDashboardState(windowId) {
  const settings = await getSettings();
  const stats = await getStats();
  const tabs = await chrome.tabs.query({});
  const totalOpenTabs = tabs.length;

  let currentTab = null;
  if (windowId != null) {
    [currentTab] = await chrome.tabs.query({ active: true, windowId });
  } else {
    [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  }

  const rules = await getWhitelist();
  const rt = await getRuntimeState();
  const now = Date.now();
  const { results } = evaluateTabs(tabs, rt, settings, rules, now);

  const atRiskTabs = results
    .filter((r) => r.status === "counting")
    .sort((a, b) => a.remainingMs - b.remainingMs)
    .slice(0, 5)
    .map((r) => ({
      tabId: r.tabId,
      url: r.url,
      title: r.title,
      remainingMs: r.remainingMs,
      closesAt: r.closesAt
    }));

  const protectedCount = results.filter((r) => r.status === "protected").length;
  const history = await getHistory();
  const latestBatchCount = history[0] ? history[0].tabs.length : 0;
  const currentTabRule = currentTab ? findMatchingRule(currentTab, rules) : null;

  return {
    settings,
    stats,
    currentTab,
    currentTabRule,
    atRiskTabs,
    totalOpenTabs,
    protectedCount,
    latestBatchCount
  };
}

// ---------- Settings patch ----------
async function applySettingsPatch(patch) {
  const settings = await getSettings();
  const next = { ...settings, ...(patch || {}) };
  if (typeof next.timeoutMinutes === "number") {
    next.timeoutMinutes = Math.min(10080, Math.max(1, next.timeoutMinutes));
  }
  if (typeof next.checkIntervalMinutes === "number") {
    next.checkIntervalMinutes = Math.max(1, next.checkIntervalMinutes);
  }
  await saveSettings(next);
  await updateBadge();
  const after = await getSettings();
  return { settings: after };
}

// ---------- Message contract ----------
const handlers = {
  async getDashboardState(msg) {
    return getDashboardState(msg.windowId);
  },
  async sweepNow() {
    const { closedCount, batch } = await sweepInactiveTabs("manual");
    return { closedCount, batch };
  },
  async restoreBatch(msg, sender) {
    const fallback = msg.windowId ?? (sender.tab && sender.tab.windowId);
    return restoreBatch(msg.batchId, fallback);
  },
  async restoreSingleTab(msg, sender) {
    const fallback = msg.windowId ?? (sender.tab && sender.tab.windowId);
    return restoreSingleTab(msg.batchId, msg.entryId, fallback);
  },
  async resetTabTimer(msg) {
    const rt = await getRuntimeState();
    if (msg.tabId != null) markTabActive(rt, msg.tabId, Date.now());
    await saveRuntimeState(rt);
    return { ok: true };
  },
  async closeTabNow(msg) {
    await chrome.tabs.remove(msg.tabId);
    return { ok: true };
  },
  async pauseFor(msg) {
    return pauseFor(msg.minutes);
  },
  async updateSettings(msg) {
    return applySettingsPatch(msg.patch);
  },
  async addWhitelistRule(msg) {
    const [currentTab] = msg.tabId != null
      ? [{ id: msg.tabId }]
      : await chrome.tabs.query({ active: true, currentWindow: true });
    return addWhitelistRule(msg.ruleInput, currentTab);
  },
  async removeWhitelistRule(msg) {
    return removeWhitelistRule(msg.ruleId);
  },
  async clearHistory() {
    await saveHistory([]);
    await updateBadge();
    return { ok: true };
  }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !handlers[msg.type]) return;
  enqueue(() => handlers[msg.type](msg, sender))
    .then(sendResponse)
    .catch((err) => sendResponse({ error: String((err && err.message) || err) }));
  return true; // keep the channel open for the async response
});

// ---------- Commands (keyboard shortcuts) ----------
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "undo-last-batch") {
    const history = await getHistory();
    const { batch } = popLatestBatch(history);
    if (batch) await enqueue(() => restoreBatch(batch.id, undefined));
  } else if (command === "whitelist-current-tab") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url && !tab.url.startsWith("chrome://")) {
      await enqueue(() => addWhitelistRule(extractDomain(tab.url) || extractHost(tab.url), tab));
    }
  }
});

// ---------- Alarms ----------
async function ensureAlarm() {
  const settings = await getSettings();
  const period = Math.max(1, settings.checkIntervalMinutes);
  await chrome.alarms.create(SWEEP_ALARM, {
    delayInMinutes: 1,
    periodInMinutes: period
  });
}

async function onResumeAlarm() {
  const settings = await getSettings();
  if (settings.pausedUntil && settings.pausedUntil <= Date.now()) {
    const rt = await getRuntimeState();
    const now = Date.now();
    for (const id of Object.keys(rt.lastActive)) rt.lastActive[id] = now;
    await saveRuntimeState(rt);
    await saveSettings({ ...settings, pausedUntil: null });
    await updateBadge();
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SWEEP_ALARM) enqueue(() => sweepInactiveTabs("auto"));
  else if (alarm.name === RESUME_ALARM) enqueue(onResumeAlarm);
});

// Re-arm the sweep alarm whenever settings change (interval may have changed).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[SETTINGS_KEY]) ensureAlarm();
});

// ---------- Startup / install ----------
async function seedActivity() {
  const rt = await getRuntimeState();
  const now = Date.now();
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (t.id != null) {
      if (rt.lastActive[t.id] == null) rt.lastActive[t.id] = now;
      if (t.active) rt.activeTabByWindow[t.windowId] = t.id;
    }
  }
  await saveRuntimeState(rt);
}

async function purgeStaleTabRules() {
  const list = await getWhitelist();
  const tabRules = list.filter((r) => r.type === "tab");
  if (!tabRules.length) return;
  const tabs = await chrome.tabs.query({});
  const open = new Set(tabs.map((t) => String(t.id)));
  const filtered = list.filter((r) => !(r.type === "tab" && !open.has(String(r.value))));
  if (filtered.length !== list.length) await saveWhitelist(filtered);
}

async function initialize() {
  await migrateIfNeeded();
  await chrome.alarms.clear(LEGACY_SWEEP_ALARM);
  await seedActivity();
  await purgeStaleTabRules();
  await ensureAlarm();
  await updateBadge();
}

chrome.runtime.onInstalled.addListener(initialize);
chrome.runtime.onStartup.addListener(initialize);

// ---------- Event registration ----------
chrome.tabs.onActivated.addListener(onTabActivated);
chrome.windows.onFocusChanged.addListener(onFocusChanged);
chrome.tabs.onUpdated.addListener(onTabUpdated);
chrome.tabs.onCreated.addListener(onTabCreated);
chrome.tabs.onRemoved.addListener(onTabRemoved);
