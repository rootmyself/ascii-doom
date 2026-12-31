//
// Copyright(C) 2005-2014 Simon Howard
//
// This program is free software; you can redistribute it and/or
// modify it under the terms of the GNU General Public License
// as published by the Free Software Foundation; either version 2
// of the License, or (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// DESCRIPTION:
//    Reading of MIDI files.
//
// ascii-doom: modified to parse a memory buffer (MIDI_LoadFileFromMemory)
// with strict chunk/event bounds checks instead of reading a stdio file.
// Malformed files are rejected and return NULL without aborting the engine.
//

#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "doomtype.h"
#include "midifile.h"

#define HEADER_CHUNK_ID "MThd"
#define TRACK_CHUNK_ID  "MTrk"

typedef struct
{
    // Length in bytes:

    unsigned int data_len;

    // Events in this track:

    midi_event_t *events;
    int num_events;
} midi_track_t;

struct midi_track_iter_s
{
    midi_track_t *track;
    unsigned int position;
    unsigned int loop_point;
};

struct midi_file_s
{
    unsigned short format_type;
    unsigned short num_tracks;
    unsigned short time_division;

    // All tracks in this file:
    midi_track_t *tracks;
};

// ascii-doom: cursor over the in-memory MIDI buffer. `end` is temporarily
// narrowed to the current chunk while parsing a track.
typedef struct
{
    const byte *data;
    size_t len;
    size_t pos;
    size_t end;
} midi_reader_t;

// Check the header of a chunk:

static boolean CheckChunkHeader(const byte *chunk_id, const char *expected_id)
{
    boolean result;

    result = (memcmp(chunk_id, expected_id, 4) == 0);

    if (!result)
    {
        fprintf(stderr, "CheckChunkHeader: Expected '%s' chunk header, "
                        "got '%c%c%c%c'\n",
                        expected_id,
                        chunk_id[0], chunk_id[1],
                        chunk_id[2], chunk_id[3]);
    }

    return result;
}

// ascii-doom: read an 8-byte chunk header (4-byte id, big-endian length).

static boolean ReadChunkHeader(byte id[4], size_t *chunk_size,
                               midi_reader_t *stream)
{
    byte raw[8];

    if (stream->end < stream->pos || stream->end - stream->pos < sizeof(raw))
    {
        fprintf(stderr, "ReadChunkHeader: Unexpected end of data\n");
        return false;
    }
    memcpy(raw, stream->data + stream->pos, sizeof(raw));
    stream->pos += sizeof(raw);
    memcpy(id, raw, 4);
    *chunk_size = ((size_t)raw[4] << 24) | ((size_t)raw[5] << 16)
                | ((size_t)raw[6] << 8) | (size_t)raw[7];
    return true;
}

static boolean ReadBytes(void *dst, size_t count, midi_reader_t *stream)
{
    if (stream->end < stream->pos || count > stream->end - stream->pos)
    {
        return false;
    }
    memcpy(dst, stream->data + stream->pos, count);
    stream->pos += count;
    return true;
}

// Read a single byte.  Returns false on error.

static boolean ReadByte(byte *result, midi_reader_t *stream)
{
    if (stream->pos >= stream->end)
    {
        fprintf(stderr, "ReadByte: Unexpected end of file\n");
        return false;
    }
    *result = stream->data[stream->pos++];
    return true;
}

// Read a variable-length value.

static boolean ReadVariableLength(unsigned int *result,
                                  midi_reader_t *stream)
{
    int i;
    byte b = 0;

    *result = 0;

    for (i=0; i<4; ++i)
    {
        if (!ReadByte(&b, stream))
        {
            fprintf(stderr, "ReadVariableLength: Error while reading "
                            "variable-length value\n");
            return false;
        }

        // Insert the bottom seven bits from this byte.

        *result <<= 7;
        *result |= b & 0x7f;

        // If the top bit is not set, this is the end.

        if ((b & 0x80) == 0)
        {
            return true;
        }
    }

    fprintf(stderr, "ReadVariableLength: Variable-length value too "
                    "long: maximum of four bytes\n");
    return false;
}

// Read a byte sequence into a freshly allocated buffer.

