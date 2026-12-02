// Pure URL normalization and whitelist rule matching. No chrome.* dependency,
// so it is unit-testable under `node --test`.

const INTERNAL_PROTOCOLS = new Set([
  "chrome:",
  "chrome-extension:",
  "edge:",
  "brave:",
  "opera:",
  "about:",
  "devtools:",
  "view-source:"
]);

/**
 * Normalize a URL for exact matching:
 * - lowercases protocol and hostname
 * - strips the #hash fragment
 * - strips a trailing slash on the root path only
 * Returns "" for invalid/empty input.
 */
export function normalizeUrl(rawUrl) {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    let path = u.pathname;
    if (path === "/") path = ""; // strip trailing slash on root only
    const port = u.port ? `:${u.port}` : "";
    return `${u.protocol.toLowerCase()}//${u.hostname.toLowerCase()}${port}${path}${u.search}`;
  } catch {
    return "";
  }
}

/** Lowercased hostname (e.g. "gist.github.com"), or "" if unparseable. */
export function extractHost(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** Hostname with a leading "www." stripped for display purposes. */
export function extractDomain(rawUrl) {
  return extractHost(rawUrl).replace(/^www\./, "");
}

/** True for empty URLs and browser-internal protocols. */
export function isInternalUrl(rawUrl) {
  if (!rawUrl) return true;
  try {
    return INTERNAL_PROTOCOLS.has(new URL(rawUrl).protocol);
  } catch {
    return false;
  }
}

/**
 * Does a tab match a single whitelist rule?
 * - type "tab": the tab id equals the rule value.
 * - type "url": normalized URLs are equal (fragments ignored).
 * - type "domain": host equals target, or is a subdomain when includeSubdomains
 *   is not false (default true).
 */
export function matchesRule(tab, rule) {
  if (!tab || !rule || !rule.type) return false;
  if (rule.type === "tab") {
    return String(tab.id) === String(rule.value);
  }
  if (rule.type === "url") {
    const a = normalizeUrl(tab.url);
    return a !== "" && a === normalizeUrl(rule.value);
  }
  if (rule.type === "domain") {
    const host = extractHost(tab.url);
    if (!host) return false;
    const target = String(rule.value).toLowerCase().replace(/^www\./, "");
    if (!target) return false;
    return host === target || (rule.includeSubdomains !== false && host.endsWith("." + target));
  }
  return false;
}

/** First matching rule, or null. Lets UI explain *why* a tab is protected. */
export function findMatchingRule(tab, rules) {
  if (!Array.isArray(rules)) return null;
  for (const rule of rules) {
    if (matchesRule(tab, rule)) return rule;
  }
  return null;
}
