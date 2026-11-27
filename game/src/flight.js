// flight.js — forgiving 6-DOF flight model, four short missions, chase/cockpit camera,
// gate scoring and landing grading. Units: metres, seconds, degrees, knots for display.

import { clamp, lerp, wrapAngle, deg2rad, headingForward, headingOfVector, mat4FromPose, mat4LookAt, mat4Multiply, mat4Translate, mat4RotateZ, normalize, cross, sub } from './math3.js';
import { terrainHeight, TOUCHDOWN, RUNWAY } from './world.js';

export const KT = 1.94384; // m/s -> knots
export const FT = 3.28084; // m -> feet

export const MISSIONS = [
  {
    id: 'harbor', name: 'HARBOR STORM AIRLIFT',
    short: 'Gates 1-3, airdrop at the orange smoke, land RWY 09',
    wind: { dir: 240, kt: 12 },
    spawn: { pos: [-1400, 95, 0], heading: 90, speed: 62, flaps: 1 },
    gates: [[-1150, 88, 0], [-820, 70, 0], [-520, 48, 0]],
    dropZone: { pos: [-430, 8, 210], radius: 70 },
    chevronFrom: 2,
  },
  {
    id: 'volcano', name: 'VOLCANIC RIDGE EVAC',
    short: 'Slalom the smoking crater, then final to RWY 09',
    wind: { dir: 200, kt: 14 },
    spawn: { pos: [1400, 165, -800], heading: 65, speed: 58, flaps: 1 },
    gates: [[1850, 155, -1250], [2400, 150, -1950], [2750, 135, -1300], [1800, 100, -700], [-600, 70, -100], [-520, 48, 0]],
    dropZone: null,
    chevronFrom: 5,
  },
  {
    id: 'coral', name: 'CORAL REEF MAIL RUN',
    short: 'Three islands, one float touch-and-go, land RWY 09',
    wind: { dir: 180, kt: 8 },
    spawn: { pos: [-1400, 95, -400], heading: 297, speed: 60, flaps: 1 },
    gates: [[-1800, 90, -600], [-2600, 70, -1200], [-2200, 60, -300], [-1200, 80, -200], [-520, 48, 0]],
    dropZone: null,
    waterZone: { pos: [-2400, 0, -900], radius: 55 },
    chevronFrom: 4,
  },
  {
    id: 'rig', name: 'OIL-RIG FINAL',
    short: 'Dusk run past the rig, thread the gates, land RWY 09',
    wind: { dir: 280, kt: 10 },
    spawn: { pos: [500, 95, 200], heading: 127, speed: 60, flaps: 1 },
    gates: [[900, 80, 500], [1500, 60, 900], [900, 55, 300], [-520, 48, 0]],
    dropZone: null,
    chevronFrom: 3,
  },
  {
    id: 'lighthouse', name: 'LIGHTHOUSE SUPPLY RUN',
    short: 'Three gates past the lighthouse, then land RWY 09',
    wind: { dir: 240, kt: 12 },
    spawn: { pos: [-380, 70, -680], heading: 55, speed: 58, flaps: 1 },
    gates: [[-577, 68, -542], [-200, 62, -800], [-20, 60, -920]],
    dropZone: null,
    chevronFrom: 2,
  },
];

const FLAP_DEG = [0, 10, 20, 30];

export function createSim() {
  return {
    pos: [0, 95, 0], vel: [0, 0, 0], heading: 90, pitch: 0, roll: 0,
    pitchVel: 0, rollVel: 0,
    throttle: 0.55, flaps: 1, gearDown: true,
    ias: 120, gs: 120, altFt: 310, raltFt: 310, vsi: 0, aoa: 3,
    ap: true, onGround: false, onWater: false, landed: false,
    fuel: 0.85, hull: 1.0, score: 0,
    gates: [], gateIndex: 0, gatesPassed: 0,
    missionIndex: 0, mission: MISSIONS[0],
    wind: { dir: 240, kt: 12 },
    windVec: [0, 0, 0],
    chevrons: [], dropZone: null, waterZone: null,
    cameraMode: 'chase', camPos: [0, 0, 0], camLook: [0, 0, 0], camUp: [0, 1, 0],
    time: 0, propAngle: 0, frozen: false,
    grade: null, gradeStats: null, missionComplete: false,
    respawnTimer: 0, ditchTimer: 0,
    toast: '', toastTimer: 0,
    lastTouchdown: null,
  };
}

