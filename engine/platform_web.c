// Web/Node platform layer for doomgeneric.
// The host owns the clock and calls ad_tick() once per engine tic.
// Game logic, rendering and WAD loading remain in vendor/doomgeneric.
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
    AD_STATUS_ERROR = 2
};

static int g_status = AD_STATUS_RUNNING;
static int g_started = 0;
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

void AD_ReportQuit(void)
{
    g_status = AD_STATUS_QUIT;
    snprintf(g_message, sizeof(g_message), "quit requested");
    if (g_jump_active)
    {
        g_jump_active = 0;
        longjmp(g_jump, 1);
    }
}

void AD_ReportError(const char *message)
{
    g_status = AD_STATUS_ERROR;
    snprintf(g_message, sizeof(g_message), "%s", message ? message : "unknown error");
    if (g_jump_active)
    {
        g_jump_active = 0;
        longjmp(g_jump, 1);
    }
}

// ---------------------------------------------------------------------------
// Exported host API (all prefixed ad_)

EMSCRIPTEN_KEEPALIVE
int ad_start(int argc, char **argv)
{
    int i;

    g_status = AD_STATUS_RUNNING;
    g_message[0] = '\0';
    g_started = 0;
    g_clock_ticks = 0;
    g_key_head = g_key_tail = g_key_count = 0;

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
        g_jump_active = 0;
        AD_ReportError("out of memory allocating argv");
        return g_status;
    }
    for (i = 0; i < argc; ++i)
    {
        const char *src = (argv != NULL && i < argc && argv[i] != NULL) ? argv[i] : "doom";
        s_argv[i] = strdup(src);
        if (s_argv[i] == NULL)
        {
            g_jump_active = 0;
            AD_ReportError("out of memory copying argv");
            return g_status;
        }
    }
    s_argv[argc] = NULL;

    doomgeneric_Create(s_argc, s_argv);
    g_jump_active = 0;
    if (g_status == AD_STATUS_RUNNING)
        g_started = 1;
    return g_status;
}

EMSCRIPTEN_KEEPALIVE
int ad_tick(void)
{
    if (!g_started || g_status != AD_STATUS_RUNNING)
        return g_status;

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

EMSCRIPTEN_KEEPALIVE
unsigned char *ad_framebuffer(void)
{
    return I_VideoBuffer;
}

EMSCRIPTEN_KEEPALIVE
unsigned char *ad_palette(void)
{
    static unsigned char palette[256 * 4];
    I_GetPaletteRGBA(palette);
    return palette;
}

EMSCRIPTEN_KEEPALIVE
int ad_key(int pressed, int doomkey)
{
    unsigned short value;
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
#define AD_STATE_COUNT 14

EMSCRIPTEN_KEEPALIVE
const int32_t *ad_state(void)
{
    static int32_t state[AD_STATE_COUNT];
    int c = consoleplayer;
    player_t *p = &players[c];
    mobj_t *mo = p->mo;

    memset(state, 0, sizeof(state));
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
