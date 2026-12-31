// Stub music_module_t for FEATURE_SOUND and the C mixing hook for slice 2.
// Slice 1 ships SFX only; slice 2 replaces the stub below with an original
// style OPL FM player that mixes into the same stereo PCM buffer.
#include <stddef.h>
#include <stdint.h>

#include "doomtype.h"
#include "i_sound.h"

#include "audio.h"

static snddevice_t AD_music_devices[] =
{
    SNDDEVICE_SB,
};

static boolean AD_MusicInit(void)
{
    return true;
}

static void AD_MusicShutdown(void)
{
}

static void AD_SetMusicVolume(int volume)
{
    (void)volume;
}

static void AD_PauseMusic(void)
{
}

static void AD_ResumeMusic(void)
{
}

static void *AD_RegisterSong(void *data, int len)
{
    (void)data;
    (void)len;
    return NULL;
}

static void AD_UnRegisterSong(void *handle)
{
    (void)handle;
}

static void AD_PlaySong(void *handle, boolean looping)
{
    (void)handle;
    (void)looping;
}

static void AD_StopSong(void)
{
}

static boolean AD_MusicIsPlaying(void)
{
    return false;
}

static void AD_PollMusic(void)
{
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
    (void)out;
    (void)frames;
}

void AD_MusicReset(void)
{
}