static void *ReadByteSequence(unsigned int num_bytes, midi_reader_t *stream)
{
    byte *result;

    // ascii-doom: never allocate more than the bytes remaining in the chunk;
    // a malformed length field cannot trigger a huge allocation.
    if (stream->end < stream->pos
     || (size_t)num_bytes > stream->end - stream->pos)
    {
        fprintf(stderr, "ReadByteSequence: Byte sequence exceeds chunk\n");
        return NULL;
    }

    // Allocate one extra byte, as malloc(0) is non-portable and the extra
    // byte gives debug code a NUL terminator.

    result = malloc((size_t)num_bytes + 1);

    if (result == NULL)
    {
        fprintf(stderr, "ReadByteSequence: Failed to allocate buffer\n");
        return NULL;
    }

    if (num_bytes > 0 && !ReadBytes(result, (size_t)num_bytes, stream))
    {
        fprintf(stderr, "ReadByteSequence: Error while reading byte sequence\n");
        free(result);
        return NULL;
    }
    result[num_bytes] = 0;

    return result;
}

// Read a MIDI channel event.
// two_param indicates that the event type takes two parameters
// (three byte) otherwise it is single parameter (two byte)

static boolean ReadChannelEvent(midi_event_t *event,
                                byte event_type, boolean two_param,
                                midi_reader_t *stream)
{
    byte b = 0;

    // Set basics:

    event->event_type = event_type & 0xf0;
    event->data.channel.channel = event_type & 0x0f;

    // Read parameters:

    if (!ReadByte(&b, stream) || (b & 0x80) != 0)
    {
        fprintf(stderr, "ReadChannelEvent: Error while reading channel "
                        "event parameters\n");
        return false;
    }

    event->data.channel.param1 = b;

    // Second parameter:

    if (two_param)
    {
        if (!ReadByte(&b, stream) || (b & 0x80) != 0)
        {
            fprintf(stderr, "ReadChannelEvent: Error while reading channel "
                            "event parameters\n");
            return false;
        }

        event->data.channel.param2 = b;
    }

    return true;
}

// Read sysex event:

static boolean ReadSysExEvent(midi_event_t *event, int event_type,
                              midi_reader_t *stream)
{
    event->event_type = event_type;

    if (!ReadVariableLength(&event->data.sysex.length, stream))
    {
        fprintf(stderr, "ReadSysExEvent: Failed to read length of "
                                        "SysEx block\n");
        return false;
    }

    // Read the byte sequence:

    event->data.sysex.data = ReadByteSequence(event->data.sysex.length, stream);

    if (event->data.sysex.data == NULL)
    {
        fprintf(stderr, "ReadSysExEvent: Failed while reading SysEx event\n");
        return false;
    }

    return true;
}

// Read meta event:

static boolean ReadMetaEvent(midi_event_t *event, midi_reader_t *stream)
{
    byte b = 0;

    event->event_type = MIDI_EVENT_META;

    // Read meta event type:

    if (!ReadByte(&b, stream))
    {
        fprintf(stderr, "ReadMetaEvent: Failed to read meta event type\n");
        return false;
    }

    event->data.meta.type = b;

    // Read length of meta event data:

    if (!ReadVariableLength(&event->data.meta.length, stream))
    {
        fprintf(stderr, "ReadSysExEvent: Failed to read length of "
                                        "SysEx block\n");
        return false;
    }

    // Read the byte sequence:

    event->data.meta.data = ReadByteSequence(event->data.meta.length, stream);

    if (event->data.meta.data == NULL)
    {
        fprintf(stderr, "ReadSysExEvent: Failed while reading SysEx event\n");
        return false;
    }

    return true;
}

static boolean ReadEvent(midi_event_t *event, unsigned int *last_event_type,
                         midi_reader_t *stream)
{
    byte event_type = 0;

    if (!ReadVariableLength(&event->delta_time, stream))
    {
        fprintf(stderr, "ReadEvent: Failed to read event timestamp\n");
        return false;
    }

    if (!ReadByte(&event_type, stream))
    {
        fprintf(stderr, "ReadEvent: Failed to read event type\n");
        return false;
    }

    // All event types have their top bit set.  Therefore, if
    // the top bit is not set, it is because we are using the "same
    // as previous event type" shortcut to save a byte.  Skip back
    // a byte so that we read this byte again.

    if ((event_type & 0x80) == 0)
    {
        event_type = (byte) *last_event_type;

        if (stream->pos == 0)
        {
            fprintf(stderr, "ReadEvent: Unable to seek in stream\n");
            return false;
        }
        --stream->pos;
    }
    else
    {
        *last_event_type = event_type;
    }

    // Check event type:

    switch (event_type & 0xf0)
    {
        // Two parameter channel events:

        case MIDI_EVENT_NOTE_OFF:
        case MIDI_EVENT_NOTE_ON:
        case MIDI_EVENT_AFTERTOUCH:
        case MIDI_EVENT_CONTROLLER:
        case MIDI_EVENT_PITCH_BEND:
            return ReadChannelEvent(event, event_type, true, stream);

        // Single parameter channel events:

        case MIDI_EVENT_PROGRAM_CHANGE:
        case MIDI_EVENT_CHAN_AFTERTOUCH:
            return ReadChannelEvent(event, event_type, false, stream);

        default:
            break;
    }

    // Specific value?

    switch (event_type)
    {
        case MIDI_EVENT_SYSEX:
        case MIDI_EVENT_SYSEX_SPLIT:
            return ReadSysExEvent(event, event_type, stream);

        case MIDI_EVENT_META:
            return ReadMetaEvent(event, stream);

        default:
            break;
    }

    fprintf(stderr, "ReadEvent: Unknown MIDI event type: 0x%x\n", event_type);
    return false;
}

