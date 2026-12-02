// Auto Close Tabs — popup view controller (ES module).
// All dynamic content is built with createElement/textContent (never innerHTML)
// so tab titles/URLs cannot inject markup.

const $ = (id) => document.getElementById(id);

const state = {
  settings: null,
  stats: null,
  currentTab: null,
  currentTabRule: null,
  atRiskTabs: [],
  totalOpenTabs: 0,
  protectedCount: 0,
  latestBatchCount: 0,
  whitelist: [],
  history: [],
  windowId: null
};

const GLOBE = "🌐";

// ---------- Helpers ----------
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "html") node.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v !== undefined && v !== null) {
      node.setAttribute(k, v);
    }
  }
  for (const child of [].concat(children)) {
    if (child == null) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function send(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
}

async function readLocal(key) {
  const o = await chrome.storage.local.get(key);
  return o[key];
}
async function writeLocal(obj) {
  await chrome.storage.local.set(obj);
}

function favEl(src) {
  if (src) {
    return el("img", { class: "fav", src, alt: "" });
  }
  return el("span", { class: "fav", text: GLOBE });
}

function relTime(ms) {
  const diff = Date.now() - ms;
  if (diff < 60 * 1000) return "just now";
  const m = Math.round(diff / 60000);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  return `${d} day${d > 1 ? "s" : ""} ago`;
}

function countdownLabel(remainingMs) {
  const m = Math.ceil(remainingMs / 60000);
  if (m < 1) return "in <1m";
  if (m < 60) return `in ${m}m`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `in ${h}h ${r}m`;
}

const TYPE_LABEL = { domain: "DOMAIN", url: "URL", tab: "TAB" };

let toastTimer = null;
function toast(message) {
  const t = $("toast");
  t.textContent = message;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2000);
}

function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---------- Rendering ----------
function renderHeader() {
  const s = state.settings;
  const dot = $("status-dot");
  dot.className = "status-dot";
  if (!s) return;
  if (!s.enabled) {
    dot.classList.add("off");
    dot.title = "Off";
  } else if (s.pausedUntil && s.pausedUntil > Date.now()) {
    dot.classList.add("paused");
    dot.title = "Paused";
  } else {
    dot.title = "Active";
  }
  $("master-switch").checked = !!s.enabled;

  const undo = $("undo-btn");
  if (state.latestBatchCount > 0) {
    undo.disabled = false;
    undo.textContent = `↩ Undo (${state.latestBatchCount})`;
    undo.title = "Restore the last closed batch";
  } else {
    undo.disabled = true;
    undo.textContent = "↩ Undo";
    undo.title = "No closed tabs to restore";
  }
}

function renderBadges() {
  const wl = $("wl-badge");
  wl.textContent = String(state.whitelist.length);
  wl.hidden = state.whitelist.length === 0;
  const totalClosed = state.history.reduce((n, b) => n + b.tabs.length, 0);
  const hist = $("hist-badge");
  hist.textContent = String(totalClosed);
  hist.hidden = totalClosed === 0;
}

function renderOverview() {
  const s = state.settings;
  if (!s) return;
  const timeout = $("timeout");
  if (document.activeElement !== timeout) {
    timeout.value = s.timeoutMinutes;
  }
  for (const chip of $("timeout-chips").children) {
    chip.classList.toggle("active", Number(chip.dataset.min) === s.timeoutMinutes);
  }
  renderPauseZone();
  renderCurrentTab();
  renderRadar();
}

