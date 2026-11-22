# dsh-auto-workspace

> A bundle plugin for **DSH (DeepSeek Harness) Desktop**: every new session automatically gets its own timestamp-named workspace folder, and the sidebar is reorganized into **Recent / Pinned / Quick sessions / Workspaces**.

A new session deserves its own folder. Otherwise every throwaway conversation shares one `cwd`, files overwrite each other, and nothing can be found later. This plugin automates it: click "New session" and you get a workspace like `2026-11-23_02-19-56` — created on disk, registered, ready to type into, with no folder picking.

## Layout

![Sidebar](docs/preview.png)

<sub>Session and workspace names in the screenshot are sample data.</sub>

The sidebar has four sections. **A section is just a view — it never moves your sessions.** The same session can appear both under "Recent" and in the group it belongs to.

| Section | What is in it | When it appears |
|---|---|---|
| **Recent** | The 5 most recently used sessions ∪ every session that is "in progress" (waiting for approval, running, or finished but unread). In-progress rows are never hidden behind "Show more" | Always |
| **Pinned** | Sessions you pinned, marked with a pin icon | Only when something is pinned — otherwise the whole section disappears |
| **Quick sessions** | Sessions started via "New session" — their working directory is an auto-generated timestamp folder, so they get their own flat, newest-first group | Once you have any |
| **Workspaces** | Real folders you added, grouped by folder, with their sessions underneath | Once you have any |
| Footer icons | 🔍 search　＋ add workspace　📦 show archived (badge = archived count) | Always |

The number in parentheses is that section's session count. "Recent" and "Quick sessions" both have a "Show more" row: click once to expand everything, click again to collapse.

## Features

| Feature | Description |
|---|---|
| **Automatic time workspace** | "New session" reserves `<DSH home>\workspaces\<YYYY-MM-DD_HH-mm-ss>` as the session `cwd`, creates and registers it immediately, and shows it on the Hero right away |
| **Four-section sidebar** | Recent (5 of 10 candidates ∪ all in-progress, rest under "Show more"), Pinned (independent section, hidden when empty), Quick sessions (timestamp folders), Workspaces (your real folders) |
| **Search** | Icon button in the footer; expands into a full-width search box (180 ms, same as official). Matches titles/paths instantly plus full-text search. ESC or clicking outside collapses it |
| **Session menu** | Pin / open workspace / rename / fork / copy session ID / archive — same as official |
| **Double-click to rename** | Same as official: double-click a session title for inline rename |
| **Open workspace** | Reveals the session/workspace folder in the system file manager |
| **Survives restart** | Restarting DSH inside a blank new session reopens that session; a one-shot self-heal re-attaches workspace members that were dropped by an index race |

## Requirements

- **DSH Desktop** `0.2.2-rc.5` (alignment baseline; earlier 0.2.1 builds are untested)
- **Windows** (`dsh-desktop` currently ships a win-x64 build)
- **Git** on `PATH` — required by pnpm when installing from GitHub

## Install

```powershell
dsh plugin --profile desktop add github:Lyuunz/dsh-auto-workspace
```

`dsh` lives under the DSH install directory at `resources\runtime\cli\bin\`. The command adds the package to the profile **and** registers it in `dsh.profile.bundles` automatically (this package declares `dsh.bundle.patch`).

Pick the profile you actually use: **`desktop` for the desktop app, `web` for the web build**.

Then **fully quit and restart DSH**.

Alternative methods (plugin page, offline script, fully manual) are documented in the [Chinese README](README.md#安装).

## Uninstall

```powershell
dsh plugin --profile desktop remove dsh-auto-workspace
```

Or disable/uninstall it from the plugin page. Then restart DSH — the official sidebar comes back immediately, since this plugin *shadows* the official sidebar browser rather than modifying it.

## Known trade-offs

- "Automatic workspace" is decided by **path prefix** (`<DSH home>\workspaces\`). If you manually add a workspace inside that directory, it will be counted as a quick session.
- Sessions with no workspace claim and a path outside the automatic root land in an "Ungrouped" group at the bottom of Workspaces, so nothing is lost.
- This plugin **shadows** (overrides) the official sidebar browser. Disabling the plugin instantly restores the official one.
- Relative time granularity: "just now" under 1 min, N min under 1 h, N h under 24 h, N d under 30 d, then a date.

## How it works (short version)

DSH enforces two hard constraints, which make "no folder on disk before sending" and "can chat right away in a new session" mutually exclusive:

1. A session must exist when "New session" is clicked — otherwise the composer is inert.
2. A session must belong to a registered workspace — and workspace membership is derived by checking whether the session `cwd` is a **real directory**.

So this plugin **creates and registers the directory at session-creation time** (not on send). The restart/index races this introduces are covered by a one-shot startup self-heal plus blank-session restore.

Deeper internals, pitfalls and test methodology: [docs/INTERNALS.md](docs/INTERNALS.md).

## Development

Test suites cover sidebar rendering, host filesystem behaviour, real React SSR rendering, archived/search/rename behaviour, and an **official contract check** (reads the installed `app.asar` and asserts the slots/fields/CSS specs this plugin depends on are still there — run it first after a DSH upgrade).

## License

[MIT](LICENSE)
