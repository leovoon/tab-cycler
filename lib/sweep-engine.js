// Pure sweep eligibility, countdown math, and sleep-drift compensation. No
// chrome.* dependency, so it is unit-testable with `node --test`.

import { findMatchingRule, isInternalUrl } from "./matcher.js";

/**
 * Threshold (ms) above which a gap between heartbeats is treated as a sleep /
 * suspend / browser-freeze. At least 3 minutes, and at least twice the check
 * interval.
 */
export function driftThresholdMs(checkIntervalMinutes) {
  return Math.max(checkIntervalMinutes * 2, 3) * 60 * 1000;
}

/**
 * If the machine was asleep (gap since last heartbeat exceeds the drift
 * threshold), shift every lastActive timestamp forward by the sleep gap so the
 * sweep does not instantly close the whole session on wake. Returns a new
 * runtime state plus metadata.
 */
export function compensateSleepDrift(runtimeState, now, checkIntervalMinutes) {
  const lastBeat = runtimeState.lastHeartbeatAt || 0;
  const gap = now - lastBeat;
  const threshold = driftThresholdMs(checkIntervalMinutes);
  if (lastBeat > 0 && gap > threshold) {
    const shifted = {};
    for (const [id, ts] of Object.entries(runtimeState.lastActive || {})) {
      shifted[id] = Math.min(now, ts + gap);
    }
    return {
      state: { ...runtimeState, lastActive: shifted, lastHeartbeatAt: now },
      shifted: true,
      shiftMs: gap
    };
  }
  return {
    state: { ...runtimeState, lastHeartbeatAt: now },
    shifted: false,
    shiftMs: 0
  };
}

function getLastActive(tab, runtimeState, now) {
  const recorded = runtimeState.lastActive && runtimeState.lastActive[tab.id];
  if (typeof recorded === "number" && recorded > 0) return recorded;
  if (typeof tab.lastAccessed === "number" && tab.lastAccessed > 0) {
    return tab.lastAccessed;
  }
  return now;
}

function classifyTab(tab, runtimeState, settings, rules, now, timeoutMs, last) {
  const base = {
    tabId: tab.id,
    title: tab.title,
    url: tab.url,
    windowId: tab.windowId,
    lastActive: last
  };

  if (tab.pinned) return { ...base, status: "protected", reason: "pinned" };
  if (tab.active) return { ...base, status: "protected", reason: "active" };
  if (settings.protectAudible && tab.audible) {
    return { ...base, status: "protected", reason: "audible" };
  }
  if (tab.groupId && tab.groupId !== -1 && settings.protectGrouped) {
    return { ...base, status: "protected", reason: "grouped" };
  }
  if (settings.protectInternal && isInternalUrl(tab.url)) {
    return { ...base, status: "protected", reason: "internal" };
  }
  if (findMatchingRule(tab, rules)) {
    return { ...base, status: "protected", reason: "whitelisted" };
  }

  const graceUntil = runtimeState.graceUntilByTab && runtimeState.graceUntilByTab[tab.id];
  if (graceUntil && graceUntil > now) {
    return { ...base, status: "protected", reason: "grace" };
  }

  const closesAt = last + timeoutMs;
  if (closesAt <= now) return { ...base, status: "eligible" };
  return {
    ...base,
    status: "counting",
    closesAt,
    remainingMs: closesAt - now
  };
}

/**
 * Enforce the minimum-tabs-per-window guard. Eligible tabs in an overfull
 * window are sorted oldest-first and only enough are left marked eligible to
 * keep `minTabsPerWindow` tabs in the window; the rest are promoted to
 * protected ("min_tabs").
 */
function applyMinTabsGuard(results, eligibleByWindow, settings) {
  const windowCounts = {};
  for (const r of results) {
    windowCounts[r.windowId] = (windowCounts[r.windowId] || 0) + 1;
  }
  for (const list of Object.values(eligibleByWindow)) {
    if (list.length === 0) continue;
    const winId = list[0].tab.windowId;
    const total = windowCounts[winId] || 0;
    const allowed = Math.max(total - settings.minTabsPerWindow, 0); // may close
    if (list.length > allowed) {
      list.sort((a, b) => a.status.lastActive - b.status.lastActive);
      const closing = new Set(list.slice(0, allowed).map((e) => e.tab.id));
      for (const entry of list) {
        if (!closing.has(entry.tab.id)) {
          entry.status.status = "protected";
          entry.status.reason = "min_tabs";
        }
      }
    }
  }
}

/**
 * Pure evaluation of tabs against the current runtime state, settings, and
 * whitelist. Returns { results, runtimeState } where runtimeState carries any
 * missing-lastActive fallbacks written back (never just skipped).
 *
 * Statuses: "protected" (with a reason) | "eligible" | "counting".
 */
export function evaluateTabs(tabs, runtimeState, settings, rules, now) {
  const rs = {
    ...runtimeState,
    lastActive: { ...((runtimeState && runtimeState.lastActive) || {}) },
    graceUntilByTab: { ...((runtimeState && runtimeState.graceUntilByTab) || {}) }
  };
  const timeoutMs = settings.timeoutMinutes * 60 * 1000;
  const results = [];
  const eligibleByWindow = {};

  for (const tab of tabs) {
    if (!tab || tab.id == null || tab.id < 0) continue;
    const last = getLastActive(tab, rs, now);
    if (rs.lastActive[tab.id] == null) rs.lastActive[tab.id] = last; // fallback
    const status = classifyTab(tab, rs, settings, rules, now, timeoutMs, last);
    results.push(status);
    if (status.status === "eligible") {
      (eligibleByWindow[tab.windowId] ||= []).push({ tab, status });
    }
  }

  applyMinTabsGuard(results, eligibleByWindow, settings);
  return { results, runtimeState: rs };
}
