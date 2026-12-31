#include "audio_mixer.h"

#include <stdlib.h>
#include <string.h>

#define AD_DMX_FORMAT_PCM 3
#define AD_DMX_HEADER_SIZE 8
#define AD_MIN_RATE 1000
#define AD_MAX_RATE 48000

static int clamp_int(int value, int min, int max)
{
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

static int clamp16(int32_t value)
{
    if (value < -32768)
        return -32768;
    if (value > 32767)
        return 32767;
    return (int)value;
}

static void stop_channel(ad_mixer_channel_t *ch)
{
    ch->active = 0;
    ch->pos_q32 = 0;
}

void AD_MixerReset(ad_mixer_t *m)
{
    int i;

    if (m == NULL)
        return;
    for (i = 0; i < AD_MIXER_MAX_CHANNELS; ++i)
    {
        stop_channel(&m->channels[i]);
        m->channels[i].length = 0;
    }
}

void AD_MixerStop(ad_mixer_t *m, int channel)
{
    if (m == NULL || channel < 0 || channel >= AD_MIXER_MAX_CHANNELS)
        return;
    stop_channel(&m->channels[channel]);
}

void AD_MixerSetParams(ad_mixer_t *m, int channel, int vol, int sep)
{
    ad_mixer_channel_t *ch;

    if (m == NULL || channel < 0 || channel >= AD_MIXER_MAX_CHANNELS)
        return;
    ch = &m->channels[channel];
    ch->vol = clamp_int(vol, 0, AD_MIXER_VOLUME_MAX);
    ch->sep = clamp_int(sep, 0, AD_MIXER_SEP_MAX);
}

static int ensure_capacity(ad_mixer_channel_t *ch, size_t cap)
{
    uint8_t *fresh;

    if (ch->cap >= cap)
        return 0;
    fresh = (uint8_t *)realloc(ch->data, cap);
    if (fresh == NULL)
        return -1;
    ch->data = fresh;
    ch->cap = cap;
    return 0;
}

int AD_MixerStart(ad_mixer_t *m, int channel, const uint8_t *samples,
                  size_t length, uint32_t rate, int vol, int sep)
{
    ad_mixer_channel_t *ch;

    if (m == NULL || channel < 0 || channel >= AD_MIXER_MAX_CHANNELS)
        return -1;
    ch = &m->channels[channel];
    stop_channel(ch);

    if (samples == NULL || length == 0 || rate < AD_MIN_RATE
     || rate > AD_MAX_RATE)
        return -1;
    if (ensure_capacity(ch, length) != 0)
        return -1;

    memcpy(ch->data, samples, length);
    ch->length = length;
    ch->rate = rate;
    ch->step_q32 = ((uint64_t)rate << 32) / AD_MIXER_RATE;
    ch->pos_q32 = 0;
    ch->vol = clamp_int(vol, 0, AD_MIXER_VOLUME_MAX);
    ch->sep = clamp_int(sep, 0, AD_MIXER_SEP_MAX);
    ch->active = 1;
    return 0;
}

int AD_MixerStartDmx(ad_mixer_t *m, int channel, const uint8_t *lump,
                     size_t lump_len, int vol, int sep)
{
    uint16_t format;
    uint16_t rate;
    uint32_t count;

    if (m == NULL || channel < 0 || channel >= AD_MIXER_MAX_CHANNELS)
        return -1;
    stop_channel(&m->channels[channel]);

    if (lump == NULL || lump_len < AD_DMX_HEADER_SIZE)
        return -1;

    format = (uint16_t)(lump[0] | ((uint16_t)lump[1] << 8));
    rate = (uint16_t)(lump[2] | ((uint16_t)lump[3] << 8));
    count = (uint32_t)lump[4]
          | ((uint32_t)lump[5] << 8)
          | ((uint32_t)lump[6] << 16)
          | ((uint32_t)lump[7] << 24);

    if (format != AD_DMX_FORMAT_PCM)
        return -1;
    if (rate < AD_MIN_RATE || rate > AD_MAX_RATE)
        return -1;
    if (count == 0)
        return -1;
    if ((uint64_t)count > (uint64_t)(lump_len - AD_DMX_HEADER_SIZE))
        return -1;

    return AD_MixerStart(m, channel, lump + AD_DMX_HEADER_SIZE, (size_t)count,
                         rate, vol, sep);
}

int AD_MixerIsPlaying(const ad_mixer_t *m, int channel)
{
    const ad_mixer_channel_t *ch;

    if (m == NULL || channel < 0 || channel >= AD_MIXER_MAX_CHANNELS)
        return 0;
    ch = &m->channels[channel];
    if (!ch->active || ch->length == 0)
        return 0;
    return (ch->pos_q32 >> 32) < (uint64_t)ch->length;
}

void AD_MixerMix(ad_mixer_t *m, int16_t *out, int frames)
{
    int32_t lgain[AD_MIXER_MAX_CHANNELS];
    int32_t rgain[AD_MIXER_MAX_CHANNELS];
    int i;
    int f;
    int any = 0;

    if (out == NULL || frames <= 0)
        return;
    if (m == NULL)
    {
        memset(out, 0, (size_t)frames * 2 * sizeof(int16_t));
        return;
    }

    for (i = 0; i < AD_MIXER_MAX_CHANNELS; ++i)
    {
        ad_mixer_channel_t *ch = &m->channels[i];
        int left;
        int right;

        lgain[i] = 0;
        rgain[i] = 0;
        if (!ch->active || ch->length == 0)
            continue;
        if ((ch->pos_q32 >> 32) >= (uint64_t)ch->length)
        {
            ch->active = 0;
            continue;
        }
        left = ((AD_MIXER_SEP_MAX - ch->sep) * ch->vol) / AD_MIXER_VOLUME_MAX;
        right = (ch->sep * ch->vol) / AD_MIXER_VOLUME_MAX;
        lgain[i] = (left * 256 + 127) / AD_MIXER_SEP_MAX;
        rgain[i] = (right * 256 + 127) / AD_MIXER_SEP_MAX;
        any = 1;
    }

    if (!any)
    {
        memset(out, 0, (size_t)frames * 2 * sizeof(int16_t));
        return;
    }

    for (f = 0; f < frames; ++f)
    {
        int32_t left = 0;
        int32_t right = 0;

        for (i = 0; i < AD_MIXER_MAX_CHANNELS; ++i)
        {
            ad_mixer_channel_t *ch = &m->channels[i];
            size_t index;
            int32_t sample;

            if (!ch->active)
                continue;
            index = (size_t)(ch->pos_q32 >> 32);
            if (index >= ch->length)
            {
                ch->active = 0;
                continue;
            }
            sample = (int32_t)ch->data[index] - 128;
            left += sample * lgain[i];
            right += sample * rgain[i];
            ch->pos_q32 += ch->step_q32;
            if ((ch->pos_q32 >> 32) >= (uint64_t)ch->length)
                ch->active = 0;
        }

        out[f * 2] = (int16_t)clamp16(left);
        out[f * 2 + 1] = (int16_t)clamp16(right);
    }
}