function windVector(dirDeg, kt) {
  // Wind FROM dirDeg, in m/s.
  const v = (kt / KT);
  const rad = deg2rad(dirDeg + 180);
  return [Math.sin(rad) * v, 0, -Math.cos(rad) * v];
}

export function loadMission(sim, index) {
  const m = MISSIONS[index % MISSIONS.length];
  sim.missionIndex = index % MISSIONS.length;
  sim.mission = m;
  sim.wind = { ...m.wind };
  sim.windVec = windVector(m.wind.dir, m.wind.kt);
  sim.pos = [...m.spawn.pos];
  sim.heading = m.spawn.heading;
  sim.pitch = 0; sim.roll = 0; sim.pitchVel = 0; sim.rollVel = 0;
  const fwd = headingForward(sim.heading, 0);
  sim.vel = [fwd[0] * m.spawn.speed, 0, fwd[2] * m.spawn.speed];
  sim.throttle = 0.55;
  sim.flaps = m.spawn.flaps;
  sim.gearDown = true;
  sim.ap = true;
  sim.onGround = false; sim.onWater = false; sim.landed = false;
  sim.fuel = 0.85; sim.hull = 1.0;
  sim.gates = m.gates.map((p, i) => ({ pos: [...p], index: i }));
  sim.gateIndex = 0; sim.gatesPassed = 0;
  sim.dropZone = m.dropZone ? { pos: [...m.dropZone.pos], radius: m.dropZone.radius, active: true, dropped: false } : null;
  sim.waterZone = m.waterZone ? { pos: [...m.waterZone.pos], radius: m.waterZone.radius, done: false } : null;
  sim.chevrons = buildChevrons(m);
  sim.grade = null; sim.gradeStats = null; sim.missionComplete = false;
  sim.respawnTimer = 0; sim.ditchTimer = 0;
  sim.camPos = [sim.pos[0] - fwd[0] * 18, sim.pos[1] + 4.2, sim.pos[2] - fwd[2] * 18];
  sim.toast = `${m.name} — ${m.short}`;
  sim.toastTimer = 5;
  return sim;
}

function buildChevrons(m) {
  const last = m.gates[m.gates.length - 1];
  const td = [TOUCHDOWN.x, TOUCHDOWN.y + 2, TOUCHDOWN.z];
  const out = [];
  for (const t of [0.22, 0.38, 0.54, 0.7, 0.86]) {
    out.push([
      lerp(last[0], td[0], t),
      lerp(last[1], td[1], t) + 2,
      lerp(last[2], td[2], t),
    ]);
  }
  return out;
}

export function activeGate(sim) {
  return sim.gates[sim.gateIndex] || null;
}

export function gateDistance(sim) {
  const g = activeGate(sim);
  if (!g) return 0;
  return Math.hypot(sim.pos[0] - g.pos[0], sim.pos[1] - g.pos[1], sim.pos[2] - g.pos[2]);
}