function renderPauseZone() {
  const zone = $("pause-zone");
  zone.textContent = "";
  const s = state.settings;
  const paused = s.pausedUntil && s.pausedUntil > Date.now();

  if (paused) {
    const banner = el("div", { class: "pause-banner" }, [
      el("span", { text: `Paused — resumes at ${new Date(s.pausedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` }),
      el("button", { class: "resume", text: "Resume Now", onClick: async () => {
        await send("pauseFor", { minutes: null });
        await refreshAll();
      } })
    ]);
    zone.appendChild(banner);
    return;
  }

  const card = el("div", { class: "card" }, [
    el("div", { class: "row" }, [
      el("span", { text: "Pause" }),
      el("div", { class: "chips" }, [
        el("button", { class: "chip", "data-min": "30", text: "30m", onClick: () => pauseFor(30) }),
        el("button", { class: "chip", "data-min": "60", text: "1h", onClick: () => pauseFor(60) }),
        el("button", { class: "chip", "data-min": "240", text: "4h", onClick: () => pauseFor(240) })
      ])
    ])
  ]);
  zone.appendChild(card);
}

async function pauseFor(minutes) {
  await send("pauseFor", { minutes });
  await refreshAll();
}

function renderCurrentTab() {
  const box = $("current-tab");
  box.textContent = "";
  const tab = state.currentTab;
  if (!tab) {
    box.appendChild(el("div", { class: "empty", text: "No current tab." }));
    return;
  }
  const info = el("div", { class: "info" }, [
    el("div", { class: "title", text: tab.title || "Untitled" }),
    el("div", { class: "host", text: hostOf(tab.url) })
  ]);
  box.appendChild(favEl(tab.favIconUrl));
  box.appendChild(info);

  const rule = state.currentTabRule;
  if (rule) {
    const pill = el("span", { class: "pill" }, [
      el("span", { text: `Protected by ${rule.label || rule.value}` }),
      el("button", { class: "icon-btn danger", text: "✕", title: "Remove whitelist rule", onClick: async () => {
        await send("removeWhitelistRule", { ruleId: rule.id });
        await refreshAll();
      } })
    ]);
    box.appendChild(pill);
    return;
  }

  // Not whitelisted: show protection status or offer quick actions.
  const reason = currentTabReason(tab);
  if (reason) {
    box.appendChild(el("span", { class: "pill", text: reason }));
    return;
  }

  if (!tab.url || tab.url.startsWith("chrome://")) return;

  const actions = el("div", { class: "current-actions" }, [
    el("button", { class: "btn sm", text: "Whitelist domain", onClick: async () => {
      const res = await send("addWhitelistRule", { ruleInput: hostOf(tab.url) });
      if (res.added) toast(`Whitelisted ${hostOf(tab.url)}`);
      else if (res.whitelist) toast("Already whitelisted");
      await refreshAll();
    } }),
    el("button", { class: "btn ghost sm", text: "This URL only", onClick: async () => {
      const res = await send("addWhitelistRule", { ruleInput: { type: "url", value: tab.url.split("#")[0], label: hostOf(tab.url) } });
      if (res.added) toast("URL whitelisted");
      else toast("Already whitelisted");
      await refreshAll();
    } })
  ]);
  box.appendChild(actions);
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url || "";
  }
}

function currentTabReason(tab) {
  if (tab.pinned) return "Pinned";
  if (tab.active) return "Active";
  if (tab.audible && state.settings.protectAudible) return "Playing audio";
  if (tab.groupId != null && tab.groupId !== -1 && state.settings.protectGrouped) return "In a tab group";
  if (tab.url && (tab.url.startsWith("chrome://") || tab.url.startsWith("about:"))) return "Internal page";
  return null;
}

