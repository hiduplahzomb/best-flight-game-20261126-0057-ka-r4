// hud.js — the five-zone HUD, drawn on a DPR-scaled 2D canvas: pitch ladder,
// compass tape, IAS/ALT tapes, circular minimap and the analog dial cluster.
// Text is monospace with tabular figures so it stays sharp in screenshots.

import { clamp, wrapAngle, lerp } from './math3.js';
import { ISLANDS, RUNWAY, TOUCHDOWN } from './world.js';

const MONO = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const CYAN = '#7fd4e8';
const AMBER = '#ffc23d';
const GREEN = '#3ddc84';

function panel(ctx, x, y, w, h, r = 8) {
  ctx.fillStyle = 'rgba(8,14,20,0.62)';
  ctx.strokeStyle = 'rgba(127,212,232,0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
  ctx.stroke();
}
function text(ctx, s, x, y, size, color, align = 'center', weight = '600') {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ${MONO}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(s, x, y);
}

export function drawPitchLadder(ctx, sim, w, h) {
  const cx = w / 2, cy = h * 0.47;
  const pxDeg = (h / 720) * 6;
  const rollRad = (-sim.roll * Math.PI) / 180;
  // In cockpit mode the ladder must never be drawn over the solid dashboard:
  // clip it to the windshield, above the glareshield.
  const cockpit = sim.cameraMode === 'cockpit';
  if (cockpit) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h * 0.77);
    ctx.clip();
  }
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rollRad);
  ctx.strokeStyle = 'rgba(230,245,250,0.9)';
  ctx.fillStyle = 'rgba(230,245,250,0.95)';
  ctx.lineWidth = 1.5;
  for (const deg of [-20, -10, 0, 10, 20]) {
    const y = (sim.pitch - deg) * pxDeg;
    if (Math.abs(y) > h * 0.36) continue;
    const len = deg === 0 ? 150 : 92;
    ctx.beginPath();
    ctx.moveTo(-len / 2, y);
    ctx.lineTo(len / 2, y);
    ctx.stroke();
    if (deg !== 0) {
      text(ctx, String(Math.abs(deg)), -len / 2 - 16, y, 13 * (h / 720), '#e6f5fa');
      text(ctx, String(Math.abs(deg)), len / 2 + 16, y, 13 * (h / 720), '#e6f5fa');
    }
    if (deg === 0) {
      // Horizon ticks at the ends.
      ctx.beginPath();
      ctx.moveTo(-len / 2, y); ctx.lineTo(-len / 2 - 14, y - 8);
      ctx.moveTo(len / 2, y); ctx.lineTo(len / 2 + 14, y - 8);
      ctx.stroke();
    }
  }
  ctx.restore();
  // Flight-path vector: where the aircraft is actually going.
  const track = Math.atan2(sim.vel[0] + sim.windVec[0], -(sim.vel[2] + sim.windVec[2])) * 180 / Math.PI;
  const gamma = Math.atan2(sim.vsi / 1.94384, Math.max(sim.gs / 1.94384, 1)) * 180 / Math.PI;
  const fdx = clamp(wrapAngle(track - sim.heading), -30, 30) * pxDeg * 0.9;
  const fdy = (sim.pitch - gamma) * pxDeg;
  const fx = cx + fdx, fy = cy + fdy;
  ctx.strokeStyle = AMBER;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(fx, fy, 11, 0, Math.PI * 2);
  ctx.moveTo(fx - 24, fy); ctx.lineTo(fx - 11, fy);
  ctx.moveTo(fx + 11, fy); ctx.lineTo(fx + 24, fy);
  ctx.moveTo(fx, fy - 11); ctx.lineTo(fx, fy - 17);
  ctx.stroke();
  ctx.fillStyle = AMBER;
  ctx.beginPath(); ctx.arc(fx, fy, 2.5, 0, Math.PI * 2); ctx.fill();
  // Bank arc above the ladder.
  const br = 128 * (h / 720);
  ctx.strokeStyle = 'rgba(230,245,250,0.85)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, br, (-90 - 60) * Math.PI / 180, (-90 + 60) * Math.PI / 180);
  ctx.stroke();
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const rad = (-90 + a) * Math.PI / 180;
    const r1 = br - (a === 0 ? 12 : 7), r2 = br;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(rad) * r1, cy + Math.sin(rad) * r1);
    ctx.lineTo(cx + Math.cos(rad) * r2, cy + Math.sin(rad) * r2);
    ctx.stroke();
  }
  const prad = (-90 - sim.roll) * Math.PI / 180;
  ctx.fillStyle = AMBER;
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(prad) * (br + 2), cy + Math.sin(prad) * (br + 2));
  ctx.lineTo(cx + Math.cos(prad + 0.22) * (br - 12), cy + Math.sin(prad + 0.22) * (br - 12));
  ctx.lineTo(cx + Math.cos(prad - 0.22) * (br - 12), cy + Math.sin(prad - 0.22) * (br - 12));
  ctx.closePath();
  ctx.fill();
  // No gate label here: the 3D gate label + mission card already carry it, and
  // this box used to sit on top of the plane's tail.
  if (cockpit) ctx.restore();
}

