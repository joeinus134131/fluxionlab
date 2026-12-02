// Solver CFD ringan untuk pratinjau desain: lattice Boltzmann D3Q19 (BGK + Smagorinsky)
// dengan medan suhu terkopel (adveksi-difusi, perpindahan panas ke padatan, daya buoyansi).
//
// Ini alat kualitatif untuk membandingkan desain (lubang ventilasi, posisi kipas, sumber panas),
// bukan pengganti solver tervalidasi. Pembatasnya sengaja dicatat di sini:
//  - Kekentalan efektif dibatasi bawah (tau >= TAU_MIN) dan ditambah model Smagorinsky, jadi aliran
//    turbulen pada Reynolds tinggi tidak tereduksi secara fisik.
//  - Lapisan batas tidak terurai; sel yang menyentuh padatan memakai bounce-back setengah langkah.
//  - Kapasitas panas dibuat seragam supaya cepat mencapai keadaan tunak. Hasil akhirnya (tunak)
//    tidak bergantung pada kapasitas, tetapi evolusi sementara tidak mewakili waktu fisik.
//  - Konduktivitas padatan dibatasi (ALPHA_SOLID_MAX) demi kestabilan skema eksplisit.

export type FaceName = "xmin" | "xmax" | "ymin" | "ymax" | "zmin" | "zmax";
/**
 * inlet: kecepatan masuk tegak lurus bidang. open: bukaan tekanan (udara sekitar). slip: dinding
 * licin tanpa gesekan. wall: dinding tak-selip. Semua dinding adiabatik.
 */
export type FaceType = "inlet" | "open" | "slip" | "wall";

export type FanRegion = {
  /** Indeks sel (i + nx*(j + ny*k)) yang menjadi daerah kipas. */
  cells: Uint32Array;
  /** Arah dorong (vektor satuan, sumbu dunia). */
  dir: [number, number, number];
  /** Kecepatan udara target (m/s) di daerah kipas. */
  speed: number;
};

export type SolverConfig = {
  nx: number;
  ny: number;
  nz: number;
  /** Panjang sisi sel (m). */
  dx: number;
  /** 1 = padatan. */
  solid: Uint8Array;
  /** Konduktivitas termal padatan (W/m·K), hanya dibaca pada sel padat. */
  conductivity: Float32Array;
  /** Daya yang dilepas tiap sel (W). */
  power: Float32Array;
  fans: FanRegion[];
  faces: Record<FaceName, FaceType>;
  /** Kecepatan di semua bidang bertipe inlet (m/s). */
  inletSpeed: number;
  /** Daya apung (sumbu +Y naik) akibat selisih suhu. */
  buoyancy: boolean;
};

export type CfdFields = {
  /** m/s */
  ux: Float32Array;
  uy: Float32Array;
  uz: Float32Array;
  speed: Float32Array;
  /** Kenaikan suhu terhadap udara sekitar (K). */
  temp: Float32Array;
};

export const AIR = {
  nu: 1.5e-5, // viskositas kinematik (m²/s)
  k: 0.026, // konduktivitas (W/m·K)
  rhoCp: 1.2 * 1005, // kapasitas panas volumetrik (J/m³·K)
  alpha: 2.1e-5, // difusivitas termal (m²/s)
  beta: 1 / 300, // koefisien muai (1/K)
  g: 9.81,
};

const Q = 19;
const CX = Int8Array.from([0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0]);
const CY = Int8Array.from([0, 0, 0, 1, -1, 0, 0, 1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1]);
const CZ = Int8Array.from([0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1]);
const W = Float64Array.from(CX, (_, i) => (i === 0 ? 1 / 3 : i < 7 ? 1 / 18 : 1 / 36));

