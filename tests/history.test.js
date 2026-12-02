import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pushBatch,
  removeTabFromHistory,
  popLatestBatch
} from "../lib/history.js";

function makeBatch(id, count) {
  return {
    id,
    closedAt: Date.now(),
    reason: "auto",
    tabs: Array.from({ length: count }, (_, i) => ({
      id: `${id}-${i}`,
      url: `https://example.com/${id}/${i}`,
      title: `tab ${i}`,
      windowId: 1,
      index: i
    }))
  };
}

test("pushBatch prepends and trims to 20 batches / 100 tabs", () => {
  let history = [];
  for (let i = 0; i < 25; i++) {
    history = pushBatch(history, makeBatch(`b${i}`, 5));
  }
  assert.equal(history.length, 20);
  const total = history.reduce((n, b) => n + b.tabs.length, 0);
  assert.equal(total, 100);
  assert.equal(history[0].id, "b24"); // newest first
});

test("pushBatch drops blank/internal-only batches", () => {
  const blank = { id: "x", tabs: [{ id: "t", url: "chrome://newtab/" }] };
  assert.equal(pushBatch([], blank).length, 0);
  assert.equal(pushBatch([], { id: "y", tabs: [{ id: "t", url: "" }] }).length, 0);
});

test("removing the last tab deletes the empty batch", () => {
  const history = [makeBatch("b0", 1), makeBatch("b1", 2)];
  const next = removeTabFromHistory(history, "b0", "b0-0");
  assert.equal(next.length, 1);
  assert.equal(next[0].id, "b1");
  // removing one of two keeps the batch
  const after = removeTabFromHistory(next, "b1", "b1-0");
  assert.equal(after[0].tabs.length, 1);
});

test("popLatestBatch returns newest batch and remaining history", () => {
  const history = [makeBatch("b1", 2), makeBatch("b0", 1)];
  const { batch, remaining } = popLatestBatch(history);
  assert.equal(batch.id, "b1");
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, "b0");
  const empty = popLatestBatch([]);
  assert.equal(empty.batch, null);
  assert.deepEqual(empty.remaining, []);
});
