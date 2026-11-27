// world.js — the Windward Isles: terrain, sea, sky, clouds, landmarks, gates, traffic.
// All geometry is procedural; no textures are loaded from disk.

import {
  Mesh, boxGeom, cylinderGeom, coneGeom, sphereGeom, torusGeom, latheGeom,
  gridGeom, mergeGeoms, transformGeom, canvasTexture, blobTexture, propTexture,
  Trail,
} from './glcore.js';
import {
  clamp, lerp, smoothstep, noise2, fbm2, deg2rad, wrapAngle,
  mat4Identity, mat4Multiply, mat4Translate, mat4Scale, mat4RotateX, mat4RotateY, mat4RotateZ,
  mat4FromPose, normalize, headingForward,
} from './math3.js';
import { buildAIPlane } from './plane.js';

// The archipelago. Foam rings, the minimap and the sea shader all use this list.
export const ISLANDS = [
  { cx: 0, cz: 0, r: 1050, peak: 58, kind: 'main' },
  { cx: 2400, cz: -1600, r: 750, peak: 150, kind: 'volcano' },
  { cx: -2600, cz: -1200, r: 850, peak: 26, kind: 'coral' },
  { cx: 1800, cz: 2300, r: 950, peak: 72, kind: 'green' },
  { cx: -2300, cz: 2100, r: 520, peak: 22, kind: 'small' },
  { cx: -140, cz: -990, r: 80, peak: 16, kind: 'rock' },
];
export const RUNWAY = { x0: -380, x1: 380, z: 0, elev: 6, width: 34 };
export const TOUCHDOWN = { x: -320, y: 6, z: 0 };
export const SUN_DIR = normalize([0.8, 0.2, 0.55]); // low golden sun, south-east: clear of the pitch ladder on the eastbound approach
export const SUN_COL = [1.0, 0.72, 0.42];
export const FOG_COL = [0.96, 0.72, 0.52];
export const FOG_NEAR = 500;
export const FOG_FAR = 6800;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function islandProfile(x, z, isl) {
  const d = Math.hypot(x - isl.cx, z - isl.cz) / isl.r;
  if (d >= 1) return 0;
  const t = 1 - d;
  let h = isl.peak * Math.pow(t, 1.5) * (0.72 + 0.55 * fbm2(x * 0.002 + 3, z * 0.002 + 8));
  if (isl.kind === 'main' || isl.kind === 'green') {
    // Ridged secondary relief so the big islands read as layered hills, not a dome.
    const ridge = 1 - Math.abs(fbm2(x * 0.004 + 21, z * 0.004 + 7));
    h += isl.peak * 0.22 * ridge * ridge * t;
  }
  if (isl.kind === 'volcano') h -= 55 * Math.exp(-Math.pow(d * 4.2, 2));
  return h;
}

// The one ground truth: the mesh, the flight model and the minimap all read this.
export function terrainHeight(x, z) {
  let h = 0;
  for (const isl of ISLANDS) h = Math.max(h, islandProfile(x, z, isl));
  // Flatten the runway strip on the main island.
  if (Math.abs(z) < 78 && x > -480 && x < 480) {
    const f = smoothstep(78, 45, Math.abs(z)) * smoothstep(480, 420, Math.abs(x));
    h = lerp(h, RUNWAY.elev, f);
  }
  // Carve a shallow approach valley west of the runway so the strip reads
  // from the spawn: lower the terrain up to 20 m but keep its natural relief
  // and colour, so the sightline gate -> chevrons -> runway stays open
  // without a flat, dark scar across the hillside. The carve runs at full
  // strength right up to the runway threshold, or the last hill hides it.
  if (Math.abs(z) < 70 && x > -980 && x < -380) {
    const f = smoothstep(70, 35, Math.abs(z)) * smoothstep(-980, -820, x) * smoothstep(-380, -440, x);
    h = lerp(h, Math.max(RUNWAY.elev, h - 20), f);
  }
  return h;
}

function terrainColor(x, z, h, slope, isl) {
  const v = 0.9 + 0.2 * noise2(x * 0.05, z * 0.05);
  let c;
  if (isl.kind === 'volcano') {
    c = h > isl.peak * 0.45 ? [0.22, 0.2, 0.19] : [0.3, 0.27, 0.24];
    if (slope > 0.5) c = [0.16, 0.15, 0.14];
  } else if (isl.kind === 'coral') {
    c = h < 3 ? [0.86, 0.8, 0.6] : [0.42, 0.62, 0.32];
  } else if (h < 3.5) {
    c = [0.84, 0.74, 0.52]; // sand
  } else if (slope > 0.45 || h > isl.peak * 0.78) {
    c = [0.44, 0.4, 0.35]; // rock / cliff
  } else if (h < 5) {
    c = [0.72, 0.68, 0.42]; // sand-grass blend
  } else {
    const dry = noise2(x * 0.008 + 11, z * 0.008 + 4);
    c = dry > 0.6 ? [0.52, 0.56, 0.26] : [0.22, 0.44, 0.18]; // grass, dry patches
    // Darken valleys and steep ground so the relief reads from the air.
    const shade = 1 - clamp(slope * 0.35, 0, 0.3) - clamp((h - isl.peak * 0.4) * 0.002, 0, 0.12);
    c = [c[0] * shade, c[1] * shade, c[2] * shade];
  }
  // Faceted steps: quantise the fine noise so cliff faces read as flat facets.
  const facet = 0.94 + 0.12 * Math.floor(noise2(x * 0.03 + 5, z * 0.03 + 9) * 4) / 4;
  return [c[0] * v * facet, c[1] * v * facet, c[2] * v * facet];
}

function buildIslandMesh(isl, seg) {
  const g = { pos: [], nor: [], col: [], uv: [], idx: [] };
  const r = isl.r;
  const step = (r * 2) / seg;
  const H = (x, z) => terrainHeight(x, z);
  const pushV = (x, z) => {
    const h = H(x, z);
    const hx = H(x + 6, z) - H(x - 6, z);
    const hz = H(x, z + 6) - H(x, z - 6);
    const slope = Math.hypot(hx, hz) / 12;
    const n = normalize([-hx / 12, 1, -hz / 12]);
    const c = terrainColor(x, z, h, slope, isl);
    g.pos.push(x, h, z);
    g.nor.push(n[0], n[1], n[2]);
    g.col.push(c[0], c[1], c[2]);
    g.uv.push(0, 0);
    return g.pos.length / 3 - 1;
  };
  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const x0 = isl.cx - r + i * step, x1 = x0 + step;
      const z0 = isl.cz - r + j * step, z1 = z0 + step;
      const corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      const inside = corners.map(([x, z]) => Math.hypot(x - isl.cx, z - isl.cz) / r);
      if (inside.every((d) => d > 1.03)) continue;
      // Pull outside corners back onto the shoreline so the island meets the sea.
      const pts = corners.map(([x, z], k) => {
        let d = inside[k];
        if (d > 1) {
          const s = 0.995 / d;
          return [isl.cx + (x - isl.cx) * s, isl.cz + (z - isl.cz) * s];
        }
        return [x, z];
      });
      const a = pushV(pts[0][0], pts[0][1]);
      const b = pushV(pts[1][0], pts[1][1]);
      const c2 = pushV(pts[2][0], pts[2][1]);
      const d2 = pushV(pts[3][0], pts[3][1]);
      g.idx.push(a, b, c2, a, c2, d2);
    }
  }
  return g;
}

