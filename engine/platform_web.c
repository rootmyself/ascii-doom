// Web/Node platform layer for doomgeneric.
// The host owns the clock and calls ad_tick() once per engine tic.
// Game logic, rendering and WAD loading remain in vendor/doomgeneric.
//
// Lifecycle: one ad_start() per module instance. Create a new module instance
// for each new game; a second ad_start() on the same instance is refused.
// ad_status()/ad_tick() return codes:
//   0 running, 1 quit, 2 error, 3 not started, 4 ad_start refused (already used).
//
// Memory: the module is built with ALLOW_MEMORY_GROWTH, so any call that can
// allocate may grow memory and detach previously created typed-array views.
// After every call that can allocate, re-derive views from the module's
// current HEAPU8 (and HEAP32/HEAPU32) before reading pointers returned here.
//
// Input convention:
//   ad_key(pressed, doomkey): buttons/keys have per-key FIFO queues with a
//   global arrival sequence. Per tic at most one transition per key is
//   delivered; other keys keep draining, and later transitions of a held-back
//   key stay behind it. A press+release between two host calls stays pressed
//   for one game tic.
//   ad_mouse(buttons, dx, dy): buttons is a bitmask (bit 0 = left/fire),
//   dx > 0 is right, dy > 0 is down on screen (so dy < 0 moves forward).
//   Motion accumulates without loss; button transitions are queued per button
//   (release+press while held yields two edges), at most one per button per
//   tic, in at most one ev_mouse per tic.
//   While a screen wipe is running, each key/button's pending transitions
//   collapse to at most one tap plus its final up/down state so a wipe cannot
//   build a multi-second input backlog. Outside wipes nothing is collapsed.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <setjmp.h>
#include <emscripten.h>

#include "doomgeneric.h"
#include "doomdef.h"
#include "doomkeys.h"
#include "doomstat.h"
#include "d_event.h"
#include "d_loop.h"
#include "i_video.h"
#include "p_mobj.h"
#include "audio.h"

// Patched into vendor/doomgeneric/d_main.c for the incremental screen wipe.
boolean D_WipeInProgress(void);
boolean D_WipeTick(void);

// Read-only input state helpers added to vendor/doomgeneric/g_game.c.
boolean G_IsKeyDown(int key);
int G_KeyDownCount(void);
unsigned int G_KeyDownChecksum(void);
unsigned int G_GetMouseButtonsMask(void);

// Host notification hooks called from vendor/doomgeneric/i_system.c.
void AD_ReportQuit(void);
void AD_ReportError(const char *message);

// ---------------------------------------------------------------------------
// Host event / status state

enum {
    AD_STATUS_RUNNING = 0,
    AD_STATUS_QUIT = 1,
    AD_STATUS_ERROR = 2,
    AD_STATUS_NOT_STARTED = 3,
    AD_STATUS_START_REFUSED = 4
};

static int g_status = AD_STATUS_NOT_STARTED;
static int g_started = 0;
static int g_start_attempted = 0;
static char g_message[512];
static jmp_buf g_jump;
static int g_jump_active = 0;

// Virtual clock: one engine tic is 1000/35 ms. Keeping the count in tics and
// converting on read avoids cumulative rounding drift.
static uint64_t g_clock_ticks = 0;

static int s_argc = 0;
static char **s_argv = NULL;

// ---------------------------------------------------------------------------
// Per-key and per-mouse-button transition queues.
//
// Events are stored per source with a shared, monotonic sequence number so
// different key-downs keep their relative arrival order while each key's own
// order is FIFO. During a wipe, queues are collapsed in place to at most one
// tap plus the final up/down state (at most 3 transitions per source).

#define AD_NUM_KEYS 256
#define AD_NUM_MOUSE_BUTTONS 8

typedef struct {
    uint32_t seq;
    uint8_t pressed;
} ad_transition_t;

typedef struct {
    ad_transition_t *items;
    size_t cap;
    size_t head;
    size_t count;
} ad_transition_queue_t;

