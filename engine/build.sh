#!/usr/bin/env bash
# Builds the doomgeneric WASM engine for web and Node.
# Outputs build/engine/doom.mjs and build/engine/doom.wasm.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

EMCC="${EMCC:-emcc}"
OUT_DIR="$ROOT/build/engine"
mkdir -p "$OUT_DIR"

SRC_DIR="$ROOT/vendor/doomgeneric"
SOURCES=(
  dummy am_map doomdef doomstat dstrings d_event d_items d_iwad d_loop d_main
  d_mode d_net f_finale f_wipe g_game hu_lib hu_stuff info i_cdmus i_endoom
  i_joystick i_scale i_sound i_system i_timer memio m_argv m_bbox m_cheat
  m_config m_controls m_fixed m_menu m_misc m_random p_ceilng p_doors p_enemy
  p_floor p_inter p_lights p_map p_maputl p_mobj p_plats p_pspr p_saveg
  p_setup p_sight p_spec p_switch p_telept p_tick p_user r_bsp r_data r_draw
  r_main r_plane r_segs r_sky r_things sha1 sounds statdump st_lib st_stuff
  s_sound tables v_video wi_stuff w_checksum w_file w_main w_wad z_zone
  w_file_stdc i_input i_video doomgeneric
)

CD_DIR="$ROOT/vendor/chocolate-doom"

C_FILES=()
for name in "${SOURCES[@]}"; do
  C_FILES+=("$SRC_DIR/$name.c")
done
C_FILES+=(
  "$CD_DIR/i_oplmusic.c"
  "$CD_DIR/midifile.c"
  "$CD_DIR/mus2mid.c"
  "$CD_DIR/opl/opl.c"
  "$CD_DIR/opl/opl3.c"
  "$CD_DIR/opl/opl_queue.c"
  "$ROOT/engine/opl_sync.c"
  "$ROOT/engine/platform_web.c"
  "$ROOT/engine/audio.c"
  "$ROOT/engine/audio_mixer.c"
  "$ROOT/engine/music.c"
)

# No SDL and no preloaded WAD. FEATURE_SOUND compiles the doomgeneric sound
# layer against the web sound/music modules in engine/. OPL music uses the
# vendored Chocolate Doom sources with a synchronous driver (engine/opl_sync.c).
# The host writes the WAD into MEMFS before calling ad_start().
"$EMCC" \
  -O2 \
  -DFEATURE_SOUND \
  -DAD_PLATFORM_WEB \
  -DDOOMGENERIC_RESX=320 \
  -DDOOMGENERIC_RESY=200 \
  -I"$CD_DIR" \
  -I"$CD_DIR/opl" \
  -I"$SRC_DIR" \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sENVIRONMENT=web,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=33554432 \
  -sSTACK_SIZE=1048576 \
  -sFILESYSTEM=1 \
  -sEXPORTED_FUNCTIONS='_ad_start,_ad_tick,_ad_framebuffer,_ad_marks,_ad_palette,_ad_key,_ad_mouse,_ad_state,_ad_status,_ad_message,_ad_audio_render,_ad_audio_reset,_malloc,_free' \
  -sEXPORTED_RUNTIME_METHODS='FS,stringToUTF8,lengthBytesUTF8,UTF8ToString,HEAPU8,HEAP32,HEAPU32' \
  -o "$OUT_DIR/doom.mjs" \
  "${C_FILES[@]}"
