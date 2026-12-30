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