// One physics step. input: { pitch, roll, throttle } each -1..1 (or throttle delta).
export function updateFlight(sim, dt, input, fx) {
  if (sim.frozen) return;
  sim.time += dt;
  const manual = input.pitch !== 0 || input.roll !== 0 || input.throttle !== 0;
  if (manual && sim.ap) {
    sim.ap = false;
    sim.toast = 'AUTOPILOT OFF — MANUAL CONTROL';
    sim.toastTimer = 2.5;
  }
  // Autopilot: gentle stabilisation toward the next gate until the first input.
  let cmdPitch = input.pitch, cmdRoll = input.roll;
  if (sim.ap) {
    const g = activeGate(sim);
    if (g) {
      const dx = g.pos[0] - sim.pos[0], dz = g.pos[2] - sim.pos[2];
      const bearing = headingOfVector([dx, 0, dz]);
      const hErr = wrapAngle(bearing - sim.heading);
      const dErr = clamp(hErr * 0.45, -12, 12);
      cmdRoll = clamp((dErr - sim.roll) * 0.09, -1, 1);
      const dist = Math.hypot(dx, dz);
      const pitchTo = clamp(Math.atan2(g.pos[1] - sim.pos[1], Math.max(dist, 40)) * 180 / Math.PI, -5, 5);
      cmdPitch = clamp((pitchTo - sim.pitch) * 0.12, -1, 1);
    } else {
      cmdRoll = clamp(-sim.roll * 0.09, -1, 1);
      cmdPitch = clamp(-sim.pitch * 0.12, -1, 1);
    }
  }
  // Control response with damping; gentle auto-level when hands off.
  sim.pitchVel += (cmdPitch * 20 - sim.pitchVel * 2.4) * dt;
  sim.rollVel += (cmdRoll * 42 - sim.rollVel * 2.6) * dt;
  if (input.roll === 0 && !sim.ap) sim.rollVel -= sim.roll * 1.1 * dt;
  sim.pitch += sim.pitchVel * dt;
  sim.roll += sim.rollVel * dt;
  sim.pitch = clamp(sim.pitch, -25, 30);
  sim.roll = clamp(sim.roll, -50, 50);
  // Coordinated turn.
  const v = Math.hypot(sim.vel[0], sim.vel[1], sim.vel[2]);
  const turnRate = (9.81 * Math.tan(deg2rad(sim.roll))) / Math.max(v, 15);
  sim.heading = (sim.heading + (turnRate * 180 / Math.PI) * dt + 360) % 360;
  // Throttle.
  sim.throttle = clamp(sim.throttle + input.throttle * 0.55 * dt, 0, 1);
  // Aerodynamics (forgiving arcade 6-DOF).
  const pose = mat4FromPose(sim.pos, sim.heading, sim.pitch, sim.roll);
  const fwd = [pose[8], pose[9], pose[10]];
  const up = [pose[4], pose[5], pose[6]];
  const flapDeg = FLAP_DEG[sim.flaps];
  const speed = Math.max(v, 1);
  const vh = Math.hypot(sim.vel[0], sim.vel[2]);
  const gamma = Math.atan2(sim.vel[1], Math.max(vh, 1)) * 180 / Math.PI;
  const aoa = clamp(sim.pitch - gamma, -5, 18);
  sim.aoa = aoa;
  let cl = 0.1 + 0.075 * aoa + flapDeg * 0.025;
  const stall = speed < 30;
  if (stall) cl *= speed / 30;
  cl = clamp(cl, -0.1, 1.55);
  const groundH = terrainHeight(sim.pos[0], sim.pos[2]);
  const ralt = sim.pos[1] - groundH;
  let liftAcc = speed * speed * cl * 0.00421;
  if (ralt < 12 && ralt > 0) liftAcc *= 1.15; // ground effect
  const thrustAcc = sim.fuel > 0 ? sim.throttle * 3.4 : 0;
  const dragAcc = 0.0005 * speed * speed * (1 + flapDeg * 0.02 + (sim.gearDown ? 0.15 : 0));
  // Integrate velocity.
  sim.vel[0] += (fwd[0] * thrustAcc + up[0] * liftAcc - (sim.vel[0] / speed) * dragAcc) * dt;
  sim.vel[1] += (fwd[1] * thrustAcc + up[1] * liftAcc - 9.81 - (sim.vel[1] / speed) * dragAcc) * dt;
  sim.vel[2] += (fwd[2] * thrustAcc + up[2] * liftAcc - (sim.vel[2] / speed) * dragAcc) * dt;
  if (stall) {
    sim.pitchVel -= (30 - speed) * 0.25 * dt; // gentle nose drop, no spin
    sim.roll += Math.sin(sim.time * 28) * 0.12; // buffet shudder
  }
  // Position: air velocity plus the steady wind drift.
  const prevY = sim.pos[1];
  sim.pos[0] += (sim.vel[0] + sim.windVec[0]) * dt;
  sim.pos[1] += sim.vel[1] * dt;
  sim.pos[2] += (sim.vel[2] + sim.windVec[2]) * dt;
  sim.vsi = (sim.pos[1] - prevY) / dt;
  // Displays.
  const airV = Math.hypot(sim.vel[0], sim.vel[1], sim.vel[2]);
  sim.ias = airV * KT;
  sim.gs = Math.hypot(sim.vel[0] + sim.windVec[0], sim.vel[2] + sim.windVec[2]) * KT;
  sim.altFt = sim.pos[1] * FT;
  sim.raltFt = Math.max(ralt, 0) * FT;
  sim.propAngle += (sim.throttle * 26 + 7) * dt * (sim.fuel > 0 ? 1 : 0.15);
  // Fuel burn.
  sim.fuel = Math.max(0, sim.fuel - sim.throttle * 0.00045 * dt);
  // Gates.
  const g = activeGate(sim);
  if (g) {
    const d = Math.hypot(sim.pos[0] - g.pos[0], sim.pos[1] - g.pos[1], sim.pos[2] - g.pos[2]);
    if (d < 24) {
      sim.gateIndex++;
      sim.gatesPassed++;
      const bonus = 150 + Math.max(0, Math.round(60 - Math.abs(sim.ias - 120)));
      sim.score += bonus;
      if (fx) fx.chime();
      if (sim.gateIndex >= sim.gates.length) {
        sim.toast = `ALL GATES CLEAR — LAND RWY 09  (+${bonus})`;
      } else {
        sim.toast = `GATE ${sim.gateIndex}/${sim.gates.length} CLEAR  (+${bonus})`;
      }
      sim.toastTimer = 3;
    }
  }
  // Airdrop zone: pass it by without dropping and it goes quiet.
  if (sim.dropZone && sim.dropZone.active && !sim.dropZone.dropped) {
    const dz = sim.dropZone.pos;
    const d2 = Math.hypot(sim.pos[0] - dz[0], sim.pos[2] - dz[2]);
    if (d2 > 260 && sim.pos[0] > dz[0] + 60) sim.dropZone.active = false;
  }
  // Ground / water contact.
  const gearH = 1.6;
  const overWater = groundH <= 0.1;
  if (!sim.onGround && !sim.onWater && sim.pos[1] <= groundH + gearH) {
    const vs = -sim.vsi;
    if (overWater) {
      if (vs < 4 && sim.ias < 90) {
        sim.onWater = true;
        sim.pos[1] = 1.0;
        sim.vel[1] = 0;
        if (fx) fx.splash(sim.pos);
        if (sim.waterZone && !sim.waterZone.done) {
          const wz = sim.waterZone.pos;
          if (Math.hypot(sim.pos[0] - wz[0], sim.pos[2] - wz[2]) < sim.waterZone.radius) {
            sim.waterZone.done = true;
            sim.score += 150;
            sim.toast = 'TOUCH-AND-GO ON THE WATER  (+150)';
            sim.toastTimer = 3;
            if (fx) fx.chime();
          }
        }
      } else {
        sim.hull -= 0.35;
        if (fx) fx.splash(sim.pos);
        sim.toast = 'DITCHED — TOO FAST FOR THE WATER';
        sim.toastTimer = 3;
        sim.ditchTimer = 2.5;
      }
    } else {
      const onRunway = Math.abs(sim.pos[2] - RUNWAY.z) < 17 && sim.pos[0] > RUNWAY.x0 && sim.pos[0] < RUNWAY.x1;
      if (vs <= 3.5) {
        sim.onGround = true;
        sim.landed = true;
        sim.pos[1] = groundH + gearH;
        sim.vel[1] = 0;
        if (fx) fx.touchdown(sim.pos, vs);
        if (onRunway && !sim.missionComplete) gradeLanding(sim, vs, Math.abs(sim.pos[2] - RUNWAY.z));
      } else if (vs <= 6) {
        sim.hull -= 0.12;
        sim.pos[1] = groundH + gearH;
        sim.vel[1] = -sim.vel[1] * 0.25;
        if (fx) fx.touchdown(sim.pos, vs);
        sim.toast = 'HARD LANDING — HULL ' + Math.round(sim.hull * 100) + '%';
        sim.toastTimer = 3;
      } else {
        sim.hull = 0;
        sim.toast = 'CRASHED — RESETTING';
        sim.toastTimer = 3;
        sim.respawnTimer = 2.0;
        if (fx) fx.crash(sim.pos);
      }
    }
  }
  // Rolling on ground / water.
  if (sim.onGround || sim.onWater) {
    const decel = sim.onWater ? 0.12 : 0.22;
    sim.vel[0] *= (1 - decel * dt * 4);
    sim.vel[2] *= (1 - decel * dt * 4);
    sim.vel[1] = 0;
    sim.pos[1] = (sim.onWater ? 1.0 : groundH + gearH);
    sim.pitch = lerp(sim.pitch, 0, dt * 2);
    sim.roll = lerp(sim.roll, 0, dt * 2);
    // Steer with roll on the ground.
    if (input.roll !== 0) sim.heading = (sim.heading + input.roll * 12 * dt + 360) % 360;
    if (sim.ias < 12 && sim.onGround) {
      sim.vel[0] = 0; sim.vel[2] = 0;
    }
  }
  // Take off again from water with power.
  if (sim.onWater && sim.throttle > 0.7 && sim.ias > 55) {
    sim.onWater = false;
    sim.toast = 'AIRBORNE OFF THE WATER';
    sim.toastTimer = 2.5;
  }
  if (sim.onGround && sim.throttle > 0.75 && sim.ias > 62) {
    sim.onGround = false;
    sim.landed = false;
  }
  // Crash / ditch respawn.
  if (sim.hull <= 0 || sim.ditchTimer > 0) {
    sim.ditchTimer -= dt;
    sim.respawnTimer -= dt;
    if (sim.respawnTimer <= 0 && sim.ditchTimer <= 0) {
      const keepScore = sim.score;
      const keepFuel = 0.85;
      loadMission(sim, sim.missionIndex);
      sim.score = keepScore;
      sim.fuel = keepFuel;
      sim.toast = 'BACK ON THE APPROACH — FLY IT CLEAN';
      sim.toastTimer = 3;
    }
  }
  if (sim.toastTimer > 0) sim.toastTimer -= dt;
  updateCamera(sim, dt);
}