// Free an event:

static void FreeEvent(midi_event_t *event)
{
    // Some event types have dynamically allocated buffers assigned
    // to them that must be freed.

    switch (event->event_type)
    {
        case MIDI_EVENT_SYSEX:
        case MIDI_EVENT_SYSEX_SPLIT:
            free(event->data.sysex.data);
            break;

        case MIDI_EVENT_META:
            free(event->data.meta.data);
            break;

        default:
            // Nothing to do.
            break;
    }
}

static boolean ReadTrack(midi_track_t *track, midi_reader_t *stream)
{
    midi_event_t *new_events;
    midi_event_t *event;
    unsigned int last_event_type;
    byte chunk_id[4];
    size_t chunk_size;
    size_t chunk_end;
    size_t outer_end;

    track->num_events = 0;
    track->events = NULL;

    // Read the header:

    if (!ReadChunkHeader(chunk_id, &chunk_size, stream))
    {
        return false;
    }
    if (!CheckChunkHeader(chunk_id, TRACK_CHUNK_ID))
    {
        return false;
    }
    if (chunk_size > stream->end - stream->pos)
    {
        fprintf(stderr, "ReadTrack: Track chunk exceeds data\n");
        return false;
    }

    track->data_len = (unsigned int)chunk_size;
    chunk_end = stream->pos + chunk_size;
    outer_end = stream->end;
    stream->end = chunk_end;

    // Then the events:

    last_event_type = 0;

    for (;;)
    {
        if (stream->pos >= chunk_end)
        {
            fprintf(stderr, "ReadTrack: Missing end-of-track event\n");
            stream->end = outer_end;
            return false;
        }
        if (track->num_events >= (int)(INT_MAX / sizeof(midi_event_t)) - 1)
        {
            fprintf(stderr, "ReadTrack: Too many events\n");
            stream->end = outer_end;
            return false;
        }

        // Resize the track slightly larger to hold another event:

        new_events = realloc(track->events,
                             sizeof(midi_event_t) * (size_t)(track->num_events + 1));
        if (new_events == NULL)
        {
            stream->end = outer_end;
            return false;
        }
        track->events = new_events;

        // Read the next event:

        event = &track->events[track->num_events];
        memset(event, 0, sizeof(*event));
        if (!ReadEvent(event, &last_event_type, stream))
        {
            stream->end = outer_end;
            return false;
        }

        ++track->num_events;

        // End of track?

        if (event->event_type == MIDI_EVENT_META
         && event->data.meta.type == MIDI_META_END_OF_TRACK)
        {
            break;
        }
    }

    // Ignore any trailing padding inside the track chunk.
    stream->pos = chunk_end;
    stream->end = outer_end;

    return true;
}

// Free a track:

static void FreeTrack(midi_track_t *track)
{
    int i;

    for (i=0; i<track->num_events; ++i)
    {
        FreeEvent(&track->events[i]);
    }

    free(track->events);
}

static boolean ReadAllTracks(midi_file_t *file, midi_reader_t *stream)
{
    unsigned int i;

    // Allocate list of tracks and read each track:

    file->tracks = calloc(file->num_tracks, sizeof(midi_track_t));

    if (file->tracks == NULL)
    {
        return false;
    }

    // Read each track:

    for (i=0; i<file->num_tracks; ++i)
    {
        if (!ReadTrack(&file->tracks[i], stream))
        {
            return false;
        }
    }

    return true;
}

// Read and check the header chunk.

