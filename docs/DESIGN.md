# AlvaOS Design Guidelines

This document defines the visual language, interaction principles, and UX philosophy of **AlvaOS**.

AlvaOS positions itself **between TrueNAS, ZimaOS, UmbrelOS and Unraid**:
- more capable and structured than Unraid, ZimaOS and Umbrel
- far less intimidating than TrueNAS
- focused on calm, reliable daily operation
- Perfect for set and forget beginners as well as power users.

---

## Design Philosophy

AlvaOS follows a **“Stability First, Simplicity Always”** philosophy.

The UI must feel:
- calm
- predictable
- trustworthy
- never rushed or noisy

Users should feel confident leaving AlvaOS running unattended for months to years.

### Core Principles

1. **Clarity over Power**
   - Powerful features exist
   - They are never forced into view
   - Defaults should be safe and sensible

2. **Unraid-Like Ease, TrueNAS-Level Reliability**
   - Simple workflows for common tasks
   - Strong structure and correctness underneath

3. **Context Over Configuration**
   - Show relevant actions when they matter
   - Hide complexity unless explicitly requested
   - just show things that are needed

4. **No Fear UX**
   - No alarming dashboards
   - No red warnings unless action is required
   - Problems are explained calmly, with guidance
   - no warnings without links to the page where it can be fixed
   - no error codes without clear meaning

5. **Resilient by Design**
   - Long-running tasks must feel normal
   - UI stays responsive during system operations
   - Errors are recoverable and understandable

---

## Visual Style

### General Tone

- Dark, quiet, low-noise interface
- Subtle contrasts
- Minimal animations
- Information density similar to Unraid
- Structural clarity inspired by TrueNAS
- looking modern like UmbrelOS or ZimaOS

---

### Color Palette

AlvaOS has a dark and a light theme. By default it follows the device
(`prefers-color-scheme`); the account menu offers Auto, Light and Dark, stored
per browser. `frontend/theme.js` runs in `<head>` and sets `data-theme` on
`<html>` before the first paint.

Every colour is a CSS custom property on `:root` in `frontend/styles.css`;
`:root[data-theme="light"]` redefines them. Components never use a fixed
colour: bars use `--track`, dialogs `--scrim`, elevation `--shadow-sm/md/lg`,
text on amber or blue badges `--on-accent`. Translucent accent tints
(`rgba(<accent>, 0.1)`) are fine in both themes. Consoles, logs and the
compose editor stay dark in both themes (`--console-bg`, `--console-fg`),
like code blocks.

Dark palette (1.0): neutral greys, not black, and one soft blue. Surfaces get
lighter as they rise; depth comes from that, not from shadows.

- **Background:** `#0f1115`, **Card:** `#171a20`, **Raised** (menus, hover): `#1e222a`
- **Border:** `#2a2f38` (subtle `#232831`)
- **Primary:** `#6ea8fe` (Alva Blue), filled buttons `#2f6fed` (white text 4.6:1)
- **Success:** `#4cc38a`, **Warning:** `#e6b450`, **Danger:** `#f0716f`
- **Text:** `#e8eaee` / `#9aa1ad` (6.7:1) / `#848b97` (5.1:1)

Light palette: `#f5f6f8` background, white cards with a hairline border and a
1px shadow, raised `#f0f2f5`, border `#e1e4ea`.

- **Primary:** `#2563eb`, **Success:** `#1a7f37`, **Warning:** `#8a5a00`, **Danger:** `#c93434`
- **Text:** `#16191f` / `#5b6472` / `#646b78`

Every text colour is at least 4.5:1 on its background (WCAG AA). The light
accents are darker than the dark ones so they keep their contrast on white.

Color usage rules:
- Red is reserved for **action-required states only**
- Yellow indicates attention, not failure
- Green is informational, not celebratory

### Interaction States
- **Hover:** Subtle border color change.
- **Forbidden:** No glowing borders, no box-shadow spread, no "neon" effects.
- Drop shadows for elevation (modals, toasts) and the focus ring are not "glow"
  and remain allowed.
- Motion is suppressed entirely for users who set `prefers-reduced-motion`.

---

### Typography

- **Primary:** the platform UI stack — `-apple-system`, `BlinkMacSystemFont`,
  `Segoe UI`, `Helvetica`, `Arial`, sans-serif
