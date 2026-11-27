// main.js — bootstrap, input, the render loop, hero-plane drawing and shot modes.
// Shot modes (?shot=cover|cockpit|lighthouse|final) stage a fixed composition,
// lock the frame and set window.__shotReady when it is ready.

import { createGL, createPrograms, Mesh, propTexture, Trail } from './glcore.js';
import {
  clamp, lerp, deg2rad, mat4Identity, mat4Multiply, mat4Translate, mat4Scale,
  mat4RotateX, mat4RotateY, mat4RotateZ, mat4Perspective, mat4FromPose, transformPoint,
} from './math3.js';
import { buildWorld, setWorldGates, updateWorld, drawWorld, SUN_DIR, SUN_COL, FOG_COL, FOG_NEAR, FOG_FAR, ISLANDS, terrainHeight } from './world.js';
import { buildHeroPlane } from './plane.js';
import { createSim, loadMission, updateFlight, updateCamera, cameraViewMatrix, activeGate, gateDistance, dropSupplies, MISSIONS, KT, FT } from './flight.js';
import { drawHUD } from './hud.js';

const FOV = 58; // degrees, inside the 55-62 band the brief asks for
const FLAP_DEG = [0, 10, 20, 30];

const glCanvas = document.getElementById('gl');
const hudCanvas = document.getElementById('hud');
const hudCtx = hudCanvas.getContext('2d');
const missionCard = document.getElementById('mission-card');
const menuEl = document.getElementById('mission-menu');
const toastEl = document.getElementById('toast');

let gl, programs, W, plane, sim;
let framesRendered = 0;
let shotMode = null;
let shotTimer = 0;
let shotReady = false;
let menuOpen = false;

try {
  gl = createGL(glCanvas);
} catch (e) {
  document.getElementById('fallback').style.display = 'flex';
  document.getElementById('fallback').textContent = 'WebGL is not available in this browser — Windward Isles needs it to fly.';
  throw e;
}
programs = createPrograms(gl);
W = buildWorld(gl, programs);
plane = buildHeroPlane(gl);
plane.propTex = propTexture(gl);
sim = createSim();
loadMission(sim, 0);
setWorldGates(W, sim.gates, sim.gateIndex);

// Wingtip vortex trails: short thin ribbons that stay glued to the wingtips.
const vortexL = new Trail(gl, 14, 0.3, 0.9, [0.92, 0.96, 1.0], 0.35);
const vortexR = new Trail(gl, 14, 0.3, 0.9, [0.92, 0.96, 1.0], 0.35);

// ---- tiny optional audio: engine hum + wind, never required to play ----
let audio = null;
function ensureAudio() {
  if (audio) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const master = ctx.createGain();
    master.gain.value = 0.07;
    master.connect(ctx.destination);
    const eng = ctx.createOscillator();
    eng.type = 'sawtooth';
    eng.frequency.value = 52;
    const eng2 = ctx.createOscillator();
    eng2.type = 'triangle';
    eng2.frequency.value = 104;
    const engGain = ctx.createGain();
    engGain.gain.value = 0.5;
    eng.connect(engGain); eng2.connect(engGain); engGain.connect(master);
    eng.start(); eng2.start();
    const noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf; noise.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 600; bp.Q.value = 0.6;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;
    noise.connect(bp); bp.connect(noiseGain); noiseGain.connect(master);
    noise.start();
    audio = { ctx, master, eng, eng2, engGain, noiseGain, muted: false };
  } catch (e) { audio = null; }
}
function updateAudio() {
  if (!audio || audio.muted) return;
  try {
    audio.eng.frequency.value = 40 + sim.throttle * 55;
    audio.eng2.frequency.value = 80 + sim.throttle * 110;
    audio.engGain.gain.value = 0.25 + sim.throttle * 0.45;
    audio.noiseGain.gain.value = clamp((sim.ias - 60) / 140, 0, 0.5);
  } catch (e) { /* audio is best-effort */ }
}
function blip(freq, dur = 0.12) {
  if (!audio || audio.muted) return;
  try {
    const o = audio.ctx.createOscillator();
    const g = audio.ctx.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.5, audio.ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.01, audio.ctx.currentTime + dur);
    o.connect(g); g.connect(audio.master);
    o.start(); o.stop(audio.ctx.currentTime + dur);
  } catch (e) { /* ignore */ }
}