function roofGeom(w, h, d, col) {
  const g = { pos: [], nor: [], col: [], uv: [], idx: [] };
  const x = w / 2, z = d / 2;
  const tri = (a, b, c, n) => {
    const base = g.pos.length / 3;
    g.pos.push(...a, ...b, ...c);
    g.nor.push(...n, ...n, ...n);
    g.col.push(...col, ...col, ...col);
    g.uv.push(0, 0, 1, 0, 1, 1);
    g.idx.push(base, base + 1, base + 2);
  };
  const quad = (a, b, c, dd, n) => { tri(a, b, c, n); tri(a, c, dd, n); };
  const n1 = normalize([0, z, h]), n2 = normalize([0, -z, h]);
  quad([-x, 0, -z], [x, 0, -z], [x, h, 0], [-x, h, 0], n1);
  quad([-x, h, 0], [x, h, 0], [x, 0, z], [-x, 0, z], n2);
  tri([-x, 0, -z], [-x, 0, z], [-x, h, 0], [-1, 0, 0]);
  tri([x, 0, z], [x, 0, -z], [x, h, 0], [1, 0, 0]);
  return g;
}

function buildTrees() {
  const rnd = mulberry32(20261127);
  const parts = [];
  const counts = { main: 340, green: 210, coral: 90, small: 45, volcano: 20 };
  const trunk = [0.36, 0.25, 0.15];
  const leaf1 = [0.12, 0.32, 0.14];
  const leaf2 = [0.16, 0.42, 0.17];
  for (const isl of ISLANDS) {
    const n = counts[isl.kind] || 0;
    for (let k = 0; k < n; k++) {
      const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * isl.r * 0.94;
      const x = isl.cx + Math.cos(a) * rr, z = isl.cz + Math.sin(a) * rr;
      const h = terrainHeight(x, z);
      if (h < 3.5 || h > isl.peak * 0.62) continue;
      if (Math.abs(z) < 85 && x > -520 && x < 520) continue; // runway corridor
      if (x > 120 && x < 450 && z > 90 && z < 290) continue; // village
      if (Math.hypot(x + 140, z + 990) < 45) continue; // lighthouse rock
      const s = 0.9 + rnd() * 0.8;
      // Two tree shapes for variety: the classic twin-cone pine and a round
      // broadleaf canopy (sphere on a trunk).
      const broadleaf = rnd() < 0.3;
      const crown = broadleaf
        ? transformGeom(sphereGeom(1.9, 8, 5, leaf2), mat4Translate(0, 3.6 * s, 0))
        : mergeGeoms([
          transformGeom(coneGeom(1.6, 3.0, 6, leaf1), mat4Translate(0, 2.8 * s, 0)),
          transformGeom(coneGeom(1.05, 2.4, 6, leaf2), mat4Translate(0, 4.4 * s, 0)),
        ]);
      const tree = mergeGeoms([
        transformGeom(cylinderGeom(0.16, 0.24, 1.5, 5, trunk), mat4Translate(0, 0.75 * s, 0)),
        crown,
      ]);
      transformGeom(tree, mat4Multiply(mat4Translate(x, h - 0.2, z), mat4Scale(s, s, s)));
      parts.push(tree);
    }
  }
  return mergeGeoms(parts);
}

function buildVillage() {
  const rnd = mulberry32(77);
  const parts = [];
  const walls = [[0.92, 0.88, 0.78], [0.95, 0.9, 0.82], [0.88, 0.82, 0.7], [0.94, 0.86, 0.72]];
  const roofs = [[0.62, 0.2, 0.14], [0.72, 0.32, 0.16], [0.5, 0.3, 0.18], [0.66, 0.24, 0.2]];
  const spots = [];
  for (let i = 0; i < 18; i++) spots.push([150 + rnd() * 280, 115 + rnd() * 150]);
  for (let i = 0; i < 10; i++) spots.push([-520 + rnd() * 190, 150 + rnd() * 120]);
  for (const [x, z] of spots) {
    const y = terrainHeight(x, z);
    const w = 5 + rnd() * 3, d = 4.5 + rnd() * 2.5;
    const wc = walls[Math.floor(rnd() * walls.length)];
    const rc = roofs[Math.floor(rnd() * roofs.length)];
    const house = mergeGeoms([
      transformGeom(boxGeom(w, 3.6, d, wc), mat4Translate(0, 1.8, 0)),
      transformGeom(roofGeom(w + 0.8, 2.2, d + 0.8, rc), mat4Translate(0, 3.6, 0)),
    ]);
    transformGeom(house, mat4Multiply(mat4Translate(x, y, z), mat4RotateY(rnd() * Math.PI)));
    parts.push(house);
  }
  return mergeGeoms(parts);
}

function buildLighthouse() {
  const base = terrainHeight(-140, -990);
  const white = [0.93, 0.92, 0.88], red = [0.72, 0.16, 0.12], dark = [0.12, 0.12, 0.14];
  const tower = mergeGeoms([
    transformGeom(cylinderGeom(5.2, 6.2, 3, 10, [0.5, 0.48, 0.44]), mat4Translate(0, 1.5, 0)),
    transformGeom(cylinderGeom(3.0, 3.3, 9, 12, white), mat4Translate(0, 7.5, 0)),
    transformGeom(cylinderGeom(2.85, 2.95, 4.5, 12, red), mat4Translate(0, 14.2, 0)),
    transformGeom(cylinderGeom(2.6, 2.8, 9, 12, white), mat4Translate(0, 20.8, 0)),
    transformGeom(cylinderGeom(2.5, 2.7, 4.5, 12, red), mat4Translate(0, 27.5, 0)),
    transformGeom(cylinderGeom(3.6, 3.6, 1.2, 12, dark), mat4Translate(0, 30.4, 0)),
    transformGeom(cylinderGeom(2.0, 2.0, 3.4, 8, [0.15, 0.18, 0.22]), mat4Translate(0, 32.6, 0)),
    transformGeom(coneGeom(2.6, 2.2, 8, dark), mat4Translate(0, 35.4, 0)),
  ]);
  transformGeom(tower, mat4Scale(1.5, 1.5, 1.5)); // a big lighthouse, read from a kilometre out
  transformGeom(tower, mat4Translate(-140, base, -990));
  // Rotating beam: a long horizontal cone, drawn additively, spun in draw().
  const beam = transformGeom(coneGeom(7, 150, 10, [1.0, 0.9, 0.6]), mat4RotateZ(-Math.PI / 2));
  transformGeom(beam, mat4Translate(75, 0, 0));
  return { mesh: tower, beam, lampPos: [-140, base + 48.9, -990], base };
}

