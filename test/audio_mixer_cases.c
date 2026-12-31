#include "audio_mixer.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures = 0;

#define CHECK(condition, message) \
    do { \
        if (!(condition)) { \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, message); \
            failures++; \
        } \
    } while (0)

static void put_dmx_header(uint8_t *buf, uint16_t format, uint16_t rate,
                           uint32_t count)
{
    buf[0] = (uint8_t)(format & 0xff);
    buf[1] = (uint8_t)(format >> 8);
    buf[2] = (uint8_t)(rate & 0xff);
    buf[3] = (uint8_t)(rate >> 8);
    buf[4] = (uint8_t)(count & 0xff);
    buf[5] = (uint8_t)((count >> 8) & 0xff);
    buf[6] = (uint8_t)((count >> 16) & 0xff);
    buf[7] = (uint8_t)((count >> 24) & 0xff);
}

static void make_lump(uint8_t *buf, uint16_t format, uint16_t rate,
                      uint32_t count, uint8_t sample)
{
    put_dmx_header(buf, format, rate, count);
    memset(buf + 8, sample, count);
}

static int peak_abs(const int16_t *pcm, int frames)
{
    int peak = 0;
    int i;

    for (i = 0; i < frames * 2; ++i)
    {
        int v = pcm[i] < 0 ? -pcm[i] : pcm[i];
        if (v > peak)
            peak = v;
    }
    return peak;
}

static void test_volume_and_separation(void)
{
    ad_mixer_t m;
    uint8_t lump[8 + 64];
    int16_t pcm[32];
    int i;
    int center_peak;
    int left_peak;
    int right_peak;
    int half_peak;

    memset(&m, 0, sizeof(m));
    AD_MixerReset(&m);
    make_lump(lump, 3, 44100, 64, 255);

    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 127, 127) == 0,
          "valid DMX lump accepted");
    AD_MixerMix(&m, pcm, 16);
    center_peak = peak_abs(pcm, 16);
    CHECK(center_peak > 10000, "center sound is audible");
    for (i = 0; i < 16; ++i)
        CHECK(pcm[i * 2] == pcm[i * 2 + 1], "sep 127 is centered");

    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 127, 0) == 0,
          "restart for right pan");
    AD_MixerMix(&m, pcm, 16);
    left_peak = 0;
    right_peak = 0;
    for (i = 0; i < 16; ++i)
    {
        if (pcm[i * 2] > left_peak)
            left_peak = pcm[i * 2];
        if (pcm[i * 2 + 1] > right_peak)
            right_peak = pcm[i * 2 + 1];
    }
    CHECK(left_peak > center_peak, "sep 0 boosts left");
    CHECK(right_peak == 0, "sep 0 silences right");

    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 127, 254) == 0,
          "restart for left pan");
    AD_MixerMix(&m, pcm, 16);
    left_peak = 0;
    right_peak = 0;
    for (i = 0; i < 16; ++i)
    {
        if (pcm[i * 2] > left_peak)
            left_peak = pcm[i * 2];
        if (pcm[i * 2 + 1] > right_peak)
            right_peak = pcm[i * 2 + 1];
    }
    CHECK(left_peak == 0, "sep 254 silences left");
    CHECK(right_peak > center_peak, "sep 254 boosts right");

    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 64, 127) == 0,
          "restart at half volume");
    AD_MixerMix(&m, pcm, 16);
    half_peak = peak_abs(pcm, 16);
    CHECK(half_peak > 0 && half_peak < center_peak, "lower volume is quieter");
    CHECK(half_peak * 10 >= center_peak * 4 && half_peak * 10 <= center_peak * 7,
          "half volume roughly halves amplitude");

    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 0, 127) == 0,
          "restart at zero volume");
    AD_MixerMix(&m, pcm, 16);
    CHECK(peak_abs(pcm, 16) == 0, "zero volume is silent");

    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 127, 127) == 0,
          "restart before param update");
    AD_MixerSetParams(&m, 0, 0, 0);
    AD_MixerMix(&m, pcm, 4);
    CHECK(peak_abs(pcm, 4) == 0, "volume update applies immediately");
}

static void test_stop_replace_and_end(void)
{
    ad_mixer_t m;
    uint8_t positive[8 + 8];
    uint8_t negative[8 + 8];
    uint8_t short_sound[8 + 4];
    int16_t pcm[16];

    memset(&m, 0, sizeof(m));
    make_lump(positive, 3, 44100, 8, 255);
    make_lump(negative, 3, 44100, 8, 0);
    make_lump(short_sound, 3, 44100, 4, 255);

    CHECK(AD_MixerStartDmx(&m, 2, positive, sizeof(positive), 127, 0) == 0,
          "start positive tone");
    CHECK(AD_MixerIsPlaying(&m, 2), "voice reports playing");
    AD_MixerMix(&m, pcm, 1);
    CHECK(pcm[0] > 0, "positive tone sign");

    CHECK(AD_MixerStartDmx(&m, 2, negative, sizeof(negative), 127, 0) == 0,
          "replace same channel");
    AD_MixerMix(&m, pcm, 1);
    CHECK(pcm[0] < 0, "replacement voice wins");
    CHECK(pcm[1] == 0, "other channel stays silent");

    AD_MixerStop(&m, 2);
    CHECK(!AD_MixerIsPlaying(&m, 2), "stop clears playing state");
    AD_MixerMix(&m, pcm, 2);
    CHECK(peak_abs(pcm, 2) == 0, "stopped channel is silent");

    CHECK(AD_MixerStartDmx(&m, 2, short_sound, sizeof(short_sound), 127, 0) == 0,
          "start short sound");
    AD_MixerMix(&m, pcm, 8);
    CHECK(pcm[0] > 0 && pcm[6] > 0, "short sound plays its samples");
    CHECK(pcm[8] == 0 && pcm[14] == 0, "short sound stops at its length");
    CHECK(!AD_MixerIsPlaying(&m, 2), "finished voice reports stopped");
}