const fx = {
  chime() { blip(880, 0.14); setTimeout(() => blip(1320, 0.2), 110); },
  splash(pos) {
    W.particles.burst(pos, 26, { speed: 9, life: 1.4, size0: 3, size1: 14, color: [0.9, 0.96, 1, 0.9], up: 7, gravity: -12 });
  },
  touchdown(pos, vs) {
    const n = vs > 2 ? 18 : 10;
    W.particles.burst([pos[0], pos[1] + 0.5, pos[2]], n, { speed: 4, life: 1.8, size0: 2, size1: 12, color: [0.75, 0.72, 0.68, 0.55], up: 1.5, gravity: 0.5 });
  },
  crash(pos) {
    W.particles.burst([pos[0], pos[1] + 2, pos[2]], 40, { speed: 8, life: 3, size0: 4, size1: 26, color: [0.3, 0.28, 0.26, 0.7], up: 6, gravity: 1 });
  },
  drop(pos) {
    W.particles.burst([pos[0], pos[1] + 3, pos[2]], 22, { speed: 5, life: 2.5, size0: 4, size1: 20, color: [1, 0.45, 0.1, 0.7], up: 4, gravity: 0 });
  },
};

// ---- input: keyboard + mouse yoke ----
const keys = new Set();
let mouseYoke = null; // {x, y} in CSS pixels when dragging
const input = { pitch: 0, roll: 0, throttle: 0 };

function refreshInput() {
  input.pitch = 0; input.roll = 0; input.throttle = 0;
  if (keys.has('ArrowDown')) input.pitch += 1;
  if (keys.has('ArrowUp')) input.pitch -= 1;
  if (keys.has('ArrowLeft')) input.roll -= 1;
  if (keys.has('ArrowRight')) input.roll += 1;
  if (keys.has('KeyW') || keys.has('ShiftLeft') || keys.has('ShiftRight')) input.throttle += 1;
  if (keys.has('KeyS') || keys.has('ControlLeft')) input.throttle -= 1;
  if (mouseYoke) {
    const r = glCanvas.getBoundingClientRect();
    input.roll += clamp((mouseYoke.x - (r.left + r.width / 2)) / 220, -1, 1);
    input.pitch += clamp((mouseYoke.y - (r.top + r.height / 2)) / 220, -1, 1);
    input.pitch = clamp(input.pitch, -1, 1);
    input.roll = clamp(input.roll, -1, 1);
  }
}

function toggleCamera() {
  sim.cameraMode = sim.cameraMode === 'chase' ? 'cockpit' : 'chase';
  sim.toast = sim.cameraMode === 'cockpit' ? 'COCKPIT CAMERA' : 'CHASE CAMERA';
  sim.toastTimer = 2;
  updateCameraButton();
}
// The camera button names the camera in use (COCKPIT in the cockpit shot).
const btnChase = document.getElementById('btn-chase');
function updateCameraButton() {
  btnChase.textContent = sim.cameraMode === 'cockpit' ? 'COCKPIT [C]' : 'CHASE [C]';
}
function cycleFlaps() {
  sim.flaps = (sim.flaps + 1) % FLAP_DEG.length;
  sim.toast = `FLAPS ${FLAP_DEG[sim.flaps]}°`;
  sim.toastTimer = 2;
}
function toggleGear() {
  sim.gearDown = !sim.gearDown;
  sim.toast = sim.gearDown ? 'GEAR DOWN' : 'GEAR UP';
  sim.toastTimer = 2;
}
function resetFlight() {
  const keepScore = sim.score;
  loadMission(sim, sim.missionIndex);
  setWorldGates(W, sim.gates, sim.gateIndex);
  vortexL.reset(); vortexR.reset();
  sim.score = keepScore;
}
function selectMission(i) {
  const keepScore = sim.score;
  loadMission(sim, i);
  setWorldGates(W, sim.gates, sim.gateIndex);
  vortexL.reset(); vortexR.reset();
  sim.score = keepScore;
  closeMenu();
}
function openMenu() {
  menuOpen = true;
  menuEl.style.display = 'block';
  sim.ap = true;
}
function closeMenu() {
  menuOpen = false;
  menuEl.style.display = 'none';
}