export function drawCompass(ctx, sim, w, h) {
  const s = h / 720;
  const cw = 360 * (w / 1280), chh = 30 * s;
  const x0 = (w - cw) / 2, y0 = 14 * s;
  panel(ctx, x0, y0, cw, chh, 6);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, cw, chh);
  ctx.clip();
  const range = 45;
  const pxDeg = cw / (range * 2);
  for (let d = Math.floor(sim.heading - range); d <= sim.heading + range; d++) {
    const dd = ((d % 360) + 360) % 360;
    const x = x0 + cw / 2 + (d - sim.heading) * pxDeg;
    const major = dd % 30 === 0;
    const mid = dd % 10 === 0;
    ctx.strokeStyle = major ? '#e6f5fa' : 'rgba(230,245,250,0.5)';
    ctx.lineWidth = major ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(x, y0 + chh - (major ? 12 * s : mid ? 8 * s : 5 * s));
    ctx.lineTo(x, y0 + chh);
    ctx.stroke();
    if (major) {
      const names = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
      text(ctx, names[dd] || String(dd).padStart(3, '0'), x, y0 + 9 * s, 11 * s, '#e6f5fa');
    }
  }
  ctx.restore();
  // Centre caret + heading box.
  ctx.fillStyle = AMBER;
  ctx.beginPath();
  ctx.moveTo(w / 2 - 6, y0 + chh - 1);
  ctx.lineTo(w / 2 + 6, y0 + chh - 1);
  ctx.lineTo(w / 2, y0 + chh + 7);
  ctx.closePath();
  ctx.fill();
  panel(ctx, w / 2 - 34, y0 + chh + 9, 68, 22 * s, 5);
  text(ctx, String(Math.round(sim.heading)).padStart(3, '0') + '°', w / 2, y0 + chh + 20 * s, 13 * s, '#fff');
  // Wind arrow + text, right of the tape.
  const wx = x0 + cw + 12;
  panel(ctx, wx, y0, 128 * (w / 1280), chh, 6);
  const wdir = sim.wind.dir;
  const rel = (wdir - sim.heading) * Math.PI / 180;
  const ax = wx + 16, ay = y0 + chh / 2;
  ctx.strokeStyle = CYAN;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(ax - Math.sin(rel) * 7, ay + Math.cos(rel) * 7);
  ctx.lineTo(ax + Math.sin(rel) * 7, ay - Math.cos(rel) * 7);
  ctx.stroke();
  ctx.fillStyle = CYAN;
  ctx.beginPath();
  ctx.arc(ax + Math.sin(rel) * 7, ay - Math.cos(rel) * 7, 2.5, 0, Math.PI * 2);
  ctx.fill();
  text(ctx, `WIND ${String(wdir).padStart(3, '0')}°/${sim.wind.kt}KT`, wx + 76 * (w / 1280), y0 + chh / 2, 11.5 * s, CYAN, 'center');
}

// Real glide-slope status against the 3° path into the touchdown point:
// ON PATH / HIGH / LOW while aligned on final, ARMED while still routing in.
function ilsStatus(sim) {
  const dx = TOUCHDOWN.x - sim.pos[0], dz = TOUCHDOWN.z - sim.pos[2];
  const dist = Math.hypot(dx, dz);
  const bearing = (Math.atan2(dx, -dz) * 180) / Math.PI;
  const aligned =
    Math.abs(wrapAngle(bearing - sim.heading)) < 25 &&
    Math.abs(dz) < 200 && sim.pos[0] < TOUCHDOWN.x + 100 && dist < 2500;
  if (!aligned) return 'ARMED';
  const idealFt = (TOUCHDOWN.y + dist * Math.tan((3 * Math.PI) / 180)) * 3.28084;
  const dev = sim.altFt - idealFt;
  if (Math.abs(dev) < 40) return 'ON PATH';
  return dev > 0 ? 'HIGH ▲' : 'LOW ▼';
}