static boolean ReadFileHeader(midi_file_t *file, midi_reader_t *stream)
{
    byte chunk_id[4];
    byte body[6];
    size_t chunk_size;
    unsigned int format_type;

    if (!ReadChunkHeader(chunk_id, &chunk_size, stream))
    {
        return false;
    }

    if (!CheckChunkHeader(chunk_id, HEADER_CHUNK_ID) || chunk_size != 6)
    {
        fprintf(stderr, "ReadFileHeader: Invalid MIDI chunk header! "
                        "chunk_size=%u\n", (unsigned int)chunk_size);
        return false;
    }

    if (!ReadBytes(body, sizeof(body), stream))
    {
        return false;
    }

    format_type = ((unsigned int)body[0] << 8) | body[1];
    file->format_type = (unsigned short)format_type;
    file->num_tracks = (unsigned short)(((unsigned int)body[2] << 8) | body[3]);
    file->time_division = (unsigned short)(((unsigned int)body[4] << 8) | body[5]);

    if ((format_type != 0 && format_type != 1)
     || file->num_tracks < 1)
    {
        fprintf(stderr, "ReadFileHeader: Only type 0/1 "
                                         "MIDI files supported!\n");
        return false;
    }

    // ascii-doom: every track needs at least an 8-byte chunk header; reject
    // track counts that cannot fit in the remaining bytes before allocating.
    if ((size_t)file->num_tracks > (stream->end - stream->pos) / 8)
    {
        fprintf(stderr, "ReadFileHeader: Track count exceeds data\n");
        return false;
    }

    return true;
}

void MIDI_FreeFile(midi_file_t *file)
{
    unsigned int i;

    if (file == NULL)
    {
        return;
    }
    if (file->tracks != NULL)
    {
        for (i=0; i<file->num_tracks; ++i)
        {
            FreeTrack(&file->tracks[i]);
        }

        free(file->tracks);
    }

    free(file);
}

// ascii-doom: parse a MIDI file from memory. Returns NULL for malformed data.

midi_file_t *MIDI_LoadFileFromMemory(const void *data, size_t len)
{
    midi_file_t *file;
    midi_reader_t reader;

    if (data == NULL || len == 0)
    {
        return NULL;
    }

    file = calloc(1, sizeof(midi_file_t));
    if (file == NULL)
    {
        return NULL;
    }

    reader.data = (const byte *) data;
    reader.len = len;
    reader.pos = 0;
    reader.end = len;

    if (!ReadFileHeader(file, &reader) || !ReadAllTracks(file, &reader))
    {
        MIDI_FreeFile(file);
        return NULL;
    }

    return file;
}

// Get the number of tracks in a MIDI file.

unsigned int MIDI_NumTracks(midi_file_t *file)
{
    return file->num_tracks;
}

// Start iterating over the events in a track.

midi_track_iter_t *MIDI_IterateTrack(midi_file_t *file, unsigned int track)
{
    midi_track_iter_t *iter;

    // ascii-doom: return NULL instead of asserting on an invalid track.
    if (file == NULL || track >= file->num_tracks)
    {
        return NULL;
    }

    iter = malloc(sizeof(*iter));
    if (iter == NULL)
    {
        return NULL;
    }
    iter->track = &file->tracks[track];
    iter->position = 0;
    iter->loop_point = 0;

    return iter;
}

void MIDI_FreeIterator(midi_track_iter_t *iter)
{
    free(iter);
}

// Get the time until the next MIDI event in a track.

unsigned int MIDI_GetDeltaTime(midi_track_iter_t *iter)
{
    if (iter != NULL && iter->position < (unsigned int)iter->track->num_events)
    {
        midi_event_t *next_event;

        next_event = &iter->track->events[iter->position];

        return next_event->delta_time;
    }
    else
    {
        return 0;
    }
}

// Get a pointer to the next MIDI event.

int MIDI_GetNextEvent(midi_track_iter_t *iter, midi_event_t **event)
{
    if (iter != NULL && iter->position < (unsigned int)iter->track->num_events)
    {
        *event = &iter->track->events[iter->position];
        ++iter->position;

        return 1;
    }
    else
    {
        return 0;
    }
}

unsigned int MIDI_GetFileTimeDivision(midi_file_t *file)
{
    short result = (short) file->time_division;

    // Negative time division indicates SMPTE time and must be handled
    // differently.
    if (result < 0)
    {
        return (unsigned int)((signed int)(-(result/256))
             * (signed int)(result & 0xFF));
    }
    else
    {
        return (unsigned int) result;
    }
}

void MIDI_RestartIterator(midi_track_iter_t *iter)
{
    if (iter == NULL)
    {
        return;
    }
    iter->position = 0;
    iter->loop_point = 0;
}

void MIDI_SetLoopPoint(midi_track_iter_t *iter)
{
    if (iter != NULL)
    {
        iter->loop_point = iter->position;
    }
}

void MIDI_RestartAtLoopPoint(midi_track_iter_t *iter)
{
    if (iter != NULL)
    {
        iter->position = iter->loop_point;
    }
}
