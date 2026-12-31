// Pure C DMX SFX mixer shared by the web engine and native unit tests.
// No Doom or Emscripten dependencies: samples are unsigned 8-bit mono PCM,
// output is interleaved signed 16-bit stereo at AD_MIXER_RATE.
#ifndef AD_AUDIO_MIXER_H
#define AD_AUDIO_MIXER_H

#include <stddef.h>
#include <stdint.h>

#define AD_MIXER_MAX_CHANNELS 8
#define AD_MIXER_RATE 44100
#define AD_MIXER_VOLUME_MAX 127
#define AD_MIXER_SEP_MAX 254

typedef struct {
    uint8_t *data;
    size_t cap;
    size_t length;
    uint32_t rate;
    uint64_t pos_q32;
    uint64_t step_q32;
    int vol;
    int sep;
    int active;
} ad_mixer_channel_t;

typedef struct {
    ad_mixer_channel_t channels[AD_MIXER_MAX_CHANNELS];
} ad_mixer_t;

// Stops all voices; keeps per-channel sample allocations for reuse.
void AD_MixerReset(ad_mixer_t *m);

// Stops one voice (invalid channels are ignored).
void AD_MixerStop(ad_mixer_t *m, int channel);

// Sets volume (0..127) and stereo separation (0 = left, 254 = right).
void AD_MixerSetParams(ad_mixer_t *m, int channel, int vol, int sep);

// Stops the channel and starts the given unsigned 8-bit mono samples.
// Returns 0 on success, -1 for an invalid channel/allocation failure.
int AD_MixerStart(ad_mixer_t *m, int channel, const uint8_t *samples,
                  size_t length, uint32_t rate, int vol, int sep);

// Stops the channel, validates a DMX lump (8-byte little-endian header:
// uint16 format=3, uint16 rate, uint32 sample count), and starts it.
// Malformed lumps are rejected without touching unrelated channels.
// Returns 0 on success, -1 on rejection.
int AD_MixerStartDmx(ad_mixer_t *m, int channel, const uint8_t *lump,
                     size_t lump_len, int vol, int sep);

int AD_MixerIsPlaying(const ad_mixer_t *m, int channel);

// Overwrites out with frames interleaved stereo frames, saturating to int16.
void AD_MixerMix(ad_mixer_t *m, int16_t *out, int frames);

#endif