function renderRadar() {
  $("radar-summary").textContent = `${state.totalOpenTabs} open · ${state.protectedCount} protected`;
  const list = $("radar-list");
  list.textContent = "";
  const atRisk = state.atRiskTabs;
  if (!atRisk.length) {
    list.appendChild(el("div", { class: "empty", text: "All background tabs are fresh or protected." }));
    return;
  }
  for (const r of atRisk) {
    const actions = el("div", { class: "risk-actions" }, [
      el("button", { class: "icon-btn", text: "↻", title: "Reset timer", onClick: async () => {
        await send("resetTabTimer", { tabId: r.tabId });
        await refreshAll();
      } }),
      el("button", { class: "icon-btn", text: "🛡", title: "Whitelist domain", onClick: async () => {
        await send("addWhitelistRule", { ruleInput: hostOf(r.url), tabId: r.tabId });
        await refreshAll();
      } }),
      el("button", { class: "icon-btn danger", text: "✕", title: "Close now", onClick: async () => {
        await send("closeTabNow", { tabId: r.tabId });
        await refreshAll();
      } })
    ]);
    const item = el("div", { class: "risk-item" }, [
      favEl(r.favIconUrl),
      el("div", { class: "info" }, [
        el("div", { class: "title", text: r.title || "Untitled" }),
        el("div", { class: "count", text: countdownLabel(r.remainingMs) })
      ]),
      actions
    ]);
    list.appendChild(item);
  }
}

// ---------- Whitelist tab ----------
function renderWhitelist() {
  const wrap = $("wl-search-wrap");
  wrap.hidden = state.whitelist.length <= 5;
  const query = ($("wl-search").value || "").trim().toLowerCase();
  const filtered = query
    ? state.whitelist.filter((r) => (r.label || "").toLowerCase().includes(query) || (r.value || "").toLowerCase().includes(query))
    : state.whitelist;

  const list = $("wl-list");
  list.textContent = "";
  if (!state.whitelist.length) {
    list.appendChild(el("div", { class: "empty", text: "No whitelisted rules yet." }));
    return;
  }
  if (!filtered.length) {
    list.appendChild(el("div", { class: "empty", text: "No matching rules." }));
    return;
  }
  for (const rule of filtered) {
    const pill = el("span", { class: `type-pill ${rule.type}`, text: TYPE_LABEL[rule.type] || rule.type.toUpperCase() });
    const row = el("div", { class: "item" }, [
      pill,
      el("span", { class: "title", text: rule.label || rule.value }),
      el("span", { class: "sub", text: rule.value }),
      el("button", { class: "icon-btn danger", text: "✕", title: "Remove rule", onClick: async () => {
        await send("removeWhitelistRule", { ruleId: rule.id });
        await refreshAll();
      } })
    ]);
    list.appendChild(row);
  }
}

// ---------- History tab ----------
function renderHistory() {
  const query = ($("history-search").value || "").trim().toLowerCase();
  const list = $("history-list");
  list.textContent = "";
  if (!state.history.length) {
    list.appendChild(el("div", { class: "empty", text: "Nothing closed yet." }));
    return;
  }
  let any = false;
  for (const batch of state.history) {
    let tabs = batch.tabs;
    if (query) {
      tabs = tabs.filter((t) => (t.title || "").toLowerCase().includes(query) || (t.url || "").toLowerCase().includes(query));
    }
    if (!tabs.length) continue;
    any = true;
    const head = el("div", { class: "batch-head" }, [
      el("span", { class: "meta", text: `${relTime(batch.closedAt)} · ${batch.tabs.length} tab${batch.tabs.length === 1 ? "" : "s"}` }),
      el("button", { class: "btn ghost sm", text: "Restore all", onClick: async () => {
        await send("restoreBatch", { batchId: batch.id, windowId: state.windowId });
        toast(`Restored ${batch.tabs.length} tab${batch.tabs.length === 1 ? "" : "s"}`);
        await refreshAll();
      } })
    ]);
    const body = el("div", { class: "batch" }, [head]);
    for (const t of tabs) {
      const row = el("div", { class: "item" }, [
        favEl(t.favIconUrl),
        el("span", { class: "title", text: t.title || "Untitled" }),
        el("span", { class: "sub", text: hostOf(t.url) }),
        el("button", { class: "btn ghost sm", text: "↩", title: "Restore this tab", onClick: async () => {
          await send("restoreSingleTab", { batchId: batch.id, entryId: t.id, windowId: state.windowId });
          toast("Restored 1 tab");
          await refreshAll();
        } })
      ]);
      body.appendChild(row);
    }
    list.appendChild(body);
  }
  if (!any) {
    list.appendChild(el("div", { class: "empty", text: "No matching closed tabs." }));
  }
}