window.addEventListener('keydown', (e) => {
  if (shotMode) return; // staged shots ignore input
  ensureAudio();
  if (e.code === 'Space') { e.preventDefault(); dropSupplies(sim, fx); return; }
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'KeyC') toggleCamera();
  if (e.code === 'KeyF') cycleFlaps();
  if (e.code === 'KeyG') toggleGear();
  if (e.code === 'KeyR') resetFlight();
  if (e.code === 'KeyU' && audio) { audio.muted = !audio.muted; }
  if (e.code === 'KeyM') { menuOpen ? closeMenu() : openMenu(); }
  if (e.code === 'Escape' && menuOpen) closeMenu();
  if (menuOpen && ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].includes(e.code)) {
    selectMission(Number(e.code.slice(-1)) - 1);
  }
  refreshInput();
});
window.addEventListener('keyup', (e) => { keys.delete(e.code); refreshInput(); });
glCanvas.addEventListener('mousedown', (e) => { ensureAudio(); mouseYoke = { x: e.clientX, y: e.clientY }; refreshInput(); });
window.addEventListener('mousemove', (e) => { if (mouseYoke) { mouseYoke = { x: e.clientX, y: e.clientY }; refreshInput(); } });
window.addEventListener('mouseup', () => { mouseYoke = null; refreshInput(); });
document.getElementById('btn-chase').addEventListener('click', () => { ensureAudio(); toggleCamera(); });
document.getElementById('btn-missions').addEventListener('click', () => { ensureAudio(); menuOpen ? closeMenu() : openMenu(); });
document.getElementById('btn-reset').addEventListener('click', () => { ensureAudio(); resetFlight(); });
menuEl.querySelectorAll('[data-mission]').forEach((el) => {
  el.addEventListener('click', () => selectMission(Number(el.dataset.mission)));
});

// ---- shot staging ----
// Staged shots freeze the sim at an exact, self-consistent state: the pose,
// the displayed IAS/ALT/VSI, the gate progress and the score are all set to
// the same staged values, so the ring, the HUD and the mission card agree.
// The camera is snapped once (no chase lag) and the wingtip trails are
// pre-seeded so they read from the chase camera.
function stagePose(o) {
  sim.pos = [...o.pos];
  sim.heading = o.heading;
  sim.pitch = o.pitch ?? 0;
  sim.roll = o.roll ?? 0;
  sim.vel = [...o.vel];
  sim.throttle = o.throttle ?? 0.55;
  sim.flaps = o.flaps ?? 1;
  sim.gearDown = o.gearDown ?? true;
  const speed = Math.hypot(o.vel[0], o.vel[1], o.vel[2]);
  sim.ias = o.ias ?? speed * KT;
  sim.gs = o.gs ?? sim.ias;
  sim.altFt = o.altFt ?? sim.pos[1] * FT;
  sim.raltFt = o.raltFt ?? Math.max(sim.pos[1] - terrainHeight(sim.pos[0], sim.pos[2]), 0) * FT;
  sim.vsi = o.vsi ?? 0;
  sim.gatesPassed = o.gatesPassed ?? 0;
  sim.score = o.score ?? 0;
  if (o.fuel !== undefined) sim.fuel = o.fuel;
  if (o.gateIndex !== undefined) {
    sim.gateIndex = o.gateIndex;
    setWorldGates(W, sim.gates, o.gateIndex);
  }
  sim.snapCam = true;
  updateCamera(sim, 0.016);
  // Seed the vortex trails: bright at the wingtip, fading ~36 m back.
  const model = mat4FromPose(sim.pos, sim.heading, sim.pitch, sim.roll);
  const fwd = [model[8], model[9], model[10]];
  for (const [trail, tip] of [[vortexL, plane.wingtipL], [vortexR, plane.wingtipR]]) {
    trail.reset();
    const tp = transformPoint(model, tip);
    for (let i = 0; i < 14; i++) {
      trail.push([
        tp[0] - fwd[0] * i * 2.6,
        tp[1] - fwd[1] * i * 2.6 - i * i * 0.02,
        tp[2] - fwd[2] * i * 2.6,
      ]);
    }
  }
  sim.toast = '';
  sim.toastTimer = 0;
  sim.frozen = true;
  updateCameraButton();
}

