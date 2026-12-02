# Auto Close Tabs

A Chrome / Helium (Manifest V3) extension that **quietly closes tabs you're
not using** after a timeout — then lets you undo it. Built for Zen, not
notifications.

![Auto Close Tabs popup](screenshot.jpg)

## Features

- **Auto-close inactive tabs** — any background tab idle longer than the
  timeout is closed. Pinned, active, whitelisted, internal, and (optionally)
  playing-audio or tab-group tabs are always kept.
- **Sleep-aware** — wake a laptop after hours away and the sweep shifts every
  tab's timer forward by the sleep gap, so your session isn't wiped in one go.
- **Accurate activity tracking** — timestamps persist in `chrome.storage.session`
  (survives service-worker termination), and switching *away* from a tab
  restarts its countdown.
- **Multi-batch undo** — the toolbar button (or `Alt+Shift+Z`) restores the
  latest closed batch to its original windows and positions. History keeps the
  last 20 batches / 100 tabs with per-tab restore.
- **Whitelist domains, URLs, and tabs** — protect sites from ever being closed.
- **Snooze / pause** — pause for 30m / 1h / 4h; auto-resumes with a grace
  period so pre-existing idle tabs don't instantly close.
- **On/off toggle, badge, and a 4-tab popup** (Overview, Whitelist, History,
  Settings) with light/dark themes and live "closing soon" radar.

## Screenshots

**Overview** — status, timeout presets, pause, current-tab protection, and the live "closing soon" radar.
![Overview](ui-screenshots/01-overview.png)

**Whitelist** — protect domains, exact URLs, or individual tabs.
![Whitelist](ui-screenshots/02-whitelist.png)

**History** — multi-batch undo with per-tab restore.
![History](ui-screenshots/03-history.png)

**Settings** — smart protections, thresholds, backup & shortcuts.
![Settings](ui-screenshots/04-settings.png)

## Install

1. Open `chrome://extensions` (or Helium's equivalent).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this `tab-cycler` folder.

## Usage

Open the toolbar popup to configure everything. Keyboard shortcuts (manage at
`chrome://extensions/shortcuts`):

- `Alt+Shift+Z` — restore the last closed batch.
- `Alt+Shift+W` — whitelist the current tab's domain.

## Development

Pure logic lives in `lib/` (URL matching, sweep engine, history) and is
covered by unit tests. Run them with:

```sh
npm test   # node --test
```

## Privacy

Everything runs locally in your browser. No analytics, no network calls, and
no extra host permissions — only `tabs`, `storage`, and `alarms`.

## License

[MIT](LICENSE)
