// glcore.js — tiny WebGL1 renderer: shaders, mesh builders, canvas textures.
// No libraries, no network: everything is built from code and offscreen canvases.

import { mat3FromMat4 } from './math3.js';

export function createGL(canvas) {
  const gl = canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: false });
  if (!gl) throw new Error('WebGL is not available');
  // 32-bit index buffers need this extension in WebGL1.
  gl.getExtension('OES_element_index_uint');
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  return gl;
}

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(s));
  }
  return s;
}
function linkProgram(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compileShader(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
  }
  return p;
}

// Lit mesh shader: vertex colors, one directional sun, fog, optional texture, emissive, specular.
const MESH_VS = `
attribute vec3 aPos; attribute vec3 aNor; attribute vec3 aCol; attribute vec2 aUV;
uniform mat4 uMVP; uniform mat4 uModel; uniform mat3 uNor;
varying vec3 vNor; varying vec3 vCol; varying vec2 vUV; varying float vFog; varying vec3 vView;
uniform vec3 uCam; uniform float uFogNear; uniform float uFogFar;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vNor = uNor * aNor; vCol = aCol; vUV = aUV;
  vView = normalize(uCam - w.xyz);
  vFog = clamp((distance(w.xyz, uCam) - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;
const MESH_FS = `
precision mediump float;
varying vec3 vNor; varying vec3 vCol; varying vec2 vUV; varying float vFog; varying vec3 vView;
uniform vec3 uSunDir; uniform vec3 uSunCol; uniform vec3 uAmb; uniform vec3 uFogCol;
uniform sampler2D uTex; uniform float uUseTex; uniform float uEmis; uniform float uSpec;
uniform float uShine; uniform float uAlpha;
void main() {
  vec3 n = normalize(vNor);
  float diff = max(dot(n, uSunDir), 0.0);
  vec3 col = vCol * (uAmb + uSunCol * diff);
  float sp = pow(max(dot(reflect(-uSunDir, n), normalize(vView)), 0.0), uShine) * uSpec;
  col += uSunCol * sp;
  col += vCol * uEmis;
  vec4 tex = texture2D(uTex, vUV);
  if (uUseTex > 0.5) { col *= tex.rgb; }
  float a = uAlpha;
  if (uUseTex > 0.5) { a *= tex.a; }
  col = mix(col, uFogCol, vFog);
  gl_FragColor = vec4(col, a);
}`;

// Water shader: animated vertex waves, sun glint, foam rings around islands, sparkle.
const WATER_VS = `
attribute vec3 aPos;
uniform mat4 uMVP; uniform mediump float uTime;
varying vec3 vW; varying vec3 vNor;
void main() {
  vec3 p = aPos;
  float w1 = sin(p.x * 0.105 + uTime * 0.9) * 0.55 + sin(p.z * 0.083 - uTime * 0.7) * 0.4;
  float w2 = sin((p.x + p.z) * 0.27 + uTime * 1.6) * 0.18;
  p.y += w1 + w2;
  float dx = 0.105 * 0.55 * cos(p.x * 0.105 + uTime * 0.9) + 0.27 * 0.18 * cos((p.x + p.z) * 0.27 + uTime * 1.6);
  float dz = 0.083 * 0.4 * cos(p.z * 0.083 - uTime * 0.7) + 0.27 * 0.18 * cos((p.x + p.z) * 0.27 + uTime * 1.6);
  vNor = normalize(vec3(-dx, 1.0, -dz));
  vW = p;
  gl_Position = uMVP * vec4(p, 1.0);
}`;
const WATER_FS = `
precision mediump float;
varying vec3 vW; varying vec3 vNor;
uniform vec3 uSunDir; uniform vec3 uSunCol; uniform vec3 uCam;
uniform vec3 uFogCol; uniform float uFogNear; uniform float uFogFar; uniform float uTime;
uniform vec4 uIslands[6];
float vhash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// Smooth value noise (no blocky cells): bilinear interpolation of hashed corners.
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(vhash(i), vhash(i + vec2(1.0, 0.0)), u.x),
             mix(vhash(i + vec2(0.0, 1.0)), vhash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float hash(vec2 p) { return vhash(p); }
void main() {
  vec3 n = normalize(vNor);
  vec3 view = normalize(uCam - vW);
  float fres = pow(1.0 - max(dot(n, view), 0.0), 3.0);
  vec3 deep = vec3(0.03, 0.26, 0.36);
  vec3 shallow = vec3(0.08, 0.5, 0.55);
  vec3 col = mix(deep, shallow, fres * 0.85);
  float foam = 0.0;
  for (int i = 0; i < 6; i++) {
    vec4 isl = uIslands[i];
    if (isl.z <= 0.0) continue;
    float d = distance(vW.xz, isl.xy);
    float band = smoothstep(isl.z - isl.w, isl.z - isl.w * 0.35, d) * (1.0 - smoothstep(isl.z - isl.w * 0.1, isl.z + isl.w * 0.45, d));
    float lap = 0.5 + 0.5 * sin(d * 0.35 - uTime * 1.1 + vnoise(vW.xz * 0.08) * 6.0);
    foam += band * (0.55 + 0.45 * lap);
  }
  foam = clamp(foam, 0.0, 1.0);
  col = mix(col, vec3(0.92, 0.97, 0.95), foam * 0.5);
  vec3 r = reflect(-uSunDir, n);
  float glint = pow(max(dot(r, view), 0.0), 120.0) * 2.0 + pow(max(dot(r, view), 0.0), 18.0) * 0.4;
  col += uSunCol * glint;
  float sp = vnoise(vW.xz * 1.5 + uTime * 0.7) * 0.06;
  col += sp;
  float fog = clamp((distance(vW, uCam) - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
  col = mix(col, uFogCol, fog);
  gl_FragColor = vec4(col, 1.0);
}`;

// Sky dome shader: gradient + sun glow, drawn from the camera position.
const SKY_VS = `
attribute vec3 aPos;
uniform mat4 uMVP;
varying vec3 vDir;
void main() { vDir = aPos; gl_Position = uMVP * vec4(aPos, 1.0); }`;
const SKY_FS = `
precision mediump float;
varying vec3 vDir;
uniform vec3 uSunDir; uniform vec3 uSunCol;
uniform vec3 uZen; uniform vec3 uHor; uniform vec3 uHorWarm;
uniform vec3 uStormDir;
void main() {
  vec3 d = normalize(vDir);
  float up = clamp(d.y, -0.05, 1.0);
  vec3 col = mix(uHor, uZen, pow(max(up, 0.0), 0.55));
  // Storm-break: a dark cloud bank on the horizon away from the sun, with a
  // warm lit rim along its top edge — the dusk storm the mission is named for.
  vec3 sd = normalize(uStormDir);
  float stormAmt = max(dot(d, sd), 0.0);
  float bank = smoothstep(0.30, 0.75, stormAmt) * smoothstep(0.42, 0.08, d.y) * step(0.0, d.y);
  col = mix(col, vec3(0.15, 0.17, 0.24), bank * 0.8);
  float rim = smoothstep(0.30, 0.75, stormAmt) * smoothstep(0.10, 0.20, d.y) * (1.0 - smoothstep(0.20, 0.36, d.y));
  col += vec3(1.0, 0.55, 0.25) * rim * 0.4;
  float sunAmt = max(dot(d, uSunDir), 0.0);
  float warm = pow(sunAmt, 3.0);
  col = mix(col, uHorWarm, warm * (1.0 - up) * 0.9);
  col += uSunCol * (pow(sunAmt, 350.0) * 1.6 + pow(sunAmt, 24.0) * 0.22 + pow(sunAmt, 6.0) * 0.07);
  col = mix(col, uHor * 0.92, smoothstep(0.0, -0.05, d.y));
  gl_FragColor = vec4(col, 1.0);
}`;

// Billboard shader: camera-facing quads with a soft blob texture (particles, smoke, spray).
const BILL_VS = `
attribute vec3 aCenter; attribute vec2 aSize; attribute vec4 aCol; attribute vec2 aUV;
uniform mat4 uVP; uniform vec3 uRight; uniform vec3 uUp;
varying vec2 vUV; varying vec4 vCol;
void main() {
  vec3 p = aCenter + uRight * aSize.x * aUV.x + uUp * aSize.y * aUV.y;
  vUV = aUV; vCol = aCol;
  gl_Position = uVP * vec4(p, 1.0);
}`;
const BILL_FS = `
precision mediump float;
varying vec2 vUV; varying vec4 vCol;
uniform sampler2D uTex;
void main() {
  float a = texture2D(uTex, vUV * 0.5 + 0.5).a;
  gl_FragColor = vec4(vCol.rgb, vCol.a * a);
  if (gl_FragColor.a < 0.01) discard;
}`;

export function createPrograms(gl) {
  return {
    mesh: linkProgram(gl, MESH_VS, MESH_FS),
    water: linkProgram(gl, WATER_VS, WATER_FS),
    sky: linkProgram(gl, SKY_VS, SKY_FS),
    bill: linkProgram(gl, BILL_VS, BILL_FS),
  };
}

// ---- geometry builders: each returns { pos, nor, col, uv, idx } (flat arrays) ----
export function emptyGeom() {
  return { pos: [], nor: [], col: [], uv: [], idx: [] };
}
export function mergeGeoms(list) {
  const out = emptyGeom();
  for (const g of list) {
    const base = out.pos.length / 3;
    out.pos.push(...g.pos); out.nor.push(...g.nor); out.col.push(...g.col); out.uv.push(...g.uv);
    for (const i of g.idx) out.idx.push(i + base);
  }
  return out;
}
function pushTri(g, a, b, c, na, nb, nc, ca, cb, cc, uva, uvb, uvc) {
  const base = g.pos.length / 3;
  g.pos.push(...a, ...b, ...c);
  g.nor.push(...na, ...nb, ...nc);
  g.col.push(...ca, ...cb, ...cc);
  g.uv.push(...uva, ...uvb, ...uvc);
  g.idx.push(base, base + 1, base + 2);
}
function quad(g, a, b, c, d, n, col, uvScale = 1) {
  const uv = [[0, 0], [uvScale, 0], [uvScale, uvScale], [0, uvScale]];
  pushTri(g, a, b, c, n, n, n, col, col, col, uv[0], uv[1], uv[2]);
  pushTri(g, a, c, d, n, n, n, col, col, col, uv[0], uv[2], uv[3]);
}
// Axis-aligned box centered at origin, with a single color (per-face shading comes from normals).
export function boxGeom(w, h, d, col, uvScale = 1) {
  const g = emptyGeom();
  const x = w / 2, y = h / 2, z = d / 2;
  const F = [
    [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z], [0, 0, 1]],
    [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z], [0, 0, -1]],
    [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z], [0, 1, 0]],
    [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z], [0, -1, 0]],
    [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z], [1, 0, 0]],
    [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z], [-1, 0, 0]],
  ];
  for (const [a, b, c, dd, n] of F) quad(g, a, b, c, dd, n, col, uvScale);
  return g;
}
// Tapered box: a wing / fin panel. Length along X, chord along Z, thickness along Y.
export function wingGeom(span, rootChord, tipChord, thick, col, tipCol) {
  const g = emptyGeom();
  const s = span / 2, rc = rootChord / 2, tc = tipChord / 2, t = thick / 2;
  const L = [[-s, -t, -rc], [-s, t, -rc], [-s, t, tc], [-s, -t, tc]];
  const R = [[s, -t, -tc], [s, t, -tc], [s, t, tc], [s, -t, tc]];
  quad(g, [-s, t, -rc], [s, t, -tc], [s, t, tc], [-s, t, tc], [0, 1, 0], col);
  quad(g, [-s, -t, tc], [s, -t, tc], [s, -t, -tc], [-s, -t, -rc], [0, -1, 0], col);
  quad(g, [-s, -t, -rc], [s, -t, -tc], [s, t, -tc], [-s, t, -rc], [0, 0, -1], col);
  quad(g, [-s, t, tc], [s, t, tc], [s, -t, tc], [-s, -t, tc], [0, 0, 1], col);
  quad(g, L[0], L[1], L[2], L[3], [-1, 0, 0], tipCol);
  quad(g, R[0], R[1], R[2], R[3], [1, 0, 0], tipCol);
  return g;
}
export function cylinderGeom(rTop, rBot, h, seg, col, colTop = null) {
  const g = emptyGeom();
  const y0 = -h / 2, y1 = h / 2;
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    const p0 = [Math.cos(a0) * rBot, y0, Math.sin(a0) * rBot];
    const p1 = [Math.cos(a1) * rBot, y0, Math.sin(a1) * rBot];
    const p2 = [Math.cos(a1) * rTop, y1, Math.sin(a1) * rTop];
    const p3 = [Math.cos(a0) * rTop, y1, Math.sin(a0) * rTop];
    const n0 = [Math.cos(a0), 0, Math.sin(a0)], n1 = [Math.cos(a1), 0, Math.sin(a1)];
    pushTri(g, p0, p1, p2, n0, n1, n1, col, col, col, [0, 0], [1, 0], [1, 1]);
    pushTri(g, p0, p2, p3, n0, n1, n0, col, col, col, [0, 0], [1, 1], [0, 1]);
  }
  const ct = colTop || col;
  const top = [0, y1, 0], bot = [0, y0, 0];
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    pushTri(g, top, [Math.cos(a1) * rTop, y1, Math.sin(a1) * rTop], [Math.cos(a0) * rTop, y1, Math.sin(a0) * rTop],
      [0, 1, 0], [0, 1, 0], [0, 1, 0], ct, ct, ct, [0.5, 0.5], [0, 0], [1, 0]);
    pushTri(g, bot, [Math.cos(a0) * rBot, y0, Math.sin(a0) * rBot], [Math.cos(a1) * rBot, y0, Math.sin(a1) * rBot],
      [0, -1, 0], [0, -1, 0], [0, -1, 0], col, col, col, [0.5, 0.5], [0, 0], [1, 0]);
  }
  return g;
}
export function coneGeom(r, h, seg, col) {
  return cylinderGeom(0.001, r, h, seg, col);
}
// Open cone: side wall only, no caps — for light beams (a capped cone reads as
// a solid disc when viewed along its axis).
export function openConeGeom(r, h, seg, col) {
  const g = emptyGeom();
  const y0 = -h / 2, y1 = h / 2;
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    const p0 = [Math.cos(a0) * r, y0, Math.sin(a0) * r];
    const p1 = [Math.cos(a1) * r, y0, Math.sin(a1) * r];
    const p2 = [Math.cos(a1) * 0.001, y1, Math.sin(a1) * 0.001];
    const p3 = [Math.cos(a0) * 0.001, y1, Math.sin(a0) * 0.001];
    const n0 = [Math.cos(a0), 0, Math.sin(a0)], n1 = [Math.cos(a1), 0, Math.sin(a1)];
    pushTri(g, p0, p1, p2, n0, n1, n1, col, col, col, [0, 0], [1, 0], [1, 1]);
    pushTri(g, p0, p2, p3, n0, n1, n0, col, col, col, [0, 0], [1, 1], [0, 1]);
  }
  return g;
}
// Lathe: profile is [[radius, y], ...] from bottom to top; rotated about Y. Used for fuselage/floats.
export function latheGeom(profile, seg, col, colFn = null) {
  const g = emptyGeom();
  for (let j = 0; j < profile.length - 1; j++) {
    const [r0, y0] = profile[j], [r1, y1] = profile[j + 1];
    const c0 = colFn ? colFn(j, profile.length) : col;
    const c1 = colFn ? colFn(j + 1, profile.length) : col;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const p0 = [Math.cos(a0) * r0, y0, Math.sin(a0) * r0];
      const p1 = [Math.cos(a1) * r0, y0, Math.sin(a1) * r0];
      const p2 = [Math.cos(a1) * r1, y1, Math.sin(a1) * r1];
      const p3 = [Math.cos(a0) * r1, y1, Math.sin(a0) * r1];
      const slope = Math.atan2(r1 - r0, y1 - y0);
      const ny = Math.cos(slope);
      const n0 = [Math.cos(a0) * ny, Math.sin(slope), Math.sin(a0) * ny];
      const n1 = [Math.cos(a1) * ny, Math.sin(slope), Math.sin(a1) * ny];
      pushTri(g, p0, p1, p2, n0, n1, n1, c0, c0, c1, [0, 0], [1, 0], [1, 1]);
      pushTri(g, p0, p2, p3, n0, n1, n0, c0, c1, c1, [0, 0], [1, 1], [0, 1]);
    }
  }
  return g;
}
export function sphereGeom(r, seg, rings, col, colFn = null) {
  const g = emptyGeom();
  for (let j = 0; j < rings; j++) {
    const t0 = (j / rings) * Math.PI, t1 = ((j + 1) / rings) * Math.PI;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const p = (t, a) => [r * Math.sin(t) * Math.cos(a), r * Math.cos(t), r * Math.sin(t) * Math.sin(a)];
      const n = (t, a) => [Math.sin(t) * Math.cos(a), Math.cos(t), Math.sin(t) * Math.sin(a)];
      const c = colFn ? colFn(j, rings) : col;
      pushTri(g, p(t0, a0), p(t0, a1), p(t1, a1), n(t0, a0), n(t0, a1), n(t1, a1), c, c, c, [0, 0], [1, 0], [1, 1]);
      pushTri(g, p(t0, a0), p(t1, a1), p(t1, a0), n(t0, a0), n(t1, a1), n(t1, a0), c, c, c, [0, 0], [1, 1], [0, 1]);
    }
  }
  return g;
}
export function torusGeom(R, r, seg, seg2, col) {
  const g = emptyGeom();
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    for (let j = 0; j < seg2; j++) {
      const b0 = (j / seg2) * Math.PI * 2, b1 = ((j + 1) / seg2) * Math.PI * 2;
      const p = (a, b) => [(R + r * Math.cos(b)) * Math.cos(a), r * Math.sin(b), (R + r * Math.cos(b)) * Math.sin(a)];
      const n = (a, b) => [Math.cos(b) * Math.cos(a), Math.sin(b), Math.cos(b) * Math.sin(a)];
      pushTri(g, p(a0, b0), p(a1, b0), p(a1, b1), n(a0, b0), n(a1, b0), n(a1, b1), col, col, col, [0, 0], [1, 0], [1, 1]);
      pushTri(g, p(a0, b0), p(a1, b1), p(a0, b1), n(a0, b0), n(a1, b1), n(a0, b1), col, col, col, [0, 0], [1, 1], [0, 1]);
    }
  }
  return g;
}
// Flat grid in XZ, used for the sea (heights added in the vertex shader).
export function gridGeom(size, seg) {
  const g = emptyGeom();
  const half = size / 2, step = size / seg;
  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const x0 = -half + i * step, x1 = x0 + step, z0 = -half + j * step, z1 = z0 + step;
      const n = [0, 1, 0], c = [1, 1, 1];
      pushTri(g, [x0, 0, z0], [x1, 0, z0], [x1, 0, z1], n, n, n, c, c, c, [0, 0], [1, 0], [1, 1]);
      pushTri(g, [x0, 0, z0], [x1, 0, z1], [x0, 0, z1], n, n, n, c, c, c, [0, 0], [1, 1], [0, 1]);
    }
  }
  return g;
}
// Transform a geometry in place: model matrix applied to pos and normal.
export function transformGeom(g, m) {
  const n3 = mat3FromMat4(m);
  for (let i = 0; i < g.pos.length; i += 3) {
    const x = g.pos[i], y = g.pos[i + 1], z = g.pos[i + 2];
    g.pos[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    g.pos[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    g.pos[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    const nx = g.nor[i], ny = g.nor[i + 1], nz = g.nor[i + 2];
    g.nor[i] = n3[0] * nx + n3[3] * ny + n3[6] * nz;
    g.nor[i + 1] = n3[1] * nx + n3[4] * ny + n3[7] * nz;
    g.nor[i + 2] = n3[2] * nx + n3[5] * ny + n3[8] * nz;
  }
  return g;
}
// ---- GPU mesh ----
export class Mesh {
  constructor(gl, geom) {
    this.gl = gl;
    this.count = geom.idx.length;
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const n = geom.pos.length / 3;
    const data = new Float32Array(n * 11);
    for (let i = 0; i < n; i++) {
      data.set(geom.pos.slice(i * 3, i * 3 + 3), i * 11);
      data.set(geom.nor.slice(i * 3, i * 3 + 3), i * 11 + 3);
      data.set(geom.col.slice(i * 3, i * 3 + 3), i * 11 + 6);
      data.set(geom.uv.slice(i * 2, i * 2 + 2), i * 11 + 9);
    }
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    this.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(geom.idx), gl.STATIC_DRAW);
  }
  bind(prog) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    const stride = 11 * 4;
    const attr = (name, size, off) => {
      const loc = gl.getAttribLocation(prog, name);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4); }
    };
    attr('aPos', 3, 0); attr('aNor', 3, 3); attr('aCol', 3, 6); attr('aUV', 2, 9);
  }
  draw() {
    this.gl.drawElements(this.gl.TRIANGLES, this.count, this.gl.UNSIGNED_INT, 0);
  }
}

// ---- canvas textures ----
export function canvasTexture(gl, w, h, drawFn) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  drawFn(c.getContext('2d'), w, h);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return { tex, canvas: c };
}
// Soft radial blob, used for particles / smoke / spray.
export function blobTexture(gl) {
  return canvasTexture(gl, 64, 64, (ctx, w, h) => {
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.45)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}
// Spinning prop disc: a smooth motion-blur disc — a soft radial gradient with
// a few wide, faint blade ghosts and a soft rim. No hard radial streaks: those
// read as wire mesh from the chase camera.
export function propTexture(gl) {
  return canvasTexture(gl, 256, 256, (ctx) => {
    ctx.clearRect(0, 0, 256, 256);
    ctx.translate(128, 128);
    const g = ctx.createRadialGradient(0, 0, 8, 0, 0, 126);
    g.addColorStop(0, 'rgba(215,225,235,0.10)');
    g.addColorStop(0.55, 'rgba(215,225,235,0.16)');
    g.addColorStop(0.85, 'rgba(215,225,235,0.22)');
    g.addColorStop(1, 'rgba(215,225,235,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, 126, 0, Math.PI * 2); ctx.fill();
    // Three wide, soft blade ghosts, heavily blurred by their width + low alpha.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.3;
      ctx.save();
      ctx.rotate(a);
      const lg = ctx.createLinearGradient(0, 18, 0, 122);
      lg.addColorStop(0, 'rgba(200,210,220,0)');
      lg.addColorStop(0.5, 'rgba(200,210,220,0.20)');
      lg.addColorStop(1, 'rgba(200,210,220,0)');
      ctx.fillStyle = lg;
      ctx.beginPath(); ctx.ellipse(0, 70, 17, 52, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    ctx.strokeStyle = 'rgba(230,235,240,0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, 120, 0, Math.PI * 2); ctx.stroke();
  });
}

// ---- Trail: a fading ribbon that follows a moving point (wingtip vortex, boat wake) ----
export class Trail {
  // maxPoints ribbon points, widthStart/widthEnd in metres, rgb color, alphaStart.
  constructor(gl, maxPoints, widthStart, widthEnd, color, alphaStart) {
    this.gl = gl;
    this.maxPoints = maxPoints;
    this.widthStart = widthStart;
    this.widthEnd = widthEnd;
    this.color = color;
    this.alphaStart = alphaStart;
    this.points = [];
    const n = maxPoints * 2;
    this.data = new Float32Array(n * 11);
    const idx = [];
    for (let i = 0; i < maxPoints - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    this.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    this.indexCount = idx.length;
  }
  reset() { this.points = []; }
  push(p) {
    const last = this.points[this.points.length - 1];
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) < 1.2) return;
    this.points.push([p[0], p[1], p[2]]);
    if (this.points.length > this.maxPoints) this.points.shift();
  }
  // Rebuild the ribbon facing the camera (camRight) with a slight downward sag.
  // The color is premultiplied by its fade: drawn with additive blending, the
  // ribbon fades to nothing as the color fades to black.
  update(camRight) {
    const n = this.points.length;
    if (n < 2) { this.visible = 0; return; }
    this.visible = n;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1); // 0 = newest (head), 1 = oldest (tail)
      const w = (this.widthStart * (1 - t) + this.widthEnd * t) / 2;
      const p = this.points[i];
      const f = this.alphaStart * (1 - t) * (1 - t);
      const sag = t * t * 1.5;
      for (let side = 0; side < 2; side++) {
        const s = side === 0 ? 1 : -1;
        const o = (i * 2 + side) * 11;
        this.data[o] = p[0] + camRight[0] * w * s;
        this.data[o + 1] = p[1] - sag + camRight[1] * w * s;
        this.data[o + 2] = p[2] + camRight[2] * w * s;
        this.data[o + 3] = 0; this.data[o + 4] = 0; this.data[o + 5] = 1;
        this.data[o + 6] = this.color[0] * f; this.data[o + 7] = this.color[1] * f; this.data[o + 8] = this.color[2] * f;
        this.data[o + 9] = 0; this.data[o + 10] = 0;
      }
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data.subarray(0, n * 2 * 11));
  }
  bind(prog) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    const stride = 11 * 4;
    const attr = (name, size, off) => {
      const loc = gl.getAttribLocation(prog, name);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4); }
    };
    attr('aPos', 3, 0); attr('aNor', 3, 3); attr('aCol', 3, 6); attr('aUV', 2, 9);
  }
  draw() {
    if (!this.visible || this.visible < 2) return;
    this.gl.drawElements(this.gl.TRIANGLES, (this.visible - 1) * 6, this.gl.UNSIGNED_SHORT, 0);
  }
}
