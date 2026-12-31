# vendor

## doomgeneric

- Source: https://github.com/ozkl/doomgeneric
- Commit: `e257a09527062bfb986b6e5e0780839b6cbd5b71`
- License: GPL-2.0 (`doomgeneric/LICENSE`)
- Imported files: All `.c` and `.h` files from the upstream `doomgeneric/` directory and `LICENSE`.
  Binaries, `Makefile.*`, and IDE project files were omitted.
- The files in `vendor/doomgeneric/` come from the upstream commit above with minimal changes for the web port.
  Keep the game logic (AI, weapons, and maps) unchanged.
- Keep local changes in a separate location such as `engine/` whenever possible. If you must modify
  upstream files, use a separate commit and mark the changes with `ascii-doom:` comments.

## chocolate-doom (OPL FM music)

- Source: https://github.com/chocolate-doom/chocolate-doom
- Commit: `17ec6052eec645601baa2f921b56a96d4aa5aa73`
- Licenses:
  - Chocolate Doom files (`i_oplmusic.c`, `midifile.{c,h}`, `mus2mid.{c,h}`, `opl/opl.{c,h}`,
    `opl/opl_internal.h`, `opl/opl_queue.{c,h}`): GPL-2.0. The full license text is in
    `COPYING.md` in this directory; original copyright headers are kept in every file.
  - Nuked OPL3 emulator (`opl/opl3.c`, `opl/opl3.h`, `opl/wf_rom.h`): LGPL-2.1-or-later
    (Nuked OPL3 / Nuked-OPL3-fast, Copyright (C) 2013-2020 Nuke.YKT and
    Copyright (C) 2026 Tony Gies). License headers are kept in those files.
- Imported files: `i_oplmusic.c`, `midifile.c`, `midifile.h`, `mus2mid.c`, `mus2mid.h`,
  `opl/opl.c`, `opl/opl.h`, `opl/opl_internal.h`, `opl/opl3.c`, `opl/opl3.h`,
  `opl/opl_queue.c`, `opl/opl_queue.h`, `opl/wf_rom.h`, `COPYING.md`.
- Changes for the web engine (all marked `ascii-doom:` in the source):
  - `opl/opl.c`, `opl/opl_internal.h`: removed SDL and the threaded/SDL driver selection;
    only the synchronous driver in `engine/opl_sync.c` is built. `OPL_Delay` advances the
    driver's emulated clock instead of blocking on a condition variable.
  - `i_oplmusic.c`: added bounds/header validation for the WAD GENMIDI lump; converted MUS
    and MIDI lumps are parsed in memory (no temp files) with size caps; missing/zero tempo
    and zero time division are rejected; failed init, replay and shutdown cleanup are
    hardened; the module table is exported for `engine/music.c`.
  - `midifile.c`, `midifile.h`: replaced stdio file reading (`MIDI_LoadFile`) with
    `MIDI_LoadFileFromMemory`, strict chunk/event bounds checks and 7-bit data validation.
  - `mus2mid.c`: always verify the `MUS\x1a` magic and header score offset; reset channel
    velocities per conversion; added the `PACKED_STRUCT` fallback for doomgeneric headers.
- Not imported: SDL/threaded OPL drivers (`opl_sdl.c`, `opl_timer.c`, platform drivers),
  `memio.{c,h}` (the existing `vendor/doomgeneric/memio.{c,h}` is used), and the rest of
  Chocolate Doom.