static ad_transition_queue_t g_key_queues[AD_NUM_KEYS];
static uint8_t g_key_engine_state[AD_NUM_KEYS];
static uint8_t g_key_delivered_tic[AD_NUM_KEYS];
static size_t g_key_pending_total = 0;
static uint32_t g_next_seq = 1;

static ad_transition_queue_t g_mouse_queues[AD_NUM_MOUSE_BUTTONS];
static uint8_t g_mouse_engine_state[AD_NUM_MOUSE_BUTTONS];
static uint8_t g_mouse_host_state = 0;
static size_t g_mouse_pending_total = 0;
static int g_mouse_pending_dx = 0;
static int g_mouse_pending_dy = 0;

static ad_transition_t tq_peek(const ad_transition_queue_t *q)
{
    return q->items[q->head];
}

static void tq_pop(ad_transition_queue_t *q)
{
    q->head = (q->head + 1) % q->cap;
    q->count--;
    if (q->count == 0)
        q->head = 0;
}

static int tq_push(ad_transition_queue_t *q, uint32_t seq, uint8_t pressed)
{
    if (q->count == q->cap)
    {
        size_t new_cap = q->cap ? q->cap * 2 : 16;
        ad_transition_t *fresh = (ad_transition_t *)malloc(new_cap * sizeof(ad_transition_t));
        size_t i;
        if (fresh == NULL)
            return -1;
        for (i = 0; i < q->count; ++i)
            fresh[i] = q->items[(q->head + i) % q->cap];
        free(q->items);
        q->items = fresh;
        q->cap = new_cap;
        q->head = 0;
    }
    q->items[(q->head + q->count) % q->cap].seq = seq;
    q->items[(q->head + q->count) % q->cap].pressed = pressed;
    q->count++;
    return 0;
}

// Collapse a queue relative to the engine's current state: keep the final
// state and at most one tap (press+release or release+press cycle).
static void tq_collapse(ad_transition_queue_t *q, uint8_t current_state, size_t *total)
{
    size_t old_count = q->count;
    size_t i;
    uint8_t sim = current_state;
    ad_transition_t t0 = {0, 0}, t1 = {0, 0}, tlast = {0, 0};
    ad_transition_t keep[3];
    int transitions = 0;
    int nkeep = 0;

    if (old_count == 0)
        return;

    for (i = 0; i < old_count; ++i)
    {
        ad_transition_t ev = q->items[(q->head + i) % q->cap];
        if (ev.pressed == sim)
            continue;
        sim = ev.pressed;
        if (transitions == 0)
            t0 = ev;
        else if (transitions == 1)
            t1 = ev;
        tlast = ev;
        transitions++;
    }

    if (transitions == 1)
    {
        keep[nkeep++] = t0;
    }
    else if (transitions >= 2)
    {
        keep[nkeep++] = t0;
        keep[nkeep++] = t1;
        if ((transitions & 1) != 0)
            keep[nkeep++] = tlast;
    }

    *total -= old_count;
    q->head = 0;
    q->count = 0;
    for (i = 0; i < (size_t)nkeep; ++i)
    {
        if (tq_push(q, keep[i].seq, keep[i].pressed) != 0)
            break;
    }
    *total += q->count;
}

static void collapse_key(int key)
{
    tq_collapse(&g_key_queues[key], g_key_engine_state[key], &g_key_pending_total);
}

static void collapse_mouse_button(int button)
{
    tq_collapse(&g_mouse_queues[button], g_mouse_engine_state[button],
                &g_mouse_pending_total);
}

static void collapse_all_inputs(void)
{
    int i;
    for (i = 0; i < AD_NUM_KEYS; ++i)
        collapse_key(i);
    for (i = 0; i < AD_NUM_MOUSE_BUTTONS; ++i)
        collapse_mouse_button(i);
}

static void sync_engine_input_state(void)
{
    unsigned int mouse_mask = G_GetMouseButtonsMask();
    int i;
    for (i = 0; i < AD_NUM_KEYS; ++i)
        g_key_engine_state[i] = G_IsKeyDown(i) ? 1 : 0;
    for (i = 0; i < AD_NUM_MOUSE_BUTTONS; ++i)
        g_mouse_engine_state[i] = (mouse_mask & (1u << i)) ? 1 : 0;
}

