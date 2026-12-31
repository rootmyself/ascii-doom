// OPL FM music for FEATURE_SOUND, built on Chocolate Doom's i_oplmusic.c
// (vendor/chocolate-doom) and the synchronous driver in engine/opl_sync.c.
// The music module renders directly into the host PCM buffer after SFX
// mixing; no music thread or PCM ring buffer is used.
#include <stddef.h>
#include <stdint.h>

#include "doomtype.h"
#include "i_sound.h"

#include "audio.h"
#include "opl_sync.h"

// music_module_t for the vendored OPL implementation (i_oplmusic.c).
extern music_module_t music_opl_module;

static snddevice_t AD_music_devices[] =
{
    SNDDEVICE_SB,
};

static boolean g_music_initialized = false;
static boolean g_music_paused = false;
static int g_music_volume = 0;

static boolean AD_MusicInit(void)
{
    g_music_paused = false;
    g_music_initialized = music_opl_module.Init() ? true : false;
    return g_music_initialized;
}

static void AD_MusicShutdown(void)
{
    if (g_music_initialized)
    {
        music_opl_module.Shutdown();
    }
    g_music_initialized = false;
    g_music_paused = false;
}

static void AD_SetMusicVolume(int volume)
{
    if (volume < 0)
    {
        volume = 0;
    }
    else if (volume > 127)
    {
        volume = 127;
    }
    g_music_volume = volume;
    if (g_music_initialized)
    {
        music_opl_module.SetMusicVolume(volume);
    }
}

static void AD_PauseMusic(void)
{
    if (!g_music_initialized)
    {
        return;
    }
    g_music_paused = true;
    music_opl_module.PauseMusic();
}

static void AD_ResumeMusic(void)
{
    if (!g_music_initialized)
    {
        return;
    }
    g_music_paused = false;
    music_opl_module.ResumeMusic();
}

static void *AD_RegisterSong(void *data, int len)
{
    if (!g_music_initialized)
    {
        return NULL;
    }
    return music_opl_module.RegisterSong(data, len);
}

static void AD_UnRegisterSong(void *handle)
{
    if (!g_music_initialized)
    {
        return;
    }
    music_opl_module.UnRegisterSong(handle);
}

static void AD_PlaySong(void *handle, boolean looping)
{
    if (!g_music_initialized)
    {
        return;
    }
    // Playing a song always clears pause (matches vanilla DMX behavior).
    g_music_paused = false;
    music_opl_module.PlaySong(handle, looping);
}

static void AD_StopSong(void)
{
    if (!g_music_initialized)
    {
        return;
    }
    music_opl_module.StopSong();
}

static boolean AD_MusicIsPlaying(void)
{
    if (!g_music_initialized)
    {
        return false;
    }
    return music_opl_module.MusicIsPlaying();
}

static void AD_PollMusic(void)
{
    // Playback advances only when AD_MusicMix() renders samples.
}

music_module_t DG_music_module =
{
    AD_music_devices,
    (int)(sizeof(AD_music_devices) / sizeof(AD_music_devices[0])),
    AD_MusicInit,
    AD_MusicShutdown,
    AD_SetMusicVolume,
    AD_PauseMusic,
    AD_ResumeMusic,
    AD_RegisterSong,
    AD_UnRegisterSong,
    AD_PlaySong,
    AD_StopSong,
    AD_MusicIsPlaying,
    AD_PollMusic,
};

void AD_MusicMix(int16_t *out, int frames)
{
    if (out == NULL || frames <= 0)
    {
        return;
    }
    if (!g_music_initialized || g_music_paused
     || !music_opl_module.MusicIsPlaying())
    {
        return;
    }

    // Volume zero is exact silence, but still advance song time so turning
    // music back up resumes at the current position like vanilla Doom.
    AD_OPL_SyncMix(g_music_volume > 0 ? out : NULL, frames);
}

void AD_MusicReset(void)
{
    // Music is rendered on demand and keeps no buffered PCM, so discarding
    // output must not stop/rewind the song: mute and tab suspend call
    // AD_AudioReset() and expect music to continue after unmute.
}
