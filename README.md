# Ambxst for AXTML
Basically a reimplementation of Ambxst in my new web-based framework.

Tune the shell in `css/shell.css`: the screen-corner radius is `--screen-corner-radius` on `:root`.

## Focus styles

Avoid rectangular focus outlines in the default theme. Give keyboard focus a visible cue with `:focus-visible`, such as a change to the control's existing background, border, or icon. For a text field, highlight its container with `:focus-within` instead of outlining the input. Preserve focus indicators in forced-colors mode.

## Launcher applications

Inside AXTML, the launcher talks to the axctl daemon over its Unix socket using the AXTML socket bridge: `Application.Top` for the catalog, `Icon.ResolveMany` for icon paths, and `Application.Launch` on activation (which closes the launcher). Result rows are windowed: only the visible five plus two overscan rows on each side stay mounted; rows further away are disposed. The socket path is discovered from `AXCTL_SOCKET` or `XDG_RUNTIME_DIR` in the AXTML host environment, with `/run/user/<uid>/axctl.sock` and `/tmp/axctl-<uid>.sock` as fallbacks. If the socket does not answer, Ambxst starts `axctl daemon` once via `execSpawn` and retries the connection. Without the bridge (browser preview), the launcher shows applications as unavailable.

## Moving highlight

Use `data-highlight-group` on a container and `data-highlight-target` on its items. The component draws one animated background per group, matching the highlighted item's size and corner radii. When there is no hover or keyboard focus, an item with `aria-pressed="true"` or `aria-expanded="true"` keeps the highlight. Set `--highlight-fill` on the group to customize the fill.

## Scrolling

Wheel scrolling over scrollable lists is capped to one row per tick and animated smoothly to the accumulated target (48 px in the launcher, 32 px in To-Do, 24 px in calendar events), normalizing pixel/line/page delta modes. Keep new scrollable components on the same rule instead of relying on native wheel deltas.

## Run locally

From the repository root, initialize the pinned [Phosphor Icons](https://github.com/phosphor-icons/core) submodule and open the page with AXTML:

```sh
git submodule update --init --recursive
axtml index.html
```

AXTML serves the site at `http://127.0.0.1:65000/index.html` for as long as the shell runs. If the port is occupied, choose another, for example:

```sh
axtml --local-port 62222 index.html
```

Dashboard widgets are components in `components/widgets/` (HTML fragment,
CSS, and for the player a JS module). `src/index.html` is the template;
run `python3 build.py` after editing components or the template to regenerate
the committed `index.html` (`python3 build.py --check` verifies it is up to date).

The entry point is plain HTML; the toolbar loads its SVG masks over HTTP from
`vendor/phosphor`. You can also serve the directory with any static HTTP
server and pass its URL to AXTML or a browser. Use HTTP rather than opening
`index.html` via `file://`. `axtml serve` is a separate preview with live reload.

## Icons

To update the icons from upstream, run `git submodule update --remote vendor/phosphor` and commit the updated submodule pointer in this repository. Until then, checkouts use the pinned revision.
