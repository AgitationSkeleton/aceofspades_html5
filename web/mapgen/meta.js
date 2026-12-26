// The random map types and themes: listed in the host menu (index.html, menu.js, lobby.js) and used
// by the server worker to load only the map maker files a type needs (host-worker.js).
// server/lobby-core.mjs keeps its own copy of the ids (tests/lobby-core.test.mjs checks they match).
'use strict';

self.MAPMETA = (() => {
  const SIZES = ['small', 'medium', 'large', 'huge'];
  const across = { small: 'about 240 blocks across', medium: 'about 330 blocks across', large: 'about 430 blocks across', huge: 'the whole 512 map' };
  // fast: makes a map quickly enough for the screensaver on a slow PC
  const types = [
    { id: 'classic', label: 'Rolling hills', name: 'Hills', group: 'natural', themed: true, fast: true, files: ['terrain.js', 'natural.js'],
      hints: { small: 'an island', medium: 'an island', large: 'an island', huge: 'land everywhere' } },
    { id: 'island', label: 'Island', name: 'Island', group: 'natural', themed: true, fast: true, files: ['terrain.js', 'natural.js'] },
    { id: 'inland', label: 'Valley', name: 'Valley', group: 'natural', themed: true, fast: true, files: ['terrain.js', 'natural.js'],
      hints: { huge: 'rock walls near the map edge' } },
    { id: 'archipelago', label: 'Archipelago', name: 'Archipelago', group: 'natural', themed: true, fast: true, files: ['terrain.js', 'natural.js'] },
    { id: 'floating', label: 'Floating islands', name: 'Floating', group: 'natural', themed: true, fast: true, files: ['terrain.js', 'floating.js'] },
    { id: 'flat', label: 'Flatlands', name: 'Flat', group: 'natural', themed: true, fast: true, files: ['terrain.js', 'natural.js'] },
    { id: 'city', label: 'City', name: 'City', group: 'built', themed: false, fast: true, files: ['city.js'] },
    { id: 'western', label: 'Western town', name: 'Western', group: 'built', themed: false, fast: true, files: ['western.js'] },
    { id: 'trenches', label: 'Trenches', name: 'Trenches', group: 'built', themed: false, fast: true, files: ['trenches.js'] },
    { id: 'castle', label: 'Castles', name: 'Castles', group: 'built', themed: false, fast: true, files: ['castle.js'] },
    { id: 'canyon', label: 'Canyon', name: 'Canyon', group: 'built', themed: true, fast: true, files: ['terrain.js', 'canyon.js'] },
  ];
  const byId = {};
  for (const t of types) {
    t.hints = Object.assign({}, across, t.hints);
    byId[t.id] = t;
  }
  const themes = [
    { id: 'normal', label: 'Normal' }, { id: 'tropical', label: 'Tropical' }, { id: 'hell', label: 'Hell' }, { id: 'snow', label: 'Snow' },
  ];
  const themeIds = themes.map((t) => t.id);
  const mix = (h) => {
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    return (h ^ (h >>> 16)) >>> 0;
  };
  // 'any' type and 'random' theme become a real choice, the same for the same seed; unknown
  // values fall back to the defaults
  function resolve(seed, type, theme) {
    const h = mix((seed >>> 0) ^ 0x9e3779b9);
    if (type === 'any') type = types[h % types.length].id;
    if (!byId[type]) type = 'classic';
    if (theme === 'random') theme = themeIds[(h >>> 8) % themeIds.length];
    if (!themeIds.includes(theme) || !byId[type].themed) theme = 'normal';
    return { type, theme };
  }
  // the map maker files a type needs, after core.js, themes.js and flora.js
  const files = (type) => (byId[type] || byId.classic).files;
  const label = (type, theme) => {
    const t = byId[type] || byId.classic;
    return t.label + (t.themed && theme && theme !== 'normal' ? ` (${theme})` : '');
  };
  return { types, byId, themes, themeIds, sizes: SIZES, resolve, files, label };
})();