- **Monospace:** `SFMono-Regular`, `Consolas`, `Liberation Mono`, `Menlo`, monospace

These are deliberately **local fonts only**. A webfont such as Inter or JetBrains
Mono would have to be downloaded, and AlvaOS is routinely run on a LAN with no
internet access — the UI must never depend on a request that cannot complete.
The same rule applies to every other runtime asset, including icons, and is
enforced in CI by `scripts/ci/check_no_external_assets.py`.

Typography goals:
- High readability
- No decorative fonts
- Logs and technical data always monospaced

---

## UI Components

### Cards

Cards are the main structural unit.

Use cases:
- Disk status
- Pools
- Containers
- Backup status

Style (decided for 1.0, after looking at HexOS, Umbrel and ZimaOS):
- Radius `14px` for cards (`--radius-lg`), `10px` for inputs and small boxes, `8px` for buttons
- Background `--bg-card`, `1px` border; in light mode also `--card-shadow` (1px)
- Padding 16–20px, gap 12px between cards
- A dashboard card starts with an icon tile (32px, accent on a soft accent
  background), the title and its state (dot + word), then one headline, then at most one line

Cards should:
- Never feel cramped
- Say one thing in their headline ("2.48 TB free of 4 TB"), not repeat it below
- Clearly separate status from actions

---

### Buttons

- **Primary** (`.btn-primary`): at most one per card or dialog, for the main action
- **Secondary** (`.btn-secondary`): the default for everything else
- **Quiet** (`.btn-quiet`): text only, for "Not now", "Skip", "Cancel"-like actions

Labels are a verb and a noun in sentence case: "Create pool", "Install Jellyfin",
"Delete restore point". Never "OK", "Submit", "Confirm" or Title Case. A dialog
that deletes or erases names what goes in its button.

No animated or flashy buttons.

---

### Dialogs

Every dialog of the admin pages is made with `openDialog()` (in
`frontend/notifications.js`); `showConfirm()` and `showPrompt()` are built on it.
It gives each one the same frame, a title with a close button, focus kept inside,
Escape and a click beside it to close, and focus back where it was.

- The title and the buttons stay in view; only the fields in between scroll.
- Each dialog may have its own size, but takes the size of its largest step from
  the start and keeps it while open; spare room stays above the buttons. Name
  later steps and late content in `steps` (`openFlow`: `measure`); what does not
  fit scrolls in the middle. Measured again only when the window is resized.
  Main buttons sit in the footer, never in the body.
  Check with `scripts/dev/check_dialog_sizes.js`.
- Opening the Storage page never wakes a sleeping disk: it says "Asleep" and
  shows the last answer. Health details and self-tests may wake it.
- The close button is an outlined square (`.modal-close-x`), 44px on phones.
- Parts of a long dialog are separated by a line; a button that turns something
  off or destroys it is outlined (`.btn-danger-outline`).
- Raw values go on their own step as text with "Copy", not into a long table.
- Details ("More options") open in place, inside the part that scrolls.
- Short fields go side by side with `.modal-row` (one column on a phone).
- On a phone the buttons share one row instead of stacking.
- Dangerous actions: `danger: true` for a red frame and `btn-primary btn-danger`.

---

### Status Indicators

Status must be visible but never stressful.

- **Healthy / Online:** Subtle green indicator
- **Warning:** Amber, steady
- **Critical:** Red, steady (no aggressive blinking)
- **Offline:** Grey

Animations are minimal and slow.

---

## UX Patterns

### 1. Calm System Overview (Dashboard)

The dashboard is:
- a health overview
- not a control panel

The four live numbers open **Monitoring** (`monitoring.html`): graphs of the
last hours, temperatures, graphics cards and "About this NAS" on one flat page,
with no expanders. It has no menu entry of its own.

Requirements:
- All critical system states visible at a glance
- No scrolling for warnings
- No numbers without context
- “Everything is fine” should feel boring

---

### 2. Progressive Disclosure

AlvaOS assumes:
- 80% of users want simple workflows
- 20% want full control

Rules:
- Advanced settings are hidden by default but accessible
- Advanced views must still be readable
- Never punish users for opening advanced options