static int key_push_transition(int key, int pressed)
{
    if (tq_push(&g_key_queues[key], g_next_seq++, (uint8_t)(pressed ? 1 : 0)) != 0)
        return -1;
    g_key_pending_total++;
    return 0;
}

static int mouse_push_transition(int button, uint8_t pressed)
{
    if (tq_push(&g_mouse_queues[button], g_next_seq++, pressed) != 0)
        return -1;
    g_mouse_pending_total++;
    return 0;
}

// ---------------------------------------------------------------------------
// doomgeneric platform callbacks

void DG_Init(void)
{
    // One TryRunTics() == one game tic; the host controls pacing.
    singletics = true;
}

void DG_DrawFrame(void)
{
    // The host reads I_VideoBuffer (palette indices) directly via ad_framebuffer().
}

void DG_SleepMs(uint32_t ms)
{
    // Virtual time never advances while sleeping; never spin or block.
    (void)ms;
}

uint32_t DG_GetTicksMs(void)
{
    return (uint32_t)((g_clock_ticks * 1000ULL) / 35ULL);
}

// Called once per engine tic from I_GetEvent() (vendor/doomgeneric/i_input.c).
void DG_BeginTic(void)
{
    memset(g_key_delivered_tic, 0, sizeof(g_key_delivered_tic));
}

// Deliver at most one transition per key this tic. Keys whose head transition
// was already delivered are skipped so other keys keep draining; their later
// transitions stay queued behind the head, preserving per-key order.
// Among deliverable keys the earliest arrival sequence goes first.
int DG_GetKey(int *pressed, unsigned char *key)
{
    int k;
    int best_key = -1;
    uint32_t best_seq = 0;
    ad_transition_queue_t *q;
    ad_transition_t ev;

    if (g_key_pending_total == 0)
        return 0;

    for (k = 0; k < AD_NUM_KEYS; ++k)
    {
        if (g_key_delivered_tic[k])
            continue;
        q = &g_key_queues[k];
        if (q->count == 0)
            continue;
        if (best_key < 0 || q->items[q->head].seq < best_seq)
        {
            best_key = k;
            best_seq = q->items[q->head].seq;
        }
    }

    if (best_key < 0)
        return 0;

    q = &g_key_queues[best_key];
    ev = tq_peek(q);
    tq_pop(q);
    g_key_pending_total--;
    g_key_delivered_tic[best_key] = 1;
    g_key_engine_state[best_key] = ev.pressed;
    *pressed = ev.pressed;
    *key = (unsigned char)best_key;
    return 1;
}

// Returns at most one accumulated ev_mouse per engine tic. Each mouse button
// advances at most one queued transition per tic (ordered edges), while
// motion is accumulated and sent with the next event without loss.
// Screen convention: dx > 0 is right, dy > 0 is down, so ev_mouse data3
// (vertical look/move) is -dy.
int DG_GetMouse(int *buttons, int *dx, int *dy)
{
    int b;
    int any_transition = 0;
    unsigned char mask = 0;

    if (g_mouse_pending_total == 0
        && g_mouse_pending_dx == 0 && g_mouse_pending_dy == 0)
        return 0;

    for (b = 0; b < AD_NUM_MOUSE_BUTTONS; ++b)
    {
        if (g_mouse_queues[b].count > 0)
        {
            ad_transition_t ev = tq_peek(&g_mouse_queues[b]);
            tq_pop(&g_mouse_queues[b]);
            g_mouse_pending_total--;
            g_mouse_engine_state[b] = ev.pressed;
            any_transition = 1;
        }
    }

    if (!any_transition && g_mouse_pending_dx == 0 && g_mouse_pending_dy == 0)
        return 0;

    for (b = 0; b < AD_NUM_MOUSE_BUTTONS; ++b)
    {
        if (g_mouse_engine_state[b])
            mask |= (unsigned char)(1u << b);
    }

    *buttons = mask;
    *dx = g_mouse_pending_dx;
    *dy = -g_mouse_pending_dy;
    g_mouse_pending_dx = 0;
    g_mouse_pending_dy = 0;
    return 1;
}

