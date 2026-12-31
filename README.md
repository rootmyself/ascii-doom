# ASCII DOOM

Play Doom in your browser with terminal-style ASCII graphics. This project compiles the original Doom C engine (doomgeneric) to WebAssembly and displays its 320×200 indexed-color frames as ASCII text or original pixels.

Live demo: <https://rootmyself.github.io/ascii-doom/>

The live demo includes free game data from **Freedoom** (`freedoom1.wad`) as the default WAD. You can play immediately without installing anything.

## Features

- Starts in ASCII mode with selectable browser text on desktop. Only changed rows are replaced. Original pixel mode draws the 320×200 frame with its palette on a 2D canvas and scales it to 4:3 with nearest-neighbor sampling.
- Four color themes: Original (Doom's original colors, the default), Green, Amber, and White
- ASCII grids: 80×25, 120×40, 160×50, and 240×75 (desktop default). Old 320-column settings load as 240×75.
- Highlights enemies and items, outlines walls, and marks colored doors and keys with R/B/Y
- Displays the status bar, menus, and messages in their original positions on the same ASCII screen
- Supports keyboard and mouse controls (pointer lock for turning and firing) and fullscreen mode
- Lets you load another Doom IWAD with Open WAD (`\`)
- Sound effects and original-style OPL FM music mixed in the engine; audio starts after a touch, click, or key press
- Music respects the in-game music volume, pause/resume, song changes, looping, and mute
- Saves mode, grid, color, and mute settings in the browser's `localStorage` when available

Current limitations: music needs the WAD's `GENMIDI` instrument lump and `D_*` music lumps. If they are missing or malformed, the game keeps running without music.

## Controls

Use Show pixels or Show ASCII in the header or touch settings to switch modes without restarting. Grid and color controls apply only to ASCII.

### Touch

Controls appear on coarse-pointer devices or after the first touch. The game fills the available space at 4:3 and stays centered in landscape. In portrait, it leaves twice as much space below as above when space allows, keeping the top menu clear where possible. Translucent controls sit along the screen edges and may overlap the game.

- Drag the left stick to move and strafe, or to navigate menus. Use Menu, Enter, Y and N to respond to prompts.
- Hold the Turn stick left or right to keep turning, or drag horizontally on the right side of the screen. Hold Fire to keep shooting and drag on Fire to aim. Use opens doors and activates switches.
- Tap Weapon to choose 1–7, Map to toggle the map, or Run to toggle running. Run starts off and resets when controls are released on interruptions, menu changes or closing the weapon panel.
- Touch caps ASCII at 160×50 and brightens small cells. Switching to touch keeps the desktop grid preference. Grid −/+ steps from the displayed size and saves a new preference only when the size changes.
- Use Color to cycle ASCII themes. Open WAD loads another IWAD. Tap Sound in Settings to mute or unmute music and effects.

Touch the game screen during play to enter fullscreen, including after leaving it. The Fullscreen button also toggles it. On browsers without element fullscreen, such as iPhone Safari, the title and help stay hidden during play but browser controls may remain visible.

### Keyboard and mouse

| Action | Input |
|---|---|
| Move | `W` `A` `S` `D` or arrow keys |
| Turn | Click the game screen to lock the pointer, then move the mouse left or right |
| Fire | Left click / `J` / `Ctrl` |
| Use (doors and switches) | `Space` |
| Menu | `Esc` / `Enter` |
| Open WAD | `\` |
| Mute or unmute music and effects | Click Sound in the header |
| Switch ASCII / original pixels | `PageDown` |
| Grid size | `[` `]` |
| Cycle colors | `` ` `` |
| Fullscreen | `PageUp` (press again to exit) |

Be careful with `Ctrl+W`. It can close the browser tab. In fullscreen mode, the game tries to reserve the `W` key, but some browsers and operating systems may still let the shortcut close the tab.

## Running locally

Requirements:

- A desktop or mobile browser with Canvas 2D support for pixel mode, such as Chrome
- Node.js 22 or later and npm
- Emscripten 7.0.5 (`emcc` must be on your `PATH`)

Example Emscripten installation:

```sh
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
./emsdk install 7.0.5
./emsdk activate 7.0.5
source ./emsdk_env.sh
```

From the repository root:

```sh
npm ci
npm run fetch-wad
npm run build:engine
npm run dev
```

- `npm run fetch-wad` downloads shareware DOOM1.WAD 1.9 to `wad/doom1.wad` and verifies its size, MD5, and SHA-256. The WAD is excluded from version control.
- `npm run build:engine` builds the doomgeneric WASM engine and produces `build/engine/doom.mjs` and `build/engine/doom.wasm`. These files are also excluded from version control.
- `npm run dev` starts the Vite development server. Local development still uses `wad/doom1.wad` by default. Use Open WAD (`\`) to load another WAD.

Verification commands:

```sh
npm test
npm run typecheck
npm run build
```

`npm test` requires the built engine (`build/engine/`) and the downloaded WAD (`wad/doom1.wad`).

## Deployment

The GitHub Pages workflow in `.github/workflows/pages.yml` runs on pushes to `main` or manually via `workflow_dispatch`.

Workflow steps:

1. Install Emscripten 7.0.5 with `emscripten-core/setup-emsdk`, then run `npm ci` and `npm run build:engine`.
2. Download the official Freedoom 0.13.0 release ZIP and verify its SHA-256 (`3f9b264f3e3ce503b4fb7f6bdcb1f419d93c7b546f4df3e874dd878db9688f59`).
3. Build for production with Vite using `VITE_DEFAULT_WAD=freedoom1.wad` and `--base=/ascii-doom/`.
4. Include `freedoom1.wad` and the Freedoom license file `COPYING.txt` in the deployment artifact under `dist/wad/`.
5. Deploy to GitHub Pages with `actions/upload-pages-artifact` and `actions/deploy-pages`.

In the repository's Settings → Pages, set the deployment source to **GitHub Actions**. The deployment artifact excludes the shareware WAD.

## WAD files

- The live demo loads `/ascii-doom/wad/freedoom1.wad` (Freedoom Phase 1) by default.
- Local development loads `wad/doom1.wad` (shareware DOOM1.WAD) by default.
- Select a file with Open WAD or `\` to run it from the engine's in-memory file system. Recognized Doom-family WADs use their canonical lowercase filenames (for example, `DOOM2.WAD` becomes `/doom2.wad`). Other WADs use `/game.wad` so the engine can identify them by content.
- Freedoom 0.13.0 maps E1M1–E1M9 were designed to stay within vanilla Doom limits and have been verified to work with this doomgeneric build.

## Credits and licenses

- **doomgeneric**: <https://github.com/ozkl/doomgeneric> (commit `e257a09527062bfb986b6e5e0780839b6cbd5b71`), GPL-2.0. The upstream source is in `vendor/doomgeneric/`. Comments marked `ascii-doom:` identify changes for web integration, display buffers, screen wipes, and other adaptations. The full license is in `vendor/doomgeneric/LICENSE` and the root `LICENSE`.
- **Chocolate Doom**: <https://github.com/chocolate-doom/chocolate-doom> (commit `17ec6052eec645601baa2f921b56a96d4aa5aa73`), GPL-2.0. The OPL music player (`i_oplmusic.c`, `midifile.c`, `mus2mid.c`, `opl/opl.c`, `opl/opl_queue.c`) is vendored in `vendor/chocolate-doom/` with web adaptations marked `ascii-doom:`; license text is in `vendor/chocolate-doom/COPYING.md`.
- **Nuked OPL3**: <https://github.com/tgies/Nuked-OPL3-fast> / Nuked OPL3 by Nuke.YKT, LGPL-2.1-or-later. Vendored as `vendor/chocolate-doom/opl/opl3.c`, `opl3.h`, and `wf_rom.h` with license headers retained.
- **Freedoom**: <https://freedoom.github.io/>, Freedoom 0.13.0, BSD-3-Clause (Copyright © 2001-2024 Contributors to the Freedoom project). The deployment artifact includes both `freedoom1.wad` and the full license text in `COPYING.txt`.
- **Shareware DOOM1.WAD**: Excluded from the repository and deployment artifact. For local development only, `npm run fetch-wad` downloads it from a Debian non-free mirror. The WAD's own distribution terms apply. Do not redistribute it.
- This project's own code is distributed under GPL-2.0 (`LICENSE`).