function gradeLanding(sim, vs, centerOffset) {
  let grade, bonus;
  if (vs <= 1.5 && centerOffset <= 4) { grade = 'S'; bonus = 400; }
  else if (vs <= 2.5 && centerOffset <= 8) { grade = 'A'; bonus = 300; }
  else if (vs <= 4 && centerOffset <= 14) { grade = 'B'; bonus = 200; }
  else { grade = 'C'; bonus = 100; }
  sim.score += bonus;
  sim.grade = grade;
  sim.gradeStats = { vs: vs * 196.85, center: centerOffset * FT, bonus };
  sim.missionComplete = true;
  sim.toast = `LANDED RWY 09 — GRADE ${grade}  (+${bonus})`;
  sim.toastTimer = 6;
}

export function dropSupplies(sim, fx) {
  if (!sim.dropZone || !sim.dropZone.active || sim.dropZone.dropped) return;
  const dz = sim.dropZone.pos;
  const d2 = Math.hypot(sim.pos[0] - dz[0], sim.pos[2] - dz[2]);
  if (d2 < sim.dropZone.radius + 30 && sim.pos[1] < 130) {
    sim.dropZone.dropped = true;
    sim.dropZone.active = false;
    sim.score += 200;
    sim.toast = 'SUPPLIES DROPPED ON TARGET  (+200)';
    sim.toastTimer = 3;
    if (fx) fx.drop(sim.dropZone.pos);
  } else {
    sim.toast = 'TOO FAR FROM THE SMOKE — GET CLOSER';
    sim.toastTimer = 2;
  }
}

