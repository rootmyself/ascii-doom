// Web sound_module_t: loads DMX lumps from the WAD, feeds the C mixer and
// exposes mixed PCM through AD_AudioMix(). Music is mixed separately by
// engine/music.c through AD_MusicMix().
#include <stdio.h>
#include <string.h>

#include "doomtype.h"
#include "i_sound.h"
#include "i_system.h"
#include "w_wad.h"
#include "z_zone.h"

#include "audio.h"
#include "audio_mixer.h"

// i_sound.c binds these under FEATURE_SOUND. The web mixer never uses
// libsamplerate; keep the variables defined so the engine links.
int use_libsamplerate = 0;
float libsamplerate_scale = 0.65f;

static ad_mixer_t g_mixer;
static boolean g_use_sfx_prefix = true;

static int AD_GetSfxLumpNum(sfxinfo_t *sfxinfo)
{
    char name[16];

    if (sfxinfo == NULL)
        return -1;
    while (sfxinfo->link != NULL)
        sfxinfo = sfxinfo->link;
    if (g_use_sfx_prefix)
        snprintf(name, sizeof(name), "ds%s", sfxinfo->name);
    else
        snprintf(name, sizeof(name), "%s", sfxinfo->name);
    return W_CheckNumForName(name);
}

static boolean AD_SoundInit(boolean use_sfx_prefix)
{
    g_use_sfx_prefix = use_sfx_prefix;
    AD_MixerReset(&g_mixer);
    return true;
}

static void AD_SoundShutdown(void)
{
    AD_MixerReset(&g_mixer);
}

static void AD_Update(void)
{
    // Voice lifetimes advance with the host's AD_AudioMix() calls, and
    // AD_MixerIsPlaying() reports finished voices so S_UpdateSounds frees them.
}

static void AD_UpdateSoundParams(int channel, int vol, int sep)
{
    AD_MixerSetParams(&g_mixer, channel, vol, sep);
}

static int AD_StartSound(sfxinfo_t *sfxinfo, int channel, int vol, int sep)
{
    int lumpnum;
    int length;
    const unsigned char *lump;

    if (channel < 0 || channel >= AD_MIXER_MAX_CHANNELS)
        return -1;
    if (sfxinfo == NULL)
    {
        AD_MixerStop(&g_mixer, channel);
        return -1;
    }

    lumpnum = sfxinfo->lumpnum;
    if (lumpnum < 0)
        lumpnum = AD_GetSfxLumpNum(sfxinfo);
    if (lumpnum < 0 || (unsigned int)lumpnum >= numlumps)
    {
        AD_MixerStop(&g_mixer, channel);
        return -1;
    }

    length = W_LumpLength((unsigned int)lumpnum);
    if (length < 8)
    {
        AD_MixerStop(&g_mixer, channel);
        return -1;
    }
    lump = (const unsigned char *)W_CacheLumpNum(lumpnum, PU_CACHE);
    if (lump == NULL)
    {
        AD_MixerStop(&g_mixer, channel);
        return -1;
    }
    if (AD_MixerStartDmx(&g_mixer, channel, lump, (size_t)length, vol, sep) != 0)
        return -1;
    return channel;
}

static void AD_StopSound(int channel)
{
    AD_MixerStop(&g_mixer, channel);
}

static boolean AD_SoundIsPlaying(int channel)
{
    return AD_MixerIsPlaying(&g_mixer, channel) ? true : false;
}

static void AD_CacheSounds(sfxinfo_t *sounds, int num_sounds)
{
    (void)sounds;
    (void)num_sounds;
}

static snddevice_t AD_sound_devices[] =
{
    SNDDEVICE_SB,
};

sound_module_t DG_sound_module =
{
    AD_sound_devices,
    (int)(sizeof(AD_sound_devices) / sizeof(AD_sound_devices[0])),
    AD_SoundInit,
    AD_SoundShutdown,
    AD_GetSfxLumpNum,
    AD_Update,
    AD_UpdateSoundParams,
    AD_StartSound,
    AD_StopSound,
    AD_SoundIsPlaying,
    AD_CacheSounds,
};

void AD_AudioMix(int16_t *out, int frames)
{
    AD_MixerMix(&g_mixer, out, frames);
    AD_MusicMix(out, frames);
}

void AD_AudioReset(void)
{
    AD_MixerReset(&g_mixer);
    AD_MusicReset();
}