// ---------- Settings tab ----------
function renderSettings() {
  const s = state.settings;
  if (!s) return;
  $("set-audible").checked = !!s.protectAudible;
  $("set-grouped").checked = !!s.protectGrouped;
  $("set-internal").checked = !!s.protectInternal;
  $("set-badge").checked = !!s.showBadge;
  $("set-min-tabs").value = s.minTabsPerWindow;
  $("set-grace").value = s.graceMinutesAfterRestore;
  const st = state.stats || {};
  $("stats-footer").textContent = `${st.totalClosed || 0} tabs closed · ${st.totalRestored || 0} restored`;
}

// ---------- Refresh ----------
async function refreshAll() {
  let data;
  try {
    data = await send("getDashboardState", { windowId: state.windowId });
  } catch (err) {
    return; // worker starting up
  }
  Object.assign(state, data);
  state.whitelist = (await readLocal("whitelist")) || [];
  state.history = (await readLocal("closedHistory")) || [];
  renderHeader();
  renderBadges();
  renderOverview();
  renderWhitelist();
  renderHistory();
  renderSettings();
}

// Lightweight timer update: only status dot, undo count, radar list, and pause
// banner change (avoids clobbering input focus every 15s).
async function updateRadar() {
  try {
    const data = await send("getDashboardState", { windowId: state.windowId });
  } catch {
    return;
  }
  const prevRisk = state.atRiskTabs;
  const wasLatest = state.latestBatchCount;
  Object.assign(state, data);
  renderHeader();
  renderPauseZone();
  const riskChanged =
    JSON.stringify(prevRisk.map((r) => r.tabId)) !== JSON.stringify(state.atRiskTabs.map((r) => r.tabId));
  if (riskChanged || state.latestBatchCount !== wasLatest) renderRadar();
}

