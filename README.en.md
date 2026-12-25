# dsh-auto-workspace

![DSH](https://img.shields.io/badge/DSH-%E2%89%A5%200.4.0--alpha.1-4D6BFE?labelColor=1b1b1c)
![License](https://img.shields.io/badge/license-MIT-3fb950?labelColor=1b1b1c)
English | [中文](README.md)

**A folder of its own for every new session.**

A DSH Desktop plugin. When you click "New session", it creates a timestamp-named directory, registers it as a workspace, and starts the session inside it. The sidebar is reorganized into Recent / Pinned / Quick sessions / Workspaces.

![Interface](docs/preview.png)

<sub>Session titles and conversation content are redacted.</sub>

## The problem

In DSH, "New session" uses a fixed `cwd`. Every scratch conversation lands in the same directory:

- Scripts, notes, and config edits all pile up in one place
- Finding the files a particular conversation produced means guessing by date
- Creating a folder, adding it as a workspace, and picking it every time is enough friction that most people stop doing it

The result: **sessions accumulate, but what each one produced is lost.**

## What it does

The moment you click "New session":

1. It creates `<DSH data dir>\workspaces\2026-11-23_02-19-56`
2. It registers that directory as a workspace and points the session's `cwd` at it
3. The Hero shows the path immediately — **you can start typing right away**

No folder picking, no sacrificial first message.

It also reorganizes the sidebar into four sections, so "what am I working on" and "where is that project" each have a place:

| Section | Contents | When it appears |
|---|---|---|
| **Recent** | The 5 most recent sessions ∪ everything in progress (waiting for approval, running, finished but unread) | Always |
| **Pinned** | Sessions you pinned | Only when something is pinned |
| **Quick sessions** | Sessions started via "New session" (their `cwd` is a timestamp directory), flat and newest-first | Once you have any |
| **Workspaces** | Real folders you added, grouped by folder | Once you have any |

> A section is only a view — it never moves your sessions. The same session can appear under "Recent" and still stay in its original group.

## Features

- **Automatic timestamped workspace** — created and registered on session creation, Hero is immediately usable
- **Drafts survive** — New session first returns to a reusable blank quick session; switching away and back keeps your unsent draft
- **Blank new-session cleanup** — switch away from a fresh session without typing a draft: its workspace registration is removed and the blank session is truly deleted (not archived)
- **Four-section sidebar** — Recent / Pinned / Quick sessions / Workspaces, each collapsible with "Show more"
- **Pinning** — a dedicated section plus an inline pin marker; disappears entirely when empty
- **Search** — the magnifier in the footer expands into a full-width search box; matches titles, paths and full text
- **Session menu** — pin / open workspace / rename / mark read·unread / fork / copy Session ID / archive session
- **Read / unread** — an unread session shows a status dot; the menu offers "Mark as read" / "Mark as unread"; a failed run gets its own status
- **Archive all sessions** — archive every session in a workspace from the workspace menu
- **Workspace search** — the Hero workspace picker has a search box (when there is more than one workspace)
- **Double-click to rename** — inline rename on the session title, same as official
- **Open workspace** — reveals the directory in the system file manager
- **Survives restarts** — restarting inside a blank session brings it back; a one-shot self-heal re-attaches members dropped by an index race
- **Archive handling** — archived sessions are hidden by default, toggleable in the footer, and clicking one warns instead of opening it

## Install

**No Git, no npm account needed.** Paste this into PowerShell:

```powershell
dsh plugin --profile desktop add https://github.com/Lyuunz/dsh-auto-workspace/releases/download/v1.2.1/dsh-auto-workspace-1.2.1.tgz
```

Then **fully quit and restart DSH** — the plugin shows up under "Installed" in the plugin page.

> - `dsh` lives under the DSH install directory at `resources\runtime\cli\bin\`; use the full path if it is not on `PATH`.
> - Use `--profile desktop` for the desktop app, `--profile web` for the web build.
> - The command also registers the plugin in `dsh.profile.bundles` — no manual config.
>
> If you do have Git installed, you can install straight from the repository instead:
> ```powershell
> dsh plugin --profile desktop add github:Lyuunz/dsh-auto-workspace
> ```

## Uninstall

```powershell
dsh plugin --profile desktop remove dsh-auto-workspace
```

Or disable/uninstall it from the plugin page. The official sidebar returns immediately — this plugin *shadows* the official sidebar browser, it does not modify it.

## Usage

| I want to… | How |
|---|---|
| Start an isolated workspace | Click "New session" — the timestamp folder is created for you |
| Bookmark a session | "···" on a session row → Pin |
| Find a session's files | "···" → Open workspace |
| Mark read / unread | "···" on a session row → Mark as read / Mark as unread |
| Archive a whole workspace | "···" on a workspace row → Archive all sessions |
| Switch workspace (Hero picker) | Type in the "Search workspaces" box |
| Search history | 🔍 in the footer |
| See archived sessions | 📦 in the footer |
| Rename | Double-click the session title |

## Trade-offs

- "Automatic workspace" is decided by **path prefix** (`<DSH data dir>\workspaces\`). A workspace you add into that directory by hand will also count as a quick session.
- Sessions with no workspace claim and a path outside the automatic root land in an "Ungrouped" group at the bottom of Workspaces, so nothing is lost.
- Switch-away cleanup is a **true delete**: the blank session's record and log are removed for good (never archived); a session with a composer draft is kept.
- Relative time granularity: "just now" under 1 min, N min under 1 h, N h under 24 h, N d under 30 d, then a date.

## Compatibility

- **DSH Desktop 0.4.0-alpha.1** (alignment baseline)
- **Windows** (`dsh-desktop` currently ships a win-x64 build)

## Development

See [docs/INTERNALS.md](docs/INTERNALS.md) for source layout and implementation notes. The repo ships a test suite; `check-official-contract.mjs` reads the installed `app.asar` and asserts that every slot / field / CSS spec this plugin depends on still exists — **run it first after a DSH upgrade**.

## License

[MIT](LICENSE)
