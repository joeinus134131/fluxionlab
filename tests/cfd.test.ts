import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { newObjectSchema, type Scene, type SceneObject } from "@/lib/scene";
import { CfdSolver, facesForMode, type SolverConfig } from "@/lib/cfd/solver";
import { traceStreamlines } from "@/lib/cfd/streamlines";
import { defaultSetup, insideLocal, rotationMatrix, voxelize, type ObjectSetup, type VoxelOptions } from "@/lib/cfd/voxel";

let counter = 0;
function object(partial: Partial<SceneObject> & Pick<SceneObject, "type">): SceneObject {
  const parsed = newObjectSchema.parse({
    name: partial.name ?? `obj${counter}`,
    position: [0, 0, 0],
    scale: [1, 1, 1],
    ...partial,
  });
  return { ...parsed, id: `o${counter++}` };
}

const options: VoxelOptions = { cells: 40, mode: "tunnel", unitMm: 1, inletSpeed: 2, buoyancy: false };

function sceneOf(...objects: SceneObject[]): Scene {
  return { name: "uji", objects };
}

function solidCount(solid: Uint8Array) {
  let n = 0;
  for (const v of solid) n += v;
  return n;
}

test("matriks rotasi sama dengan Euler XYZ three.js", () => {
  const angles: [number, number, number] = [30, -50, 75];
  const mine = rotationMatrix(angles);
  const three = new THREE.Matrix4().makeRotationFromEuler(
    new THREE.Euler(...(angles.map(THREE.MathUtils.degToRad) as [number, number, number]), "XYZ"),
  );
  // Matrix4.elements bersifat kolom-utama.
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      assert.ok(Math.abs(mine[row * 3 + col] - three.elements[col * 4 + row]) < 1e-12, `elemen ${row},${col}`);
    }
  }
});

test("bentuk dasar: titik di dalam dan di luar", () => {
  assert.equal(insideLocal(object({ type: "box" }), 0.49, 0.49, 0.49), true);
  assert.equal(insideLocal(object({ type: "box" }), 0.51, 0, 0), false);
  assert.equal(insideLocal(object({ type: "sphere" }), 0.4, 0.2, 0), true);
  assert.equal(insideLocal(object({ type: "sphere" }), 0.4, 0.4, 0), false);
  assert.equal(insideLocal(object({ type: "cone" }), 0.45, -0.49, 0), true);
  assert.equal(insideLocal(object({ type: "cone" }), 0.45, 0.3, 0), false);
  // Torus di bidang XY: lubang di tengah kosong, cincin terisi.
  assert.equal(insideLocal(object({ type: "torus" }), 0, 0, 0), false);
  assert.equal(insideLocal(object({ type: "torus" }), 0.35, 0, 0), true);
  // Extrude dengan lubang persegi.
  const ring = object({
    type: "extrude",
    points: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]],
    holes: [[[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]]],
  });
  assert.equal(insideLocal(ring, 0, 0, 0), false);
  assert.equal(insideLocal(ring, 0.35, 0, 0), true);
  assert.equal(insideLocal(ring, 0.35, 0.6, 0), false);
});

test("voxel: volume kotak mendekati volume sebenarnya dan bidang diabaikan", () => {
  const box = object({ type: "box", position: [0, 10, 0], scale: [20, 20, 20] });
  const floor = object({ type: "plane", scale: [200, 1, 200] });
  const model = voxelize(sceneOf(box, floor), { [box.id]: defaultSetup(box), [floor.id]: defaultSetup(floor) }, options);
  const volume = solidCount(model.config.solid) * model.cell ** 3;
  assert.ok(Math.abs(volume - 8000) / 8000 < 0.25, `volume voxel ${volume}`);
  assert.equal(model.objects.length, 1);
  assert.equal(model.objects[0].id, box.id);
});

