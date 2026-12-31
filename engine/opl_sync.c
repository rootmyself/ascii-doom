// Synchronous OPL driver for the web/Node engine.
// Replaces Chocolate Doom's SDL/threaded OPL driver layer (opl_sdl.c and the
// OPL timer thread): register writes go straight into the Nuked OPL3
// emulator, and timer callbacks are advanced from the number of rendered
// samples in AD_OPL_SyncMix(). There are no threads, mutexes or SDL use, so
// playback is deterministic and can be driven from the host audio pump.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "opl.h"
#include "opl_internal.h"
#include "opl_queue.h"
#include "opl3.h"

#include "opl_sync.h"

// Scratch buffer for one OPL render slice; outputs are added into the host's
// stereo PCM buffer (or discarded when out is NULL).
#define AD_OPL_SCRATCH_FRAMES 2048

typedef struct
{
    unsigned int rate;        // Number of times the timer is advanced per sec.
    unsigned int enabled;     // Non-zero if timer is enabled.
    unsigned int value;       // Last value that was set.
    uint64_t expire_time;     // Calculated time that timer will expire.
} opl_sync_timer_t;

static opl3_chip opl_chip;
static int opl_opl3mode;
static int driver_initialized;

// Queue of callbacks waiting to be invoked, and emulated clock in us.
static opl_callback_queue_t *callback_queue;
static uint64_t current_time;
static uint64_t pause_offset;
static uint64_t time_remainder;
static int opl_sync_paused;
static unsigned int mixing_freq;

// Register number that was written.
static int register_num;

// Timers; the emulator itself does not handle OPL timer registers.
static opl_sync_timer_t timer1 = { 12500, 0, 0, 0 };
static opl_sync_timer_t timer2 = { 3125, 0, 0, 0 };

static int16_t mix_scratch[AD_OPL_SCRATCH_FRAMES * 2];

static void InvokeDueCallbacks(void)
{
    while (!opl_sync_paused && callback_queue != NULL
        && !OPL_Queue_IsEmpty(callback_queue)
        && current_time >= OPL_Queue_Peek(callback_queue) + pause_offset)
    {
        opl_callback_t callback;
        void *callback_data;

        if (!OPL_Queue_Pop(callback_queue, &callback, &callback_data))
        {
            break;
        }
        if (callback != NULL)
        {
            callback(callback_data);
        }
    }
}

// Advance emulated time by the given number of samples. Time is converted
// with a remainder so long songs do not drift against the sample clock.
static void AdvanceTime(unsigned int nsamples)
{
    uint64_t total;
    uint64_t us;

    if (mixing_freq == 0)
    {
        return;
    }
    total = time_remainder + (uint64_t)nsamples * OPL_SECOND;
    us = total / mixing_freq;
    time_remainder = total % mixing_freq;
    current_time += us;
    if (opl_sync_paused)
    {
        // Same as Chocolate Doom's SDL driver: while paused, current_time and
        // pause_offset move together so pending callbacks keep their relative
        // distance.
        pause_offset += us;
    }
    InvokeDueCallbacks();
}

static void OPL_Sync_CalculateEndTime(opl_sync_timer_t *timer)
{
    int tics;

    if (timer->enabled)
    {
        tics = 0x100 - (int)timer->value;
        timer->expire_time = current_time
                           + ((uint64_t)tics * OPL_SECOND) / timer->rate;
    }
}

static void WriteRegister(unsigned int reg_num, unsigned int value)
{
    switch (reg_num)
    {
        case OPL_REG_TIMER1:
            timer1.value = value;
            OPL_Sync_CalculateEndTime(&timer1);
            break;

        case OPL_REG_TIMER2:
            timer2.value = value;
            OPL_Sync_CalculateEndTime(&timer2);
            break;

        case OPL_REG_TIMER_CTRL:
            if (value & 0x80)
            {
                timer1.enabled = 0;
                timer2.enabled = 0;
            }
            else
            {
                if ((value & 0x40) == 0)
                {
                    timer1.enabled = (value & 0x01) != 0;
                    OPL_Sync_CalculateEndTime(&timer1);
                }

                if ((value & 0x20) == 0)
                {
                    timer2.enabled = (value & 0x02) != 0;
                    OPL_Sync_CalculateEndTime(&timer2);
                }
            }
            break;

        case OPL_REG_NEW:
            opl_opl3mode = value & 0x01;
            /* fall through */

        default:
            OPL3_WriteRegBuffered(&opl_chip, (uint16_t)reg_num, (uint8_t)value);
            break;
    }
}

static int OPL_Sync_Init(unsigned int port_base)
{
    (void)port_base;

    if (driver_initialized)
    {
        return 1;
    }

    mixing_freq = opl_sample_rate != 0 ? opl_sample_rate : 44100;
    callback_queue = OPL_Queue_Create();
    if (callback_queue == NULL)
    {
        return 0;
    }

    opl_opl3mode = 0;
    opl_sync_paused = 0;
    pause_offset = 0;
    current_time = 0;
    time_remainder = 0;
    register_num = 0;
    timer1.rate = 12500;
    timer1.enabled = 0;
    timer1.value = 0;
    timer1.expire_time = 0;
    timer2.rate = 3125;
    timer2.enabled = 0;
    timer2.value = 0;
    timer2.expire_time = 0;

    OPL3_Reset(&opl_chip, mixing_freq);
    driver_initialized = 1;
    return 1;
}

