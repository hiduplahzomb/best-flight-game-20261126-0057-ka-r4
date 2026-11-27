// plane.js — the hero twin-prop STOL amphibian, its cockpit interior, AI planes.
// Local space: +Z forward (nose), +X right (starboard), +Y up.

import {
  Mesh, boxGeom, cylinderGeom, coneGeom, sphereGeom, torusGeom, latheGeom, wingGeom,
  mergeGeoms, transformGeom, canvasTexture,
} from './glcore.js';
import {
  mat4Identity, mat4Multiply, mat4Translate, mat4Scale, mat4RotateX, mat4RotateY, mat4RotateZ,
} from './math3.js';

const WHITE = [0.94, 0.94, 0.92];
const RED = [0.78, 0.14, 0.1];
const NAVY = [0.1, 0.16, 0.32];
const DARK = [0.1, 0.11, 0.13];
const GLASS = [0.07, 0.09, 0.13];
const ALUM = [0.72, 0.74, 0.76];

// A flat disc with radial UVs, for the spinning prop (radial streak texture).
function discGeom(r, seg, col) {
  const g = { pos: [], nor: [], col: [], uv: [], idx: [] };
  const c = g.pos.length / 3;
  g.pos.push(0, 0, 0); g.nor.push(0, 0, 1); g.col.push(...col); g.uv.push(0.5, 0.5);
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    g.pos.push(Math.cos(a) * r, Math.sin(a) * r, 0);
    g.nor.push(0, 0, 1); g.col.push(...col); g.uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
  }
  for (let i = 0; i < seg; i++) {
    g.idx.push(c, c + 1 + i, c + 1 + ((i + 1) % seg));
  }
  return g;
}

function tubeBetween(p0, p1, r, col) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const len = Math.hypot(dx, dy, dz);
  const mid = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2];
  // Rotate the Y-axis cylinder onto the p0->p1 direction (yaw then pitch).
  const yaw = Math.atan2(dx, dz);
  const pitch = Math.atan2(dy, Math.hypot(dx, dz));
  const m = mat4Multiply(
    mat4Translate(mid[0], mid[1], mid[2]),
    mat4Multiply(mat4RotateY(yaw), mat4RotateX(Math.PI / 2 - pitch)),
  );
  return transformGeom(cylinderGeom(r, r, len, 6, col), m);
}

function registrationTexture(gl, text) {
  return canvasTexture(gl, 512, 96, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#16233f';
    ctx.font = 'bold 58px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2 + 2);
  });
}

// Gauge sweep, as in the 2D HUD dials: min at bottom-left, mid at top, max at
// bottom-right. Angles are canvas angles (y down): frac 0 -> 135 deg.
function dialAngle(frac) { return (-Math.PI / 2) + (frac - 0.5) * Math.PI * 1.5; }