function buildTower() {
  const gray = [0.62, 0.64, 0.66], glass = [0.1, 0.16, 0.24];
  const t = mergeGeoms([
    transformGeom(boxGeom(5, 20, 5, gray), mat4Translate(0, 10, 0)),
    transformGeom(boxGeom(9.5, 3.6, 9.5, glass), mat4Translate(0, 21.8, 0)),
    transformGeom(boxGeom(10.5, 0.7, 10.5, gray), mat4Translate(0, 24, 0)),
    transformGeom(cylinderGeom(0.08, 0.08, 6, 4, [0.8, 0.8, 0.8]), mat4Translate(0, 27, 0)),
  ]);
  transformGeom(t, mat4Translate(70, terrainHeight(70, 95), 95));
  return t;
}

function buildHangars() {
  const parts = [];
  for (const hx of [210, 300]) {
    const body = [0.55, 0.6, 0.58], roof = [0.42, 0.46, 0.44], door = [0.22, 0.24, 0.26];
    const h = mergeGeoms([
      transformGeom(boxGeom(30, 9, 22, body), mat4Translate(0, 4.5, 0)),
      transformGeom(roofGeom(31, 5, 23, roof), mat4Translate(0, 9, 0)),
      transformGeom(boxGeom(24, 7, 0.6, door), mat4Translate(0, 3.5, 11.1)),
    ]);
    transformGeom(h, mat4Translate(hx, terrainHeight(hx, -95), -95));
    parts.push(h);
  }
  return mergeGeoms(parts);
}

function buildPier() {
  const parts = [];
  const wood = [0.5, 0.38, 0.22];
  for (let i = 0; i < 10; i++) {
    const p = transformGeom(boxGeom(2.4, 0.3, 6.5, wood), mat4Translate(-430, 1.3, 216 + i * 6.4));
    parts.push(p);
  }
  for (let i = 0; i < 6; i++) {
    parts.push(transformGeom(cylinderGeom(0.18, 0.18, 3, 5, [0.3, 0.22, 0.12]),
      mat4Translate(-431.2, 0.4, 216 + i * 12)));
    parts.push(transformGeom(cylinderGeom(0.18, 0.18, 3, 5, [0.3, 0.22, 0.12]),
      mat4Translate(-428.8, 0.4, 216 + i * 12)));
  }
  // Two moored boats.
  for (const [bx, bz, col] of [[-444, 262, [0.85, 0.85, 0.85]], [-418, 272, [0.75, 0.3, 0.2]]]) {
    const boat = mergeGeoms([
      transformGeom(boxGeom(6, 1.2, 2.4, col), mat4Translate(0, 0.6, 0)),
      transformGeom(boxGeom(2.4, 1.1, 1.8, [0.2, 0.25, 0.3]), mat4Translate(-0.5, 1.7, 0)),
    ]);
    transformGeom(boat, mat4Multiply(mat4Translate(bx, 0.2, bz), mat4RotateY(0.4)));
    parts.push(boat);
  }
  return mergeGeoms(parts);
}

function buildRig() {
  const rust = [0.5, 0.32, 0.2], gray = [0.55, 0.57, 0.6], dark = [0.25, 0.26, 0.28];
  const parts = [];
  for (const [lx, lz] of [[-20, -14], [20, -14], [-20, 14], [20, 14]]) {
    parts.push(transformGeom(cylinderGeom(1.3, 1.6, 30, 8, rust), mat4Translate(lx, 11, lz)));
  }
  parts.push(transformGeom(boxGeom(52, 5, 36, gray), mat4Translate(0, 28.5, 0)));
  parts.push(transformGeom(boxGeom(10, 4, 8, [0.7, 0.45, 0.15]), mat4Translate(-14, 33, -8)));
  parts.push(transformGeom(boxGeom(8, 3.5, 8, [0.2, 0.45, 0.6]), mat4Translate(12, 32.8, 6)));
  // Derrick: four converging legs + top.
  for (const [lx, lz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) {
    const leg = cylinderGeom(0.5, 0.7, 26, 6, dark);
    transformGeom(leg, mat4Multiply(mat4Translate(lx * 0.55, 44, lz * 0.55), mat4RotateX(lz > 0 ? -0.09 : 0.09)));
    transformGeom(leg, mat4RotateZ(lx > 0 ? 0.09 : -0.09));
    parts.push(leg);
  }
  parts.push(transformGeom(boxGeom(4, 3, 4, dark), mat4Translate(0, 58, 0)));
  // Crane arm.
  parts.push(transformGeom(cylinderGeom(0.9, 1.1, 10, 6, gray), mat4Translate(18, 36, -12)));
  const arm = boxGeom(20, 1.4, 1.4, gray);
  transformGeom(arm, mat4Multiply(mat4Translate(24, 44, -12), mat4RotateZ(-0.5)));
  parts.push(arm);
  // Flare stack.
  parts.push(transformGeom(cylinderGeom(0.7, 0.9, 14, 8, dark), mat4Translate(-22, 38, 14)));
  const rig = mergeGeoms(parts);
  transformGeom(rig, mat4Translate(1500, 0, 900));
  return { mesh: rig, flarePos: [1478, 46, 914] };
}

// ---- runway texture: asphalt, centreline, thresholds, 09 / 27 numerals ----
function runwayTexture(gl) {
  return canvasTexture(gl, 2048, 96, (ctx, w, h) => {
    ctx.fillStyle = '#2c3034';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 2600; i++) {
      ctx.fillStyle = `rgba(255,255,255,${0.02 + Math.random() * 0.03})`;
      ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    }
    ctx.fillStyle = '#e8e8e4';
    ctx.fillRect(0, 3, w, 3);
    ctx.fillRect(0, h - 6, w, 3);
    // Centreline dashes.
    for (let x = 40; x < w - 40; x += 96) ctx.fillRect(x, h / 2 - 3, 56, 6);
    // Threshold bars at both ends.
    for (const bx of [26, 2022]) {
      for (let i = 0; i < 6; i++) ctx.fillRect(bx, 8 + i * 14, 34, 8);
    }
    // Touchdown zone bars.
    for (const bx of [300, 420, 540]) {
      ctx.fillRect(bx, 12, 46, 8);
      ctx.fillRect(bx, h - 20, 46, 8);
    }
    ctx.fillStyle = '#f2f2ee';
    ctx.font = 'bold 64px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.save();
    ctx.translate(150, h / 2);
    ctx.rotate(Math.PI / 2); // tops point east: reads upright on approach from the west
    ctx.fillText('09', 0, 0);
    ctx.restore();
    ctx.save();
    ctx.translate(w - 150, h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('27', 0, 0);
    ctx.restore();
  });
}

// ---- gates: gold ring + cyan inner ring + corner marks, facing the approach ----
// Ring radius 20 m: compact enough that the runway reads through the opening.
function buildGateMesh() {
  const gold = [1.0, 0.72, 0.18], cyan = [0.2, 0.85, 0.95];
  const ring = transformGeom(torusGeom(20, 1.3, 28, 8, gold), mat4RotateZ(Math.PI / 2));
  const inner = transformGeom(torusGeom(16.5, 0.5, 28, 6, cyan), mat4RotateZ(Math.PI / 2));
  const parts = [ring, inner];
  for (const a of [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4]) {
    const m = transformGeom(boxGeom(3.2, 3.2, 1.2, gold), mat4Translate(0, Math.cos(a) * 20, Math.sin(a) * 20));
    parts.push(m);
  }
  return mergeGeoms(parts);
}

function buildClouds() {
  const rnd = mulberry32(99);
  const parts = [];
  const spots = [
    [-900, 260, -500], [-400, 310, 520], [300, 280, -720], [-1500, 340, 900],
    [1200, 300, -300], [700, 380, 1100], [-2200, 300, -300], [2200, 340, 600],
    [400, 420, 1800], [-800, 380, -1600], [2600, 300, -1800], [-2600, 360, 1400],
    [900, 330, -1500], [-300, 460, 2400], [3200, 380, 1500],
    [-1700, 300, 300], [1500, 260, 1400], [-500, 330, -2100], [2400, 290, -700],
    [-2900, 320, -600], [600, 300, 2600], [-1200, 420, 1900], [1900, 360, 2100],
    [300, 300, -2400], [-2400, 300, 2200], [800, 430, -2200], [-700, 290, 1500],
  ];
  for (const [cx, cy, cz] of spots) {
    const n = 5 + Math.floor(rnd() * 4);
    for (let i = 0; i < n; i++) {
      const r = 26 + rnd() * 38;
      const bx = cx + (rnd() - 0.5) * 130, by = cy + (rnd() - 0.5) * 16, bz = cz + (rnd() - 0.5) * 90;
      const warm = 0.92 + rnd() * 0.08;
      const blob = sphereGeom(r, 10, 6, [warm, 0.93 * warm, 0.86 * warm], (j, rings) =>
        j < rings / 2 ? [0.99, 0.97, 0.93] : [0.9, 0.87, 0.82]);
      transformGeom(blob, mat4Multiply(mat4Translate(bx, by, bz), mat4Scale(1, 0.55, 1)));
      parts.push(blob);
    }
  }
  // High second layer, thin and bright.
  for (const [cx, cy, cz] of [[-1400, 520, -900], [600, 560, 1400], [2200, 500, -1400], [-2400, 540, 600], [100, 580, -2600]]) {
    const n = 6 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) {
      const r = 30 + rnd() * 34;
      const blob = sphereGeom(r, 10, 6, [0.98, 0.96, 0.93]);
      transformGeom(blob, mat4Multiply(
        mat4Translate(cx + (rnd() - 0.5) * 220, cy + (rnd() - 0.5) * 14, cz + (rnd() - 0.5) * 140),
        mat4Scale(1, 0.45, 1),
      ));
      parts.push(blob);
    }
  }
  // Storm bank to the north-east: dark bellies, warm-lit tops (storm-break light).
  for (const [cx, cy, cz] of [[2600, 430, -2600], [3200, 390, -1800], [1800, 470, -3200], [3800, 420, -2400]]) {
    const n = 7 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) {
      const r = 55 + rnd() * 55;
      const blob = sphereGeom(r, 10, 6, [0.24, 0.25, 0.3], (j, rings) =>
        j < rings / 2 ? [0.88, 0.58, 0.38] : [0.2, 0.21, 0.26]);
      transformGeom(blob, mat4Multiply(
        mat4Translate(cx + (rnd() - 0.5) * 260, cy + (rnd() - 0.5) * 30, cz + (rnd() - 0.5) * 180),
        mat4Scale(1, 0.5, 1),
      ));
      parts.push(blob);
    }
  }
  return mergeGeoms(parts);
}