// ---------- Event wiring ----------
async function init() {
  try {
    const win = await chrome.windows.getCurrent();
    state.windowId = win && win.id != null ? win.id : undefined;
  } catch {}

  $("master-switch").addEventListener("change", async () => {
    await send("updateSettings", { patch: { enabled: $("master-switch").checked } });
    await refreshAll();
  });

  $("undo-btn").addEventListener("click", async () => {
    if (state.latestBatchCount <= 0) return;
    const res = await send("restoreBatch", { windowId: state.windowId });
    if (res && res.restored) toast(`Restored ${res.restored} tab${res.restored === 1 ? "" : "s"}`);
    await refreshAll();
  });

  // Timeout input: debounced on input + immediate on change/blur.
  const saveTimeout = debounce(async (value) => {
    const v = parseInt(value, 10);
    if (isNaN(v) || v < 1) return;
    await send("updateSettings", { patch: { timeoutMinutes: v } });
    await refreshAll();
  }, 300);
  $("timeout").addEventListener("input", (e) => saveTimeout(e.target.value));
  $("timeout").addEventListener("change", (e) => saveTimeout(e.target.value));
  $("timeout").addEventListener("blur", (e) => saveTimeout(e.target.value));

  $("timeout-chips").addEventListener("click", async (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    await send("updateSettings", { patch: { timeoutMinutes: Number(chip.dataset.min) } });
    await refreshAll();
  });

  $("sweep-now").addEventListener("click", async () => {
    const res = await send("sweepNow");
    if (res && res.closedCount) toast(`Closed ${res.closedCount} tab${res.closedCount === 1 ? "" : "s"}`);
    else toast("Nothing to close");
    await refreshAll();
  });

  // Whitelist add
  $("wl-add").addEventListener("click", async () => {
    const raw = $("wl-input").value.trim();
    if (!raw) return;
    const type = $("wl-type").value;
    let ruleInput;
    if (type === "url") {
      const looksUrl = /^https?:\/\//i.test(raw) || /^www\./i.test(raw);
      ruleInput = looksUrl ? raw : `https://${raw}`;
    } else {
      ruleInput = raw;
    }
    const res = await send("addWhitelistRule", { ruleInput });
    if (res && res.added) {
      toast(ruleInput.length > 28 ? "Rule added" : `Whitelisted ${ruleInput}`);
      $("wl-input").value = "";
    } else {
      toast("Not added — invalid or duplicate");
    }
    await refreshAll();
  });
  $("wl-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("wl-add").click();
  });
  $("wl-search").addEventListener("input", renderWhitelist);

  // History
  $("history-search").addEventListener("input", renderHistory);
  let clearArmed = false;
  $("clear-history").addEventListener("click", async () => {
    if (!clearArmed) {
      clearArmed = true;
      const btn = $("clear-history");
      btn.textContent = "Confirm?";
      setTimeout(() => {
        clearArmed = false;
        btn.textContent = "Clear all";
      }, 2500);
      return;
    }
    clearArmed = false;
    await send("clearHistory");
    toast("History cleared");
    await refreshAll();
  });

  // Settings toggles
  const bindToggle = (id, key) => {
    $(id).addEventListener("change", async () => {
      await send("updateSettings", { patch: { [key]: $(id).checked } });
      await refreshAll();
    });
  };
  bindToggle("set-audible", "protectAudible");
  bindToggle("set-grouped", "protectGrouped");
  bindToggle("set-internal", "protectInternal");
  bindToggle("set-badge", "showBadge");

  const saveNumber = (id, key, min) => {
    const save = debounce(async (e) => {
      let v = parseInt(e.target.value, 10);
      if (isNaN(v)) return;
      if (min != null) v = Math.max(min, v);
      await send("updateSettings", { patch: { [key]: v } });
      await refreshAll();
    }, 300);
    $(id).addEventListener("input", save);
    $(id).addEventListener("change", save);
  };
  saveNumber("set-min-tabs", "minTabsPerWindow", 1);
  saveNumber("set-grace", "graceMinutesAfterRestore", 0);

  // Export / import
  $("export-json").addEventListener("click", async () => {
    const payload = {
      schemaVersion: 2,
      settings: state.settings,
      whitelist: state.whitelist
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: "auto-close-tabs-backup.json" });
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast("Exported backup");
  });

  const fileInput = el("input", { type: "file", accept: "application/json,.json", style: "display:none" });
  document.body.appendChild(fileInput);
  $("import-json").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !parsed.settings || !Array.isArray(parsed.whitelist)) {
        throw new Error("bad shape");
      }
      await writeLocal({
        settings: { ...state.settings, ...parsed.settings },
        whitelist: parsed.whitelist
      });
      toast("Imported backup");
    } catch {
      toast("Import failed — invalid backup");
    }
    fileInput.value = "";
    await refreshAll();
  });

  // Live storage changes (e.g. background sweeps) reflect without reopening.
  chrome.storage.onChanged.addListener(() => refreshAll());

  // Tabs
  const selectTab = (name) => {
    for (const k of ["overview", "whitelist", "history", "settings"]) {
      const tabBtn = $(`tab-${k}`);
      const view = $(`view-${k}`);
      const active = k === name;
      tabBtn.setAttribute("aria-selected", String(active));
      view.classList.toggle("active", active);
    }
  };
  $("tab-overview").addEventListener("click", () => selectTab("overview"));
  $("tab-whitelist").addEventListener("click", () => selectTab("whitelist"));
  $("tab-history").addEventListener("click", () => selectTab("history"));
  $("tab-settings").addEventListener("click", () => selectTab("settings"));

  await refreshAll();
  setInterval(updateRadar, 15000);
}

init();
