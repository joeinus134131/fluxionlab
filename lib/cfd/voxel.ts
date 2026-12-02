// Mengubah scene 3D (primitif parametrik) menjadi grid voxel untuk solver CFD.
// Murni TypeScript tanpa three.js supaya bisa diuji di Node dan dijalankan di Web Worker.

import type { Scene, SceneObject } from "../scene";
import { facesForMode, type FanRegion, type FaceName, type FaceType, type SolverConfig } from "./solver";

export type CfdRole = "solid" | "heat" | "fan" | "air" | "ignore";
export type CfdMaterial = "plastic" | "pcb" | "chip" | "steel" | "alu" | "copper";
export type FanDirection = "+x" | "-x" | "+y" | "-y" | "+z" | "-z";
export type CfdMode = "tunnel" | "open";

/** Pengaturan CFD per objek. Disimpan di sisi klien, tidak masuk ke skema scene. */
export type ObjectSetup = {
  role: CfdRole;
  material: CfdMaterial;
  /** Daya yang dilepas (W), hanya untuk role "heat". */
  power: number;
  fanDir: FanDirection;
  /** Kecepatan udara target di daerah kipas (m/s). */
  fanSpeed: number;
};

export const MATERIALS: Record<CfdMaterial, { label: string; k: number }> = {
  plastic: { label: "Plastik (ABS)", k: 0.25 },
  pcb: { label: "PCB (FR4)", k: 0.3 },
  chip: { label: "Paket chip", k: 30 },
  steel: { label: "Baja", k: 45 },
  alu: { label: "Aluminium", k: 200 },
  copper: { label: "Tembaga", k: 400 },
};

export const FAN_DIRECTIONS: Record<FanDirection, [number, number, number]> = {
  "+x": [1, 0, 0],
  "-x": [-1, 0, 0],
  "+y": [0, 1, 0],
  "-y": [0, -1, 0],
  "+z": [0, 0, 1],
  "-z": [0, 0, -1],
};

export function defaultSetup(object: SceneObject): ObjectSetup {
  return {
    role: object.type === "plane" ? "ignore" : "solid",
    material: "plastic",
    power: 2,
    fanDir: "+x",
    fanSpeed: 2,
  };
}

export type VoxelOptions = {
  /** Jumlah sel sepanjang sumbu terpanjang domain. */
  cells: number;
  mode: CfdMode;
  /** Milimeter per satuan scene (1 = mm, 10 = cm, 1000 = m). */
  unitMm: number;
  inletSpeed: number;
  buoyancy: boolean;
  /** Batas jumlah sel total. */
  maxCells?: number;
};

export type VoxelObjectInfo = { id: string; name: string; role: CfdRole; cells: number };

export type VoxelModel = {
  config: SolverConfig;
  /** Sudut minimum domain (satuan scene). */
  origin: [number, number, number];
  /** Panjang sisi sel (satuan scene). */
  cell: number;
  /** Meter per satuan scene. */
  unitM: number;
  /** Urutan sama dengan `owner`: indeks objek pemilik tiap sel, -1 bila kosong. */
  objects: VoxelObjectInfo[];
  owner: Int16Array;
  warnings: string[];
};

type Prepared = {
  object: SceneObject;
  setup: ObjectSetup;
  position: [number, number, number];
  inv: number[]; // matriks rotasi transpos 3×3 (baris-utama), sudah dibagi skala di toLocal
  scale: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
};

const SAMPLES = 3;
const SOLID_HITS = 8; // dari 27 sampel: dinding tipis tetap tertangkap
const AIR_HITS = 14; // rongga udara harus menutup sel (mayoritas) agar tidak memakan dinding

/** Matriks rotasi Euler XYZ (derajat) seperti three.js: R = Rx·Ry·Rz. Hasil: 9 elemen baris-utama. */
export function rotationMatrix(rotation: [number, number, number]) {
  const [x, y, z] = rotation.map((deg) => (deg * Math.PI) / 180);
  const a = Math.cos(x);
  const b = Math.sin(x);
  const c = Math.cos(y);
  const d = Math.sin(y);
  const e = Math.cos(z);
  const f = Math.sin(z);
  const ae = a * e;
  const af = a * f;
  const be = b * e;
  const bf = b * f;
  return [
    c * e, -c * f, d,
    af + be * d, ae - bf * d, -b * c,
    bf - ae * d, be + af * d, a * c,
  ];
}