function buildCirrus() {
  const parts = [];
  const spots = [[-600, 560, -1200, 0.4], [800, 620, 600, -0.3], [-1800, 580, 800, 0.9], [1500, 600, -900, 0.1]];
  for (const [x, y, z, ry] of spots) {
    const c = sphereGeom(90, 10, 5, [1, 1, 1]);
    transformGeom(c, mat4Multiply(mat4Translate(x, y, z), mat4Multiply(mat4RotateY(ry), mat4Scale(2.6, 0.14, 0.7))));
    parts.push(c);
  }
  return mergeGeoms(parts);
}

// ---- billboard batch: one draw call for sprites / particles ----
class BillBatch {
  constructor(gl, maxSprites) {
    this.gl = gl;
    this.max = maxSprites;
    const idx = [];
    for (let i = 0; i < maxSprites; i++) {
      const a = i * 4;
      idx.push(a, a + 1, a + 2, a, a + 2, a + 3);
    }
    this.data = new Float32Array(maxSprites * 4 * 11);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    this.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    this.count = 0;
  }
  begin() { this.count = 0; }
  add(center, sx, sy, color) {
    if (this.count >= this.max) return;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let k = 0; k < 4; k++) {
      const o = (this.count * 4 + k) * 11;
      this.data[o] = center[0]; this.data[o + 1] = center[1]; this.data[o + 2] = center[2];
      this.data[o + 3] = sx; this.data[o + 4] = sy;
      this.data[o + 5] = color[0]; this.data[o + 6] = color[1]; this.data[o + 7] = color[2]; this.data[o + 8] = color[3];
      this.data[o + 9] = corners[k][0]; this.data[o + 10] = corners[k][1];
    }
    this.count++;
  }
  draw(prog, vp, right, up) {
    if (this.count === 0) return;
    const gl = this.gl;
    gl.useProgram(prog);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uVP'), false, vp);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uRight'), right);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uUp'), up);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, this.count * 44), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    const stride = 11 * 4;
    const attr = (name, size, off) => {
      const loc = gl.getAttribLocation(prog, name);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4); }
    };
    attr('aCenter', 3, 0); attr('aSize', 2, 3); attr('aCol', 4, 5); attr('aUV', 2, 9);
    gl.drawElements(gl.TRIANGLES, this.count * 6, gl.UNSIGNED_SHORT, 0);
  }
}