function indexOfVelocity(x: number, y: number, z: number) {
  for (let i = 0; i < Q; i++) if (CX[i] === x && CY[i] === y && CZ[i] === z) return i;
  throw new Error("arah tidak ada");
}
const OPP = Int8Array.from(CX, (_, i) => indexOfVelocity(-CX[i], -CY[i], -CZ[i]));
/** Arah dengan komponen sumbu tertentu dibalik (pantulan dinding licin). */
const FLIP = [0, 1, 2].map((axis) =>
  Int8Array.from(CX, (_, i) =>
    indexOfVelocity(axis === 0 ? -CX[i] : CX[i], axis === 1 ? -CY[i] : CY[i], axis === 2 ? -CZ[i] : CZ[i]),
  ),
);
const FACE_ORDER: FaceName[] = ["xmin", "xmax", "ymin", "ymax", "zmin", "zmax"];
const INWARD = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
// Kode jenis bidang untuk percabangan tanpa alokasi.
const T_INLET = 1;
const T_OPEN = 2;
const T_WALL = 3;
const T_SLIP = 4;
const TYPE_CODE: Record<FaceType, number> = { inlet: T_INLET, open: T_OPEN, wall: T_WALL, slip: T_SLIP };

const U_LB_REF = 0.06; // kecepatan acuan dalam satuan kisi
const U_LB_MAX = 0.25; // batas kecepatan kisi demi kestabilan
const TAU_MIN = 0.505;
const CS_SMAG2 = 0.14 * 0.14;
const PR_TURB = 0.85;
const ALPHA_SOLID_MAX = 0.12;
const MIN_U_REF = 0.3; // m/s; skala kecepatan konveksi alami bila tidak ada paksaan
const BUOYANCY_DT_LIMIT = 150; // K, batas suhu yang dipakai gaya apung agar tidak meledak
const FAN_RELAX = 0.06;
// Medan suhu dijalankan lebih cepat dari aliran (waktu-semu). Hasil tunaknya sama, tetapi
// konvergennya beberapa kali lebih cepat karena suhu jauh lebih lambat stabil daripada aliran.
const THERMAL_SUBSTEPS = 3;
const SPONGE_CELLS = 4; // lebar lapisan peredam di dekat bukaan
const SPONGE_TAU = 0.7; // tambahan tau maksimum di tepi bukaan

export class CfdSolver {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly cells: number;
  /** Langkah waktu fisik per langkah kisi (s). */
  readonly dt: number;
  readonly tau0: number;
  iteration = 0;
  diverged = false;
  /** Perubahan relatif suhu per langkah pada langkah terakhir. */
  residual = 1;

  private readonly cfg: SolverConfig;
  private f: Float64Array;
  private g: Float64Array;
  private readonly ux: Float32Array;
  private readonly uy: Float32Array;
  private readonly uz: Float32Array;
  private readonly nuT: Float32Array;
  private temp: Float32Array;
  private temp2: Float32Array;
  private readonly alphaLb: Float32Array;
  private readonly heatStep: Float32Array;
  private readonly fanId: Int16Array;
  /** Tambahan tau (viskositas) di dekat bukaan agar gelombang tidak memantul. */
  private readonly sponge: Float32Array;
  private readonly inletLb: number;
  private readonly faceCode: Int8Array;
  private readonly offset: Int32Array;
  /** Tanpa sumber panas suhu selalu nol, jadi pembaruan suhu dilewati. */
  private readonly hasHeat: boolean;
  /** 1 bila sel menyentuh padatan atau batas domain, sehingga streaming butuh jalur lambat. */
  private readonly special: Uint8Array;
  private readonly local = new Float64Array(Q);
  private readonly gBetaLb: number;
  private readonly fanLb: { dir: [number, number, number]; speed: number }[];
  private readonly alphaAirLb: number;
  private readonly uToPhys: number;

