import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeUrl,
  extractDomain,
  isInternalUrl,
  matchesRule,
  findMatchingRule
} from "../lib/matcher.js";

const tab = (url, id = 1) => ({ id, url });

test("normalizeUrl lowercases and strips hash + root slash", () => {
  assert.equal(normalizeUrl("HTTPS://Example.COM/Path#sec"), "https://example.com/Path");
  assert.equal(normalizeUrl("https://example.com/"), "https://example.com");
  assert.equal(normalizeUrl(""), "");
  assert.equal(normalizeUrl("not a url"), "");
});

test("domain rule matches apex and subdomains, not lookalikes", () => {
  const rule = { type: "domain", value: "github.com", includeSubdomains: true };
  assert.ok(matchesRule(tab("https://github.com/a/b"), rule));
  assert.ok(matchesRule(tab("https://gist.github.com/x"), rule));
  assert.ok(matchesRule(tab("https://www.github.com/"), rule));
  assert.ok(!matchesRule(tab("https://notgithub.com"), rule));
  assert.ok(!matchesRule(tab("https://github.com.evil.net"), rule));
});

test("includeSubdomains=false is apex-only", () => {
  const rule = { type: "domain", value: "example.com", includeSubdomains: false };
  assert.ok(matchesRule(tab("https://example.com"), rule));
  assert.ok(!matchesRule(tab("https://sub.example.com"), rule));
});

test("url rule ignores hash fragments", () => {
  const rule = { type: "url", value: "https://docs.google.com/doc" };
  assert.ok(matchesRule(tab("https://docs.google.com/doc#section"), rule));
  assert.ok(!matchesRule(tab("https://docs.google.com/other"), rule));
});

test("tab rule matches by tab id", () => {
  assert.ok(matchesRule(tab("https://x.com", 42), { type: "tab", value: "42" }));
  assert.ok(!matchesRule(tab("https://x.com", 42), { type: "tab", value: "43" }));
});

test("isInternalUrl catches internal protocols", () => {
  assert.ok(isInternalUrl("chrome://settings"));
  assert.ok(isInternalUrl("about:blank"));
  assert.ok(isInternalUrl("chrome-extension://abc/"));
  assert.ok(isInternalUrl(""));
  assert.ok(!isInternalUrl("https://example.com"));
});

test("findMatchingRule returns first match or null", () => {
  const rules = [
    { id: "a", type: "domain", value: "github.com" },
    { id: "b", type: "domain", value: "gist.github.com" }
  ];
  assert.equal(findMatchingRule(tab("https://gist.github.com/x"), rules).id, "a");
  assert.equal(findMatchingRule(tab("https://else.com"), rules), null);
  assert.equal(findMatchingRule(tab("https://x.com"), null), null);
});

test("extractDomain strips www", () => {
  assert.equal(extractDomain("https://www.example.com/x"), "example.com");
  assert.equal(extractDomain("https://gist.github.com"), "gist.github.com");
});