// ---- particles: smoke, spray, splash, flare embers ----
class Particles {
  constructor(gl) {
    this.batch = new BillBatch(gl, 320);
    this.list = [];
  }
  spawn(pos, vel, life, size0, size1, color, gravity = 0, drag = 0.98) {
    if (this.list.length >= 300) this.list.shift();
    this.list.push({ pos: [...pos], vel: [...vel], life, maxLife: life, size0, size1, color, gravity, drag });
  }
  burst(pos, n, opts) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, e = (Math.random() - 0.3) * Math.PI;
      const sp = opts.speed * (0.4 + Math.random() * 0.8);
      this.spawn(
        [pos[0] + (Math.random() - 0.5) * (opts.spread || 2), pos[1] + Math.random() * 1, pos[2] + (Math.random() - 0.5) * (opts.spread || 2)],
        [Math.cos(a) * Math.cos(e) * sp, Math.sin(e) * sp + (opts.up || 0), Math.sin(a) * Math.cos(e) * sp],
        opts.life * (0.6 + Math.random() * 0.8),
        opts.size0, opts.size1, opts.color, opts.gravity || 0, opts.drag || 0.96,
      );
    }
  }
  update(dt) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      p.life -= dt;
      if (p.life <= 0) { this.list.splice(i, 1); continue; }
      p.vel[1] += p.gravity * dt;
      p.vel[0] *= p.drag; p.vel[1] *= p.drag; p.vel[2] *= p.drag;
      p.pos[0] += p.vel[0] * dt; p.pos[1] += p.vel[1] * dt; p.pos[2] += p.vel[2] * dt;
      if (p.pos[1] < 0.3) { p.pos[1] = 0.3; p.vel[1] = Math.abs(p.vel[1]) * 0.3; }
    }
  }
  draw(prog, vp, right, up) {
    this.batch.begin();
    for (const p of this.list) {
      const age = 1 - p.life / p.maxLife;
      const size = lerp(p.size0, p.size1, age);
      const fade = age < 0.12 ? age / 0.12 : 1 - smoothstep(0.55, 1, age);
      this.batch.add(p.pos, size, size, [p.color[0], p.color[1], p.color[2], p.color[3] * fade]);
    }
    this.batch.draw(prog, vp, right, up);
  }
}

function mat4FromBasis(right, up, fwd, pos) {
  const o = mat4Identity();
  o[0] = right[0]; o[1] = right[1]; o[2] = right[2];
  o[4] = up[0]; o[5] = up[1]; o[6] = up[2];
  o[8] = fwd[0]; o[9] = fwd[1]; o[10] = fwd[2];
  o[12] = pos[0]; o[13] = pos[1]; o[14] = pos[2];
  return o;
}

// ---- the world: build once, draw every frame ----
export function buildWorld(gl, programs) {
  const whiteTex = canvasTexture(gl, 1, 1, (ctx) => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1, 1); });
  const blobTex = blobTexture(gl);
  const runwayTex = runwayTexture(gl);
  const terrainGeom = mergeGeoms(ISLANDS.map((isl) => buildIslandMesh(isl, 48)));
  const lh = buildLighthouse();
  const rig = buildRig();
  const W = {
    gl, programs,
    terrain: new Mesh(gl, terrainGeom),
    trees: new Mesh(gl, buildTrees()),
    village: new Mesh(gl, buildVillage()),
    lighthouse: lh,
    lighthouseMesh: new Mesh(gl, lh.mesh),
    tower: new Mesh(gl, buildTower()),
    hangars: new Mesh(gl, buildHangars()),
    pier: new Mesh(gl, buildPier()),
    rig,
    rigMesh: new Mesh(gl, rig.mesh),
    runway: new Mesh(gl, (() => {
      const g = { pos: [], nor: [], col: [], uv: [], idx: [] };
      const y = RUNWAY.elev + 0.08;
      const x0 = RUNWAY.x0 - 10, x1 = RUNWAY.x1 + 10, z0 = -18, z1 = 18;
      const n = [0, 1, 0], c = [1, 1, 1];
      const push = (x, z, u, v) => {
        g.pos.push(x, y, z); g.nor.push(...n); g.col.push(...c); g.uv.push(u, v);
        return g.pos.length / 3 - 1;
      };
      const a = push(x0, z0, 0, 0), b = push(x1, z0, 1, 0), cc = push(x1, z1, 1, 1), d = push(x0, z1, 0, 1);
      g.idx.push(a, b, cc, a, cc, d);
      return g;
    })()),
    gateMesh: new Mesh(gl, buildGateMesh()),
    clouds: new Mesh(gl, buildClouds()),
    cirrus: new Mesh(gl, buildCirrus()),
    smokeSprites: new BillBatch(gl, 32),
    sky: new Mesh(gl, sphereGeom(1, 24, 12, [1, 1, 1])),
    sea: new Mesh(gl, gridGeom(9000, 90)),
    beamMesh: new Mesh(gl, lh.beam),
    aiPlane1: buildAIPlane(gl, [0.95, 0.75, 0.15]),
    aiPlane2: buildAIPlane(gl, [0.85, 0.2, 0.15]),
    boatMesh: new Mesh(gl, mergeGeoms([
      transformGeom(boxGeom(7, 1.4, 2.6, [0.92, 0.92, 0.9]), mat4Translate(0, 0.7, 0)),
      transformGeom(boxGeom(2.6, 1.2, 2.0, [0.2, 0.3, 0.38]), mat4Translate(-0.6, 1.9, 0)),
    ])),
    sprites: new BillBatch(gl, 8),
    particles: new Particles(gl),
    labels: [],
    gateState: { gates: [], active: 0 },
    ai: {
      p1: { angle: 0.6, r: 1300, alt: 200, speed: 55 },
      p2: { angle: 2.4, r: 550, alt: 115, speed: 45, cx: -2600, cz: -1200 },
    },
    boats: [
      { a: [-600, 400], b: [600, 700], pos: [-600, 400], speed: 7, trail: new Trail(gl, 26, 1.4, 6, [0.9, 0.95, 0.95], 0.32) },
      { a: [800, -800], b: [200, -1400], pos: [800, -800], speed: 6, trail: new Trail(gl, 26, 1.4, 6, [0.9, 0.95, 0.95], 0.32) },
      { a: [-1500, 1500], b: [-800, 900], pos: [-1500, 1500], speed: 8, trail: new Trail(gl, 26, 1.4, 6, [0.9, 0.95, 0.95], 0.32) },
    ],
    volcanoTimer: 0,
    flareTimer: 0,
    time: 0,
  };
  // PAPI + runway edge + approach lights, one emissive mesh. The PAPI itself
  // is a separate dynamic mesh (see buildPapiGeom): its four lamps are big,
  // bright, and re-coloured from the live glide deviation, so they always
  // agree with the ILS readout.
  const lightParts = [];
  for (let x = RUNWAY.x0 + 20; x <= RUNWAY.x1 - 20; x += 60) {
    for (const z of [-19, 19]) {
      lightParts.push(transformGeom(boxGeom(0.9, 0.7, 0.9, [0.75, 0.9, 1.0]), mat4Translate(x, RUNWAY.elev + 0.5, z)));
    }
  }
  for (let x = -400; x >= -550; x -= 30) {
    lightParts.push(transformGeom(boxGeom(1.0, 0.6, 1.0, [1, 1, 1]), mat4Translate(x, RUNWAY.elev + 0.4, 0)));
  }
  for (let z = -12; z <= 12; z += 6) {
    lightParts.push(transformGeom(boxGeom(1.0, 0.6, 1.0, [1, 1, 1]), mat4Translate(-460, RUNWAY.elev + 0.4, z)));
  }
  W.lights = new Mesh(gl, mergeGeoms(lightParts));
  // PAPI: rebuilt only when the glide state changes (see drawWorld).
  W.papiState = null;
  W.papiMesh = null;
  // Lava glow spots in the volcano crater.
  const lavaParts = [];
  for (const [lx, lz] of [[2380, -1580], [2430, -1620], [2400, -1560]]) {
    lavaParts.push(transformGeom(sphereGeom(7, 8, 4, [1.0, 0.35, 0.08]), mat4Translate(lx, 118, lz)));
  }
  W.lava = new Mesh(gl, mergeGeoms(lavaParts));
  W.whiteTex = whiteTex;
  W.blobTex = blobTex;
  W.runwayTex = runwayTex;
  return W;
}