function stageShot(name) {
  shotMode = name;
  if (name === 'cover' || name === 'cockpit') {
    // Stabilised approach: gate 1 is 245 m out (not 155), descent -350 FPM.
    // Fuel falls a little from the cover to the cockpit shot.
    if (name === 'cockpit') sim.cameraMode = 'cockpit';
    stagePose({
      pos: [-1395, 92, 0], heading: 90, pitch: -1.5, roll: 0,
      vel: [62, -1.78, 0], throttle: 0.55, flaps: 1, gearDown: true,
      ias: 120, gs: 131, altFt: 302, vsi: -1.78, gatesPassed: 0, score: 0,
      fuel: name === 'cover' ? 0.85 : 0.83,
    });
  } else if (name === 'lighthouse') {
    // Mission 2: the lighthouse run — three gates on one coastal line, the
    // first already cleared (+210), so the card, the minimap and the ring
    // all read the same 1/3 story as the cover (0/3) and the final (2/3).
    loadMission(sim, 4);
    stagePose({
      pos: [-380, 70, -680], heading: 55, pitch: -1, roll: 0,
      vel: [47.5, -1.5, -33.3], throttle: 0.55, flaps: 1, gearDown: true,
      ias: 113, gs: 125, altFt: 230, vsi: -1.5, gatesPassed: 1, score: 210,
      fuel: 0.81, gateIndex: 1,
    });
  } else if (name === 'final') {
    loadMission(sim, 0);
    // Two gates already cleared: ring, HUD and mission card all read 2/3
    // and the 420 points those gates paid.
    stagePose({
      pos: [-680, 48, 15], heading: 90, pitch: -1, roll: 0,
      vel: [49, -2.3, 0], throttle: 0.45, flaps: 2, gearDown: true,
      ias: 95, gs: 106, altFt: 157, vsi: -2.3, gatesPassed: 2, score: 420,
      fuel: 0.79, gateIndex: 2,
    });
  }
  // Action buttons stay visible in every shot (bottom right).
}

const params = new URLSearchParams(location.search);
const shotParam = params.get('shot');
if (shotParam && ['cover', 'cockpit', 'lighthouse', 'final'].includes(shotParam)) {
  stageShot(shotParam);
}

// ---- resize ----
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = glCanvas.clientWidth, h = glCanvas.clientHeight;
  glCanvas.width = Math.round(w * dpr);
  glCanvas.height = Math.round(h * dpr);
  hudCanvas.width = Math.round(w * dpr);
  hudCanvas.height = Math.round(h * dpr);
  gl.viewport(0, 0, glCanvas.width, glCanvas.height);
}
window.addEventListener('resize', resize);
resize();

// ---- hero plane drawing ----
function drawPlanePart(mesh, model, mat) {
  const prog = programs.mesh;
  gl.useProgram(prog);
  gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uMVP'), false, mat4Multiply(currentVP, model));
  gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uModel'), false, model);
  const n3 = new Float32Array([model[0], model[1], model[2], model[4], model[5], model[6], model[8], model[9], model[10]]);
  gl.uniformMatrix3fv(gl.getUniformLocation(prog, 'uNor'), false, n3);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uAmb'), mat.amb || [0.45, 0.47, 0.52]);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uSunCol'), SUN_COL);
  gl.uniform1f(gl.getUniformLocation(prog, 'uEmis'), mat.emis || 0);
  gl.uniform1f(gl.getUniformLocation(prog, 'uSpec'), mat.spec ?? 0.25);
  gl.uniform1f(gl.getUniformLocation(prog, 'uShine'), mat.shine || 32);
  gl.uniform1f(gl.getUniformLocation(prog, 'uAlpha'), mat.alpha ?? 1);
  gl.uniform1f(gl.getUniformLocation(prog, 'uUseTex'), mat.tex ? 1 : 0);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uSunDir'), SUN_DIR);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uFogCol'), FOG_COL);
  gl.uniform1f(gl.getUniformLocation(prog, 'uFogNear'), FOG_NEAR);
  gl.uniform1f(gl.getUniformLocation(prog, 'uFogFar'), FOG_FAR);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uCam'), sim.camPos);
  gl.bindTexture(gl.TEXTURE_2D, mat.tex ? mat.tex.tex : W.whiteTex.tex);
  mesh.bind(prog);
  mesh.draw();
}