---

### 3. Safe Actions & Confirmation

Destructive actions always:
- explain what will happen
- explain what will not be affected
- require explicit confirmation

No surprise operations.

---

### 4. Long-Running Operations

Examples:
- Disk rebalance
- Snapshot send
- Backup restore

UI behavior:
- Clear progress indication
- Estimated time if possible
- UI remains usable
- Background tasks survive refreshes

---

### 5. Mobile & Remote Awareness

AlvaOS is often checked remotely.

Mobile support:
- Status overview
- Alerts
- Backup state
- Emergency actions only

No full configuration on mobile required.

---

## Navigation Model

### Sidebar (decided)

- Left, 240px, the same colour as the page (not a separate block); a drawer on phones
- At the top the NAS's name and one status word (Online, Needs attention…)
- Items 40px tall, 18px icons; the current page is a soft accent pill, no side bar
- Stable order: Dashboard, Storage, Hub, Apps, Virtual machines, Backup, Updates, then Settings at the bottom
- No collapsible groups: eight entries are few enough, and a fixed order is learned once

### Top bar (decided)

- Only the bell (notifications) and the account menu (appearance, password,
  restart, shut down, log out)
- The page names itself with a big heading (`.page-head`: `<h1>` and one sentence);
  the top bar shows the page name only on phones, where that heading is smaller
- No clock, no breadcrumbs, no search: a NAS has few pages and this keeps it quiet

### Page structure

- `.page-head` first, then tabs (`.tab-bar`, pills; they scroll sideways on a phone), then cards
- Content is at most 1240px wide and centred on big screens
- Section headings in sentence case (`.section-heading`), never uppercase

### Words (one name for each thing)

- **Pool** (disks working together), **disk**, **share** (a shared folder), **user**
- **Restore point** (never snapshot or subvolume on the simple path)
- **Remote access** (the feature built on AlvaOS Link), **Hub**
- Sizes in decimal units, like on the disk's box: a 4 TB disk is "4 TB"
  (`alvaosFormatBytes` in `app.js`). Addresses for other devices use the NAS's
  name (`alvaosNasHost`), not the browser's address bar
- "…" (one character) for ellipses; calm sentences, no "Error:" or "Please"


---

## Shared decisions

- A page shows the state and one or two actions. Settings open from a quiet
  "Settings" button or "⋯" in a dialog, never as accordions on the page.
- Page head: `h1` left, the page's one primary button right.
- Status is a dot plus a word, no filled pills.
- Dialog footer: Cancel left of the primary, which says the verb and the thing.
  Risky confirms (shut down, erase, delete) focus Cancel.
- Words: "person/people" (the menu says "Users"), "Restart", "Time zone",
  "Name" for the NAS name, "shared folder". Explain "Pool" where it first appears.
- "Could not load" is `renderLoadFailure()` with "Try again": one message per
  page, raw server text only under "Details", and no good state ("Healthy",
  "Online", "Up to date") that no answer confirmed.
- A warning says what happened, whether files are safe, and offers the next step.
- Dialogs use `openDialog()` and fit 1366×650; tap targets are 44 px on phones.

## Data Presentation

### Tables

Used for:
- Containers
- Disks
- Backups

Rules (decided):
- Prefer lists of rows or cards over wide tables; a table must fit without scrolling sideways
- Each row has at most one visible action; the rest go into a "⋯" menu
- On a phone, rows become stacked cards


---

## Identity Summary

AlvaOS UI should feel like:

- **Unraid**, when doing everyday tasks  
- **TrueNAS**, when you need reliability  
- **Neither**, when it comes to complexity
- **ZimaOS/UmbrelOS**, when looking at accessibility

If a user says:
> “yeah it was really easy but my advanced configs worked just fine too.”

Then the design is correct.

---

## Status

This document is a **living guideline**.

It defines direction, not rigidity.  
Actual implementation decisions may evolve during frontend development.


## Checking the design

`python3 scripts/dev/preview_server.py` serves the admin pages with made-up
data (a NAS called alvanas with two disks, four apps and three users), so every
page can be looked at in a browser without a NAS. `--setup` shows a NAS that is
not set up yet, for the first-setup wizard. Look at every change at desktop and
phone width, in light and dark.