function localBounds(object: SceneObject): { min: [number, number, number]; max: [number, number, number] } {
  if (object.type === "extrude" && object.points && object.points.length >= 3) {
    const xs = object.points.map((p) => p[0]);
    const zs = object.points.map((p) => p[1]);
    return { min: [Math.min(...xs), -0.5, Math.min(...zs)], max: [Math.max(...xs), 0.5, Math.max(...zs)] };
  }
  return { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
}

function prepare(object: SceneObject, setup: ObjectSetup): Prepared {
  const r = rotationMatrix(object.rotation);
  const { min: lmin, max: lmax } = localBounds(object);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const local = [
      (corner & 1 ? lmax[0] : lmin[0]) * object.scale[0],
      (corner & 2 ? lmax[1] : lmin[1]) * object.scale[1],
      (corner & 4 ? lmax[2] : lmin[2]) * object.scale[2],
    ];
    for (let axis = 0; axis < 3; axis++) {
      const world = r[axis * 3] * local[0] + r[axis * 3 + 1] * local[1] + r[axis * 3 + 2] * local[2] + object.position[axis];
      min[axis] = Math.min(min[axis], world);
      max[axis] = Math.max(max[axis], world);
    }
  }
  return { object, setup, position: object.position, inv: r, scale: object.scale, min, max };
}

