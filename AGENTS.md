# Ambxst for AXTML — agent notes

Static HTML/CSS/JS shell for AXTML (WPE WebKit). No package manager, linter, typechecker, or committed test suite.

## Start here

- `src/index.html` is the template; root `index.html` is generated — never hand-edit it. After editing `src/` or `components/**/*.html`, run `python3 build.py` and commit the regenerated `index.html`. `python3 build.py --check` verifies it is current.
- Build includes use `<!-- @widget:<name> -->` → `components/widgets/<name>.html` and `<!-- @component:<name> -->` → `components/<name>/<name>.html` (lowercase names only, see `build.py`). New component CSS/JS must also be linked manually in `src/index.html` `<head>`.
- Run: `git submodule update --init --recursive` (pinned Phosphor in `vendor/phosphor/`; don't edit vendor content), then `axtml index.html` (layer-shell, serves `127.0.0.1:65000`). Preview: `axtml serve --bridge --window index.html` or the already-running preview at `http://localhost:4096/`. Serve over HTTP, never `file://` (SVG masks/bridge break).
- Before launching any `axtml` yourself, check `pgrep -a axtml` — a preview/layer instance is usually already running; don't stack GPU-heavy instances.

## Repo map

- `js/shell.js` — notch open/close/resize animations, panel crossfades, dashboard tab switching, launcher (search/filter/keyboard/axctl client), clock pill.
- `css/shell.css` — design tokens (`--widget-unit: 128px`, `--shell-radius-base: 16px`, `--notch-padding: 20px`, `--notch-radius: calc(var(--shell-radius-base) * 3)`) and shell/dashboard/launcher styles.
- `components/calendar/` — week-grid calendar (see below). `components/todo/` — 2×1 to-do. `components/tray/` — dashed dropzone filling its slot. `components/placeholder/` — parameterized dashed placeholder (`--placeholder-icon`, `--placeholder-name` from the host element). `components/highlight/` — moving highlight surface (see Shared rules). `components/widgets/player*` — 2×1 music player. `components/widgets/usage*` — detached metrics, currently not mounted.
- Parent assigns widget footprints (`--widget-cols`/`--widget-rows` or `widget-NxM`); components fill their slot (`width/height: 100%`) and must not hardcode their own unit count. Spacing between widgets comes from `.widgets-pane`'s `gap` (`--widget-separator-gap`), never from widget margins/padding, so future vertical placement reuses it. Current dashboard: Widgets tab = Player 2 + Calendar 3 + To-Do 2 (930×128 including separator gaps), Tray 5×1, Wallpapers = placeholder 9×1.

## Launcher & axctl gotchas

- Inside AXTML the launcher talks to the axctl daemon over its Unix socket via the bridge (`socketConnect` line-mode JSON `{id, method, params}`): `Application.Top` (full ranked catalog), `Icon.ResolveMany` (size 48), `Application.Launch` (close launcher first; CLI `axctl application launch` is the fallback).
- Socket path is discovered by a fixed `execRun` `sh` snippet from the host env (`AXCTL_SOCKET`, else `$XDG_RUNTIME_DIR/axctl.sock`, else `/run/user/<uid>/axctl.sock`, `/tmp/axctl-<uid>.sock`). If the socket doesn't answer, the page spawns `axctl daemon` once via `execSpawn` and retries for ~5 s. Without a bridge (plain browser/`serve` without `--bridge`) the catalog is unavailable — expected.
- Search focus uses AXTML's deferred-focus lease: the pill launcher button carries `data-ax-keyboard-target="launcher-search-input"` and `showView` focuses the input synchronously. Do **not** put `data-ax-manual-keyboard` on the notch container (suppresses automatic sticky keyboard for the search); the To-Do input intentionally keeps it because the notch-wide manual `armKeyboard` covers dashboard controls.
- Result rows are windowed: only visible 5 + 2 overscan each side stay mounted (spacers preserve scroll height); off-window rows are disposed. Icons load lazily near the viewport: try `file://` first (works in WPE, blocked from http in Chromium), then batched data-URI reads via one `python3` `execRun` per flush; after the first file failure the rest skip straight to data URI. No icon placeholder glyph — a failed/missing icon is just blank space, and `<img>` stays `visibility:hidden` until its `load` event.
- Keyboard model is a one-way loop: empty query starts unselected (↓ selects first, ↑ stays at input); typing a non-empty query selects the first match; ↑ from the first item clears to the input (no wrap to last); ↓ from the last wraps to first. Enter launches the selected (or first) result and closes; click launches too. Escape closes; `axtmlKeyboardGrabCleared` also closes the launcher.

## Dashboard & widgets

- Showing the Dashboard always resets to the Widgets tab (last tab is not persistent across opens or launcher↔dashboard switches). `Ctrl+Tab` / `Ctrl+Shift+Tab` cycle tabs only while Dashboard is shown; accept `Tab`, `ISO_Left_Tab`, `code === 'Tab'`, and keyCode/which 9 (WPE sends `ISO_Left_Tab` for Shift+Tab). Direct-open binds are planned, not implemented.
- Calendar demo "today" is fixed at **2024-06-29** (`demoDayId` in `calendar.js`) — never switch it to the real date. Events dict values may be a string or an array (2024-07-01 has five planning items for scroll testing). Layout: full month name (bold) + muted year stacked left of a rolling centered 7-day window (weekday labels are single letters rotating with the window, except the selected day's label shows its uppercase three-letter abbreviation in `--calendar-selected`); fixed selection circle behind the numbers (grid layer above it, even mid-slide); blue event dot top-right of the number. Wheel/arrows move one day per tick; only the selected day is tabbable. Selection resets to demo today (no slide animation) on the shell's `ambxst:dashboard-leave` event, fired when the dashboard closes, changes tab, or switches to another view.
- To-Do starts with five seed notes in memory (nothing persists); the fourth is intentionally long. Rows are `min-height: --widget-unit / 4` (32 px) and grow with wrapped text, with homogeneous 6 px padding. Checkbox and delete icons stay top-aligned and act as the left margin: wrapped lines begin after the icon column, with no text underneath the icons. Editing uses an auto-growing textarea (Enter submits, Shift+Enter newline) in a composer in normal flow that replaces the add button (`display: none` while open) and pushes the list down as it grows, with its own plus icon. List scroll resets to the top on `ambxst:dashboard-leave`.
- Placeholder (see `components/placeholder/`) mirrors the Tray's dashed style; reuse it for future empty slots instead of inventing new placeholder styles.

## Shared rules

- Focus: no rectangular outlines in the default theme (`:focus { outline: none }` globally). Use `:focus-visible` cues via background/border/foreground/icon changes; text fields highlight their container with `:focus-within`. Keep the forced-colors outline fallback.
- Scrollbars are hidden by default (`* { scrollbar-width: none }` + `*::-webkit-scrollbar { display: none }`). A future component that truly needs one must opt in with a more specific rule in its own later stylesheet.
- Text selection is off by default (`user-select: none` on `body`); the only selectable texts are explicitly `.launcher-search input`, `.todo-input`, and `.todo-text`. Add new selectable text there deliberately.
- Wheel over scrollable lists: cap to one row per tick and animate smoothly to the accumulated target (launcher 48 px, To-Do 32 px, calendar events 24 px), normalizing pixel/line/page delta modes. Held-arrow navigation in the launcher is plain discrete steps + normal highlight transitions — do not reintroduce throttles or continuous drivers without being asked.
- Moving highlight (`components/highlight/`): one injected surface per `data-highlight-group`, animates position/size/radii (`--highlight-duration`, currently 120 ms). Pill uses `data-highlight-sticky-hover` so the plate stays on the last hovered button while the pointer is anywhere inside the pill; it clears on `pointerleave` of the group. Fill comes from `--shell-highlight` (20%) unless `--highlight-fill` is set.
- List edge fades are proportional to scroll position: JS sets `--fade-top`/`--fade-bottom` inline to the hidden distance at each edge, capped at 24px (`--mask-fade-size`), with no transition — near an edge the gradient nearly vanishes instead of toggling. Calendar measures from first/last row rects; launcher/To-Do from `scrollTop` vs max. In the launcher, a highlight surface touching an edge forces that side's fade to 0 so it doesn't clip/collide with the plate.

## Verify

- Always: `python3 build.py --check`, `node --check` on changed JS, `git diff --check`.
- Focused Playwright checks live outside the repo in `/tmp/opencode/verify-*.py` (e.g. `verify-launcher-filter.py`, `verify-launcher-lazy-scroll.py`, `verify-dashboard-motion.py`, `verify-dashboard-keyboard-tabs.py`, `verify-todo.py`, `verify-moving-highlight.py`, `verify-highlight-reopen.py`, `verify-project-focus.py`, `verify-axctl-autostart.py`); `/tmp/opencode/mock-axtml-axctl.js` mocks the bridge socket/exec for catalog tests. Reuse them when present; they are local aids, not shipped tests.
- Browser checks against `http://localhost:4096/` exercise the real bridge when serve runs with `--bridge`. WPE layer-shell behavior (keyboard grab, `file://` icons, repaint/stutter) can't be fully validated headlessly — say so instead of claiming native verification.
- Branch is `dev`; keep granular, title-only commits (English). Everything stays local unless the user explicitly asks to push.
