// Shared audio interface between the web host, the SFX module and the
// add-on music hook implemented in engine/music.c (slice 2).
#ifndef AD_AUDIO_H
#define AD_AUDIO_H

#include <stdint.h>

#define AD_AUDIO_RATE 44100
#define AD_AUDIO_CHANNELS 2
#define AD_AUDIO_MAX_FRAMES 2048

// Music hook: add music samples into the already mixed SFX buffer after SFX
// mixing. out holds frames interleaved stereo int16 samples at AD_AUDIO_RATE;
// the implementation must saturate its additions. The stub in engine/music.c
// does nothing, and slice 2 replaces it with the OPL FM player.
void AD_MusicMix(int16_t *out, int frames);
void AD_MusicReset(void);

// Mix active SFX voices and music into out (frames stereo int16 samples).
// Always overwrites out.
void AD_AudioMix(int16_t *out, int frames);

// Stop all SFX voices and discard buffered music output.
void AD_AudioReset(void);

#endif