test("voxel: dinding tipis tidak hilang walau lebih tipis dari satu sel", () => {
  // Dinding setebal 2 satuan memotong domain; sel ~4 satuan. Tidak boleh ada celah.
  const wall = object({ type: "box", position: [0, 0, 0], scale: [2, 60, 60] });
  const block = object({ type: "box", position: [30, 0, 0], scale: [40, 40, 40] });
  const model = voxelize(
    sceneOf(wall, block),
    { [wall.id]: defaultSetup(wall), [block.id]: defaultSetup(block) },
    { ...options, cells: 24 },
  );
  const { nx, ny, nz, solid } = model.config;
  const wallX = Math.floor((0 - model.origin[0]) / model.cell);
  let gaps = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const y = model.origin[1] + (j + 0.5) * model.cell;
      const z = model.origin[2] + (k + 0.5) * model.cell;
      if (Math.abs(y) > 28 || Math.abs(z) > 28) continue; // di luar dinding
      let any = false;
      for (let i = Math.max(0, wallX - 1); i <= Math.min(nx - 1, wallX + 1); i++) any ||= solid[i + nx * (j + ny * k)] === 1;
      if (!any) gaps++;
    }
  }
  assert.equal(gaps, 0);
});

test("voxel: rongga udara melubangi padatan tanpa memakan dindingnya", () => {
  const outer = object({ type: "box", scale: [60, 60, 60], position: [0, 30, 0] });
  const inner = object({ type: "box", scale: [48, 48, 48], position: [0, 30, 0] });
  const setups = { [outer.id]: defaultSetup(outer), [inner.id]: { ...defaultSetup(inner), role: "air" as const } };
  const model = voxelize(sceneOf(outer, inner), setups, { ...options, cells: 50 });
  const solid = solidCount(model.config.solid);
  const full = (60 / model.cell) ** 3;
  const shell = full - (48 / model.cell) ** 3;
  assert.ok(solid > 0.6 * shell && solid < 1.5 * shell, `sel padat ${solid}, cangkang teoretis ${shell.toFixed(0)}`);
  // Pusat harus berupa udara.
  const { nx, ny, nz } = model.config;
  const ci = Math.floor((0 - model.origin[0]) / model.cell);
  const cj = Math.floor((30 - model.origin[1]) / model.cell);
  const ck = Math.floor((0 - model.origin[2]) / model.cell);
  assert.equal(model.config.solid[ci + nx * (cj + ny * ck)], 0);
  assert.ok(nx * ny * nz > 0);
});

test("voxel: daya sumber panas dibagi rata dan kipas tetap berupa udara", () => {
  const chip = object({ type: "box", position: [0, 5, 0], scale: [10, 10, 10] });
  const fan = object({ type: "cylinder", position: [-20, 5, 0], scale: [12, 4, 12] });
  const setups: Record<string, ObjectSetup> = {
    [chip.id]: { ...defaultSetup(chip), role: "heat", power: 3, material: "chip" },
    [fan.id]: { ...defaultSetup(fan), role: "fan", fanDir: "+x", fanSpeed: 3 },
  };
  const model = voxelize(sceneOf(chip, fan), setups, { ...options, cells: 48 });
  const total = model.config.power.reduce((sum, v) => sum + v, 0);
  assert.ok(Math.abs(total - 3) < 1e-4, `daya total ${total}`);
  assert.equal(model.config.fans.length, 1);
  assert.deepEqual(model.config.fans[0].dir, [1, 0, 0]);
  for (const idx of model.config.fans[0].cells) assert.equal(model.config.solid[idx], 0);
});

test("voxel: tanpa objek yang ikut simulasi menolak dengan pesan jelas", () => {
  const floor = object({ type: "plane" });
  assert.throws(() => voxelize(sceneOf(floor), {}, options), /Tidak ada objek/);
});

test("voxel: objek lebih kecil dari satu sel diberi peringatan", () => {
  const lone = object({ type: "box", scale: [100, 100, 100], position: [0, 50, 0] });
  const tiny = object({ type: "box", scale: [0.1, 0.1, 0.1], position: [200, 50, 0], name: "kerikil" });
  const warned = voxelize(sceneOf(lone, tiny), { [lone.id]: defaultSetup(lone), [tiny.id]: defaultSetup(tiny) }, { ...options, cells: 20 });
  assert.ok(warned.warnings.some((w) => w.includes("kerikil")), warned.warnings.join("|"));
});