void DG_SetWindowTitle(const char *title)
{
    (void)title;
}

// ---------------------------------------------------------------------------
// Engine -> host event reporting

// Record the quit event and leave the engine frame. With no active host
// boundary to jump to there is no safe way to continue, so trap.
__attribute__((noreturn)) void AD_ReportQuit(void)
{
    g_status = AD_STATUS_QUIT;
    g_started = 0;
    snprintf(g_message, sizeof(g_message), "quit requested");
    if (g_jump_active)
    {
        g_jump_active = 0;
        longjmp(g_jump, 1);
    }
    __builtin_trap();
}

__attribute__((noreturn)) void AD_ReportError(const char *message)
{
    g_status = AD_STATUS_ERROR;
    g_started = 0;
    snprintf(g_message, sizeof(g_message), "%s", message ? message : "unknown error");
    if (g_jump_active)
    {
        g_jump_active = 0;
        longjmp(g_jump, 1);
    }
    __builtin_trap();
}

// ---------------------------------------------------------------------------
// Exported host API (all prefixed ad_)

// ad_start(argc, argv): initialize and run engine startup once per module
// instance. Returns 0 on success, 2 on engine error (see ad_message()), or 4
// if this module instance already attempted a start. A new game requires a
// new module instance. May allocate; re-derive WASM memory views afterwards.
EMSCRIPTEN_KEEPALIVE
int ad_start(int argc, char **argv)
{
    int i;

    if (g_start_attempted)
        return AD_STATUS_START_REFUSED;
    g_start_attempted = 1;

    g_status = AD_STATUS_RUNNING;
    g_message[0] = '\0';
    g_started = 0;
    g_clock_ticks = 0;
    memset(g_key_queues, 0, sizeof(g_key_queues));
    memset(g_key_engine_state, 0, sizeof(g_key_engine_state));
    memset(g_key_delivered_tic, 0, sizeof(g_key_delivered_tic));
    g_key_pending_total = 0;
    g_next_seq = 1;
    memset(g_mouse_queues, 0, sizeof(g_mouse_queues));
    memset(g_mouse_engine_state, 0, sizeof(g_mouse_engine_state));
    g_mouse_host_state = 0;
    g_mouse_pending_total = 0;
    g_mouse_pending_dx = 0;
    g_mouse_pending_dy = 0;

    if (setjmp(g_jump))
        return g_status;
    g_jump_active = 1;

    // Copy argv so the host can free its temporary WASM allocations.
    if (argc < 1)
        argc = 1;
    s_argc = argc;
    s_argv = (char **)malloc((size_t)(argc + 1) * sizeof(char *));
    if (s_argv == NULL)
    {
        AD_ReportError("out of memory allocating argv");
    }
    for (i = 0; i < argc; ++i)
    {
        const char *src = (argv != NULL && i < argc && argv[i] != NULL) ? argv[i] : "doom";
        s_argv[i] = strdup(src);
        if (s_argv[i] == NULL)
        {
            AD_ReportError("out of memory copying argv");
        }
    }
    s_argv[argc] = NULL;

    doomgeneric_Create(s_argc, s_argv);
    g_jump_active = 0;
    if (g_status == AD_STATUS_RUNNING)
    {
        g_started = 1;
        if (D_WipeInProgress())
        {
            sync_engine_input_state();
            collapse_all_inputs();
        }
    }
    return g_status;
}

