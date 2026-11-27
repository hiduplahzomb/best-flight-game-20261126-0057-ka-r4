// math3.js — small vector / matrix helpers for the Windward Isles flight sim.
// All matrices are column-major Float32Array(16), vectors are [x, y, z] arrays.

export function vec3(x = 0, y = 0, z = 0) { return [x, y, z]; }
export function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
export function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
export function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
export function length(a) { return Math.hypot(a[0], a[1], a[2]); }
export function normalize(a) {
  const l = length(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
export function lerp(a, b, t) { return a + (b - a) * t; }
export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
export function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
export function deg2rad(d) { return (d * Math.PI) / 180; }
export function rad2deg(r) { return (r * 180) / Math.PI; }
// Wrap an angle in degrees to (-180, 180].
export function wrapAngle(a) {
  a = a % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
}
// Deterministic value noise in 2D, for terrain and water sparkle.
function hash2(ix, iz) {
  let h = (ix * 374761393 + iz * 668265263) | 0;
  h = (h ^ (h >> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ (h >> 16)) >>> 0;
  return h / 4294967295;
}
export function noise2(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sz);
}
export function fbm2(x, z) {
  return noise2(x, z) * 0.55 + noise2(x * 2.13 + 7.7, z * 2.13 + 3.1) * 0.3 + noise2(x * 4.7 + 13.5, z * 4.7 + 9.2) * 0.15;
}

export function mat4Identity() {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
export function mat4Multiply(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}
export function mat4Perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2);
  const o = new Float32Array(16);
  o[0] = f / aspect; o[5] = f; o[10] = (far + near) / (near - far);
  o[11] = -1; o[14] = (2 * far * near) / (near - far);
  return o;
}
export function mat4LookAt(eye, target, up) {
  const z = normalize(sub(eye, target));
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  const o = mat4Identity();
  o[0] = x[0]; o[4] = x[1]; o[8] = x[2];
  o[1] = y[0]; o[5] = y[1]; o[9] = y[2];
  o[2] = z[0]; o[6] = z[1]; o[10] = z[2];
  o[12] = -dot(x, eye); o[13] = -dot(y, eye); o[14] = -dot(z, eye);
  return o;
}
// Rotation about Y (heading), then X (pitch), then Z (roll), applied to a translation.
export function mat4FromPose(pos, headingDeg, pitchDeg, rollDeg) {
  const h = deg2rad(headingDeg), p = deg2rad(pitchDeg), r = deg2rad(rollDeg);
  const ch = Math.cos(h), sh = Math.sin(h), cp = Math.cos(p), sp = Math.sin(p);
  const cr = Math.cos(r), sr = Math.sin(r);
  // Yaw * Pitch * Roll (intrinsic Y-X-Z), forward = (sin h, 0, -cos h) at zero pitch/roll.
  // Columns must stay orthonormal: X = up x forward, so o[0] carries -ch (not +ch).
  const o = new Float32Array(16);
  o[0] = -ch * cr + sh * sp * sr; o[4] = ch * sr + sh * sp * cr; o[8] = sh * cp;
  o[1] = cp * sr; o[5] = cp * cr; o[9] = -sp;
  o[2] = -sh * cr - ch * sp * sr; o[6] = sh * sr - ch * sp * cr; o[10] = -ch * cp;
  o[12] = pos[0]; o[13] = pos[1]; o[14] = pos[2]; o[15] = 1;
  return o;
}
export function mat4Translate(x, y, z) {
  const o = mat4Identity();
  o[12] = x; o[13] = y; o[14] = z;
  return o;
}
export function mat4Scale(x, y, z) {
  const o = mat4Identity();
  o[0] = x; o[5] = y; o[10] = z;
  return o;
}
export function mat4RotateY(a) {
  const c = Math.cos(a), s = Math.sin(a);
  const o = mat4Identity();
  o[0] = c; o[2] = -s; o[8] = s; o[10] = c;
  return o;
}
export function mat4RotateX(a) {
  const c = Math.cos(a), s = Math.sin(a);
  const o = mat4Identity();
  o[5] = c; o[6] = s; o[9] = -s; o[10] = c;
  return o;
}
export function mat4RotateZ(a) {
  const c = Math.cos(a), s = Math.sin(a);
  const o = mat4Identity();
  o[0] = c; o[1] = s; o[4] = -s; o[5] = c;
  return o;
}
// Transform a point by a column-major matrix.
export function transformPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}
// 3x3 normal matrix (upper-left of a model matrix, no translation).
export function mat3FromMat4(m) {
  return new Float32Array([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]);
}
// Forward vector for a heading/pitch pair (degrees). Heading 0 = north (-Z), 90 = east (+X).
export function headingForward(headingDeg, pitchDeg = 0) {
  const h = deg2rad(headingDeg), p = deg2rad(pitchDeg);
  return [Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)];
}
export function headingOfVector(v) {
  return wrapAngle(rad2deg(Math.atan2(v[0], -v[2])));
}