let currentVP = mat4Identity();
let camBasis = { right: [1, 0, 0], up: [0, 1, 0], fwd: [0, 0, -1] };

function drawHeroPlane(vp, view) {
  const model = mat4FromPose(sim.pos, sim.heading, sim.pitch, sim.roll);
  const cockpit = sim.cameraMode === 'cockpit';
  // Opaque airframe (body hidden inside the cockpit view).
  if (!cockpit) drawPlanePart(plane.body, model, { spec: 0.35, shine: 48 });
  // Nose over the panel, only from the pilot's seat.
  if (cockpit) drawPlanePart(plane.nose, model, { spec: 0.35, shine: 48, emis: 0.12 });
  drawPlanePart(plane.wings, model, { spec: 0.35, shine: 48 });
  if (!cockpit) {
    drawPlanePart(plane.regL, model, { tex: plane.regTex, emis: 0.05, spec: 0 });
    drawPlanePart(plane.regR, model, { tex: plane.regTex, emis: 0.05, spec: 0 });
  }
  if (sim.gearDown && !cockpit) drawPlanePart(plane.gear, model, { spec: 0.15 });
  drawPlanePart(plane.lights, model, { emis: 1.6, spec: 0 });
  // Flaps deflect with the flap setting.
  const flapAngle = deg2rad(FLAP_DEG[sim.flaps] * 0.8);
  for (const sx of [-1, 1]) {
    const hinge = [sx * 2.4, 1.02, -0.4];
    const fm = mat4Multiply(model, mat4Multiply(
      mat4Translate(hinge[0], hinge[1], hinge[2]),
      mat4Multiply(mat4RotateX(-flapAngle), mat4Translate(-hinge[0], -hinge[1], -hinge[2])),
    ));
    drawPlanePart(sx < 0 ? plane.flapL : plane.flapR, fm, { spec: 0.3 });
  }
  // Spinning prop discs (textured, transparent).
  gl.depthMask(false);
  for (const sx of [-1, 1]) {
    const pp = [sx * 3.2, 0.78, 2.78];
    const pm = mat4Multiply(model, mat4Multiply(
      mat4Translate(pp[0], pp[1], pp[2]),
      mat4Multiply(mat4RotateZ(sim.propAngle), mat4Translate(-pp[0], -pp[1], -pp[2])),
    ));
    drawPlanePart(sx < 0 ? plane.propL : plane.propR, pm, { tex: plane.propTex, alpha: 0.55, emis: 0.1, spec: 0 });
  }
  // Cockpit glass (glossy, semi-transparent) — skipped in cockpit view.
  if (!cockpit) drawPlanePart(plane.canopy, model, { alpha: 0.72, spec: 1.0, shine: 110 });
  gl.depthMask(true);
  // Cockpit interior, only from the pilot's seat: the 3D dial panel is the
  // instrument panel here (the 2D six-pack is hidden in cockpit mode, so the
  // two never overlap). The dial faces are one textured mesh.
  if (cockpit) {
    drawPlanePart(plane.interior, model, { spec: 0.1, emis: 0.3 });
    drawPlanePart(plane.dials, model, { tex: plane.dialTex, spec: 0.1, emis: 0.5 });
  }
  // Wingtip vortex trails, glued to the wingtips. Frozen staged shots keep
  // their pre-seeded trails; live flight pushes new points as it flies.
  const tipL = transformPoint(model, plane.wingtipL);
  const tipR = transformPoint(model, plane.wingtipR);
  if (sim.ias > 55 && !sim.onGround && !sim.frozen) {
    vortexL.push(tipL);
    vortexR.push(tipR);
  }
  const prog = programs.mesh;
  gl.useProgram(prog);
  gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uMVP'), false, vp);
  gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uModel'), false, mat4Identity());
  gl.uniformMatrix3fv(gl.getUniformLocation(prog, 'uNor'), false, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
  gl.uniform3fv(gl.getUniformLocation(prog, 'uAmb'), [0, 0, 0]);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uSunCol'), [0, 0, 0]);
  gl.uniform1f(gl.getUniformLocation(prog, 'uEmis'), 1);
  gl.uniform1f(gl.getUniformLocation(prog, 'uSpec'), 0);
  gl.uniform1f(gl.getUniformLocation(prog, 'uAlpha'), 1);
  gl.uniform1f(gl.getUniformLocation(prog, 'uUseTex'), 0);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uSunDir'), SUN_DIR);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uFogCol'), FOG_COL);
  gl.uniform1f(gl.getUniformLocation(prog, 'uFogNear'), FOG_NEAR);
  gl.uniform1f(gl.getUniformLocation(prog, 'uFogFar'), FOG_FAR);
  gl.uniform3fv(gl.getUniformLocation(prog, 'uCam'), sim.camPos);
  gl.bindTexture(gl.TEXTURE_2D, W.whiteTex.tex);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.depthMask(false);
  vortexL.update(camBasis.right);
  vortexL.bind(prog);
  vortexL.draw();
  vortexR.update(camBasis.right);
  vortexR.bind(prog);
  vortexR.draw();
  gl.depthMask(true);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
}

