# Implementation plan

| Phase | Work | Acceptance |
| --- | --- | --- |
| Foundation | Local routes, session, storage, authenticated WebSocket | Host, controller and display receive an initial snapshot |
| Media | Offset uploads, probing, thumbnails, Range requests | Real fixtures import, seek, resume and deduplicate |
| Playback | Display-owned state, transport, transitions, fallback | A separate output follows commands and advances without a controller |
| Dashboard | Reference-based cards, outgoing transitions, touch reordering | Playlist order is clear at desktop and tablet widths |
| Loops | Count and duration, ranges, prepared reverse assets | Forward and reverse cycles advance accurately and can be skipped |
| Event setup | PWA, HTTPS, pairing, host diagnostics, backup | Operator can pair, prepare, and rehearse |
| Verification | API, protocol, media and browser regression checks | Report observed results and hardware checks still required |
