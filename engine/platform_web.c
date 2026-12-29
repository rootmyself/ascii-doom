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
//   ad_key(pressed, doomkey) appends to an ordered, growing key queue.
//   ad_mouse(buttons, dx, dy): buttons is a bitmask (bit 0 = left/fire),
//   dx > 0 is right, dy > 0 is down on screen (so dy < 0 moves forward).
//   Events are delivered in order without dropping; at most one accumulated
//   mouse event is delivered per tic, and a press+release between two host
//   calls stays pressed for one game tic.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <setjmp.h>
#include <emscripten.h>

#include "doomgeneric.h"
#include "doomdef.h"
#include "doomstat.h"
#include "d_event.h"
#include "d_loop.h"
#include "i_video.h"
#include "p_mobj.h"

// Patched into vendor/doomgeneric/d_main.c for the incremental screen wipe.
boolean D_WipeInProgress(void);
boolean D_WipeTick(void);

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
// Unbounded key queue (grows instead of overwriting unread events)

static unsigned short *g_key_queue = NULL;
static size_t g_key_cap = 0;
static size_t g_key_head = 0;
static size_t g_key_tail = 0;
static size_t g_key_count = 0;

static int key_queue_push(unsigned short value)
{
    if (g_key_count == g_key_cap)
    {
        size_t new_cap = g_key_cap ? g_key_cap * 2 : 1024;
        unsigned short *fresh = (unsigned short *)malloc(new_cap * sizeof(unsigned short));
        size_t i;
        if (fresh == NULL)
            return -1;
        for (i = 0; i < g_key_count; ++i)
            fresh[i] = g_key_queue[(g_key_head + i) % g_key_cap];
        free(g_key_queue);
        g_key_queue = fresh;
        g_key_cap = new_cap;
        g_key_head = 0;
        g_key_tail = g_key_count;
    }
    g_key_queue[g_key_tail] = value;
    g_key_tail = (g_key_tail + 1) % g_key_cap;
    g_key_count++;
    return 0;
}

// Keys whose key-down was delivered during the current engine tic. A key-up
// for one of these waits for the next tic so a press+release between two host
// ticks still holds the key for one full game tic.
static unsigned char g_key_down_delivered[256];

// Mouse state: host calls accumulate movement and latch presses; at most one
// ev_mouse is released per engine tic via DG_GetMouse.
static int g_mouse_pending_dx = 0;
static int g_mouse_pending_dy = 0;
static unsigned char g_mouse_held = 0;
static unsigned char g_mouse_pressed = 0;
static unsigned char g_mouse_delivered = 0;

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
    memset(g_key_down_delivered, 0, sizeof(g_key_down_delivered));
}

int DG_GetKey(int *pressed, unsigned char *key)
{
    unsigned short value;
    int is_pressed;
    unsigned char doomkey;

    if (g_key_count == 0)
        return 0;

    value = g_key_queue[g_key_head];
    is_pressed = value >> 8;
    doomkey = (unsigned char)(value & 0xff);

    // Defer a key-up to the next tic if its key-down was delivered this tic.
    if (!is_pressed && g_key_down_delivered[doomkey])
        return 0;

    g_key_head = (g_key_head + 1) % g_key_cap;
    g_key_count--;
    g_key_down_delivered[doomkey] = is_pressed ? 1 : 0;
    *pressed = is_pressed;
    *key = doomkey;
    return 1;
}

// Returns one accumulated ev_mouse per tic (or a release event when a
// between-tic click was already delivered). Screen convention: dx > 0 is
// right, dy > 0 is down, so ev_mouse data3 (vertical look/move) is -dy.
int DG_GetMouse(int *buttons, int *dx, int *dy)
{
    unsigned char target = (unsigned char)(g_mouse_held | g_mouse_pressed);

    if (g_mouse_pending_dx == 0 && g_mouse_pending_dy == 0
        && target == g_mouse_delivered && g_mouse_pressed == 0)
        return 0;

    *buttons = target;
    *dx = g_mouse_pending_dx;
    *dy = -g_mouse_pending_dy;
    g_mouse_delivered = target;
    g_mouse_pressed = 0;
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
    g_key_head = g_key_tail = g_key_count = 0;
    memset(g_key_down_delivered, 0, sizeof(g_key_down_delivered));
    g_mouse_pending_dx = 0;
    g_mouse_pending_dy = 0;
    g_mouse_held = 0;
    g_mouse_pressed = 0;
    g_mouse_delivered = 0;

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
        g_started = 1;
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
        D_WipeTick();
    }
    else
    {
        doomgeneric_Tick();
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

// ad_key(pressed, doomkey): append a key event to the ordered host queue.
// Returns 0 on success, -1 for an invalid key or when the engine is not
// running. Events are never dropped, including key-ups during a wipe.
EMSCRIPTEN_KEEPALIVE
int ad_key(int pressed, int doomkey)
{
    unsigned short value;
    if (!g_started || g_status != AD_STATUS_RUNNING)
        return -1;
    if (doomkey < 0 || doomkey > 255)
        return -1;
    value = (unsigned short)(((pressed ? 1 : 0) << 8) | doomkey);
    return key_queue_push(value);
}

// Mouse convention: buttons is a bitmask (bit 0 = left/fire), dx > 0 is right,
// dy > 0 is down on screen. Movement is accumulated and at most one ev_mouse
// is posted per tic; a press+release between two ticks is preserved as a
// one-tic press followed by a release event on the next tic.
// Calls do not run engine code. Views derived from WASM memory must be
// re-read after any call that may allocate (memory growth detaches them).
EMSCRIPTEN_KEEPALIVE
void ad_mouse(int buttons, int dx, int dy)
{
    unsigned char mask;
    if (!g_started || g_status != AD_STATUS_RUNNING)
        return;
    mask = (unsigned char)(buttons & 0xff);
    g_mouse_pressed |= (unsigned char)(mask & (unsigned char)~g_mouse_held);
    g_mouse_held = mask;
    g_mouse_pending_dx += dx;
    g_mouse_pending_dy += dy;
}

// ad_state() layout (int32_t fields, read with HEAP32):
//  0 gamestate        1 episode         2 map             3 skill
//  4 leveltime        5 menuactive      6 demoplayback    7 wipe_in_progress
//  8 health           9 ready_weapon   10 bullets        11 player_x (fixed)
// 12 player_y (fixed) 13 player_angle (unsigned)
// Re-derive the HEAP32 view from the module's current heap before reading;
// memory growth detaches old views.
#define AD_STATE_COUNT 14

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
    return state;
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