// ad_tick(): advance one engine tic (or one wipe step, with game tics frozen).
// Returns 0 while running, 1 after quit, 2 after error, 3 before ad_start.
// May allocate (memory growth); re-derive WASM memory views afterwards.
EMSCRIPTEN_KEEPALIVE
int ad_tick(void)
{
    if (g_status != AD_STATUS_RUNNING)
        return g_status;
    if (!g_started)
        return AD_STATUS_NOT_STARTED;

    // Advance the virtual clock exactly one tic per host call.
    g_clock_ticks++;

    if (setjmp(g_jump))
        return g_status;
    g_jump_active = 1;

    if (D_WipeInProgress())
    {
        // Game tics are frozen during a wipe (as in the original loop).
        collapse_all_inputs();
        D_WipeTick();
        if (D_WipeInProgress())
        {
            sync_engine_input_state();
            collapse_all_inputs();
        }
    }
    else
    {
        doomgeneric_Tick();
        if (D_WipeInProgress())
        {
            // A wipe just started (e.g., a level load may have cleared the
            // engine's key/mouse state); resync before collapsing input.
            sync_engine_input_state();
            collapse_all_inputs();
        }
    }

    g_jump_active = 0;
    return g_status;
}

// ad_framebuffer(): pointer to the 320x200 palette-indexed I_VideoBuffer,
// or NULL before start/after quit or error. Re-derive the heap view from the
// module's current HEAPU8 before reading; memory growth detaches old views.
EMSCRIPTEN_KEEPALIVE
unsigned char *ad_framebuffer(void)
{
    if (!g_started)
        return NULL;
    return I_VideoBuffer;
}

// ad_marks(): one byte per framebuffer pixel saying what the pixel shows, or
// NULL when ad_framebuffer() is. Layout: ad_markbuffer in r_draw.c.
extern unsigned char ad_markbuffer[];

EMSCRIPTEN_KEEPALIVE
unsigned char *ad_marks(void)
{
    if (!g_started)
        return NULL;
    return ad_markbuffer;
}

// ad_palette(): pointer to 256 RGBA entries (1024 bytes) for the active
// palette including gamma and damage/pickup tints. Re-derive the heap view
// from the module's current HEAPU8 before reading; growth detaches old views.
EMSCRIPTEN_KEEPALIVE
unsigned char *ad_palette(void)
{
    static unsigned char palette[256 * 4];
    if (!g_started)
        memset(palette, 0, sizeof(palette));
    else
        I_GetPaletteRGBA(palette);
    return palette;
}

// ad_key(pressed, doomkey): append a key transition to the per-key FIFO.
// Returns 0 on success, -1 for an invalid key, allocation failure, or when
// the engine is not running. Events are never dropped; during a wipe each
// key's pending queue is collapsed to at most one tap + final state.
EMSCRIPTEN_KEEPALIVE
int ad_key(int pressed, int doomkey)
{
    if (!g_started || g_status != AD_STATUS_RUNNING)
        return -1;
    if (doomkey < 0 || doomkey > 255)
        return -1;
    if (key_push_transition(doomkey, pressed) != 0)
        return -1;
    if (D_WipeInProgress())
        collapse_key(doomkey);
    return 0;
}

// Mouse convention: buttons is a bitmask (bit 0 = left/fire), dx > 0 is right,
// dy > 0 is down on screen. Motion accumulates without loss and is delivered
// with at most one ev_mouse per tic. Button edges are queued per button, so
// release+press while held yields a release edge then a press edge on
// successive tics. During a wipe each button's pending edges collapse to at
// most one tap + final state.
// Calls do not run engine code. Views derived from WASM memory must be
// re-read after any call that may allocate (memory growth detaches them).
EMSCRIPTEN_KEEPALIVE
void ad_mouse(int buttons, int dx, int dy)
{
    unsigned char mask;
    unsigned char changed;
    int b;

    if (!g_started || g_status != AD_STATUS_RUNNING)
        return;

    mask = (unsigned char)(buttons & 0xff);
    changed = (unsigned char)(mask ^ g_mouse_host_state);
    g_mouse_host_state = mask;

    for (b = 0; b < AD_NUM_MOUSE_BUTTONS; ++b)
    {
        if (changed & (1u << b))
        {
            if (mouse_push_transition(b, (uint8_t)((mask >> b) & 1)) == 0
             && D_WipeInProgress())
            {
                collapse_mouse_button(b);
            }
        }
    }

    g_mouse_pending_dx += dx;
    g_mouse_pending_dy += dy;
}

