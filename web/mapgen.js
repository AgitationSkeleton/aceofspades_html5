// Kept for older callers (an old cached host-worker.js): the random map makers now live in
// web/mapgen/. MAPGEN.generate(seed, size) still makes the classic map, byte for byte as before.
// (The first generator's code is kept in tests/fixtures/mapgen-legacy.js for the tests.)
'use strict';
importScripts('mapgen/meta.js', 'mapgen/core.js', 'mapgen/themes.js', 'mapgen/flora.js', 'mapgen/terrain.js', 'mapgen/natural.js',
  'mapgen/floating.js', 'mapgen/city.js', 'mapgen/western.js', 'mapgen/trenches.js', 'mapgen/castle.js', 'mapgen/canyon.js');