// Chase camera: behind and above the tail, looking at the horizon through the plane.
// Cockpit camera: from the pilot's seat, looking out over the nose.
export function updateCamera(sim, dt) {
  const pose = mat4FromPose(sim.pos, sim.heading, sim.pitch, sim.roll);
  const fwd = [pose[8], pose[9], pose[10]];
  if (sim.cameraMode === 'cockpit') {
    // Cockpit eye: forward 2.55 m along the nose, 1.02 m up the body axis.
    const e2 = [
      sim.pos[0] + pose[8] * 2.55 + pose[4] * 1.02,
      sim.pos[1] + pose[9] * 2.55 + pose[5] * 1.02,
      sim.pos[2] + pose[10] * 2.55 + pose[6] * 1.02,
    ];
    sim.camPos = e2;
    const look = [
      e2[0] + fwd[0] * 120 - pose[4] * 2,
      e2[1] + fwd[1] * 120 - pose[5] * 2,
      e2[2] + fwd[2] * 120 - pose[6] * 2,
    ];
    sim.camLook = look;
    sim.camUp = [pose[4], pose[5], pose[6]];
    return;
  }
  const ideal = [
    sim.pos[0] - fwd[0] * 18 + pose[4] * 5.0,
    sim.pos[1] - fwd[1] * 18 + pose[5] * 5.0,
    sim.pos[2] - fwd[2] * 18 + pose[6] * 5.0,
  ];
  // Staged shots snap the camera (no chase lag); live play eases in fast.
  const k = sim.snapCam ? 1 : 1 - Math.exp(-7 * dt);
  sim.camPos = [
    lerp(sim.camPos[0], ideal[0], k),
    lerp(sim.camPos[1], ideal[1], k),
    lerp(sim.camPos[2], ideal[2], k),
  ];
  const look = [
    sim.pos[0] + fwd[0] * 42 + pose[4] * 1.0,
    sim.pos[1] + fwd[1] * 42 + pose[5] * 1.0,
    sim.pos[2] + fwd[2] * 42 + pose[6] * 1.0,
  ];
  sim.camLook = look;
  // Roll the camera a quarter of the plane's bank for feel, never fighting the pilot:
  // rotate world-up around the forward axis by roll * 0.25.
  const rollRad = deg2rad(sim.roll * 0.25);
  const cr = Math.cos(rollRad), sr = Math.sin(rollRad);
  const axis = normalize(fwd);
  const wUp = [0, 1, 0];
  const perp = sub(wUp, scale(axis, wUp[0] * axis[0] + wUp[1] * axis[1] + wUp[2] * axis[2]));
  const pn = normalize(perp);
  const side = cross(axis, pn);
  sim.camUp = [
    pn[0] * cr + side[0] * sr,
    pn[1] * cr + side[1] * sr,
    pn[2] * cr + side[2] * sr,
  ];
}

export function cameraViewMatrix(sim) {
  return mat4LookAt(sim.camPos, sim.camLook, sim.camUp);
}

function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
