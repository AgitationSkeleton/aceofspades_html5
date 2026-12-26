// Themes for the natural map types and the canyon: ground, liquid and fog colours, which plants
// grow, and what the game should know (snow; lava hurts). Our own colours.
'use strict';

(() => {
  const M = self.MAPGEN;
  const THEMES = {
    normal: {
      fog: [128, 232, 255],
      liquid: { rgb: [40, 92, 150], jit: 14 },
      grass: [52, 110, 38], grass2: [92, 140, 50], slope: [96, 112, 58],
      dirt: [110, 82, 52], rock: [122, 118, 112], deep: [102, 98, 92],
      sand: [194, 178, 128], sandDeep: [176, 156, 108], peak: [236, 240, 244],
      trunk: [95, 65, 35], leaf: [47, 106, 36], leaf2: [64, 124, 44],
      beach: 2, beachWide: 3, peakAt: 40, flora: 'temperate',
    },
    tropical: {
      fog: [160, 226, 240],
      liquid: { rgb: [36, 168, 178], jit: 16 },
      grass: [58, 150, 46], grass2: [96, 178, 60], slope: [84, 132, 52], flowers: true,
      dirt: [120, 84, 50], rock: [128, 120, 104], deep: [104, 96, 86],
      sand: [236, 230, 204], sandDeep: [214, 204, 172], peak: [92, 140, 70],
      trunk: [126, 92, 58], leaf: [40, 136, 44], leaf2: [70, 164, 52],
      beach: 4, beachWide: 9, peakAt: 99, flora: 'tropical',
    },
    hell: {
      fog: [150, 52, 36],
      liquid: { rgb: [255, 120, 20], jit: 36, glow: [255, 196, 60] },
      grass: [78, 70, 68], grass2: [118, 64, 44], slope: [52, 46, 48],
      dirt: [92, 50, 38], rock: [60, 52, 54], deep: [46, 38, 40],
      sand: [70, 58, 56], sandDeep: [60, 48, 46], peak: [40, 34, 36],
      trunk: [28, 24, 24], leaf: [40, 32, 30], leaf2: [40, 32, 30],
      beach: 1, beachWide: 2, peakAt: 99, flora: 'charred', lava: true,
    },
    snow: {
      fog: [214, 224, 236],
      liquid: { rgb: [168, 202, 228], jit: 10 },
      grass: [238, 242, 248], grass2: [222, 230, 242], slope: [188, 200, 218],
      dirt: [112, 100, 92], rock: [108, 112, 122], deep: [92, 94, 102],
      sand: [206, 212, 222], sandDeep: [150, 150, 150], peak: [250, 252, 255],
      trunk: [80, 60, 44], leaf: [36, 74, 52], leaf2: [44, 86, 60],
      beach: 1, beachWide: 2, peakAt: 99, flora: 'snow', snow: true,
    },
  };
  M.THEME_DEFS = THEMES;

  // the theme's materials (ctx.m), fog and game flags; every map gets these, built ones add more
  M.themeSetup = (ctx) => {
    const T = THEMES[ctx.theme] || THEMES.normal, P = ctx.pal;
    ctx.T = T;
    ctx.fog = T.fog.slice();
    ctx.lava = !!T.lava;
    ctx.snow = !!T.snow;
    const L = T.liquid;
    const m = ctx.m = {
      liquid: P.add('liquid', L.rgb, { kind: 'liquid', jit: L.jit, pat: L.glow ? 'glow' : 'plain', rgb2: L.glow, scale: 6, shade: false }),
      grass: P.add('grass', T.grass, { pat: T.flowers ? 'speck' : 'mottle', rgb2: T.flowers ? [230, 90, 150] : T.grass2, p: 0.03, scale: 26 }),
      grass2: P.add('grass2', T.grass2, { pat: T.flowers ? 'speck' : 'mottle', rgb2: T.flowers ? [250, 220, 70] : T.grass, p: 0.03, scale: 26 }),
      slope: P.add('slope', T.slope, { jit: 12 }),
      dirt: P.add('dirt', T.dirt, { jit: 12 }),
      rock: P.add('rock', T.rock, { jit: 14, pat: 'mottle', rgb2: T.deep, scale: 5 }),
      deep: P.add('deep', T.deep, { jit: 12 }),
      sand: P.add('sand', T.sand, { jit: 10 }),
      sandDeep: P.add('sandDeep', T.sandDeep, { jit: 10 }),
      peak: P.add('peak', T.peak, { jit: 8 }),
      trunk: P.add('trunk', T.trunk, { kind: 'trunk', jit: 10 }),
      leaf: P.add('leaf', T.leaf, { kind: 'leaf', jit: 16, pat: 'mottle', rgb2: T.leaf2, scale: 3 }),
    };
    if (T.lava) m.ember = P.add('ember', [126, 40, 22], { jit: 20 });   // rust-red patches in the ash
    if (T.snow) m.snowLeaf = P.add('snowLeaf', [236, 242, 250], { kind: 'leaf', jit: 8 });
    ctx.grid.liquid = m.liquid;
    ctx.routeFill = m.rock;
  };
})();