  constructor(cfg: SolverConfig) {
    const { nx, ny, nz } = cfg;
    const n = nx * ny * nz;
    if (!(nx >= 3 && ny >= 3 && nz >= 3)) throw new Error("Grid minimal 3×3×3 sel.");
    if (cfg.solid.length !== n || cfg.conductivity.length !== n || cfg.power.length !== n) {
      throw new Error("Ukuran larik tidak cocok dengan grid.");
    }
    this.cfg = cfg;
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    this.cells = n;

    // Satuan: pilih dt agar kecepatan acuan fisik setara U_LB_REF di kisi.
    const fanMax = Math.max(0, ...cfg.fans.map((fan) => fan.speed));
    const uRef = Math.max(cfg.inletSpeed, fanMax, MIN_U_REF);
    this.dt = (U_LB_REF * cfg.dx) / uRef;
    this.uToPhys = cfg.dx / this.dt;
    const nuLb = (AIR.nu * this.dt) / (cfg.dx * cfg.dx);
    this.tau0 = Math.max(TAU_MIN, 3 * nuLb + 0.5);
    this.alphaAirLb = (AIR.alpha * this.dt) / (cfg.dx * cfg.dx);
    this.inletLb = cfg.inletSpeed / this.uToPhys;
    this.offset = Int32Array.from(CX, (_, d) => CX[d] + CY[d] * nx + CZ[d] * nx * ny);
    this.faceCode = Int8Array.from(FACE_ORDER, (name) => TYPE_CODE[cfg.faces[name]]);
    this.gBetaLb = cfg.buoyancy ? (AIR.g * AIR.beta * this.dt * this.dt) / cfg.dx : 0;
    this.fanLb = cfg.fans.map((fan) => ({ dir: fan.dir, speed: Math.min(fan.speed / this.uToPhys, U_LB_MAX) }));

    this.f = new Float64Array(Q * n);
    this.g = new Float64Array(Q * n);
    this.ux = new Float32Array(n);
    this.uy = new Float32Array(n);
    this.uz = new Float32Array(n);
    this.nuT = new Float32Array(n);
    this.temp = new Float32Array(n);
    this.temp2 = new Float32Array(n);
    this.alphaLb = new Float32Array(n);
    this.heatStep = new Float32Array(n);
    this.fanId = new Int16Array(n).fill(-1);
    this.sponge = new Float32Array(n);
    this.special = new Uint8Array(n);
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const idx = i + nx * (j + ny * k);
          if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) {
            this.special[idx] = 1;
            continue;
          }
          for (let d = 1; d < Q; d++) {
            if (cfg.solid[idx - this.offset[d]]) {
              this.special[idx] = 1;
              break;
            }
          }
        }
      }
    }
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          let distance = Infinity;
          const f = cfg.faces;
          if (f.xmin === "open") distance = Math.min(distance, i);
          if (f.xmax === "open") distance = Math.min(distance, nx - 1 - i);
          if (f.ymin === "open") distance = Math.min(distance, j);
          if (f.ymax === "open") distance = Math.min(distance, ny - 1 - j);
          if (f.zmin === "open") distance = Math.min(distance, k);
          if (f.zmax === "open") distance = Math.min(distance, nz - 1 - k);
          if (distance < SPONGE_CELLS) this.sponge[i + nx * (j + ny * k)] = SPONGE_TAU * (1 - distance / SPONGE_CELLS) ** 2;
        }
      }
    }

    cfg.fans.forEach((fan, id) => {
      for (const idx of fan.cells) if (!cfg.solid[idx]) this.fanId[idx] = id;
    });

    this.hasHeat = cfg.power.some((watts) => watts > 0);
    const cellVolume = cfg.dx ** 3;
    for (let idx = 0; idx < n; idx++) {
      if (cfg.solid[idx]) {
        const ratio = Math.max(1, cfg.conductivity[idx] / AIR.k);
        this.alphaLb[idx] = Math.min(ALPHA_SOLID_MAX, ratio * this.alphaAirLb);
      } else {
        this.alphaLb[idx] = this.alphaAirLb;
      }
      // Kenaikan suhu per langkah dari daya sel: P·dt / (ρ·cp·V).
      this.heatStep[idx] = (cfg.power[idx] * this.dt) / (AIR.rhoCp * cellVolume);
    }

    // Awal: udara diam. Pada inlet, seluruh domain dimulai dengan kecepatan inlet agar cepat berkembang.
    const init = this.initialVelocity();
    for (let idx = 0; idx < n; idx++) {
      if (cfg.solid[idx]) continue;
      for (let d = 0; d < Q; d++) this.f[idx * Q + d] = this.feq(d, 1, init[0], init[1], init[2]);
      this.ux[idx] = init[0];
      this.uy[idx] = init[1];
      this.uz[idx] = init[2];
    }
  }

  private initialVelocity(): [number, number, number] {
    const v: [number, number, number] = [0, 0, 0];
    const inward: Record<FaceName, [number, number, number]> = {
      xmin: [1, 0, 0],
      xmax: [-1, 0, 0],
      ymin: [0, 1, 0],
      ymax: [0, -1, 0],
      zmin: [0, 0, 1],
      zmax: [0, 0, -1],
    };
    for (const name of Object.keys(inward) as FaceName[]) {
      if (this.cfg.faces[name] !== "inlet") continue;
      v[0] += inward[name][0] * this.inletLb;
      v[1] += inward[name][1] * this.inletLb;
      v[2] += inward[name][2] * this.inletLb;
    }
    return v;
  }

  private feq(d: number, rho: number, ux: number, uy: number, uz: number) {
    const cu = CX[d] * ux + CY[d] * uy + CZ[d] * uz;
    return W[d] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * (ux * ux + uy * uy + uz * uz));
  }

  /** Jalankan n langkah. Berhenti lebih awal bila solver menyimpang. */
  step(n = 1) {
    for (let s = 0; s < n && !this.diverged; s++) {
      this.streamCollide();
      if (this.diverged) break;
      if (this.hasHeat) for (let sub = 0; sub < THERMAL_SUBSTEPS; sub++) this.updateTemperature();
      const swap = this.f;
      this.f = this.g;
      this.g = swap;
      this.iteration++;
    }
  }

  /** Satu langkah gabungan: tarik populasi tetangga (streaming + kondisi batas) lalu tumbukan, f -> g. */
  private streamCollide() {
    const { f, g, nx, ny, nz, cfg, local: fl, faceCode } = this;
    const solid = cfg.solid;
    const slab = nx * ny;
    const tau0 = this.tau0;
    const inletLb = this.inletLb;
    const buoyant = this.gBetaLb !== 0;
    const offset = this.offset;

    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const idx = i + nx * (j + ny * k);
          if (solid[idx]) continue;
          const base = idx * Q;
          const plain = this.special[idx] === 0;

          // --- Streaming ---
          if (plain) {
            // Jalur cepat: semua tetangga adalah udara di dalam domain.
            for (let d = 0; d < Q; d++) fl[d] = f[(idx - offset[d]) * Q + d];
          }
          for (let d = 0; d < Q && !plain; d++) {
            const sx = i - CX[d];
            const sy = j - CY[d];
            const sz = k - CZ[d];
            if (sx >= 0 && sx < nx && sy >= 0 && sy < ny && sz >= 0 && sz < nz) {
              const src = sx + nx * sy + slab * sz;
              fl[d] = solid[src] ? f[base + OPP[d]] : f[src * Q + d];
              continue;
            }
            // Melewati batas domain: bidang yang dilintasi (-1 bila sumbu itu tidak keluar).
            const fx = sx < 0 ? 0 : sx >= nx ? 1 : -1;
            const fy = sy < 0 ? 2 : sy >= ny ? 3 : -1;
            const fz = sz < 0 ? 4 : sz >= nz ? 5 : -1;
            const tx = fx < 0 ? 0 : faceCode[fx];
            const ty = fy < 0 ? 0 : faceCode[fy];
            const tz = fz < 0 ? 0 : faceCode[fz];

            if (tx === T_INLET || ty === T_INLET || tz === T_INLET) {
              const face = tx === T_INLET ? fx : ty === T_INLET ? fy : fz;
              fl[d] = this.feq(d, 1, INWARD[face][0] * inletLb, INWARD[face][1] * inletLb, INWARD[face][2] * inletLb);
            } else if (tx === T_OPEN || ty === T_OPEN || tz === T_OPEN) {
              // Kecepatan acuan dari sel satu langkah ke dalam agar tidak ada umpan balik positif di tepi dan sudut.
              let ri = i;
              let rj = j;
              let rk = k;
              if (tx === T_OPEN) ri = fx === 0 ? Math.min(nx - 1, i + 1) : Math.max(0, i - 1);
              if (ty === T_OPEN) rj = fy === 2 ? Math.min(ny - 1, j + 1) : Math.max(0, j - 1);
              if (tz === T_OPEN) rk = fz === 4 ? Math.min(nz - 1, k + 1) : Math.max(0, k - 1);
              let ref = ri + nx * (rj + ny * rk);
              if (solid[ref]) ref = idx;
              fl[d] = this.feq(d, 1, this.ux[ref], this.uy[ref], this.uz[ref]);
            } else if (tx === T_WALL || ty === T_WALL || tz === T_WALL) {
              fl[d] = f[base + OPP[d]];
            } else {
              let dir = d;
              if (fx >= 0) dir = FLIP[0][dir];
              if (fy >= 0) dir = FLIP[1][dir];
              if (fz >= 0) dir = FLIP[2][dir];
              fl[d] = f[base + dir];
            }
          }

          // --- Besaran makroskopik dan momen orde dua (dijabarkan: komponen c hanya -1, 0, 1) ---
          const f0 = fl[0], f1 = fl[1], f2 = fl[2], f3 = fl[3], f4 = fl[4], f5 = fl[5], f6 = fl[6];
          const f7 = fl[7], f8 = fl[8], f9 = fl[9], f10 = fl[10], f11 = fl[11], f12 = fl[12];
          const f13 = fl[13], f14 = fl[14], f15 = fl[15], f16 = fl[16], f17 = fl[17], f18 = fl[18];
          const rho = f0 + f1 + f2 + f3 + f4 + f5 + f6 + f7 + f8 + f9 + f10 + f11 + f12 + f13 + f14 + f15 + f16 + f17 + f18;
          if (!(rho > 0.3 && rho < 3)) {
            this.diverged = true;
            return;
          }
          let ux = (f1 - f2 + f7 - f8 + f9 - f10 + f11 - f12 + f13 - f14) / rho;
          let uy = (f3 - f4 + f7 + f8 - f9 - f10 + f15 - f16 + f17 - f18) / rho;
          let uz = (f5 - f6 + f11 + f12 - f13 - f14 + f15 + f16 - f17 - f18) / rho;
          const speed = Math.sqrt(ux * ux + uy * uy + uz * uz);
          if (speed > U_LB_MAX) {
            const scale = U_LB_MAX / speed;
            ux *= scale;
            uy *= scale;
            uz *= scale;
          }
          this.ux[idx] = ux;
          this.uy[idx] = uy;
          this.uz[idx] = uz;

          // --- Percepatan benda: buoyansi dan kipas ---
          let ax = 0;
          let ay = 0;
          let az = 0;
          if (buoyant) {
            const t = this.temp[idx];
            ay += this.gBetaLb * (t > BUOYANCY_DT_LIMIT ? BUOYANCY_DT_LIMIT : t < -BUOYANCY_DT_LIMIT ? -BUOYANCY_DT_LIMIT : t);
          }
          const fanId = this.fanId[idx];
          if (fanId >= 0) {
            const fan = this.fanLb[fanId];
            const a = FAN_RELAX * (fan.speed - (ux * fan.dir[0] + uy * fan.dir[1] + uz * fan.dir[2]));
            ax += a * fan.dir[0];
            ay += a * fan.dir[1];
            az += a * fan.dir[2];
          }

          // --- Tumbukan BGK dengan viskositas eddy Smagorinsky ---
          const u2 = ux * ux + uy * uy + uz * uz;
          // Momen non-ekuilibrium = momen populasi dikurangi momen ekuilibrium (rho/3·δ + rho·u·u).
          const pxx = f1 + f2 + f7 + f8 + f9 + f10 + f11 + f12 + f13 + f14 - rho * (1 / 3 + ux * ux);
          const pyy = f3 + f4 + f7 + f8 + f9 + f10 + f15 + f16 + f17 + f18 - rho * (1 / 3 + uy * uy);
          const pzz = f5 + f6 + f11 + f12 + f13 + f14 + f15 + f16 + f17 + f18 - rho * (1 / 3 + uz * uz);
          const pxy = f7 - f8 - f9 + f10 - rho * ux * uy;
          const pxz = f11 - f12 - f13 + f14 - rho * ux * uz;
          const pyz = f15 - f16 - f17 + f18 - rho * uy * uz;
          const qq = pxx * pxx + pyy * pyy + pzz * pzz + 2 * (pxy * pxy + pxz * pxz + pyz * pyz);
          const tauBase = 0.5 * (tau0 + Math.sqrt(tau0 * tau0 + (18 * Math.SQRT2 * CS_SMAG2 * Math.sqrt(qq)) / rho));
          this.nuT[idx] = (tauBase - tau0) / 3;
          const omega = 1 / (tauBase + this.sponge[idx]);
          const forced = ax !== 0 || ay !== 0 || az !== 0;
          for (let d = 0; d < Q; d++) {
            const cu = CX[d] * ux + CY[d] * uy + CZ[d] * uz;
            const eq = W[d] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * u2);
            let value = fl[d] - omega * (fl[d] - eq);
            if (forced) value += 3 * W[d] * rho * (CX[d] * ax + CY[d] * ay + CZ[d] * az);
            g[base + d] = value;
          }
        }
      }
    }
  }

  private updateTemperature() {
    const { nx, ny, nz, cfg, temp, temp2, alphaLb, nuT, ux, uy, uz, heatStep } = this;
    const slab = nx * ny;
    const faces = cfg.faces;
    // Urutan: +x, -x, +y, -y, +z, -z
    const offset = [1, -1, nx, -nx, slab, -slab];
    const nameOf: FaceName[] = ["xmax", "xmin", "ymax", "ymin", "zmax", "zmin"];
    let change = 0;
    let magnitude = 1e-12;

    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const idx = i + nx * (j + ny * k);
          const solid = cfg.solid[idx] === 1;
          const t = temp[idx];
          const alphaC = solid ? alphaLb[idx] : alphaLb[idx] + nuT[idx] / PR_TURB;
          let dT = heatStep[idx];

          for (let face = 0; face < 6; face++) {
            const inside =
              face === 0 ? i + 1 < nx : face === 1 ? i > 0 : face === 2 ? j + 1 < ny : face === 3 ? j > 0 : face === 4 ? k + 1 < nz : k > 0;
            // Komponen kecepatan keluar sel melalui bidang ini.
            const own = face < 2 ? ux[idx] : face < 4 ? uy[idx] : uz[idx];
            const sign = face % 2 === 0 ? 1 : -1;
            if (!inside) {
              if (solid) continue;
              const type = faces[nameOf[face]];
              if ((type === "open" || type === "inlet") && own * sign < 0) dT += own * sign * t; // udara masuk bersuhu sekitar (0)
              continue;
            }
            const nb = idx + offset[face];
            const nbSolid = cfg.solid[nb] === 1;
            const alphaN = nbSolid ? alphaLb[nb] : alphaLb[nb] + nuT[nb] / PR_TURB;
            const harmonic = (2 * alphaC * alphaN) / (alphaC + alphaN + 1e-30);
            dT += harmonic * (temp[nb] - t);
            if (!solid && !nbSolid) {
              const nbVel = face < 2 ? ux[nb] : face < 4 ? uy[nb] : uz[nb];
              const un = 0.5 * (own + nbVel) * sign;
              if (un < 0) dT += un * (t - temp[nb]); // hulu (upwind)
            }
          }

          const next = t + dT;
          temp2[idx] = next;
          change += Math.abs(next - t);
          magnitude += Math.abs(next);
        }
      }
    }
    this.residual = change / magnitude;
    this.temp = temp2;
    this.temp2 = temp;
  }

  /** Salinan medan dalam satuan fisik (m/s dan K di atas udara sekitar). */
  fields(): CfdFields {
    const n = this.cells;
    const out: CfdFields = {
      ux: new Float32Array(n),
      uy: new Float32Array(n),
      uz: new Float32Array(n),
      speed: new Float32Array(n),
      temp: new Float32Array(n),
    };
    for (let idx = 0; idx < n; idx++) {
      out.temp[idx] = this.temp[idx];
      if (this.cfg.solid[idx]) continue;
      const x = this.ux[idx] * this.uToPhys;
      const y = this.uy[idx] * this.uToPhys;
      const z = this.uz[idx] * this.uToPhys;
      out.ux[idx] = x;
      out.uy[idx] = y;
      out.uz[idx] = z;
      out.speed[idx] = Math.hypot(x, y, z);
    }
    return out;
  }
}

/** Preset kondisi batas: terowongan angin (aliran paksa) atau udara terbuka di atas meja (konveksi alami). */
export function facesForMode(mode: "tunnel" | "open"): Record<FaceName, FaceType> {
  if (mode === "tunnel") {
    return { xmin: "inlet", xmax: "open", ymin: "slip", ymax: "slip", zmin: "slip", zmax: "slip" };
  }
  return { xmin: "open", xmax: "open", ymin: "wall", ymax: "open", zmin: "open", zmax: "open" };
}
