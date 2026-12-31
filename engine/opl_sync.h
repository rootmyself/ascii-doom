// Synchronous OPL playback hook for engine/music.c.
// The OPL driver in engine/opl_sync.c advances Chocolate Doom's music timer
// callbacks from the number of mixed samples, so no audio thread is needed.
#ifndef AD_OPL_SYNC_H
#define AD_OPL_SYNC_H

#include <stdint.h>

// Mix frames stereo int16 OPL samples into out (saturating add). Pass NULL
// for out to advance playback without producing audio (discard mode).
void AD_OPL_SyncMix(int16_t *out, int frames);

#endif