test("voxel: banyak objek kecil digabung menjadi satu peringatan", () => {
  const body = object({ type: "box", scale: [100, 100, 100], position: [0, 50, 0] });
  const specks = Array.from({ length: 6 }, (_, i) => object({ type: "box", scale: [0.1, 0.1, 0.1], position: [200 + i * 5, 50, 0], name: `baut${i}` }));
  const setups = Object.fromEntries([body, ...specks].map((o) => [o.id, defaultSetup(o)]));
  const model = voxelize(sceneOf(body, ...specks), setups, { ...options, cells: 20 });
  const small = model.warnings.filter((w) => w.includes("lebih kecil dari satu sel"));
  assert.equal(small.length, 1, model.warnings.join("|"));
  assert.ok(small[0].startsWith("6 objek"));
  assert.ok(small[0].includes("dan 2 lainnya"));
});

/** Grid kecil dengan satu blok di tengah. */
function blockCase({ mode, watts = 0 }: { mode: "tunnel" | "open"; watts?: number }) {
  const nx = 36;
  const ny = 22;
  const nz = 22;
  const n = nx * ny * nz;
  const solid = new Uint8Array(n);
  const conductivity = new Float32Array(n);
  const power = new Float32Array(n);
  const x0 = 12;
  const y0 = mode === "open" ? 0 : 7;
  let count = 0;
  for (let k = 7; k < 15; k++) {
    for (let j = y0; j < y0 + 8; j++) {
      for (let i = x0; i < x0 + 6; i++) {
        solid[i + nx * (j + ny * k)] = 1;
        conductivity[i + nx * (j + ny * k)] = 30;
        count++;
      }
    }
  }
  for (let idx = 0; idx < n; idx++) if (solid[idx]) power[idx] = (watts) / count;
  const cfg: SolverConfig = {
    nx, ny, nz,
    dx: 0.002,
    solid, conductivity, power,
    fans: [],
    faces: facesForMode(mode),
    inletSpeed: mode === "tunnel" ? 2 : 0,
    buoyancy: mode === "open",
  };
  return { cfg, nx, ny, nz, x0, y0, at: (i: number, j: number, k: number) => i + nx * (j + ny * k) };
}

test("solver: aliran terowongan stabil, massa kekal, dan ada jejak di belakang rintangan", () => {
  const { cfg, nx, ny, nz, x0, at } = blockCase({ mode: "tunnel" });
  const solver = new CfdSolver(cfg);
  solver.step(700);
  assert.equal(solver.diverged, false);
  const f = solver.fields();
  assert.ok(f.speed.every(Number.isFinite) && f.temp.every(Number.isFinite));
  let inflow = 0;
  let outflow = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      inflow += f.ux[at(1, j, k)];
      outflow += f.ux[at(nx - 2, j, k)];
    }
  }
  assert.ok(Math.abs(outflow - inflow) / inflow < 0.05, `fluks masuk ${inflow.toFixed(1)}, keluar ${outflow.toFixed(1)}`);
  // Arus masuk mendekati kecepatan inlet, dan tepat di belakang blok jauh lebih lambat daripada di sampingnya.
  assert.ok(Math.abs(f.ux[at(2, 11, 11)] - 2) < 0.3);
  assert.ok(f.ux[at(x0 + 6 + 1, 11, 11)] < 0.5 * f.ux[at(x0 + 3, 20, 11)]);
});

test("solver: panas terbawa angin ke hilir dan tidak ada suhu di hulu", () => {
  const { cfg, x0, at } = blockCase({ mode: "tunnel", watts: 1 });
  const solver = new CfdSolver(cfg);
  solver.step(900);
  const f = solver.fields();
  assert.ok(f.temp[at(x0 + 6 + 3, 11, 11)] > 0.05, "hilir harus lebih panas dari udara sekitar");
  assert.ok(f.temp[at(x0 - 4, 11, 11)] < f.temp[at(x0 + 6 + 3, 11, 11)] * 0.2, "hulu hampir tidak terpengaruh");
  let min = Infinity;
  for (const t of f.temp) min = Math.min(min, t);
  assert.ok(min > -0.01, `tidak boleh ada suhu di bawah udara sekitar (${min})`);
});

test("solver: tanpa daya, suhu tetap nol", () => {
  const { cfg } = blockCase({ mode: "tunnel", watts: 0 });
  const solver = new CfdSolver(cfg);
  solver.step(100);
  assert.ok(solver.fields().temp.every((t) => t === 0));
});