// ---- PAPI: four big lamps left of the threshold, re-coloured from the live
// glide deviation so they always agree with the ILS readout (same 3-degree
// path math as the HUD). Row order is nearest the runway first: on glide the
// inner two are red and the outer two white; the red/white boundary walks
// outward as the approach sinks. Lamps sit at x=-395, clear of the final
// gate ring's sightline from the approach.
// Glide state, as in hud.js ilsStatus.
function papiStateFor(sim) {
  const dx = TOUCHDOWN.x - sim.pos[0], dz = TOUCHDOWN.z - sim.pos[2];
  const dist = Math.hypot(dx, dz);
  const bearing = (Math.atan2(dx, -dz) * 180) / Math.PI;
  const aligned =
    Math.abs(wrapAngle(bearing - sim.heading)) < 25 &&
    Math.abs(dz) < 200 && sim.pos[0] < TOUCHDOWN.x + 100 && dist < 2500;
  if (!aligned) return 'path';
  const idealFt = (TOUCHDOWN.y + dist * Math.tan((3 * Math.PI) / 180)) * 3.28084;
  const dev = sim.altFt - idealFt;
  if (dev > 120) return 'high4';
  if (dev > 40) return 'high';
  if (dev < -120) return 'low4';
  if (dev < -40) return 'low';
  return 'path';
}
const PAPI_X = -395;
// Tucked against the runway edge (asphalt ends at z=-18) and shrunk: the old
// big lamps sat 10-30 m out on the grass and read as stray white dots under
// the wing. The row is now a tight cluster starting at the edge, so it reads
// as one runway light fixture, not dots scattered on the grass.
const PAPI_Z = [-19, -21.5, -24, -26.5];
function buildPapiGeom(state) {
  const W = [1, 1, 1], R = [1, 0.15, 0.1];
  const cols = {
    high4: [W, W, W, W], high: [R, W, W, W], path: [R, R, W, W],
    low: [R, R, R, W], low4: [R, R, R, R],
  }[state];
  const parts = [];
  PAPI_Z.forEach((z, i) => {
    parts.push(transformGeom(boxGeom(1.4, 2.5, 2, cols[i]), mat4Translate(PAPI_X, RUNWAY.elev + 2.5, z)));
    parts.push(transformGeom(boxGeom(0.4, 2, 0.4, [0.25, 0.25, 0.26]), mat4Translate(PAPI_X, RUNWAY.elev + 1, z)));
  });
  return mergeGeoms(parts);
}

export function setWorldGates(W, gates, activeIndex) {
  const gl = W.gl;
  // Drop old label textures.
  for (const l of W.labels) gl.deleteTexture(l.tex.tex);
  W.labels = gates.map((g, i) => {
    const t = canvasTexture(gl, 512, 96, () => {});
    return { gate: g, index: i, tex: t, lastText: '' };
  });
  W.gateState = { gates, active: activeIndex };
}