function drawTape(ctx, sim, w, h, side) {
  const s = h / 720;
  const left = side === 'left';
  const x = left ? 14 : w - 14 - 62;
  const y0 = h * 0.24, th = h * 0.42;
  const cy = y0 + th / 2;
  panel(ctx, x, y0, 62, th, 8);
  const isIas = left;
  const val = isIas ? sim.ias : sim.altFt;
  const range = isIas ? 32 : 220;
  const tick = isIas ? 5 : 50;
  const labelEvery = isIas ? 10 : 100;
  const pxUnit = th / (range * 2);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y0, 62, th, 8);
  ctx.clip();
  for (let v = Math.floor((val - range) / tick) * tick; v <= val + range; v += tick) {
    const y = cy - (v - val) * pxUnit;
    // Keep ticks out of the title row too, not just the numeric labels: the
    // top tick used to strike through the "KT"/"FT" header text.
    if (y < y0 + 22 || y > y0 + th - 8) continue;
    const major = v % labelEvery === 0;
    ctx.strokeStyle = major ? '#e6f5fa' : 'rgba(230,245,250,0.45)';
    ctx.lineWidth = major ? 2 : 1;
    const x1 = left ? x + 62 - (major ? 16 : 9) : x + (major ? 16 : 9);
    const x2 = left ? x + 62 : x;
    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(x2, y);
    ctx.stroke();
    // Keep numeric labels clear of the title row and the tape edges.
    if (major && y > y0 + 22 && y < y0 + th - 18) {
      text(ctx, String(Math.round(v)), left ? x + 24 : x + 38, y, 12 * s, '#e6f5fa');
    }
  }
  ctx.restore();
  // Current value box — fully opaque, so tape numbers never show through it.
  ctx.fillStyle = '#0a141b';
  ctx.strokeStyle = CYAN;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(x - 4, cy - 15 * s, 70, 30 * s, 5);
  ctx.fill();
  ctx.stroke();
  text(ctx, String(Math.round(val)), x + 31, cy, 15 * s, '#fff');
  text(ctx, isIas ? 'IAS' : 'ALT', x + 8, y0 + 12 * s, 11 * s, CYAN, 'left');
  text(ctx, isIas ? 'KT' : 'FT', x + 54, y0 + 12 * s, 11 * s, CYAN, 'right');
  // Secondary data block under the tape (96 px wide on both sides).
  const rows = isIas
    ? [['GS', `${Math.round(sim.gs)} KT`], ['FLAPS', `${[0, 10, 20, 30][sim.flaps]}°`], ['GEAR', sim.gearDown ? 'DOWN' : 'UP']]
    : [['RALT', `${Math.round(sim.raltFt)} FT`], ['VSI', `${Math.round(sim.vsi * 196.85)} FPM`], ['ILS', ilsStatus(sim)]];
  const by = y0 + th + 10;
  const bx = left ? x : w - 14 - 96;
  panel(ctx, bx, by, 96, 3 * 20 * s + 12, 8);
  rows.forEach(([k, v], i) => {
    text(ctx, k, bx + 8, by + 16 + i * 20 * s, 10.5 * s, CYAN, 'left');
    text(ctx, v, bx + 88, by + 16 + i * 20 * s, 10.5 * s, '#e6f5fa', 'right');
  });
}

