# Publishing & Sharing Guide for PadOSK

This guide contains every path, package command, checklist, and ready-to-use description needed to share **PadOSK** on **GitHub**, **GNOME Extensions (`extensions.gnome.org`)**, and the **Ubuntu Community** (Ubuntu Discourse / Launchpad).

---

## Project Locations & Key Artifacts

| Item | Path |
| :--- | :--- |
| **Source directory** | `/home/phillip/padosk` |
| **Installed local copy (live)** | `/home/phillip/.local/share/gnome-shell/extensions/padosk@philliplanos.github.io` |
| **Prebuilt extension zip (v3)** | `/home/phillip/padosk/dist/padosk@philliplanos.github.io.shell-extension.zip` |
| **Screenshots (5 clean PNGs)** | `/home/phillip/padosk/screenshots/` (`docked-dark.png`, `docked-light-numrow.png`, `split-dark.png`, `floating-dark.png`, `emoji-dark.png`) |
| **Extension UUID** | `padosk@philliplanos.github.io` |
| **Target GitHub repo URL** | `https://github.com/philliplanos/padosk` |
| **License** | `GPL-2.0-or-later` |
| **Tested Platform** | Ubuntu 26.04.1 LTS (Resolute Raccoon) · GNOME Shell 50.1 · Wayland |

---

## 1. Rebuild the Extension Zip (Whenever Code Changes)

Run from `/home/phillip/padosk`:

```bash
gnome-extensions pack . \
  --schema=schemas/org.gnome.shell.extensions.padosk.gschema.xml \
  --extra-source=lib \
  --extra-source=data \
  --extra-source=sounds \
  --extra-source=LICENSE \
  --force \
  --out-dir=dist
```

> **Note:** Keep `docs/`, `screenshots/`, `CHANGELOG.md`, `PUBLISHING.md`, and `dist/` **out** of the `.shell-extension.zip` so the E.G.O. bundle remains small (~135 KB) and contains only runtime extension files.

---

## 2. Publish to GitHub (`philliplanos/padosk`)

### Repository Metadata
- **Repository name:** `padosk`
- **Visibility:** Public
- **Short description:** `iPadOS-grade tablet on-screen keyboard upgrade for GNOME Shell 50 on Wayland (QuickType, QuickPath slide-to-type, trackpad, flick keys, split/floating modes, smart window lift)`
- **Topics:** `gnome-shell-extension`, `ubuntu`, `wayland`, `on-screen-keyboard`, `tablet`, `touchscreen`, `2-in-1`, `surface`, `gnome-50`, `gjs`

### Push via CLI
*(Install `git` first if not present on the machine: `sudo apt update && sudo apt install -y git`)*

```bash
cd /home/phillip/padosk
git init -b main
git add .
git commit -m "PadOSK v3: iPadOS-grade tablet OSK upgrade for GNOME Shell 50"
git remote add origin https://github.com/philliplanos/padosk.git
git push -u origin main
git tag -a v3.0.0 -m "PadOSK v3.0.0 for GNOME Shell 50"
git push origin v3.0.0
```

### Create a GitHub Release (`v3.0.0`)
- Attach `/home/phillip/padosk/dist/padosk@philliplanos.github.io.shell-extension.zip` as the release asset.
- Copy release notes from `CHANGELOG.md` (`v3`).

---

## 3. Publish to GNOME Extensions (`extensions.gnome.org`)

Publishing on **extensions.gnome.org (E.G.O.)** is the easiest way for Ubuntu and Fedora tablet users to install PadOSK in one click (via Extension Manager or browser).