function inPolygon(x: number, z: number, polygon: readonly (readonly [number, number])[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i];
    const [xj, zj] = polygon[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Apakah titik lokal (sebelum skala; bentuk satuan seperti di three-utils) berada di dalam bentuk? */
export function insideLocal(object: SceneObject, x: number, y: number, z: number): boolean {
  switch (object.type) {
    case "box":
      return Math.abs(x) <= 0.5 && Math.abs(y) <= 0.5 && Math.abs(z) <= 0.5;
    case "roundedBox": {
      const radius = 0.16;
      const qx = Math.max(Math.abs(x) - (0.5 - radius), 0);
      const qy = Math.max(Math.abs(y) - (0.5 - radius), 0);
      const qz = Math.max(Math.abs(z) - (0.5 - radius), 0);
      return Math.abs(x) <= 0.5 && Math.abs(y) <= 0.5 && Math.abs(z) <= 0.5 && qx * qx + qy * qy + qz * qz <= radius * radius;
    }
    case "sphere":
      return x * x + y * y + z * z <= 0.25;
    case "cylinder":
      return Math.abs(y) <= 0.5 && x * x + z * z <= 0.25;
    case "cone":
      return Math.abs(y) <= 0.5 && Math.hypot(x, z) <= 0.5 * (0.5 - y);
    case "torus": {
      // TorusGeometry terletak di bidang XY (sumbu Z).
      const ring = Math.hypot(x, y) - 0.35;
      return ring * ring + z * z <= 0.15 * 0.15;
    }
    case "capsule": {
      const along = Math.max(-0.2, Math.min(0.2, y));
      return x * x + (y - along) ** 2 + z * z <= 0.09;
    }
    case "extrude": {
      if (Math.abs(y) > 0.5) return false;
      const points = object.points && object.points.length >= 3 ? object.points : HEXAGON;
      if (!inPolygon(x, z, points)) return false;
      return !(object.holes ?? []).some((hole) => hole.length >= 3 && inPolygon(x, z, hole));
    }
    case "plane":
      return false;
  }
}

const HEXAGON: [number, number][] = [
  [0.5, 0],
  [0.25, 0.433],
  [-0.25, 0.433],
  [-0.5, 0],
  [-0.25, -0.433],
  [0.25, -0.433],
];

function toLocal(p: Prepared, wx: number, wy: number, wz: number): [number, number, number] {
  const vx = wx - p.position[0];
  const vy = wy - p.position[1];
  const vz = wz - p.position[2];
  const r = p.inv;
  // Transpos R: kolom R menjadi baris.
  return [
    (r[0] * vx + r[3] * vy + r[6] * vz) / p.scale[0],
    (r[1] * vx + r[4] * vy + r[7] * vz) / p.scale[1],
    (r[2] * vx + r[5] * vy + r[8] * vz) / p.scale[2],
  ];
}

/** Sel dianggap terisi bila cukup banyak dari 3×3×3 sampel di dalamnya jatuh di dalam bentuk. */
function covered(p: Prepared, cx: number, cy: number, cz: number, cell: number, need: number) {
  const total = SAMPLES ** 3;
  let hits = 0;
  let seen = 0;
  for (let a = 0; a < SAMPLES; a++) {
    for (let b = 0; b < SAMPLES; b++) {
      for (let c = 0; c < SAMPLES; c++) {
        seen++;
        const [lx, ly, lz] = toLocal(
          p,
          cx + ((a + 0.5) / SAMPLES - 0.5) * cell,
          cy + ((b + 0.5) / SAMPLES - 0.5) * cell,
          cz + ((c + 0.5) / SAMPLES - 0.5) * cell,
        );
        if (insideLocal(p.object, lx, ly, lz)) hits++;
        if (hits >= need) return true;
        if (hits + (total - seen) < need) return false;
      }
    }
  }
  return false;
}

function domainMargins(mode: CfdMode, size: [number, number, number]) {
  const longest = Math.max(size[0], size[1], size[2], 1e-6);
  const m = longest * 0.3;
  // [min, max] per sumbu. Mode udara terbuka: lantai tepat di dasar benda, ruang lebih di atas.
  return mode === "tunnel"
    ? ([[m, m * 2.5], [m, m], [m, m]] as const)
    : ([[m, m], [0, m * 2], [m, m]] as const);
}

export function voxelize(scene: Scene, setups: Record<string, ObjectSetup>, options: VoxelOptions): VoxelModel {
  const warnings: string[] = [];
  const prepared = scene.objects
    .map((object) => prepare(object, setups[object.id] ?? defaultSetup(object)))
    .filter((p) => p.setup.role !== "ignore" && p.object.type !== "plane");

  const bodies = prepared.filter((p) => p.setup.role !== "air");
  if (bodies.length === 0) throw new Error("Tidak ada objek yang ikut disimulasikan. Tambahkan objek berperan padat, sumber panas, atau kipas.");

  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of bodies) {
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], p.min[a]);
      hi[a] = Math.max(hi[a], p.max[a]);
    }
  }
  const size: [number, number, number] = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const margins = domainMargins(options.mode, size);
  const dmin = [lo[0] - margins[0][0], lo[1] - margins[1][0], lo[2] - margins[2][0]] as [number, number, number];
  const dmax = [hi[0] + margins[0][1], hi[1] + margins[1][1], hi[2] + margins[2][1]] as [number, number, number];
  const span: [number, number, number] = [dmax[0] - dmin[0], dmax[1] - dmin[1], dmax[2] - dmin[2]];

  let cell = Math.max(span[0], span[1], span[2]) / Math.max(8, options.cells);
  const maxCells = options.maxCells ?? 250_000;
  let dims = span.map((s) => Math.max(3, Math.ceil(s / cell - 1e-9))) as [number, number, number];
  while (dims[0] * dims[1] * dims[2] > maxCells) {
    cell *= 1.05;
    dims = span.map((s) => Math.max(3, Math.ceil(s / cell - 1e-9))) as [number, number, number];
  }
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const unitM = options.unitMm / 1000;

  const owner = new Int16Array(n).fill(-1); // indeks prepared pemilik sel (terakhir menang)

  prepared.forEach((p, pi) => {
    const need = p.setup.role === "air" ? AIR_HITS : SOLID_HITS;
    const i0 = Math.max(0, Math.floor((p.min[0] - dmin[0]) / cell));
    const i1 = Math.min(nx - 1, Math.floor((p.max[0] - dmin[0]) / cell));
    const j0 = Math.max(0, Math.floor((p.min[1] - dmin[1]) / cell));
    const j1 = Math.min(ny - 1, Math.floor((p.max[1] - dmin[1]) / cell));
    const k0 = Math.max(0, Math.floor((p.min[2] - dmin[2]) / cell));
    const k1 = Math.min(nz - 1, Math.floor((p.max[2] - dmin[2]) / cell));
    for (let k = k0; k <= k1; k++) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const cx = dmin[0] + (i + 0.5) * cell;
          const cy = dmin[1] + (j + 0.5) * cell;
          const cz = dmin[2] + (k + 0.5) * cell;
          const hit = covered(p, cx, cy, cz, cell, need);
          if (hit) owner[i + nx * (j + ny * k)] = pi;
        }
      }
    }
  });

  const solid = new Uint8Array(n);
  const conductivity = new Float32Array(n);
  const power = new Float32Array(n);
  const counts = new Array<number>(prepared.length).fill(0);
  const cellsOf: number[][] = prepared.map(() => []);
  for (let idx = 0; idx < n; idx++) {
    const pi = owner[idx];
    if (pi < 0) continue;
    const { setup } = prepared[pi];
    counts[pi]++;
    cellsOf[pi].push(idx);
    if (setup.role === "solid" || setup.role === "heat") {
      solid[idx] = 1;
      conductivity[idx] = MATERIALS[setup.material].k;
    }
  }

  const fans: FanRegion[] = [];
  const tooSmall: string[] = [];
  prepared.forEach((p, pi) => {
    if (p.setup.role === "heat") {
      if (counts[pi] === 0) {
        warnings.push(`Sumber panas "${p.object.name}" lebih kecil dari satu sel (${cell.toFixed(2)} satuan), jadi dayanya tidak dihitung. Naikkan resolusi.`);
      } else {
        const perCell = Math.max(0, p.setup.power) / counts[pi];
        for (const idx of cellsOf[pi]) power[idx] = perCell;
      }
    } else if (p.setup.role === "fan") {
      const cells = cellsOf[pi].filter((idx) => !solid[idx]);
      if (cells.length === 0) warnings.push(`Kipas "${p.object.name}" tidak punya sel udara (tertutup padatan atau terlalu kecil).`);
      else fans.push({ cells: Uint32Array.from(cells), dir: FAN_DIRECTIONS[p.setup.fanDir], speed: Math.max(0, p.setup.fanSpeed) });
    } else if (p.setup.role === "solid" && counts[pi] === 0) {
      tooSmall.push(p.object.name);
    }
  });
  if (tooSmall.length > 0) {
    const shown = tooSmall.slice(0, 4).map((name) => `"${name}"`).join(", ");
    const more = tooSmall.length > 4 ? ` dan ${tooSmall.length - 4} lainnya` : "";
    warnings.push(
      `${tooSmall.length} objek lebih kecil dari satu sel (${cell.toFixed(2)} satuan) dan tidak muncul di simulasi: ${shown}${more}. Naikkan resolusi bila penting.`,
    );
  }

  let solidCells = 0;
  for (let idx = 0; idx < n; idx++) solidCells += solid[idx];
  if (solidCells === 0) warnings.push("Tidak ada sel padat. Simulasi hanya akan menunjukkan aliran udara kosong.");
  if (options.mode === "tunnel" && options.inletSpeed <= 0 && fans.length === 0) {
    warnings.push("Kecepatan masuk 0 dan tidak ada kipas, jadi udara tidak bergerak.");
  }
  const totalPower = prepared.reduce((sum, p, i) => sum + (p.setup.role === "heat" && counts[i] > 0 ? p.setup.power : 0), 0);
  if (totalPower > 0 && !options.buoyancy && options.mode === "open" && fans.length === 0) {
    warnings.push("Ada sumber panas tetapi tanpa buoyansi dan tanpa kipas: panas hanya merambat lewat konduksi.");
  }

  const faces: Record<FaceName, FaceType> = facesForMode(options.mode);
  return {
    config: {
      nx,
      ny,
      nz,
      dx: cell * unitM,
      solid,
      conductivity,
      power,
      fans,
      faces,
      inletSpeed: options.mode === "tunnel" ? options.inletSpeed : 0,
      buoyancy: options.buoyancy,
    },
    origin: dmin,
    cell,
    unitM,
    objects: prepared.map((p, i) => ({ id: p.object.id, name: p.object.name, role: p.setup.role, cells: counts[i] })),
    owner,
    warnings,
  };
}
