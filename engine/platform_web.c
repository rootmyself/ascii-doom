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

int DG_GetKey(int *pressed, unsigned char *key)
{
    unsigned short value;
    if (g_key_count == 0)
        return 0;
    value = g_key_queue[g_key_head];
    g_key_head = (g_key_head + 1) % g_key_cap;
    g_key_count--;
    *pressed = value >> 8;
    *key = (unsigned char)(value & 0xff);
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

EMSCRIPTEN_KEEPALIVE
void ad_mouse(int buttons, int dx, int dy)
{
    event_t ev;
    memset(&ev, 0, sizeof(ev));
    ev.type = ev_mouse;
    ev.data1 = buttons;
    ev.data2 = dx;
    ev.data3 = -dy;
    D_PostEvent(&ev);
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
