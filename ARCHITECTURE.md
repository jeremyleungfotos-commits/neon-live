# Architecture

| Component | Responsibilities |
| --- | --- |
| `server.js` | Express routes, upload protocol, role checks, controller coordination, diagnostics |
| `storage.js` | Single-process, versioned atomic JSON store |
| `processing.js` | FFprobe validation, FFmpeg jobs and prepared reverse cache |
| `public/controller.js` | Playlist grid, cue and transition editing, transport controls |
| `public/uploads.js` | XHR upload chunks, progress and retry |
| `public/display.js` | Local playback, two compositor slots, cue progression and fallback |
| `public/connection.js` | WebSocket handshake, reconnection and state resynchronization |
| `public/model.js` | Shared clock, duration, loop range and boundary rules |
| `public/sw.js` | Secure-context caching for the controller shell |

The host owns session configuration. The projector browser owns actual playback, direction, repetition count and transitions. The server includes confirmed display telemetry in synchronized state. Playback progression uses display-local events and timers. Controller reconnect fetches current state without replaying queued transport commands.

Media uploads use 8 MiB offset-checked streaming requests. Each chunk advances its confirmed offset or rolls back to that offset. The server probes uploaded content, generates a representative frame and hashes the source for deduplication. It stores files using generated names and serves byte ranges through Express.

Reverse preparation decodes short segments, scales to a bounded 720p canvas, reverses each segment and concatenates those segments in reverse chronological order. H.264 at 30 fps provides positive-rate reverse playback. The cache key incorporates original content and range. Optional short combined cycles are prepared as separate silent H.264 files. Fine alignment can vary with VFR sources.

Pairing uses a rate-limited code and an expiring HTTP-only cookie. Host and projector authorization are loopback-only. Controllers manage cues and transport. Monitors read state and media. HTTP mutations and WebSocket upgrades check the origin. Uploaded-input FFmpeg operations use controlled arguments, the file protocol, and an allowed set of demuxers.

The store is atomically rewritten after edits. The host saves periodic checkpoints from actual display reports and restores only when the operator explicitly requests it.
