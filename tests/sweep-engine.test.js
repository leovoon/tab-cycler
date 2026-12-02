import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compensateSleepDrift,
  driftThresholdMs,
  evaluateTabs
} from "../lib/sweep-engine.js";

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const baseSettings = {
  timeoutMinutes: 15,
  protectAudible: true,
  protectGrouped: false,
  protectInternal: true,
  minTabsPerWindow: 1
};

function tab(id, opts = {}) {
  return {
    id,
    url: opts.url || `https://site${id}.com`,
    title: `tab ${id}`,
    windowId: opts.windowId || 1,
    index: opts.index ?? id,
    pinned: !!opts.pinned,
    active: !!opts.active,
    audible: !!opts.audible,
    groupId: opts.groupId ?? -1,
    lastAccessed: opts.lastAccessed
  };
}

test("drift threshold is at least 3 min and 2x interval", () => {
  assert.equal(driftThresholdMs(1), 3 * 60 * 1000);
  assert.equal(driftThresholdMs(10), 20 * 60 * 1000);
});

test("2-hour sleep gap shifts lastActive forward so nothing closes on wake", () => {
  const now = Date.now();
  const rt = {
    lastHeartbeatAt: now - 2 * HOUR,
    lastActive: { 1: now - 60 * 60 * 1000, 2: now - 30 * 60 * 1000 },
    activeTabByWindow: {},
    graceUntilByTab: {}
  };
  const { state, shifted, shiftMs } = compensateSleepDrift(rt, now, 1);
  assert.equal(shifted, true);
  assert.equal(shiftMs, 2 * HOUR);
  assert.equal(state.lastActive[1], now); // capped at now
  assert.equal(state.lastActive[2], now);
  assert.equal(state.lastHeartbeatAt, now);

  // A fresh evaluate with the compensated state must not close these tabs.
  const tabs = [tab(1), tab(2)];
  const { results } = evaluateTabs(tabs, state, baseSettings, [], now);
  for (const r of results) assert.notEqual(r.status, "eligible");
});

test("no drift shift when gap is small", () => {
  const now = Date.now();
  const rt = { lastHeartbeatAt: now - 60 * 1000, lastActive: { 1: now } };
  const { shifted } = compensateSleepDrift(rt, now, 1);
  assert.equal(shifted, false);
});

test("min tabs guard keeps minTabsPerWindow and closes only oldest", () => {
  const now = Date.now();
  const old = now - DAY;
  const rt = {
    lastHeartbeatAt: now,
    lastActive: { 1: old, 2: old, 3: old },
    graceUntilByTab: {}
  };
  const tabs = [tab(1), tab(2), tab(3)];
  const settings = { ...baseSettings, minTabsPerWindow: 2 };
  const { results } = evaluateTabs(tabs, rt, settings, [], now);

  const eligible = results.filter((r) => r.status === "eligible");
  const minProtected = results.filter((r) => r.reason === "min_tabs");
  assert.equal(eligible.length, 1);
  assert.equal(minProtected.length, 2);
});

test("eligibility and every protection reason", () => {
  const now = Date.now();
  const rt = {
    lastHeartbeatAt: now,
    lastActive: {
      1: now - DAY, // pinned
      2: now - DAY, // active
      3: now - DAY, // audible
      4: now - DAY, // grouped
      5: now - DAY, // internal
      6: now - DAY, // whitelisted
      7: now - DAY, // grace
      8: now - DAY, // eligible
      9: now - 5 * 60 * 1000 // counting (within timeout)
    },
    graceUntilByTab: { 7: now + 60 * 1000 }
  };
  const tabs = [
    tab(1, { pinned: true }),
    tab(2, { active: true }),
    tab(3, { audible: true }),
    tab(4, { groupId: 9 }),
    tab(5, { url: "chrome://settings" }),
    tab(6),
    tab(7),
    tab(8),
    tab(9)
  ];
  const rules = [{ id: "r1", type: "domain", value: "site6.com" }];
  const settings = { ...baseSettings, protectGrouped: true };

  const { results } = evaluateTabs(tabs, rt, settings, rules, now);

  const reason = (id) => results.find((r) => r.tabId === id);
  assert.equal(reason(1).status, "protected");
  assert.equal(reason(1).reason, "pinned");
  assert.equal(reason(2).reason, "active");
  assert.equal(reason(3).reason, "audible");
  assert.equal(reason(4).reason, "grouped");
  assert.equal(reason(5).reason, "internal");
  assert.equal(reason(6).reason, "whitelisted");
  assert.equal(reason(7).reason, "grace");
  assert.equal(reason(8).status, "eligible");
  assert.equal(reason(9).status, "counting");
  assert.ok(reason(9).remainingMs > 0);
});

test("protectGrouped=false lets grouped tabs be eligible", () => {
  const now = Date.now();
  const rt = { lastHeartbeatAt: now, lastActive: { 1: now - DAY } };
  // pinned companion so the min-tabs guard doesn't keep the lone candidate
  const tabs = [tab(1, { groupId: 9 }), tab(2, { pinned: true })];
  const { results } = evaluateTabs(tabs, rt, baseSettings, [], now);
  assert.equal(results[0].status, "eligible");
});

test("protectAudible=false lets audible tabs be eligible", () => {
  const now = Date.now();
  const rt = { lastHeartbeatAt: now, lastActive: { 1: now - DAY } };
  const tabs = [tab(1, { audible: true }), tab(2, { pinned: true })];
  const settings = { ...baseSettings, protectAudible: false };
  const { results } = evaluateTabs(tabs, rt, settings, [], now);
  assert.equal(results[0].status, "eligible");
});

test("missing lastActive falls back to lastAccessed and is written back", () => {
  const now = Date.now();
  const rt = { lastHeartbeatAt: now, lastActive: {}, graceUntilByTab: {} };
  const tabs = [tab(1, { lastAccessed: now - 5 * 60 * 1000 }), tab(2, { pinned: true })];
  const { results, runtimeState } = evaluateTabs(tabs, rt, baseSettings, [], now);
  assert.equal(runtimeState.lastActive[1], now - 5 * 60 * 1000);
  assert.equal(results[0].status, "counting");
});