export function drawMinimap(ctx, sim, w, h) {
  const s = h / 720;
  const d = 152 * s;
  const cx = w - 14 - d / 2, cy = 14 + d / 2;
  const r = d / 2;
  panel(ctx, cx - r, cy - r, d, d, r);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 1, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#0d2f45';
  ctx.fillRect(cx - r, cy - r, d, d);
  const scale = r / 2100; // 2100 m to the edge
  const hdg = (sim.heading * Math.PI) / 180;
  const toMap = (mx, mz) => {
    const dx = mx - sim.pos[0], dz = mz - sim.pos[2];
    const rx = dx * Math.cos(hdg) - dz * Math.sin(hdg);
    const rz = dx * Math.sin(hdg) + dz * Math.cos(hdg);
    return [cx + rx * scale, cy + rz * scale];
  };
  // Range rings.
  ctx.strokeStyle = 'rgba(127,212,232,0.3)';
  ctx.lineWidth = 1;
  for (const rr of [0.5, 1]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * rr, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Islands.
  for (const isl of ISLANDS) {
    ctx.beginPath();
    for (let i = 0; i <= 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const rr = isl.r * (0.9 + 0.1 * Math.sin(a * 3 + isl.cx * 0.01));
      const [px, py] = toMap(isl.cx + Math.cos(a) * rr, isl.cz + Math.sin(a) * rr);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = isl.kind === 'volcano' ? '#5a4a3c' : '#2e7d46';
    ctx.fill();
    ctx.strokeStyle = 'rgba(230,245,250,0.5)';
    ctx.stroke();
  }
  // Runway.
  const [rx1, ry1] = toMap(RUNWAY.x0, RUNWAY.z);
  const [rx2, ry2] = toMap(RUNWAY.x1, RUNWAY.z);
  ctx.strokeStyle = '#e8e8e4';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(rx1, ry1);
  ctx.lineTo(rx2, ry2);
  ctx.stroke();
  // Drop / water zones.
  if (sim.dropZone && sim.dropZone.active) {
    const [zx, zy] = toMap(sim.dropZone.pos[0], sim.dropZone.pos[2]);
    ctx.strokeStyle = '#ff7a1a';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(zx, zy, sim.dropZone.radius * scale, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (sim.waterZone && !sim.waterZone.done) {
    const [zx, zy] = toMap(sim.waterZone.pos[0], sim.waterZone.pos[2]);
    ctx.strokeStyle = CYAN;
    ctx.beginPath();
    ctx.arc(zx, zy, sim.waterZone.radius * scale, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Gates, numbered.
  sim.gates.forEach((g, i) => {
    const [gx, gy] = toMap(g.pos[0], g.pos[2]);
    const state = i < sim.gateIndex ? 'done' : i === sim.gateIndex ? 'active' : 'next';
    ctx.fillStyle = state === 'active' ? AMBER : state === 'done' ? GREEN : '#8fa8b4';
    ctx.beginPath();
    ctx.arc(gx, gy, state === 'active' ? 6 : 4.5, 0, Math.PI * 2);
    ctx.fill();
    if (state === 'active') {
      ctx.strokeStyle = AMBER;
      ctx.beginPath();
      ctx.arc(gx, gy, 9, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = '#08141c';
    ctx.font = `700 ${9 * s}px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), gx, gy + 0.5);
  });
  // Heading cone + own-ship triangle (heading up).
  ctx.fillStyle = 'rgba(255,194,61,0.14)';
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, r * 0.9, -Math.PI / 2 - 0.42, -Math.PI / 2 + 0.42);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 8);
  ctx.lineTo(cx - 5.5, cy + 6);
  ctx.lineTo(cx + 5.5, cy + 6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  // North arrow.
  const na = -hdg;
  const nx = cx + Math.sin(na) * (r - 8), ny = cy - Math.cos(na) * (r - 8);
  text(ctx, 'N', nx, ny, 11 * s, '#fff');
  // MAP label inside the circle's lower edge, clear of the ALT tape.
  text(ctx, 'MAP', cx, cy + r - 13 * s, 10 * s, CYAN);
}

// Gauge sweep: min at bottom-left, mid at top, max at bottom-right (270°).
// frac 0 -> 135° (down-left), frac 0.5 -> -90° (up), frac 1 -> 45° (down-right).
function dialAngle(frac) {
  return (-Math.PI / 2) + (frac - 0.5) * Math.PI * 1.5;
}

function drawDial(ctx, x, y, r, label, value, cfg, drawNeedle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(8,14,20,0.72)';
  ctx.strokeStyle = 'rgba(127,212,232,0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  if (cfg) {
    // Coloured range arcs (green / amber / red) just inside the rim.
    for (const [f0, f1, col] of cfg.arcs || []) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(0, 0, r - 4.5, dialAngle(f0), dialAngle(f1));
      ctx.stroke();
    }
    // Tick marks + numeric scale.
    for (const t of cfg.ticks || []) {
      const a = dialAngle((t.v - cfg.min) / (cfg.max - cfg.min));
      const r1 = r - 8, r2 = r - 4;
      ctx.strokeStyle = 'rgba(230,245,250,0.75)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      ctx.stroke();
      ctx.fillStyle = '#cfe0e8';
      ctx.font = `600 8px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // Skip labels in the bottom third: the digital readout lives there.
      if (Math.sin(a) < 0.15) ctx.fillText(t.label, Math.cos(a) * (r - 14), Math.sin(a) * (r - 14));
    }
  } else {
    ctx.strokeStyle = 'rgba(230,245,250,0.6)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (r - 6), Math.sin(a) * (r - 6));
      ctx.lineTo(Math.cos(a) * (r - 2), Math.sin(a) * (r - 2));
      ctx.stroke();
    }
  }
  drawNeedle(ctx, r);
  ctx.fillStyle = '#fff';
  ctx.font = `700 11px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(value, 0, r * 0.42);
  ctx.fillStyle = CYAN;
  ctx.font = `600 9px ${MONO}`;
  ctx.fillText(label, 0, r + 9);
  ctx.restore();
}

export function drawBottomPanel(ctx, sim, w, h) {
  const s = h / 720;
  const ph = 100 * s;
  const y0 = h - ph - 8;
  // Wider panel (800): the THR/FUEL/HULL bars get their own zone at the far
  // left, clear of the first dial — they used to sit on top of the IAS dial.
  const pw = 800 * (w / 1280);
  panel(ctx, w / 2 - pw / 2, y0, pw, ph, 10);
  const cx = w / 2;
  const r = 32 * s;
  const gap = 70 * s;
  const startX = cx - 2.5 * gap;
  const cy = y0 + ph / 2 - 6 * s;
  // IAS dial.
  drawDial(ctx, startX, cy, r, 'IAS', String(Math.round(sim.ias)),
    { min: 0, max: 200, arcs: [[0.3, 0.7, '#3ddc84'], [0.7, 0.85, '#ffc23d'], [0.85, 1, '#ff5a4d']],
      ticks: [{ v: 0, label: '0' }, { v: 50, label: '50' }, { v: 100, label: '100' }, { v: 150, label: '150' }, { v: 200, label: '200' }] },
    (c) => {
      const a = dialAngle(clamp(sim.ias, 0, 200) / 200);
      c.strokeStyle = '#fff'; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(0, 0); c.lineTo(Math.cos(a) * (r - 10), Math.sin(a) * (r - 10)); c.stroke();
    });
  // ATT dial: mini artificial horizon.
  drawDial(ctx, startX + gap, cy, r, 'ATT', `${sim.pitch >= 0 ? '+' : ''}${Math.round(sim.pitch)}°`, null, (c) => {
    c.save();
    c.beginPath(); c.arc(0, 0, r - 3, 0, Math.PI * 2); c.clip();
    c.rotate((-sim.roll * Math.PI) / 180);
    const py = sim.pitch * 1.2;
    c.fillStyle = '#2f6db3'; c.fillRect(-r, -r + py - r, r * 2, r * 2);
    c.fillStyle = '#7a5230'; c.fillRect(-r, py, r * 2, r * 2);
    c.strokeStyle = '#fff'; c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(-r, py); c.lineTo(r, py); c.stroke();
    c.restore();
    c.strokeStyle = AMBER; c.lineWidth = 2;
    c.beginPath(); c.moveTo(-8, 0); c.lineTo(8, 0); c.stroke();
  });
  // ALT dial.
  drawDial(ctx, startX + 2 * gap, cy, r, 'ALT', String(Math.round(sim.altFt)),
    { min: 0, max: 2000, arcs: [[0, 0.5, '#3ddc84'], [0.5, 0.75, '#ffc23d'], [0.75, 1, '#ff5a4d']],
      ticks: [{ v: 0, label: '0' }, { v: 500, label: '500' }, { v: 1000, label: '1k' }, { v: 1500, label: '1.5k' }, { v: 2000, label: '2k' }] },
    (c) => {
      const a = dialAngle(clamp(sim.altFt, 0, 2000) / 2000);
      c.strokeStyle = '#fff'; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(0, 0); c.lineTo(Math.cos(a) * (r - 10), Math.sin(a) * (r - 10)); c.stroke();
    });
  // HDG dial: fixed compass card (N top, E right) with a needle that rotates
  // +heading — heading 090 points right (east). The old needle rotated the
  // wrong way and pointed left at 090.
  drawDial(ctx, startX + 3 * gap, cy, r, 'HDG', String(Math.round(sim.heading)).padStart(3, '0'), null, (c) => {
    c.fillStyle = '#cfe0e8';
    c.font = `700 9px ${MONO}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('N', 0, -r + 11);
    c.fillText('E', r - 11, 0);
    c.fillText('S', 0, r - 11);
    c.fillText('W', -r + 11, 0);
    const a = (sim.heading * Math.PI) / 180; // 0 = up (north), 90 = right (east)
    const nx = Math.sin(a), ny = -Math.cos(a);
    c.strokeStyle = AMBER; c.lineWidth = 2.5;
    c.beginPath(); c.moveTo(0, 0); c.lineTo(nx * (r - 9), ny * (r - 9)); c.stroke();
    c.fillStyle = AMBER;
    c.beginPath();
    c.moveTo(nx * (r - 6), ny * (r - 6));
    c.lineTo(nx * (r - 14) - ny * 4.5, ny * (r - 14) + nx * 4.5);
    c.lineTo(nx * (r - 14) + ny * 4.5, ny * (r - 14) - nx * 4.5);
    c.closePath(); c.fill();
  });
  // VSI dial.
  drawDial(ctx, startX + 4 * gap, cy, r, 'VSI', `${sim.vsi >= 0 ? '+' : ''}${Math.round(sim.vsi * 196.85)}`,
    { min: -1500, max: 1500, arcs: [[0, 0.12, '#ff5a4d'], [0.12, 0.33, '#ffc23d'], [0.33, 0.67, '#3ddc84'], [0.67, 0.88, '#ffc23d'], [0.88, 1, '#ff5a4d']],
      ticks: [{ v: -1000, label: '-1' }, { v: 0, label: '0' }, { v: 1000, label: '+1' }] },
    (c) => {
      const a = dialAngle(clamp(sim.vsi * 196.85, -1500, 1500) / 3000 + 0.5);
      c.strokeStyle = sim.vsi < -8 ? AMBER : '#fff'; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(0, 0); c.lineTo(Math.cos(a) * (r - 10), Math.sin(a) * (r - 10)); c.stroke();
    });
  // THR dial.
  drawDial(ctx, startX + 5 * gap, cy, r, 'THR', `${Math.round(sim.throttle * 100)}%`,
    { min: 0, max: 1, arcs: [[0, 0.7, '#3ddc84'], [0.7, 0.9, '#ffc23d'], [0.9, 1, '#ff5a4d']],
      ticks: [{ v: 0, label: '0' }, { v: 0.5, label: '50' }, { v: 1, label: '100' }] },
    (c) => {
      const a = dialAngle(sim.throttle);
      c.strokeStyle = '#3ddc84'; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(0, 0); c.lineTo(Math.cos(a) * (r - 10), Math.sin(a) * (r - 10)); c.stroke();
    });
  // Left bars: THR / FUEL / HULL — in their own zone, ending well clear of the IAS dial.
  const bx = w / 2 - pw / 2 + 14, bw = 118 * (w / 1280);
  const bars = [
    ['THR', sim.throttle, '#7fd4e8'],
    ['FUEL', sim.fuel, sim.fuel < 0.2 ? AMBER : '#3ddc84'],
    ['HULL', sim.hull, sim.hull < 0.4 ? AMBER : '#3ddc84'],
  ];
  bars.forEach(([label, v, col], i) => {
    const by = y0 + 16 * s + i * 26 * s;
    text(ctx, label, bx, by + 6 * s, 10.5 * s, CYAN, 'left');
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(bx + 36, by, bw - 36, 10 * s);
    ctx.fillStyle = col;
    ctx.fillRect(bx + 36, by, (bw - 36) * clamp(v, 0, 1), 10 * s);
    text(ctx, `${Math.round(v * 100)}%`, bx + bw + 6, by + 6 * s, 10.5 * s, '#e6f5fa', 'left');
  });
  // Score, bottom-right of the panel.
  text(ctx, `SCORE ${sim.score}`, w / 2 + pw / 2 - 14, y0 + 20 * s, 13 * s, '#fff', 'right');
  text(ctx, `GATES ${sim.gatesPassed}/${sim.gates.length}`, w / 2 + pw / 2 - 14, y0 + 40 * s, 11 * s, CYAN, 'right');
  if (sim.grade) {
    text(ctx, `LANDING GRADE ${sim.grade}`, w / 2 + pw / 2 - 14, y0 + 60 * s, 11 * s, AMBER, 'right');
  }
}

export function drawWindStreaks(ctx, sim, w, h, time) {
  if (sim.ias < 100) return;
  const a = clamp((sim.ias - 100) / 80, 0, 0.5);
  ctx.strokeStyle = `rgba(230,245,250,${a})`;
  ctx.lineWidth = 1.5;
  let seed = Math.floor(time * 24);
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 14; i++) {
    const edge = rnd();
    const x = edge < 0.5 ? rnd() * 60 : w - rnd() * 60;
    const y = rnd() * h;
    const len = 20 + rnd() * 40;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (edge < 0.5 ? -len : len) * 0.2, y + len);
    ctx.stroke();
  }
}

export function drawToast(ctx, sim, w, h) {
  if (!sim.toast || sim.toastTimer <= 0) return;
  const s = h / 720;
  const a = clamp(sim.toastTimer, 0, 1);
  ctx.save();
  ctx.globalAlpha = a;
  const tw = ctx.measureText(sim.toast).width + 40;
  ctx.font = `600 ${13 * s}px ${MONO}`;
  const tw2 = ctx.measureText(sim.toast).width + 44;
  void tw;
  panel(ctx, w / 2 - tw2 / 2, 96 * s, tw2, 28 * s, 7);
  text(ctx, sim.toast, w / 2, 96 * s + 14 * s, 13 * s, '#fff');
  ctx.restore();
}

export function drawGradePanel(ctx, sim, w, h) {
  if (!sim.grade || !sim.gradeStats) return;
  const s = h / 720;
  const pw = 300, ph = 150 * s;
  const px = w / 2 - pw / 2, py = h * 0.30;
  panel(ctx, px, py, pw, ph, 12);
  const gradeCol = sim.grade === 'S' ? AMBER : sim.grade === 'A' ? GREEN : '#e6f5fa';
  text(ctx, `LANDING GRADE ${sim.grade}`, w / 2, py + 26 * s, 20 * s, gradeCol);
  text(ctx, `VERTICAL SPEED  ${sim.gradeStats.vs.toFixed(0)} FPM`, w / 2, py + 58 * s, 13 * s, '#e6f5fa');
  text(ctx, `CENTRELINE  ${sim.gradeStats.center.toFixed(0)} FT`, w / 2, py + 82 * s, 13 * s, '#e6f5fa');
  text(ctx, `BONUS  +${sim.gradeStats.bonus}   ·   SCORE ${sim.score}`, w / 2, py + 106 * s, 13 * s, CYAN);
  text(ctx, 'M — NEXT MISSION    R — FLY AGAIN', w / 2, py + 130 * s, 11 * s, '#9fb4c0');
}

export function drawHUD(ctx, sim, w, h, time) {
  ctx.clearRect(0, 0, w, h);
  drawWindStreaks(ctx, sim, w, h, time);
  drawPitchLadder(ctx, sim, w, h);
  drawCompass(ctx, sim, w, h);
  drawTape(ctx, sim, w, h, 'left');
  drawTape(ctx, sim, w, h, 'right');
  drawMinimap(ctx, sim, w, h);
  // In cockpit mode the 3D dial panel is the instrument panel: the 2D
  // six-pack stays off so it never overlaps the 3D dials.
  if (sim.cameraMode !== 'cockpit') drawBottomPanel(ctx, sim, w, h);
  drawToast(ctx, sim, w, h);
  drawGradePanel(ctx, sim, w, h);
  // Small amber advisories only — never a red emergency banner.
  if (sim.fuel < 0.2 && sim.fuel > 0) {
    text(ctx, 'LOW FUEL', w / 2, h - 128, 13, AMBER);
  }
  if (sim.ias < 58 && !sim.onGround && !sim.onWater) {
    text(ctx, 'SLOW — ADD POWER', w / 2, h - 128, 13, AMBER);
  }
}