static void test_resample_and_clipping(void)
{
    ad_mixer_t m;
    uint8_t lump[8 + 8];
    int16_t pcm[64];
    int i;
    int nonzero = 0;

    memset(&m, 0, sizeof(m));
    make_lump(lump, 3, 22050, 8, 255);
    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 127, 0) == 0,
          "start 22050 Hz sound");
    AD_MixerMix(&m, pcm, 32);
    for (i = 0; i < 32; ++i)
        if (pcm[i * 2] != 0)
            nonzero++;
    CHECK(nonzero >= 15 && nonzero <= 17, "22050 Hz sound spans ~16 output frames");
    CHECK(peak_abs(pcm, 32) > 0, "resampled sound audible");

    memset(&m, 0, sizeof(m));
    make_lump(lump, 3, 44100, 8, 255);
    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 127, 0) == 0, "clip voice 0");
    CHECK(AD_MixerStartDmx(&m, 1, lump, sizeof(lump), 127, 0) == 0, "clip voice 1");
    CHECK(AD_MixerStartDmx(&m, 2, lump, sizeof(lump), 127, 0) == 0, "clip voice 2");
    AD_MixerMix(&m, pcm, 1);
    CHECK(pcm[0] == 32767, "positive overflow saturates");
    CHECK(pcm[1] == 0, "right stays silent");

    make_lump(lump, 3, 44100, 8, 0);
    CHECK(AD_MixerStartDmx(&m, 0, lump, sizeof(lump), 127, 0) == 0, "negative 0");
    CHECK(AD_MixerStartDmx(&m, 1, lump, sizeof(lump), 127, 0) == 0, "negative 1");
    CHECK(AD_MixerStartDmx(&m, 2, lump, sizeof(lump), 127, 0) == 0, "negative 2");
    AD_MixerMix(&m, pcm, 1);
    CHECK(pcm[0] == -32768, "negative overflow saturates");
}

static void test_malformed_lumps(void)
{
    ad_mixer_t m;
    uint8_t valid[8 + 8];
    uint8_t bad[16];
    int16_t pcm[16];

    memset(&m, 0, sizeof(m));
    make_lump(valid, 3, 44100, 8, 255);

    CHECK(AD_MixerStartDmx(&m, 0, valid, 7, 127, 127) == -1,
          "short header rejected");
    CHECK(AD_MixerStartDmx(&m, 0, NULL, 8, 127, 127) == -1,
          "null lump rejected");

    make_lump(bad, 3, 44100, 0, 0);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 8, 127, 127) == -1,
          "zero length rejected");

    make_lump(bad, 2, 44100, 4, 255);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 12, 127, 127) == -1,
          "non-PCM format rejected");

    make_lump(bad, 3, 0, 4, 255);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 12, 127, 127) == -1,
          "zero rate rejected");

    put_dmx_header(bad, 3, 999, 4);
    memset(bad + 8, 255, 4);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 12, 127, 127) == -1,
          "too slow rate rejected");

    make_lump(bad, 3, 48001, 4, 255);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 12, 127, 127) == -1,
          "too fast rate rejected");

    put_dmx_header(bad, 3, 44100, 5);
    memset(bad + 8, 255, 4);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 12, 127, 127) == -1,
          "count past end rejected");

    put_dmx_header(bad, 3, 44100, 5);
    memset(bad + 8, 255, 8);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 12, 127, 127) == -1,
          "count larger than available rejected");

    put_dmx_header(bad, 3, 44100, 0xffffffffu);
    memset(bad + 8, 255, 8);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 16, 127, 127) == -1,
          "huge count rejected without overflow");

    put_dmx_header(bad, 3, 44100, 4);
    memset(bad + 8, 255, 8);
    CHECK(AD_MixerStartDmx(&m, 0, bad, 16, 127, 127) == 0,
          "trailing bytes after declared count accepted");
    AD_MixerMix(&m, pcm, 2);
    CHECK(pcm[0] > 0, "accepted lump plays");

    // Rejecting a malformed replacement still stops the old voice.
    CHECK(AD_MixerStartDmx(&m, 0, valid, sizeof(valid), 127, 0) == 0,
          "restart valid before malformed");
    CHECK(AD_MixerStartDmx(&m, 0, valid, 7, 127, 0) == -1,
          "malformed replacement rejected");
    CHECK(!AD_MixerIsPlaying(&m, 0), "malformed replacement stops channel");
    AD_MixerMix(&m, pcm, 4);
    CHECK(peak_abs(pcm, 4) == 0, "rejected replacement leaves silence");

    CHECK(AD_MixerStartDmx(&m, -1, valid, sizeof(valid), 127, 127) == -1,
          "invalid channel rejected");
    CHECK(AD_MixerStartDmx(&m, AD_MIXER_MAX_CHANNELS, valid, sizeof(valid), 127, 127) == -1,
          "channel past end rejected");
}

int main(void)
{
    test_volume_and_separation();
    test_stop_replace_and_end();
    test_resample_and_clipping();
    test_malformed_lumps();
    if (failures != 0)
    {
        fprintf(stderr, "%d checks failed\n", failures);
        return 1;
    }
    printf("audio_mixer: all checks passed\n");
    return 0;
}