static void OPL_Sync_Shutdown(void)
{
    if (callback_queue != NULL)
    {
        OPL_Queue_Destroy(callback_queue);
        callback_queue = NULL;
    }
    driver_initialized = 0;
    opl_sync_paused = 0;
    current_time = 0;
    pause_offset = 0;
    time_remainder = 0;
}

static unsigned int OPL_Sync_PortRead(opl_port_t port)
{
    unsigned int result = 0;

    if (port == OPL_REGISTER_PORT_OPL3)
    {
        return 0xff;
    }

    if (timer1.enabled && current_time > timer1.expire_time)
    {
        result |= 0x80;   // Either have expired
        result |= 0x40;   // Timer 1 has expired
    }

    if (timer2.enabled && current_time > timer2.expire_time)
    {
        result |= 0x80;   // Either have expired
        result |= 0x20;   // Timer 2 has expired
    }

    return result;
}

static void OPL_Sync_PortWrite(opl_port_t port, unsigned int value)
{
    if (port == OPL_REGISTER_PORT)
    {
        register_num = (int)value;
    }
    else if (port == OPL_REGISTER_PORT_OPL3)
    {
        register_num = (int)(value | 0x100);
    }
    else if (port == OPL_DATA_PORT)
    {
        WriteRegister((unsigned int)register_num, value);
    }
}

static void OPL_Sync_SetCallback(uint64_t us, opl_callback_t callback,
                                 void *data)
{
    if (callback_queue == NULL)
    {
        return;
    }
    OPL_Queue_Push(callback_queue, callback, data,
                   current_time - pause_offset + us);
}

static void OPL_Sync_ClearCallbacks(void)
{
    if (callback_queue != NULL)
    {
        OPL_Queue_Clear(callback_queue);
    }
}

static void OPL_Sync_Lock(void)
{
    // Single-threaded synchronous driver: callbacks only run inside
    // AD_OPL_SyncMix(), never concurrently with control calls.
}

static void OPL_Sync_Unlock(void)
{
}

static void OPL_Sync_SetPaused(int paused)
{
    opl_sync_paused = paused != 0;
}

static void OPL_Sync_AdjustCallbacks(float factor)
{
    if (callback_queue != NULL && factor > 0.0f)
    {
        OPL_Queue_AdjustCallbacks(callback_queue, current_time, factor);
    }
}

static void OPL_Sync_Delay(uint64_t us)
{
    if (!driver_initialized)
    {
        return;
    }
    current_time += us;
    if (opl_sync_paused)
    {
        pause_offset += us;
    }
    InvokeDueCallbacks();
}

opl_driver_t opl_sync_driver =
{
    "sync",
    OPL_Sync_Init,
    OPL_Sync_Shutdown,
    OPL_Sync_PortRead,
    OPL_Sync_PortWrite,
    OPL_Sync_SetCallback,
    OPL_Sync_ClearCallbacks,
    OPL_Sync_Lock,
    OPL_Sync_Unlock,
    OPL_Sync_SetPaused,
    OPL_Sync_AdjustCallbacks,
    OPL_Sync_Delay,
};

// Render `frames` samples, adding them into out when out is non-NULL.
static void MixPart(int16_t *out, int frames)
{
    int filled = 0;

    if (!driver_initialized || frames <= 0)
    {
        return;
    }

    while (filled < frames)
    {
        uint64_t nsamples;
        int remaining = frames - filled;

        InvokeDueCallbacks();

        if (opl_sync_paused || OPL_Queue_IsEmpty(callback_queue))
        {
            nsamples = (uint64_t)remaining;
        }
        else
        {
            uint64_t deadline = OPL_Queue_Peek(callback_queue) + pause_offset;
            uint64_t diff = deadline > current_time
                          ? deadline - current_time : 0;
            // Avoid overflow in diff * mixing_freq: if the deadline is past
            // the end of this part, render the rest in one go.
            uint64_t part_us = ((uint64_t)remaining * OPL_SECOND)
                             / mixing_freq + 1;

            if (diff >= part_us)
            {
                nsamples = (uint64_t)remaining;
            }
            else
            {
                nsamples = (diff * mixing_freq) / OPL_SECOND;
                if (nsamples == 0)
                {
                    nsamples = 1;
                }
                if (nsamples > (uint64_t)remaining)
                {
                    nsamples = (uint64_t)remaining;
                }
            }
        }

        if (nsamples > 0)
        {
            OPL3_GenerateStream(&opl_chip, mix_scratch, (uint32_t)nsamples);
            if (out != NULL)
            {
                int16_t *dst = out + filled * 2;
                uint32_t count = (uint32_t)nsamples * 2;
                uint32_t i;

                for (i = 0; i < count; ++i)
                {
                    int32_t sum = (int32_t)dst[i] + (int32_t)mix_scratch[i];
                    if (sum > 32767)
                    {
                        sum = 32767;
                    }
                    else if (sum < -32768)
                    {
                        sum = -32768;
                    }
                    dst[i] = (int16_t)sum;
                }
            }
        }

        AdvanceTime((unsigned int)nsamples);
        filled += (int)nsamples;
    }
}

void AD_OPL_SyncMix(int16_t *out, int frames)
{
    int done = 0;

    if (!driver_initialized || frames <= 0)
    {
        return;
    }

    while (done < frames)
    {
        int part = frames - done;

        if (part > AD_OPL_SCRATCH_FRAMES)
        {
            part = AD_OPL_SCRATCH_FRAMES;
        }
        MixPart(out != NULL ? out + done * 2 : NULL, part);
        done += part;
    }
}