// ---- mission card (DOM, three lines max) ----
let lastCard = '';
function updateMissionCard() {
  const g = activeGate(sim);
  const dist = g ? Math.round(gateDistance(sim)) : 0;
  const lines = [
    `${sim.mission.name} · ${sim.gatesPassed}/${sim.gates.length} GATES`,
    g ? `Next gate ${dist} m — then land RWY 09` : 'Final — land RWY 09',
    `Fuel ${Math.round(sim.fuel * 100)}% · Score ${sim.score}`,
  ].join('\n');
  if (lines !== lastCard) {
    lastCard = lines;
    missionCard.textContent = lines;
  }
}

// ---- main loop ----
let lastNow = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - lastNow) / 1000, 0.05);
  lastNow = now;
  const w = glCanvas.clientWidth, h = glCanvas.clientHeight;
  if (!sim.frozen) {
    refreshInput();
    sim.snapCam = !!shotMode;
    updateFlight(sim, dt, input, fx);
    updateWorld(W, dt, sim);
    updateAudio();
    // Keep the world's gate labels in step with the active gate.
    if (W.gateState.active !== sim.gateIndex) setWorldGates(W, sim.gates, sim.gateIndex);
  }
  // Camera + projection.
  const view = cameraViewMatrix(sim);
  const aspect = w / Math.max(h, 1);
  const proj = mat4Perspective(deg2rad(FOV), aspect, 0.5, 9000);
  const vp = mat4Multiply(proj, view);
  currentVP = vp;
  camBasis = {
    right: [view[0], view[4], view[8]],
    up: [view[1], view[5], view[9]],
    fwd: [-view[2], -view[6], -view[10]],
  };
  const cam = { pos: sim.camPos, right: camBasis.right, up: camBasis.up, fwd: camBasis.fwd, vp };
  // Render.
  gl.clearColor(0.96, 0.72, 0.52, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  drawWorld(W, { vp, cam, time: sim.time, sim });
  drawHeroPlane(vp, view);
  // HUD (2D, device-pixel sharp).
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawHUD(hudCtx, sim, w, h, sim.time);
  updateMissionCard();
  framesRendered++;
  // Shot mode: settle the sim, then lock the frame and signal readiness.
  if (shotMode && !shotReady) {
    shotTimer += dt;
    if (framesRendered >= 10 && shotTimer > 1.4) {
      sim.frozen = true;
      window.__shotReady = true;
      shotReady = true;
    }
  }
}
requestAnimationFrame(frame);
