// Pelacak streamline di atas medan kecepatan grid (interpolasi trilinear, RK2). Satuan: satuan scene.

export type GridInfo = {
  nx: number;
  ny: number;
  nz: number;
  /** Sudut minimum domain. */
  origin: [number, number, number];
  /** Panjang sisi sel. */
  cell: number;
};

export type VelocityField = { ux: Float32Array; uy: Float32Array; uz: Float32Array; speed: Float32Array };

export type Streamlines = {
  /** Pasangan titik untuk LineSegments: 6 angka per segmen. */
  positions: Float32Array;
  /** Kecepatan (m/s) di tiap titik, 2 per segmen. */
  speeds: Float32Array;
  lines: number;
};

type Options = {
  count?: number;
  maxSteps?: number;
  /** Fraksi kecepatan maksimum; benih di bawahnya dilewati. */
  minSpeedFraction?: number;
  seed?: number;
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function traceStreamlines(grid: GridInfo, solid: Uint8Array, field: VelocityField, options: Options = {}): Streamlines {
  const { nx, ny, nz, origin, cell } = grid;
  const count = options.count ?? 220;
  const maxSteps = options.maxSteps ?? 500;
  const random = mulberry32(options.seed ?? 7);
  let maxSpeed = 0;
  for (let i = 0; i < field.speed.length; i++) if (field.speed[i] > maxSpeed) maxSpeed = field.speed[i];
  const empty: Streamlines = { positions: new Float32Array(0), speeds: new Float32Array(0), lines: 0 };
  if (maxSpeed <= 1e-9) return empty;
  const minSpeed = maxSpeed * (options.minSpeedFraction ?? 0.04);

  const clampIndex = (v: number, max: number) => (v < 0 ? 0 : v > max ? max : v);
  const sample = (px: number, py: number, pz: number, out: Float64Array) => {
    const gx = (px - origin[0]) / cell - 0.5;
    const gy = (py - origin[1]) / cell - 0.5;
    const gz = (pz - origin[2]) / cell - 0.5;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const z0 = Math.floor(gz);
    const fx = gx - x0;
    const fy = gy - y0;
    const fz = gz - z0;
    let ux = 0;
    let uy = 0;
    let uz = 0;
    for (let dz = 0; dz < 2; dz++) {
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
          if (w === 0) continue;
          const idx = clampIndex(x0 + dx, nx - 1) + nx * (clampIndex(y0 + dy, ny - 1) + ny * clampIndex(z0 + dz, nz - 1));
          ux += w * field.ux[idx];
          uy += w * field.uy[idx];
          uz += w * field.uz[idx];
        }
      }
    }
    out[0] = ux;
    out[1] = uy;
    out[2] = uz;
  };
  const insideFluid = (px: number, py: number, pz: number) => {
    const i = Math.floor((px - origin[0]) / cell);
    const j = Math.floor((py - origin[1]) / cell);
    const k = Math.floor((pz - origin[2]) / cell);
    return i >= 0 && i < nx && j >= 0 && j < ny && k >= 0 && k < nz && !solid[i + nx * (j + ny * k)];
  };

  const positions: number[] = [];
  const speeds: number[] = [];
  const v1 = new Float64Array(3);
  const v2 = new Float64Array(3);
  const ds = cell * 0.5;
  let lines = 0;

  const trace = (sx: number, sy: number, sz: number, sign: 1 | -1) => {
    let x = sx;
    let y = sy;
    let z = sz;
    sample(x, y, z, v1);
    let speed = Math.hypot(v1[0], v1[1], v1[2]);
    for (let step = 0; step < maxSteps; step++) {
      if (speed < minSpeed * 0.25) return;
      // RK2 (titik tengah) pada arah satuan: bentuk garis alir tidak bergantung pada besar kecepatan.
      const mx = x + (sign * v1[0] * ds * 0.5) / speed;
      const my = y + (sign * v1[1] * ds * 0.5) / speed;
      const mz = z + (sign * v1[2] * ds * 0.5) / speed;
      if (!insideFluid(mx, my, mz)) return;
      sample(mx, my, mz, v2);
      const midSpeed = Math.hypot(v2[0], v2[1], v2[2]);
      if (midSpeed < 1e-12) return;
      const nx2 = x + (sign * v2[0] * ds) / midSpeed;
      const ny2 = y + (sign * v2[1] * ds) / midSpeed;
      const nz2 = z + (sign * v2[2] * ds) / midSpeed;
      if (!insideFluid(nx2, ny2, nz2)) return;
      sample(nx2, ny2, nz2, v1);
      const nextSpeed = Math.hypot(v1[0], v1[1], v1[2]);
      positions.push(x, y, z, nx2, ny2, nz2);
      speeds.push(speed, nextSpeed);
      x = nx2;
      y = ny2;
      z = nz2;
      speed = nextSpeed;
    }
  };

  for (let attempt = 0; attempt < count * 25 && lines < count; attempt++) {
    const sx = origin[0] + random() * nx * cell;
    const sy = origin[1] + random() * ny * cell;
    const sz = origin[2] + random() * nz * cell;
    if (!insideFluid(sx, sy, sz)) continue;
    sample(sx, sy, sz, v1);
    if (Math.hypot(v1[0], v1[1], v1[2]) < minSpeed) continue;
    const before = positions.length;
    trace(sx, sy, sz, 1);
    trace(sx, sy, sz, -1);
    if (positions.length - before >= 6 * 6) lines++;
    else {
      positions.length = before;
      speeds.length = before / 3;
    }
  }
  return { positions: Float32Array.from(positions), speeds: Float32Array.from(speeds), lines };
}