// One 256x256 steam-gauge face, drawn at the origin of the caller's cell.
// Needle positions match the staged approach (IAS 120 kt, ALT 302 ft,
// heading 090, VSI -350 FPM, throttle 55%) — the 3D needles are fixed, as
// before; the live values live on the side tapes.
function drawDialFace(ctx, kind) {
  const cx = 128, cy = 128, R = 124;
  const g = ctx.createRadialGradient(cx, cy, 10, cx, cy, R);
  g.addColorStop(0, '#232e38');
  g.addColorStop(1, '#0e141a');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(230,245,250,0.85)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(cx, cy, R - 1, 0, Math.PI * 2); ctx.stroke();
  const MONO = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
  const name = (y) => {
    ctx.fillStyle = '#7fd4e8';
    ctx.font = `bold 20px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(kind.toUpperCase(), cx, y);
  };
  const needle = (frac, col) => {
    const a = dialAngle(frac);
    ctx.strokeStyle = col;
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(a) * 12, cy - Math.sin(a) * 12);
    ctx.lineTo(cx + Math.cos(a) * (R - 34), cy + Math.sin(a) * (R - 34));
    ctx.stroke();
    ctx.fillStyle = '#dfe9ef';
    ctx.beginPath(); ctx.arc(cx, cy, 8, 0, Math.PI * 2); ctx.fill();
  };
  const scale = (cfg) => {
    for (const [f0, f1, col] of cfg.arcs || []) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.arc(cx, cy, R - 16, dialAngle(f0), dialAngle(f1));
      ctx.stroke();
    }
    for (const t of cfg.ticks || []) {
      const a = dialAngle((t.v - cfg.min) / (cfg.max - cfg.min));
      ctx.strokeStyle = 'rgba(230,245,250,0.8)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (R - 32), cy + Math.sin(a) * (R - 32));
      ctx.lineTo(cx + Math.cos(a) * (R - 18), cy + Math.sin(a) * (R - 18));
      ctx.stroke();
      ctx.fillStyle = '#dfe9ef';
      ctx.font = `600 20px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(t.label, cx + Math.cos(a) * (R - 54), cy + Math.sin(a) * (R - 54));
    }
  };
  if (kind === 'att') {
    // Artificial horizon: blue sky, brown ground, fixed amber wings.
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R - 6, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = '#2f6db3'; ctx.fillRect(cx - R, cy - R, R * 2, R - 2);
    ctx.fillStyle = '#7a5230'; ctx.fillRect(cx - R, cy - 2, R * 2, R + 2);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(cx - R, cy - 2); ctx.lineTo(cx + R, cy - 2); ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = '#ffc23d'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx - 34, cy); ctx.lineTo(cx + 34, cy); ctx.stroke();
    ctx.fillStyle = '#ffc23d';
    ctx.beginPath(); ctx.arc(cx, cy, 6, 0, Math.PI * 2); ctx.fill();
    name(cy + R - 38);
    return;
  }
  if (kind === 'hdg') {
    // Compass card: N top, E right, needle to 090 (east).
    ctx.fillStyle = '#dfe9ef';
    ctx.font = `bold 24px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', cx, cy - (R - 40));
    ctx.fillText('E', cx + (R - 40), cy);
    ctx.fillText('S', cx, cy + (R - 40));
    ctx.fillText('W', cx - (R - 40), cy);
    ctx.strokeStyle = 'rgba(230,245,250,0.6)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (R - 30), cy + Math.sin(a) * (R - 30));
      ctx.lineTo(cx + Math.cos(a) * (R - 20), cy + Math.sin(a) * (R - 20));
      ctx.stroke();
    }
    ctx.strokeStyle = '#ffc23d'; ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + (R - 34), cy); ctx.stroke();
    ctx.fillStyle = '#ffc23d';
    ctx.beginPath();
    ctx.moveTo(cx + (R - 28), cy);
    ctx.lineTo(cx + (R - 44), cy - 9);
    ctx.lineTo(cx + (R - 44), cy + 9);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#dfe9ef';
    ctx.beginPath(); ctx.arc(cx, cy, 8, 0, Math.PI * 2); ctx.fill();
    name(cy + 56);
    return;
  }
  const cfgs = {
    ias: {
      min: 0, max: 200, needle: 0.6, needleCol: '#fff',
      arcs: [[0.3, 0.7, '#3ddc84'], [0.7, 0.85, '#ffc23d'], [0.85, 1, '#ff5a4d']],
      ticks: [{ v: 0, label: '0' }, { v: 50, label: '50' }, { v: 100, label: '100' }, { v: 150, label: '150' }, { v: 200, label: '200' }],
    },
    alt: {
      min: 0, max: 2000, needle: 0.151, needleCol: '#fff',
      arcs: [[0, 0.5, '#3ddc84'], [0.5, 0.75, '#ffc23d'], [0.75, 1, '#ff5a4d']],
      ticks: [{ v: 0, label: '0' }, { v: 500, label: '500' }, { v: 1000, label: '1k' }, { v: 1500, label: '1.5k' }, { v: 2000, label: '2k' }],
    },
    vsi: {
      min: -1500, max: 1500, needle: 0.383, needleCol: '#ffc23d',
      arcs: [[0, 0.12, '#ff5a4d'], [0.12, 0.33, '#ffc23d'], [0.33, 0.67, '#3ddc84'], [0.67, 0.88, '#ffc23d'], [0.88, 1, '#ff5a4d']],
      ticks: [{ v: -1000, label: '-1' }, { v: 0, label: '0' }, { v: 1000, label: '+1' }],
    },
    thr: {
      min: 0, max: 1, needle: 0.55, needleCol: '#3ddc84',
      arcs: [[0, 0.7, '#3ddc84'], [0.7, 0.9, '#ffc23d'], [0.9, 1, '#ff5a4d']],
      ticks: [{ v: 0, label: '0' }, { v: 0.5, label: '50' }, { v: 1, label: '100' }],
    },
  };
  const cfg = cfgs[kind];
  scale(cfg);
  needle(cfg.needle, cfg.needleCol);
  name(cy + R - 38);
}

// All six dial faces in one 3x2 atlas (IAS ATT ALT / HDG VSI THR).
function dialAtlasTexture(gl) {
  const cells = { ias: [0, 0], att: [1, 0], alt: [2, 0], hdg: [0, 1], vsi: [1, 1], thr: [2, 1] };
  return canvasTexture(gl, 768, 512, (ctx) => {
    for (const [kind, [c, r]] of Object.entries(cells)) {
      ctx.save();
      ctx.translate(c * 256, r * 256);
      drawDialFace(ctx, kind);
      ctx.restore();
    }
  });
}

// Flat disc facing the pilot (rotated 180 deg about Y at build time) with UVs
// into one atlas cell: u grows to the pilot's right, v=0 at the cell top, so
// the canvas face reads upright and unmirrored.
function dialDiscGeom(r, seg, col, row) {
  const g = { pos: [], nor: [], col: [], uv: [], idx: [] };
  g.pos.push(0, 0, 0); g.nor.push(0, 0, 1); g.col.push(1, 1, 1);
  g.uv.push((col + 0.5) / 3, (row + 0.5) / 2);
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    g.pos.push(Math.cos(a) * r, Math.sin(a) * r, 0);
    g.nor.push(0, 0, 1); g.col.push(1, 1, 1);
    g.uv.push((col + 0.5 + Math.cos(a) * 0.5) / 3, (row + 0.5 - Math.sin(a) * 0.5) / 2);
  }
  for (let i = 0; i < seg; i++) g.idx.push(0, 1 + i, 1 + ((i + 1) % seg));
  return g;
}

export function buildHeroPlane(gl) {
  // Fuselage: lathe profile, nose +Z after rotX(90). Tail rings go navy.
  const profile = [
    [0.03, -5.2], [0.34, -4.9], [0.62, -4.1], [0.88, -2.6], [1.02, -1.0],
    [1.06, 0.2], [1.0, 1.4], [0.86, 2.8], [0.6, 4.1], [0.3, 4.9], [0.02, 5.25],
  ];
  const fuselage = transformGeom(
    latheGeom(profile, 14, WHITE, (j, n) => {
      if (j >= n - 3) return NAVY;
      if (j === 5) return RED;
      return WHITE;
    }),
    mat4RotateX(Math.PI / 2),
  );
  // Red cheatline strips along both flanks.
  const cheatL = transformGeom(boxGeom(0.07, 0.34, 7.2, RED), mat4Translate(-1.0, -0.18, 0.4));
  const cheatR = transformGeom(boxGeom(0.07, 0.34, 7.2, RED), mat4Translate(1.0, -0.18, 0.4));
  // Cockpit glass: dark glossy canopy, pilots silhouetted inside.
  const canopy = transformGeom(
    sphereGeom(1, 14, 8, GLASS),
    mat4Multiply(mat4Translate(0, 0.72, 3.15), mat4Scale(0.82, 0.72, 1.7)),
  );
  const pilotL = transformGeom(sphereGeom(0.23, 8, 6, [0.04, 0.04, 0.05]), mat4Translate(-0.34, 0.62, 3.2));
  const pilotR = transformGeom(sphereGeom(0.23, 8, 6, [0.04, 0.04, 0.05]), mat4Translate(0.34, 0.62, 3.2));
  const pilotBodyL = transformGeom(boxGeom(0.42, 0.5, 0.3, [0.05, 0.05, 0.06]), mat4Translate(-0.34, 0.28, 3.2));
  const pilotBodyR = transformGeom(boxGeom(0.42, 0.5, 0.3, [0.05, 0.05, 0.06]), mat4Translate(0.34, 0.28, 3.2));
  // High wing, 6-degree dihedral, thick airfoil section so it reads as a wing,
  // not a plate. Red tips.
  const wingR = transformGeom(
    wingGeom(7, 2.4, 1.5, 0.5, WHITE, RED),
    mat4Multiply(mat4Translate(3.5, 1.08, 0.6), mat4RotateZ(0.11)),
  );
  const wingL = transformGeom(
    wingGeom(7, 2.4, 1.5, 0.5, WHITE, RED),
    mat4Multiply(mat4Translate(-3.5, 1.08, 0.6), mat4RotateZ(-0.11)),
  );
  const tipStripeR = transformGeom(boxGeom(0.5, 0.5, 1.6, RED), mat4Translate(6.75, 1.32, 0.6));
  const tipStripeL = transformGeom(boxGeom(0.5, 0.5, 1.6, RED), mat4Translate(-6.75, 1.32, 0.6));
  // Wing struts.
  const strutR = tubeBetween([0.85, -0.25, 0.7], [3.3, 0.95, 0.7], 0.07, ALUM);
  const strutL = tubeBetween([-0.85, -0.25, 0.7], [-3.3, 0.95, 0.7], 0.07, ALUM);
  // Tail: stabiliser + navy fin with red tip.
  const stab = transformGeom(wingGeom(4.6, 1.5, 0.9, 0.24, WHITE, RED), mat4Translate(0, 0.35, -4.55));
  const fin = transformGeom(
    wingGeom(2.3, 1.7, 0.9, 0.16, NAVY, RED),
    mat4Multiply(mat4Translate(0, 1.15, -4.55), mat4RotateZ(Math.PI / 2)),
  );
  // Engine nacelles + spinners.
  const nacelleGeom = (sx) => {
    const n = transformGeom(cylinderGeom(0.55, 0.62, 2.6, 10, WHITE), mat4RotateX(Math.PI / 2));
    transformGeom(n, mat4Translate(sx * 3.2, 0.78, 1.0));
    const spinner = transformGeom(coneGeom(0.3, 0.75, 8, RED), mat4RotateX(Math.PI / 2));
    transformGeom(spinner, mat4Translate(sx * 3.2, 0.78, 2.55));
    return mergeGeoms([n, spinner]);
  };
  const nacelles = mergeGeoms([nacelleGeom(1), nacelleGeom(-1)]);
  // Prop discs (spin in draw()).
  const propDiscGeom = (sx) => {
    const d = discGeom(1.55, 20, [0.85, 0.88, 0.9]);
    return transformGeom(d, mat4Translate(sx * 3.2, 0.78, 2.78));
  };
  // Floats: torpedo hulls under the fuselage, white with a red band at the
  // FRONT tip only — the old red rear tips read as strange red capsules
  // under the tail from the chase camera.
  const floatProfile = [[0.02, -2.7], [0.3, -2.45], [0.42, -1.2], [0.42, 1.2], [0.3, 2.45], [0.02, 2.7]];
  const floatGeom = (sx) => {
    const f = transformGeom(
      latheGeom(floatProfile, 10, WHITE, (j) => (j >= 4 ? RED : WHITE)),
      mat4RotateX(Math.PI / 2),
    );
    transformGeom(f, mat4Translate(sx * 0.95, -1.18, 0.8));
    return f;
  };
  const floats = mergeGeoms([floatGeom(1), floatGeom(-1)]);
  const floatStrutR = tubeBetween([0.7, -0.7, 1.6], [0.95, -1.0, 1.6], 0.06, ALUM);
  const floatStrutL = tubeBetween([-0.7, -0.7, 1.6], [-0.95, -1.0, 1.6], 0.06, ALUM);
  const floatStrutR2 = tubeBetween([0.7, -0.7, -0.2], [0.95, -1.0, -0.2], 0.06, ALUM);
  const floatStrutL2 = tubeBetween([-0.7, -0.7, -0.2], [-0.95, -1.0, -0.2], 0.06, ALUM);
  // Landing gear: wheels + legs (hidden when gear is up).
  const wheel = (sx, z) => {
    const w = transformGeom(cylinderGeom(0.36, 0.36, 0.26, 10, DARK), mat4RotateZ(Math.PI / 2));
    transformGeom(w, mat4Translate(sx * 1.0, -1.42, z));
    const leg = tubeBetween([sx * 0.85, -0.9, z], [sx * 1.0, -1.3, z], 0.07, ALUM);
    return mergeGeoms([w, leg]);
  };
  const gear = mergeGeoms([wheel(1, 1.4), wheel(-1, 1.4), wheel(0, 3.6)]);
  // Nav lights: local +X is the LEFT wing (mat4FromPose maps +X to up x forward),
  // so red goes at +X (left) and green at -X (right).
  const navL = transformGeom(sphereGeom(0.3, 8, 6, [1, 0.1, 0.08]), mat4Translate(7.0, 1.18, 0.6));
  const navR = transformGeom(sphereGeom(0.3, 8, 6, [0.15, 0.95, 0.3]), mat4Translate(-7.0, 1.18, 0.6));
  const tailLight = transformGeom(sphereGeom(0.14, 8, 6, [1, 1, 1]), mat4Translate(0, 0.3, -5.25));
  const landLight = transformGeom(sphereGeom(0.16, 8, 6, [1, 0.98, 0.85]), mat4Translate(0, -0.55, 5.0));
  // Registration decals on the rear fuselage.
  const regTex = registrationTexture(gl, 'PK-WND');
  const regGeom = (sx) => {
    const g = { pos: [], nor: [], col: [], uv: [], idx: [] };
    const w = 1.5, h = 0.28, x = sx * 1.0, y = 0.25, z = -3.1;
    const push = (px, py, pz, u, v) => {
      g.pos.push(px, py, pz); g.nor.push(sx, 0, 0); g.col.push(1, 1, 1); g.uv.push(u, v);
      return g.pos.length / 3 - 1;
    };
    const a = push(x, y - h, z - w, 0, 1), b = push(x, y - h, z + w, 1, 1);
    const c = push(x, y + h, z + w, 1, 0), d = push(x, y + h, z - w, 0, 0);
    g.idx.push(a, b, c, a, c, d);
    return g;
  };
  // Flaps: trailing-edge panels that deflect with the flap setting.
  const flapGeom = (sx) => transformGeom(boxGeom(2.6, 0.16, 0.7, RED), mat4Translate(sx * 2.4, 1.02, -0.75));
  // Cockpit interior (only drawn in cockpit camera mode). The panel sits low:
  // its top edge is just below the sightline to the nose tip, so the horizon,
  // the island and every gate stay in view over it, and the cowling reads as a
  // nose peeking over the panel. One row of six real steam gauges — faces are
  // a single texture atlas, so the panel draws in one call — and the fat
  // cowling is flattened in cockpit view only, or it would swallow the dials.
  // Side walls + floor close the cabin so the panel never floats over the sea.
  const panelCol = [0.3, 0.32, 0.36];
  const panel = transformGeom(boxGeom(1.9, 0.24, 0.16, panelCol),
    mat4Multiply(mat4Translate(0, 0.44, 3.75), mat4RotateX(-0.12)));
  // Six dial faces, one row: IAS ATT ALT HDG VSI THR left-to-right as the
  // pilot sees them (local +X is the pilot's left). The bezels stay in the
  // untextured interior mesh so they keep their dark metal colour; the faces
  // live in the atlas mesh (see dialAtlasTexture).
  const dialCells = { ias: [0, 0], att: [1, 0], alt: [2, 0], hdg: [0, 1], vsi: [1, 1], thr: [2, 1] };
  const dialDefs = [
    { x: 0.75, kind: 'ias' }, { x: 0.45, kind: 'att' }, { x: 0.15, kind: 'alt' },
    { x: -0.15, kind: 'hdg' }, { x: -0.45, kind: 'vsi' }, { x: -0.75, kind: 'thr' },
  ];
  const dialFaceGeoms = [];
  const dialBezelGeoms = [];
  for (const d of dialDefs) {
    const [dc, dr] = dialCells[d.kind];
    dialFaceGeoms.push(transformGeom(dialDiscGeom(0.065, 24, dc, dr),
      mat4Multiply(mat4Translate(d.x, 0.47, 3.65), mat4RotateY(Math.PI))));
    dialBezelGeoms.push(transformGeom(torusGeom(0.068, 0.011, 16, 6, [0.08, 0.08, 0.09]),
      mat4Multiply(mat4Translate(d.x, 0.47, 3.65), mat4RotateX(Math.PI / 2))));
  }
  // Glareshield in two segments, sitting on the panel top: the centre stays
  // open so the cowling shows between them as the nose.
  const glareL = transformGeom(boxGeom(0.68, 0.05, 0.28, [0.12, 0.12, 0.14]), mat4Translate(-0.6, 0.575, 3.82));
  const glareR = transformGeom(boxGeom(0.68, 0.05, 0.28, [0.12, 0.12, 0.14]), mat4Translate(0.6, 0.575, 3.82));
  // Side walls + floor: close the cabin below and beside the panel.
  const wallCol = [0.16, 0.17, 0.19];
  const wallL = transformGeom(boxGeom(0.06, 0.55, 1.5, wallCol), mat4Translate(-0.97, 0.325, 3.0));
  const wallR = transformGeom(boxGeom(0.06, 0.55, 1.5, wallCol), mat4Translate(0.97, 0.325, 3.0));
  const floor = transformGeom(boxGeom(1.96, 0.08, 1.6, wallCol), mat4Translate(0, 0.03, 3.0));
  const consoleBox = transformGeom(boxGeom(0.5, 0.28, 0.85, [0.16, 0.16, 0.18]), mat4Translate(0, 0.22, 3.35));
  // Throttle lever on the centre console, low: the old tall lever stood in
  // front of the HDG dial.
  const throttleLever = transformGeom(boxGeom(0.05, 0.18, 0.05, [0.85, 0.2, 0.12]),
    mat4Multiply(mat4Translate(0, 0.24, 3.3), mat4RotateX(0.4)));
  // Yoke kept low, in the pilot's lap: the old column rose above the panel
  // top and read as a black bar across the windshield.
  const yoke = mergeGeoms([
    transformGeom(cylinderGeom(0.05, 0.05, 0.55, 6, DARK), mat4Multiply(mat4Translate(0, 0.15, 3.5), mat4RotateX(0.5))),
    transformGeom(torusGeom(0.13, 0.04, 10, 6, DARK), mat4Multiply(mat4Translate(0, 0.28, 3.28), mat4RotateX(0.5))),
  ]);
  // Slim A-pillars and a header bar at the true roofline: the old bar sat
  // low enough to hide the gate label behind it from the pilot's seat
  // (its screen band coincided with the label's), so it moves up to y=1.50
  // with the pillars grown to meet it — more sky in view, label stays clear.
  const pillarL = transformGeom(boxGeom(0.05, 0.96, 0.08, [0.1, 0.1, 0.12]), mat4Multiply(mat4Translate(-1.04, 1.02, 3.95), mat4RotateZ(0.1)));
  const pillarR = transformGeom(boxGeom(0.05, 0.96, 0.08, [0.1, 0.1, 0.12]), mat4Multiply(mat4Translate(1.04, 1.02, 3.95), mat4RotateZ(-0.1)));
  const topBar = transformGeom(boxGeom(2.05, 0.05, 0.12, [0.1, 0.1, 0.12]), mat4Translate(0, 1.50, 3.95));
  // Nose, visible over the panel from the pilot's seat (the fuselage body is
  // hidden in cockpit view, so the nose gets its own mesh). Flattened and
  // lowered in cockpit view only: the full cowling used to rise through the
  // dial row and clip the bottom bezels of the ALT and HDG dials — its top
  // edge now sits ~7 deg below the lowest bezel, so all six dials stay whole.
  const noseProfile = [[1.0, 1.4], [0.86, 2.8], [0.6, 4.1], [0.3, 4.9], [0.02, 5.25]];
  const nose = transformGeom(
    transformGeom(latheGeom(noseProfile, 14, WHITE), mat4RotateX(Math.PI / 2)),
    mat4Multiply(mat4Translate(0, -0.10, 0), mat4Scale(1, 0.55, 1)));

  return {
    gl,
    // Body (hidden from the cockpit camera) and wings (always visible).
    body: new Mesh(gl, mergeGeoms([
      fuselage, cheatL, cheatR, floats, floatStrutR, floatStrutL, floatStrutR2, floatStrutL2,
      pilotL, pilotR, pilotBodyL, pilotBodyR,
    ])),
    wings: new Mesh(gl, mergeGeoms([
      wingR, wingL, tipStripeR, tipStripeL, strutR, strutL, stab, fin, nacelles,
    ])),
    canopy: new Mesh(gl, canopy),
    gear: new Mesh(gl, gear),
    lights: new Mesh(gl, mergeGeoms([navL, navR, tailLight, landLight])),
    regL: new Mesh(gl, regGeom(-1)),
    regR: new Mesh(gl, regGeom(1)),
    regTex,
    flapL: new Mesh(gl, flapGeom(-1)),
    flapR: new Mesh(gl, flapGeom(1)),
    propL: new Mesh(gl, propDiscGeom(-1)),
    propR: new Mesh(gl, propDiscGeom(1)),
    interior: new Mesh(gl, mergeGeoms([panel, glareL, glareR, wallL, wallR, floor, consoleBox, throttleLever, yoke, pillarL, pillarR, topBar, ...dialBezelGeoms])),
    dials: new Mesh(gl, mergeGeoms(dialFaceGeoms)),
    dialTex: dialAtlasTexture(gl),
    nose: new Mesh(gl, nose),
    propTex: null, // set by main.js (shared prop texture)
    wingtipL: [-7.0, 1.32, 0.6],
    wingtipR: [7.0, 1.32, 0.6],
    cockpitLocal: [0, 1.02, 2.55],
  };
}

// A simpler distant twin-prop for AI traffic: one merged mesh, static props.
export function buildAIPlane(gl, mainCol) {
  const profile = [
    [0.03, -4.2], [0.3, -3.9], [0.6, -3.0], [0.85, -1.2], [0.9, 0.4], [0.75, 2.0], [0.4, 3.4], [0.02, 4.2],
  ];
  const fus = transformGeom(latheGeom(profile, 10, mainCol), mat4RotateX(Math.PI / 2));
  const wing = transformGeom(wingGeom(11, 2.0, 1.2, 0.22, [0.92, 0.92, 0.9], mainCol), mat4Translate(0, 0.85, 0.4));
  const stab = transformGeom(wingGeom(3.6, 1.2, 0.7, 0.14, [0.92, 0.92, 0.9], mainCol), mat4Translate(0, 0.25, -3.7));
  const fin = transformGeom(
    wingGeom(1.8, 1.4, 0.7, 0.12, mainCol, mainCol),
    mat4Multiply(mat4Translate(0, 0.95, -3.7), mat4RotateZ(Math.PI / 2)),
  );
  const nac = (sx) => {
    const n = transformGeom(cylinderGeom(0.45, 0.5, 2.0, 8, [0.9, 0.9, 0.88]), mat4RotateX(Math.PI / 2));
    transformGeom(n, mat4Translate(sx * 2.6, 0.6, 0.8));
    return n;
  };
  const prop = (sx) => {
    const d = discGeom(1.25, 12, [0.8, 0.83, 0.85]);
    return transformGeom(d, mat4Translate(sx * 2.6, 0.6, 2.0));
  };
  return new Mesh(gl, mergeGeoms([fus, wing, stab, fin, nac(1), nac(-1), prop(1), prop(-1)]));
}