test("solver: konveksi alami mengangkat udara panas ke atas blok", () => {
  const { cfg, x0, y0, at } = blockCase({ mode: "open", watts: 1.5 });
  const solver = new CfdSolver(cfg);
  solver.step(1100);
  assert.equal(solver.diverged, false);
  const f = solver.fields();
  // Rata-rata kecepatan vertikal di kolom di atas blok harus naik, dan lebih panas dari udara jauh.
  let up = 0;
  let samples = 0;
  for (let j = y0 + 9; j < y0 + 13; j++) {
    up += f.uy[at(x0 + 3, j, 11)];
    samples++;
  }
  assert.ok(up / samples > 0.02, `uy rata-rata ${(up / samples).toFixed(3)} m/s`);
  assert.ok(f.temp[at(x0 + 3, y0 + 10, 11)] > f.temp[at(3, 10, 3)]);
});

test("solver: kipas mendorong udara ke arah yang diminta", () => {
  const nx = 28;
  const ny = 16;
  const nz = 16;
  const n = nx * ny * nz;
  const cells: number[] = [];
  for (let k = 5; k < 11; k++) for (let j = 5; j < 11; j++) for (let i = 6; i < 9; i++) cells.push(i + nx * (j + ny * k));
  const solver = new CfdSolver({
    nx, ny, nz, dx: 0.003,
    solid: new Uint8Array(n),
    conductivity: new Float32Array(n),
    power: new Float32Array(n),
    fans: [{ cells: Uint32Array.from(cells), dir: [1, 0, 0], speed: 2 }],
    faces: facesForMode("open"),
    inletSpeed: 0,
    buoyancy: false,
  });
  solver.step(500);
  assert.equal(solver.diverged, false);
  const f = solver.fields();
  assert.ok(f.ux[6 + nx * (8 + ny * 8) + 1] > 0.8, `ux di kipas ${f.ux[7 + nx * (8 + ny * 8)]}`);
  assert.ok(f.ux[14 + nx * (8 + ny * 8)] > 0.2, "arus mengalir ke hilir kipas");
  assert.ok(f.ux[2 + nx * (8 + ny * 8)] > -0.05, "tidak ada aliran berlawanan arah kuat di hulu");
});

test("solver: ukuran larik yang tidak cocok ditolak", () => {
  const { cfg } = blockCase({ mode: "tunnel" });
  assert.throws(() => new CfdSolver({ ...cfg, power: new Float32Array(3) }), /Ukuran larik/);
});

test("streamline: aliran seragam menghasilkan garis lurus searah aliran", () => {
  const nx = 20;
  const ny = 10;
  const nz = 10;
  const n = nx * ny * nz;
  const field = { ux: new Float32Array(n).fill(2), uy: new Float32Array(n), uz: new Float32Array(n), speed: new Float32Array(n).fill(2) };
  const lines = traceStreamlines({ nx, ny, nz, origin: [0, 0, 0], cell: 1 }, new Uint8Array(n), field, { count: 20 });
  assert.ok(lines.lines > 0);
  for (let s = 0; s < lines.positions.length; s += 6) {
    const [dx, dy, dz] = [lines.positions[s + 3] - lines.positions[s], lines.positions[s + 4] - lines.positions[s + 1], lines.positions[s + 5] - lines.positions[s + 2]];
    assert.ok(Math.abs(dx) > 0.1 && Math.abs(dy) < 1e-4 && Math.abs(dz) < 1e-4, `segmen ${dx},${dy},${dz}`);
  }
});

test("streamline: berhenti di dinding padat dan tanpa aliran tidak menghasilkan apa-apa", () => {
  const nx = 20;
  const ny = 6;
  const nz = 6;
  const n = nx * ny * nz;
  const solid = new Uint8Array(n);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) solid[10 + nx * (j + ny * k)] = 1;
  const field = { ux: new Float32Array(n).fill(1), uy: new Float32Array(n), uz: new Float32Array(n), speed: new Float32Array(n).fill(1) };
  const lines = traceStreamlines({ nx, ny, nz, origin: [0, 0, 0], cell: 1 }, solid, field, { count: 30 });
  for (let s = 0; s < lines.positions.length; s += 3) {
    const x = lines.positions[s];
    assert.ok(x < 10 || x >= 11, `titik di dalam dinding x=${x}`);
  }
  const still = { ux: new Float32Array(n), uy: new Float32Array(n), uz: new Float32Array(n), speed: new Float32Array(n) };
  assert.equal(traceStreamlines({ nx, ny, nz, origin: [0, 0, 0], cell: 1 }, solid, still).lines, 0);
});
