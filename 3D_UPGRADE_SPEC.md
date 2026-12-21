# WebFest gameplay stage contract

The game owns the only animation loop. Sample AudioContext.currentTime once
per draw as now (seconds). time = now - startTime includes the countdown.
Keep the 2.5 s solo lead and epoch-to-audio conversion for online starts.
Never await graphics before scheduling online audio. Leave hit(), miss(),
multiplier(), webfest events and finish() in game.js. After pending misses,
finish exactly once at buffer or song duration + 0.145 s. Perfect is within
0.055 s and good within 0.145 s. Rendering cannot award points.

music.js exports analyseMix(audio, mix) returning an AnalyserNode with
fftSize 128 on a parallel branch of the per-run gain. Keep one audible path
to destination for scheduled songs and imported buffers. mix.disconnect()
releases both branches. Preview, scheduleSong and makeChart stay unchanged.

highway-3d.js exports createHighway(canvas, { colors, analyser, scrollTime }).
colors is the ordered array of active CSS hex colors (3/4/5). scrollTime is
1.85 seconds. Return { render, dispose }. render({ now, time, beat, notes,
nextPending, pressed, effects }) reads borrowed data synchronously. beat is
seconds per beat. pressed is a Set of zero-based active lanes. Sorted notes
are { time, lane, state: pending|hit|missed, duration? }. Optional positive
duration in seconds draws a sustain only. Current charts are taps. Never
reorder notes or alter their online indices. A pending note at time reaches
the receptor exactly. Effects are { lane, at, kind: perfect|hit|miss } in
absolute audio seconds, expired by game.js at 0.42 s. No renderer callbacks.

The gameplay WebGL canvas and transparent 2D HUD canvas remain direct
children in the same grid cell for teammate compatibility. Preserve the
original 2D draw path on unsupported devices or graphics failure. HUD,
controls, editor, menus and teammates stay outside bloom. Fresh defaults
are A S J K L, saved slots win. Dispose per-run GPU resources at stop,
including replay, quit and completion. Both server allowlists must serve
the same pinned local import map dependencies without a build.

Verify all lane counts, countdown, hits and misses, resize, quit, replay,
one result per completed built-in song and no result for editor playtests.