// ad_state() layout (int32_t fields, read with HEAP32):
//  0 gamestate        1 episode         2 map             3 skill
//  4 leveltime        5 menuactive      6 demoplayback    7 wipe_in_progress
//  8 health           9 ready_weapon   10 bullets        11 player_x (fixed)
// 12 player_y (fixed) 13 player_angle (unsigned)
// 14 up_held          15 left_held      16 fire_held
// 17 key_down_count   18 key_down_checksum (sum of keycode+1 for each held key)
// 19 up_input         20 left_input     21 fire_input
// Fields 14-18 expose Doom's post-delivery gamekeydown state for host tests
// and diagnostics; checksum is 0 when no keys are held. Fields 19-21 expose
// the platform's last transition delivered to Doom events for those keys (it
// also changes where G_Responder ignores key-up, e.g. title screen).
// Re-derive the HEAP32 view from the module's current heap before reading;
// memory growth detaches old views.
#define AD_STATE_COUNT 22

EMSCRIPTEN_KEEPALIVE
const int32_t *ad_state(void)
{
    static int32_t state[AD_STATE_COUNT];
    int c;
    player_t *p;
    mobj_t *mo;

    memset(state, 0, sizeof(state));
    if (!g_started)
        return state;

    c = consoleplayer;
    p = &players[c];
    mo = p->mo;
    state[0] = (int32_t)gamestate;
    state[1] = gameepisode;
    state[2] = gamemap;
    state[3] = (int32_t)gameskill;
    state[4] = leveltime;
    state[5] = menuactive ? 1 : 0;
    state[6] = demoplayback ? 1 : 0;
    state[7] = D_WipeInProgress() ? 1 : 0;
    state[8] = (mo != NULL) ? mo->health : p->health;
    state[9] = (int32_t)p->readyweapon;
    state[10] = p->ammo[am_clip];
    if (mo != NULL)
    {
        state[11] = mo->x;
        state[12] = mo->y;
        state[13] = (int32_t)mo->angle;
    }
    state[14] = G_IsKeyDown(KEY_UPARROW) ? 1 : 0;
    state[15] = G_IsKeyDown(KEY_LEFTARROW) ? 1 : 0;
    state[16] = G_IsKeyDown(KEY_FIRE) ? 1 : 0;
    state[17] = G_KeyDownCount();
    state[18] = (int32_t)G_KeyDownChecksum();
    state[19] = g_key_engine_state[KEY_UPARROW] ? 1 : 0;
    state[20] = g_key_engine_state[KEY_LEFTARROW] ? 1 : 0;
    state[21] = g_key_engine_state[KEY_FIRE] ? 1 : 0;
    return state;
}

// ad_audio_render(frames): mix frames (1..AD_AUDIO_MAX_FRAMES) of interleaved
// stereo signed 16-bit PCM at 44100 Hz into a static buffer and return its
// pointer, or NULL before start/after quit or for an invalid frame count.
// The buffer is overwritten on every call; copy it before the next call.
// Re-derive the HEAP16/HEAPU8 view afterwards because memory growth detaches
// old views. Music is mixed into the same buffer by engine/music.c.
static int16_t g_audio_pcm[AD_AUDIO_MAX_FRAMES * AD_AUDIO_CHANNELS];

EMSCRIPTEN_KEEPALIVE
int16_t *ad_audio_render(int frames)
{
    if (!g_started || g_status != AD_STATUS_RUNNING)
        return NULL;
    if (frames <= 0 || frames > AD_AUDIO_MAX_FRAMES)
        return NULL;
    AD_AudioMix(g_audio_pcm, frames);
    return g_audio_pcm;
}

// ad_audio_reset(): stop all SFX voices and discard buffered music output
// (used when the audio context is muted/suspended or the engine is replaced).
EMSCRIPTEN_KEEPALIVE
void ad_audio_reset(void)
{
    AD_AudioReset();
}

EMSCRIPTEN_KEEPALIVE
int ad_status(void)
{
    return g_status;
}

EMSCRIPTEN_KEEPALIVE
const char *ad_message(void)
{
    return g_message;
}