function drawGateLabel(W, label, cam, planePos) {
  const gl = W.gl;
  const g = label.gate;
  const dist = Math.hypot(planePos[0] - g.pos[0], planePos[1] - g.pos[1], planePos[2] - g.pos[2]);
  const state = label.index < W.gateState.active ? 'done' : label.index === W.gateState.active ? 'active' : 'next';
  const text = `GATE ${label.index + 1} · ${Math.round(dist)} M`;
  if (text !== label.lastText || state !== label.lastState) {
    label.lastText = text; label.lastState = state;
    const ctx = label.tex.canvas.getContext('2d');
    ctx.clearRect(0, 0, 512, 96);
    ctx.fillStyle = state === 'active' ? 'rgba(12,20,28,0.82)' : 'rgba(12,20,28,0.6)';
    ctx.beginPath(); ctx.roundRect(6, 10, 500, 76, 18); ctx.fill();
    ctx.strokeStyle = state === 'active' ? '#ffc23d' : state === 'done' ? '#3ddc84' : '#9fb4c0';
    ctx.lineWidth = 4; ctx.stroke();
    ctx.fillStyle = state === 'active' ? '#ffc23d' : state === 'done' ? '#3ddc84' : '#cfe0e8';
    ctx.font = 'bold 56px ui-monospace, monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 50);
    // The canvas changed — re-upload it, or the GPU keeps the blank texture.
    gl.bindTexture(gl.TEXTURE_2D, label.tex.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, label.tex.canvas);
  }
  // The label floats well above the ring (66 m): any lower and it lands on
  // the pitch ladder's numbers or the bank arc, which sit in the same band
  // of the screen on every approach. Up here it sits in the clear gap
  // between the compass tape and the top of the arc, in all four shots.
  const pos = [g.pos[0], g.pos[1] + 66, g.pos[2]];
  const model = mat4FromBasis(cam.right, cam.up, cam.fwd, pos);
  const mvp = mat4Multiply(cam.vp, model);
  const prog = W.programs.mesh;
  gl.useProgram(prog);
  gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uMVP'), false, mvp);
  gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uModel'), false, model);
  gl.uniformMatrix3fv(gl.getUniformLocation(prog, 'uNor'), false, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
  gl.uniform1f(gl.getUniformLocation(prog, 'uUseTex'), 1);
  gl.uniform1f(gl.getUniformLocation(prog, 'uAlpha'), 1);
  gl.uniform1f(gl.getUniformLocation(prog, 'uEmis'), 0.25);
  gl.uniform1f(gl.getUniformLocation(prog, 'uSpec'), 0);
  gl.bindTexture(gl.TEXTURE_2D, label.tex.tex);
  W.labelQuad.bind(prog);
  W.labelQuad.draw();
}

// Shared label quad (32 x 6 m, centred), created lazily. Kept narrow on
// purpose: at full width the quad's corners grazed the pitch ladder's "20"
// numerals in the cockpit shot.
function labelQuadMesh(gl) {
  const g = { pos: [], nor: [], col: [], uv: [], idx: [] };
  const w = 16, h = 3;
  const push = (x, y, u, v) => {
    g.pos.push(x, y, 0); g.nor.push(0, 0, 1); g.col.push(1, 1, 1); g.uv.push(u, v);
    return g.pos.length / 3 - 1;
  };
  const a = push(-w, -h, 0, 1), b = push(w, -h, 1, 1), c = push(w, h, 1, 0), d = push(-w, h, 0, 0);
  g.idx.push(a, b, c, a, c, d);
  return new Mesh(gl, g);
}

export function updateWorld(W, dt, sim) {
  W.time += dt;
  const t = W.time;
  // Volcano smoke.
  W.volcanoTimer -= dt;
  if (W.volcanoTimer <= 0) {
    W.volcanoTimer = 0.14;
    W.particles.spawn(
      [2400 + (Math.random() - 0.5) * 30, 128, -1600 + (Math.random() - 0.5) * 30],
      [(Math.random() - 0.5) * 3, 9 + Math.random() * 5, (Math.random() - 0.5) * 3],
      7 + Math.random() * 3, 14, 46, [0.32, 0.3, 0.29, 0.5], 1.2, 0.995,
    );
  }
  // Orange smoke flare at the active drop zone.
  if (sim.dropZone && sim.dropZone.active) {
    W.flareTimer -= dt;
    if (W.flareTimer <= 0) {
      W.flareTimer = 0.09;
      const dz = sim.dropZone.pos;
      W.particles.spawn(
        [dz[0] + (Math.random() - 0.5) * 6, dz[1] + 2, dz[2] + (Math.random() - 0.5) * 6],
        [(Math.random() - 0.5) * 2, 16 + Math.random() * 6, (Math.random() - 0.5) * 2],
        4.5, 6, 22, [1.0, 0.45, 0.1, 0.75], 1.5, 0.99,
      );
    }
  }
  // Oil-rig flare flame flicker is drawn as a sprite; nothing to spawn.
  W.particles.update(dt);
  // AI planes on their circuits.
  const a1 = W.ai.p1;
  a1.angle += (a1.speed / a1.r) * dt;
  const a2 = W.ai.p2;
  a2.angle += (a2.speed / a2.r) * dt;
  // Boats: sail between waypoints, leave a wake.
  for (const b of W.boats) {
    const target = b.goingB ? b.b : b.a;
    const dx = target[0] - b.pos[0], dz = target[1] - b.pos[1];
    const d = Math.hypot(dx, dz);
    if (d < 12) { b.goingB = !b.goingB; continue; }
    b.pos[0] += (dx / d) * b.speed * dt;
    b.pos[1] += (dz / d) * b.speed * dt;
    b.heading = Math.atan2(dx, -dz) * 180 / Math.PI;
    b.trail.push([b.pos[0], 0.4, b.pos[1]]);
  }
  void t;
}

export function drawWorld(W, ctx) {
  const gl = W.gl;
  const { vp, cam, time, sim } = ctx;
  const mesh = W.programs.mesh;
  if (!W.labelQuad) W.labelQuad = labelQuadMesh(gl);
  const setMat = (o = {}) => {
    gl.uniform3fv(gl.getUniformLocation(mesh, 'uAmb'), o.amb || [0.45, 0.47, 0.52]);
    gl.uniform3fv(gl.getUniformLocation(mesh, 'uSunCol'), SUN_COL);
    gl.uniform1f(gl.getUniformLocation(mesh, 'uEmis'), o.emis || 0);
    gl.uniform1f(gl.getUniformLocation(mesh, 'uSpec'), o.spec ?? 0.12);
    gl.uniform1f(gl.getUniformLocation(mesh, 'uShine'), o.shine || 20);
    gl.uniform1f(gl.getUniformLocation(mesh, 'uAlpha'), o.alpha ?? 1);
    gl.uniform1f(gl.getUniformLocation(mesh, 'uUseTex'), o.useTex ? 1 : 0);
    gl.uniform3fv(gl.getUniformLocation(mesh, 'uSunDir'), SUN_DIR);
    gl.uniform3fv(gl.getUniformLocation(mesh, 'uFogCol'), FOG_COL);
    gl.uniform1f(gl.getUniformLocation(mesh, 'uFogNear'), FOG_NEAR);
    gl.uniform1f(gl.getUniformLocation(mesh, 'uFogFar'), FOG_FAR);
    gl.uniform3fv(gl.getUniformLocation(mesh, 'uCam'), cam.pos);
  };
  const draw = (m, model, mat) => {
    gl.useProgram(mesh);
    setMat(mat);
    const mvp = mat4Multiply(vp, model);
    gl.uniformMatrix4fv(gl.getUniformLocation(mesh, 'uMVP'), false, mvp);
    gl.uniformMatrix4fv(gl.getUniformLocation(mesh, 'uModel'), false, model);
    const n3 = new Float32Array([model[0], model[1], model[2], model[4], model[5], model[6], model[8], model[9], model[10]]);
    gl.uniformMatrix3fv(gl.getUniformLocation(mesh, 'uNor'), false, n3);
    if (mat && mat.tex) gl.bindTexture(gl.TEXTURE_2D, mat.tex.tex);
    else gl.bindTexture(gl.TEXTURE_2D, W.whiteTex.tex);
    m.bind(mesh);
    m.draw();
  };
  const I = mat4Identity();
  // --- sky dome (no depth write) ---
  gl.depthMask(false);
  gl.useProgram(W.programs.sky);
  const skyModel = mat4Multiply(mat4Translate(cam.pos[0], cam.pos[1], cam.pos[2]), mat4Scale(8200, 8200, 8200));
  gl.uniformMatrix4fv(gl.getUniformLocation(W.programs.sky, 'uMVP'), false, mat4Multiply(vp, skyModel));
  gl.uniform3fv(gl.getUniformLocation(W.programs.sky, 'uSunDir'), SUN_DIR);
  gl.uniform3fv(gl.getUniformLocation(W.programs.sky, 'uSunCol'), SUN_COL);
  gl.uniform3fv(gl.getUniformLocation(W.programs.sky, 'uZen'), [0.22, 0.42, 0.72]);
  gl.uniform3fv(gl.getUniformLocation(W.programs.sky, 'uHor'), [0.98, 0.76, 0.52]);
  gl.uniform3fv(gl.getUniformLocation(W.programs.sky, 'uHorWarm'), [1.0, 0.52, 0.22]);
  gl.uniform3fv(gl.getUniformLocation(W.programs.sky, 'uStormDir'), [0.6, 0.12, -0.75]);
  W.sky.bind(W.programs.sky);
  W.sky.draw();
  gl.depthMask(true);
  // --- sea ---
  const water = W.programs.water;
  gl.useProgram(water);
  gl.uniformMatrix4fv(gl.getUniformLocation(water, 'uMVP'), false, vp);
  gl.uniform1f(gl.getUniformLocation(water, 'uTime'), time);
  gl.uniform3fv(gl.getUniformLocation(water, 'uSunDir'), SUN_DIR);
  gl.uniform3fv(gl.getUniformLocation(water, 'uSunCol'), SUN_COL);
  gl.uniform3fv(gl.getUniformLocation(water, 'uCam'), cam.pos);
  gl.uniform3fv(gl.getUniformLocation(water, 'uFogCol'), FOG_COL);
  gl.uniform1f(gl.getUniformLocation(water, 'uFogNear'), FOG_NEAR);
  gl.uniform1f(gl.getUniformLocation(water, 'uFogFar'), FOG_FAR);
  const islArr = new Float32Array(24);
  ISLANDS.forEach((isl, i) => {
    islArr[i * 4] = isl.cx; islArr[i * 4 + 1] = isl.cz; islArr[i * 4 + 2] = isl.r; islArr[i * 4 + 3] = 90;
  });
  gl.uniform4fv(gl.getUniformLocation(water, 'uIslands'), islArr);
  W.sea.bind(water);
  W.sea.draw();
  // --- opaque world ---
  draw(W.terrain, I, { spec: 0.05, amb: [0.38, 0.4, 0.44] });
  draw(W.trees, I, { spec: 0.05 });
  draw(W.village, I, { spec: 0.1 });
  draw(W.lighthouseMesh, I, { spec: 0.25, shine: 32 });
  draw(W.tower, I, { spec: 0.3, shine: 40 });
  draw(W.hangars, I, { spec: 0.1 });
  draw(W.pier, I, { spec: 0.1 });
  draw(W.rigMesh, I, { spec: 0.2 });
  draw(W.runway, I, { useTex: true, tex: W.runwayTex, spec: 0.35, shine: 48 });
  draw(W.clouds, I, { spec: 0, amb: [0.88, 0.85, 0.8] });
  draw(W.lava, I, { emis: 0.9, spec: 0 });
  draw(W.lights, I, { emis: 1.4, spec: 0 });
  // PAPI: rebuilt only when the glide state changes, so the four lamps always
  // read the same story as the ILS status.
  const papiState = papiStateFor(sim);
  if (papiState !== W.papiState) {
    W.papiState = papiState;
    W.papiMesh = new Mesh(gl, buildPapiGeom(papiState));
  }
  draw(W.papiMesh, I, { emis: 1.8, spec: 0 });
  // Gates (gold, glowing).
  const gates = W.gateState.gates;
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    const passed = i < W.gateState.active;
    draw(W.gateMesh, mat4Translate(g.pos[0], g.pos[1], g.pos[2]),
      { emis: passed ? 0.12 : 0.6, spec: 0.3, shine: 40 });
  }
  // AI planes.
  const a1 = W.ai.p1;
  const p1Pos = [Math.cos(a1.angle) * a1.r, a1.alt, Math.sin(a1.angle) * a1.r];
  const p1Hdg = Math.atan2(-Math.sin(a1.angle), -Math.cos(a1.angle)) * 180 / Math.PI + 180;
  draw(W.aiPlane1, mat4FromPose(p1Pos, p1Hdg, 0, 10), { spec: 0.3 });
  const a2 = W.ai.p2;
  const p2Pos = [a2.cx + Math.cos(a2.angle) * a2.r, a2.alt, a2.cz + Math.sin(a2.angle) * a2.r];
  const p2Hdg = Math.atan2(-Math.sin(a2.angle), -Math.cos(a2.angle)) * 180 / Math.PI + 180;
  draw(W.aiPlane2, mat4FromPose(p2Pos, p2Hdg, 0, -8), { spec: 0.3 });
  // Boats.
  for (const b of W.boats) {
    draw(W.boatMesh, mat4FromPose([b.pos[0], 0.3, b.pos[1]], b.heading || 0, 0, 0), { spec: 0.4, shine: 60 });
  }
  // --- transparent pass ---
  gl.depthMask(false);
  // Additive glows: SRC_ALPHA/ONE so the alpha actually modulates the addition
  // (ONE/ONE would ignore alpha and render everything at full brightness).
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  // Lighthouse beam, rotating slowly.
  const beamModel = mat4Multiply(
    mat4Translate(W.lighthouse.lampPos[0], W.lighthouse.lampPos[1], W.lighthouse.lampPos[2]),
    mat4RotateY(time * 0.25),
  );
  draw(W.beamMesh, beamModel, { emis: 1, spec: 0, alpha: 0.12 });
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  // Cirrus.
  draw(W.cirrus, I, { alpha: 0.5, spec: 0, amb: [0.7, 0.68, 0.66] });
  // Smoke columns as stacked soft billboard puffs — a sharp vertical column
  // of smoke, not a solid cylinder (which read as a brown monolith) and not
  // a blurry blob. Orange at the drop zone while the drop is still live,
  // grey over the volcano crater.
  W.smokeSprites.begin();
  if (sim.dropZone && sim.dropZone.active) {
    const dz = sim.dropZone.pos;
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      W.smokeSprites.add(
        [dz[0] + Math.sin(i * 2.4) * 1.5, dz[1] + 4 + t * 58, dz[2] + Math.cos(i * 2.4) * 1.5],
        6 + t * 12, 6 + t * 12,
        [lerp(1.0, 0.4, t), lerp(0.48, 0.32, t), lerp(0.1, 0.28, t), 0.5],
      );
    }
  }
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    W.smokeSprites.add(
      [2400 + Math.sin(i * 2.1) * 4, 125 + t * 85, -1600 + Math.cos(i * 2.1) * 4],
      14 + t * 26, 14 + t * 26,
      [0.32, 0.3, 0.29, 0.42],
    );
  }
  gl.bindTexture(gl.TEXTURE_2D, W.blobTex.tex);
  W.smokeSprites.draw(W.programs.bill, vp, cam.right, cam.up);
  // Gate labels: the active gate only. The gates sit on one approach line,
  // so drawing every label stacks them on top of each other behind the first
  // ring, cut by it.
  for (const l of W.labels) if (l.index === W.gateState.active) drawGateLabel(W, l, cam, sim.pos);
  // Boat wakes (additive trails; their color is premultiplied by the fade).
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(mesh);
  setMat({ amb: [0, 0, 0], emis: 1, spec: 0, alpha: 1 });
  gl.uniformMatrix4fv(gl.getUniformLocation(mesh, 'uMVP'), false, vp);
  gl.uniformMatrix4fv(gl.getUniformLocation(mesh, 'uModel'), false, I);
  gl.uniformMatrix3fv(gl.getUniformLocation(mesh, 'uNor'), false, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
  gl.bindTexture(gl.TEXTURE_2D, W.whiteTex.tex);
  for (const b of W.boats) {
    b.trail.update(cam.right);
    b.trail.bind(mesh);
    b.trail.draw();
  }
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  // Sprites: sun disc + glow, rig flare flame, lighthouse lamp glow.
  gl.bindTexture(gl.TEXTURE_2D, W.blobTex.tex);
  W.sprites.begin();
  const sunPos = [cam.pos[0] + SUN_DIR[0] * 7800, cam.pos[1] + SUN_DIR[1] * 7800, cam.pos[2] + SUN_DIR[2] * 7800];
  W.sprites.add(sunPos, 420, 420, [1.0, 0.6, 0.25, 0.18]);
  W.sprites.add(sunPos, 150, 150, [1.0, 0.82, 0.5, 0.9]);
  const flick = 1 + Math.sin(time * 9) * 0.15;
  W.sprites.add(W.rig.flarePos, 16 * flick, 22 * flick, [1.0, 0.5, 0.12, 0.9]);
  W.sprites.add(W.lighthouse.lampPos, 14, 14, [1.0, 0.85, 0.5, 0.55]);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  W.sprites.draw(W.programs.bill, vp, cam.right, cam.up);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  // Particles.
  W.particles.draw(W.programs.bill, vp, cam.right, cam.up);
  gl.depthMask(true);
}