### Pre-Upload E.G.O. Review Checklist
- [x] `GPL-2.0-or-later` license included (`LICENSE`).
- [x] Clean `enable()` and `disable()` restoring GNOME Shell's stock `Keyboard` via `InjectionManager.clear()`.
- [x] No hardcoded `/home/...` paths, no `console.log` spam, no subprocesses, no network calls.
- [x] Valid `schemas/org.gnome.shell.extensions.padosk.gschema.xml` (bundled and compiled by `gnome-extensions pack`).
- [ ] **Optional E.G.O. note:** E.G.O. automatically manages the `version` integer in `metadata.json` on upload; if the upload validator rejects `"version": 3` on a brand-new submission, remove the `"version"` field from `metadata.json` (or use `"version-name": "3.0.0"`) and re-run `gnome-extensions pack`.
- [ ] Upload `/home/phillip/padosk/dist/padosk@philliplanos.github.io.shell-extension.zip` at `https://extensions.gnome.org/upload/` and attach `screenshots/docked-dark.png` (and optionally `floating-dark.png` / `split-dark.png`) as the extension screenshot.

---

## 4. Share with the Ubuntu Community

Because PadOSK is a GNOME Shell extension targeting **Ubuntu 26.04 LTS (GNOME 50 Wayland)**, the best places to share it with Ubuntu users and desktop developers are:

1. **Ubuntu Discourse — Desktop / Community Showcase:** `https://discourse.ubuntu.com/c/desktop/`
2. **Reddit:** `r/Ubuntu`, `r/gnome`, `r/SurfaceLinux` (2-in-1 / tablet Linux users benefit hugely)
3. **Upstream GNOME Shell / Ubuntu Desktop discussions:** If Ubuntu Desktop or GNOME maintainers want to adopt specific ideas upstream (such as maximized-window `translation_y` lifting, press-hold-slide subkeys ergonomics, or the `targetActor === null` subkeys crash fix), each feature is cleanly isolated in its own module under `lib/` (see `docs/ARCHITECTURE.md`).

### Ready-to-Paste Announcement Post (Ubuntu Discourse / Reddit)

> **Title:** PadOSK — Upgrading Ubuntu 26.04 / GNOME 50's built-in Wayland on-screen keyboard for tablets & 2-in-1s
>
> **Body:**
> I've been using Ubuntu 26.04 LTS (GNOME Shell 50, Wayland) on a touchscreen 2-in-1 without a hardware keyboard and wanted GNOME's built-in OSK to feel closer to iPadOS — without replacing GNOME's native Wayland `text-input`, multi-language layouts, or accessibility stack.
>
> So I built **PadOSK**, a pure-GJS GNOME Shell 50 extension that upgrades the native OSK in-place:
>
> - **QuickType Predictive Text & Smart Auto-Correct** (offline 18,000-word dictionary, 1-tap Backspace undo, auto-disabled in terminals/URLs/passwords)
> - **QuickPath Slide-to-Type** with a glowing tapered trail & alternate candidates
> - **Shortcut Bar** with Undo/Redo/Cut/Copy/Paste/Select All, arrows, Esc/Tab, and **automatic sticky Ctrl/Alt + Ctrl+Shift+C/V in terminals**
> - **Spacebar & Two-Finger Cursor Trackpad** (with Shift / multi-finger text selection)
> - **Docked, Landscape Split, and Draggable Floating Modes** with 1:1 two-finger pinch-to-float/split/resize + optional dedicated `1–0` number row
> - **Swipe-Down Flick Keys**, elevated keycap preview bubbles, subtle acoustic key clicks, and **true press-hold-slide-lift extended subkeys** (also fixes GNOME's `targetActor === null` subkeys crash)
> - **Upgraded Emoji Panel** (cross-app commit fix for GTK/Firefox/Electron/terminals, persistent Recently Used tab, hold-to-repeat Backspace)
> - **Smart Wayland Window Lifting** that actually lifts maximized windows and apps without Wayland cursor rects (Electron/Chromium) so the keyboard never covers your text box
> - **Top Bar Keyboard Toggle** that shows/hides the OSK in one tap without stealing input focus
>
> 100% local, GPL-2.0-or-later, zero external dependencies, and disabling it cleanly restores the stock GNOME keyboard.
>
> **GitHub & Release Zip:** https://github.com/philliplanos/padosk
>
> Would love feedback from other Ubuntu 26.04 tablet / Surface / 2-in-1 users — and happy to break out individual fixes (like the subkeys slide-to-select + null-target fix or maximized-window lifting) if useful upstream!
