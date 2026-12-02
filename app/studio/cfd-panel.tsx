"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import type { CfdFields } from "@/lib/cfd/solver";
import { traceStreamlines } from "@/lib/cfd/streamlines";
import {
  defaultSetup,
  FAN_DIRECTIONS,
  MATERIALS,
  voxelize,
  type CfdMaterial,
  type CfdMode,
  type CfdRole,
  type FanDirection,
  type ObjectSetup,
  type VoxelModel,
} from "@/lib/cfd/voxel";
import type { Scene } from "@/lib/scene";
import { buttonClass, inputClass, primaryClass } from "../components/ui";
import { buildOverlay, fieldRange, legendGradient, type CfdField, type SliceAxis, type VisSettings } from "./cfd-vis";
import type { StopReason, WorkerInput, WorkerOutput } from "./cfd-worker";

export type CfdVisual = { overlay: THREE.Object3D | null; ghost: boolean };

type Props = {
  scene: Scene;
  sceneVersion: number;
  onVisual: (visual: CfdVisual) => void;
};

type Result = {
  model: VoxelModel;
  fields: CfdFields | null;
  iteration: number;
  maxSteps: number;
  residual: number;
  stepsPerSecond: number;
  status: "running" | "done";
  reason: StopReason | null;
  sceneVersion: number;
  ambient: number;
  unitMm: number;
};

const ROLES: [CfdRole, string][] = [
  ["solid", "Padat (penghalang)"],
  ["heat", "Sumber panas"],
  ["fan", "Kipas"],
  ["air", "Rongga udara"],
  ["ignore", "Abaikan"],
];

const RESOLUTIONS = [
  [28, "Kasar (cepat)"],
  [36, "Sedang"],
  [48, "Halus (lambat)"],
] as const;

const DURATIONS = [
  [3000, "Singkat · 3 000 langkah"],
  [8000, "Sedang · 8 000 langkah"],
  [20000, "Panjang · 20 000 langkah"],
] as const;

const UNITS = [
  [1, "mm"],
  [10, "cm"],
  [1000, "m"],
] as const;

const REASONS: Record<StopReason, string> = {
  converged: "Konvergen: suhu dan aliran sudah stabil.",
  max: "Berhenti di batas langkah. Hasil mungkin belum sepenuhnya stabil.",
  stopped: "Dihentikan.",
  diverged: "Solver menyimpang (tidak stabil). Coba resolusi lebih kasar, kecepatan lebih rendah, atau daya lebih kecil.",
};

const fieldLabel = "flex flex-col gap-1 text-xs";

const STORAGE_KEY = "fluxion.cfd.v1";

type Saved = {
  setups: Record<string, Partial<ObjectSetup>>;
  mode: CfdMode;
  inletSpeed: number;
  ambient: number;
  cells: number;
  maxSteps: number;
  unitMm: number;
  buoyancy: boolean;
};

/** Pengaturan terakhir; panel hanya dipasang setelah scene dimuat di browser, jadi aman dibaca langsung. */
function loadSaved(): Partial<Saved> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function numberValue(raw: string, fallback: number, min: number, max: number) {
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function CfdPanel({ scene, sceneVersion, onVisual }: Props) {
  const [saved] = useState(loadSaved);
  const [setups, setSetups] = useState<Record<string, Partial<ObjectSetup>>>(saved.setups ?? {});
  const [mode, setMode] = useState<CfdMode>(saved.mode === "open" ? "open" : "tunnel");
  const [inletSpeed, setInletSpeed] = useState(saved.inletSpeed ?? 2);
  const [ambient, setAmbient] = useState(saved.ambient ?? 25);
  const [cells, setCells] = useState<number>(saved.cells ?? 36);
  const [maxSteps, setMaxSteps] = useState<number>(saved.maxSteps ?? 8000);
  const [unitMm, setUnitMm] = useState<number>(saved.unitMm ?? 1);
  const [buoyancy, setBuoyancy] = useState(saved.buoyancy ?? true);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [vis, setVis] = useState<VisSettings & { ghost: boolean }>({
    field: "temp",
    axis: "x",
    position: 0.5,
    slice: true,
    streamlines: true,
    max: 0,
    ghost: true,
  });
  const workerRef = useRef<Worker | null>(null);

  useEffect(() => () => workerRef.current?.terminate(), []);

  useEffect(() => {
    const snapshot: Saved = { setups, mode, inletSpeed, ambient, cells, maxSteps, unitMm, buoyancy };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Penyimpanan penuh atau diblokir: pengaturan hanya berlaku selama halaman terbuka.
    }
  }, [setups, mode, inletSpeed, ambient, cells, maxSteps, unitMm, buoyancy]);

  const setupOf = (id: string, object: Scene["objects"][number]): ObjectSetup => {
    const merged = { ...defaultSetup(object), ...setups[id] };
    // Sumber panas yang bahannya belum dipilih dianggap paket chip, bukan plastik.
    return setups[id]?.material || merged.role !== "heat" ? merged : { ...merged, material: "chip" };
  };
  const patchSetup = (id: string, patch: Partial<ObjectSetup>) => setSetups((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));

  const start = () => {
    setError("");
    let model: VoxelModel;
    try {
      const resolved = Object.fromEntries(scene.objects.map((object) => [object.id, setupOf(object.id, object)]));
      model = voxelize(scene, resolved, { cells, mode, unitMm, inletSpeed, buoyancy });
    } catch (caught) {
      setError((caught as Error).message);
      return;
    }
    workerRef.current?.terminate();
    let worker: Worker;
    try {
      worker = new Worker(new URL("./cfd-worker.ts", import.meta.url), { type: "module" });
    } catch {
      setError("Browser ini tidak bisa menjalankan Web Worker, jadi simulasi tidak bisa dimulai.");
      return;
    }
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<WorkerOutput>) => {
      const message = event.data;
      if (message.type === "error") {
        setError(message.message);
        setResult((prev) => (prev ? { ...prev, status: "done", reason: "stopped" } : prev));
        worker.terminate();
        return;
      }
      setResult((prev) =>
        prev && workerRef.current === worker
          ? {
              ...prev,
              fields: message.fields,
              iteration: message.iteration,
              maxSteps: message.maxSteps,
              residual: message.residual,
              stepsPerSecond: message.stepsPerSecond,
              status: message.done ? "done" : "running",
              reason: message.done,
            }
          : prev,
      );
      if (message.done) worker.terminate();
    };
    worker.onerror = (event) => {
      setError(`Simulasi gagal: ${event.message || "kesalahan pada worker"}`);
      setResult((prev) => (prev ? { ...prev, status: "done", reason: "stopped" } : prev));
    };
    setResult({
      model,
      fields: null,
      iteration: 0,
      maxSteps,
      residual: 1,
      stepsPerSecond: 0,
      status: "running",
      reason: null,
      sceneVersion,
      ambient,
      unitMm,
    });
    worker.postMessage({ type: "start", config: model.config, maxSteps } satisfies WorkerInput);
  };

  const stop = () => workerRef.current?.postMessage({ type: "stop" } satisfies WorkerInput);

  const streamlines = useMemo(() => {
    if (!result?.fields || !vis.streamlines) return null;
    const { model, fields } = result;
    return traceStreamlines(
      { nx: model.config.nx, ny: model.config.ny, nz: model.config.nz, origin: model.origin, cell: model.cell },
      model.config.solid,
      fields,
    );
  }, [result, vis.streamlines]);

  useEffect(() => {
    if (!result?.fields) {
      onVisual({ overlay: null, ghost: false });
      return;
    }
    const overlay = buildOverlay(result.model, result.fields, streamlines, vis);
    onVisual({ overlay, ghost: vis.ghost });
    // onVisual berasal dari setState induk dan stabil; overlay dibuang oleh Viewer saat diganti.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result?.fields, result?.model, streamlines, vis]);

  const stats = useMemo(() => {
    if (!result?.fields) return null;
    const { fields, model } = result;
    let maxSpeed = 0;
    let maxTemp = 0;
    const perObject = new Float32Array(model.objects.length);
    for (let idx = 0; idx < fields.temp.length; idx++) {
      if (fields.speed[idx] > maxSpeed) maxSpeed = fields.speed[idx];
      if (fields.temp[idx] > maxTemp) maxTemp = fields.temp[idx];
      const owner = model.owner[idx];
      if (owner >= 0 && fields.temp[idx] > perObject[owner]) perObject[owner] = fields.temp[idx];
    }
    return { maxSpeed, maxTemp, perObject };
  }, [result]);

  const stale = result !== null && result.sceneVersion !== sceneVersion;
  const running = result?.status === "running";
  const range = result?.fields ? fieldRange(vis.field, result.fields, vis.max) : 0;
  const modelInfo = result?.model;
  const solids = scene.objects.filter((object) => object.type !== "plane");

  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="rounded-md bg-amber-500/10 p-2 text-xs leading-relaxed">
        Simulasi CFD ringan untuk membandingkan desain (ventilasi, posisi kipas, sumber panas). Hasilnya{" "}
        <strong>kualitatif</strong>: pakai untuk melihat pola aliran dan titik panas, bukan sebagai angka final.
      </p>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Kondisi simulasi</h3>
        <label className={fieldLabel}>
          Mode
          <select className={`${inputClass} bg-background`} value={mode} onChange={(e) => setMode(e.target.value as CfdMode)} disabled={running}>
            <option value="tunnel">Terowongan angin (udara mengalir dari kiri ke kanan)</option>
            <option value="open">Udara terbuka di atas meja (konveksi alami / kipas)</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className={fieldLabel}>
            Kecepatan masuk (m/s)
            <input
              type="number"
              min={0}
              max={20}
              step={0.5}
              className={inputClass}
              value={inletSpeed}
              disabled={running || mode === "open"}
              onChange={(e) => setInletSpeed(numberValue(e.target.value, 0, 0, 20))}
            />
          </label>
          <label className={fieldLabel}>
            Suhu udara (°C)
            <input
              type="number"
              min={-40}
              max={80}
              className={inputClass}
              value={ambient}
              disabled={running}
              onChange={(e) => setAmbient(numberValue(e.target.value, 25, -40, 80))}
            />
          </label>
          <label className={fieldLabel}>
            Satuan scene
            <select className={`${inputClass} bg-background`} value={unitMm} onChange={(e) => setUnitMm(Number(e.target.value))} disabled={running}>
              {UNITS.map(([value, label]) => (
                <option key={value} value={value}>
                  1 satuan = 1 {label}
                </option>
              ))}
            </select>
          </label>
          <label className={fieldLabel}>
            Resolusi
            <select className={`${inputClass} bg-background`} value={cells} onChange={(e) => setCells(Number(e.target.value))} disabled={running}>
              {RESOLUTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className={fieldLabel}>
          Durasi maksimum
          <select className={`${inputClass} bg-background`} value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value))} disabled={running}>
            {DURATIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={buoyancy} disabled={running} onChange={(e) => setBuoyancy(e.target.checked)} />
          Udara panas naik (buoyansi)
        </label>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Peran objek</h3>
        {solids.length === 0 && <p className="text-xs opacity-70">Belum ada objek bervolume di scene.</p>}
        <ul className="flex flex-col gap-2">
          {solids.map((object) => {
            const setup = setupOf(object.id, object);
            return (
              <li key={object.id} className="flex flex-col gap-1.5 rounded-md border border-current/15 p-2">
                <span className="truncate text-xs font-medium" title={object.name}>
                  {object.name}
                </span>
                <select
                  aria-label={`Peran ${object.name}`}
                  className={`${inputClass} bg-background py-1 text-xs`}
                  value={setup.role}
                  disabled={running}
                  onChange={(e) => patchSetup(object.id, { role: e.target.value as CfdRole })}
                >
                  {ROLES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                {(setup.role === "solid" || setup.role === "heat") && (
                  <div className="flex items-center gap-2">
                    <select
                      aria-label={`Bahan ${object.name}`}
                      className={`${inputClass} bg-background py-1 text-xs`}
                      value={setup.material}
                      disabled={running}
                      onChange={(e) => patchSetup(object.id, { material: e.target.value as CfdMaterial })}
                    >
                      {Object.entries(MATERIALS).map(([value, { label, k }]) => (
                        <option key={value} value={value}>
                          {label} · {k} W/m·K
                        </option>
                      ))}
                    </select>
                    {setup.role === "heat" && (
                      <label className="flex shrink-0 items-center gap-1 text-xs">
                        <input
                          aria-label={`Daya ${object.name} (W)`}
                          type="number"
                          min={0}
                          max={2000}
                          step={0.5}
                          className={`${inputClass} w-16 py-1 text-xs`}
                          value={setup.power}
                          disabled={running}
                          onChange={(e) => patchSetup(object.id, { power: numberValue(e.target.value, 0, 0, 2000) })}
                        />
                        W
                      </label>
                    )}
                  </div>
                )}
                {setup.role === "fan" && (
                  <div className="flex items-center gap-2 text-xs">
                    <select
                      aria-label={`Arah kipas ${object.name}`}
                      className={`${inputClass} bg-background py-1 text-xs`}
                      value={setup.fanDir}
                      disabled={running}
                      onChange={(e) => patchSetup(object.id, { fanDir: e.target.value as FanDirection })}
                    >
                      {Object.keys(FAN_DIRECTIONS).map((dir) => (
                        <option key={dir} value={dir}>
                          Dorong ke {dir.toUpperCase()}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`Kecepatan kipas ${object.name} (m/s)`}
                      type="number"
                      min={0}
                      max={20}
                      step={0.5}
                      className={`${inputClass} w-16 py-1 text-xs`}
                      value={setup.fanSpeed}
                      disabled={running}
                      onChange={(e) => patchSetup(object.id, { fanSpeed: numberValue(e.target.value, 0, 0, 20) })}
                    />
                    m/s
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <p className="text-xs opacity-70">
          Tip: untuk enclosure, buat kotak luar (padat) lalu kotak lebih kecil di dalamnya dengan peran <em>Rongga udara</em>, dan beri lubang ventilasi dengan
          rongga tambahan. Bidang (plane) tidak ikut simulasi.
        </p>
      </section>

      <div className="flex gap-2">
        {running ? (
          <button className={`${buttonClass} flex-1`} onClick={stop}>
            Hentikan
          </button>
        ) : (
          <button className={`${primaryClass} flex-1`} onClick={start} disabled={solids.length === 0}>
            {result ? "Jalankan ulang simulasi" : "Jalankan simulasi"}
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="rounded-md bg-red-500/15 p-2 text-xs text-red-500">
          {error}
        </p>
      )}

      {result && (
        <section className="flex flex-col gap-2" aria-live="polite">
          <h3 className="font-semibold">Hasil</h3>
          {stale && (
            <p className="rounded-md bg-amber-500/15 p-2 text-xs">Scene berubah sejak simulasi ini dijalankan. Jalankan ulang agar hasilnya sesuai.</p>
          )}
          {result.model.warnings.map((warning) => (
            <p key={warning} className="rounded-md bg-amber-500/10 p-2 text-xs">
              {warning}
            </p>
          ))}
          <div className="h-2 overflow-hidden rounded bg-current/10" role="progressbar" aria-valuemin={0} aria-valuemax={result.maxSteps} aria-valuenow={result.iteration}>
            <div className="h-full bg-indigo-500 transition-[width]" style={{ width: `${Math.min(100, (result.iteration / result.maxSteps) * 100)}%` }} />
          </div>
          <p className="text-xs opacity-80">
            Langkah {result.iteration.toLocaleString("id-ID")} / {result.maxSteps.toLocaleString("id-ID")}
            {running && result.stepsPerSecond > 0 && ` · ${Math.round(result.stepsPerSecond)} langkah/detik`}
            {result.reason && ` · ${REASONS[result.reason]}`}
          </p>
          {modelInfo && (
            <p className="text-xs opacity-70">
              Grid {modelInfo.config.nx}×{modelInfo.config.ny}×{modelInfo.config.nz} sel · ukuran sel {(modelInfo.cell * result.unitMm).toFixed(2)} mm. Fitur yang
              lebih tipis dari satu sel tampil lebih tebal.
            </p>
          )}
          {stats && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <dt className="opacity-70">Suhu tertinggi</dt>
              <dd className="text-right font-mono">
                {(result.ambient + stats.maxTemp).toFixed(1)} °C (+{stats.maxTemp.toFixed(1)} K)
              </dd>
              <dt className="opacity-70">Kecepatan udara tertinggi</dt>
              <dd className="text-right font-mono">{stats.maxSpeed.toFixed(2)} m/s</dd>
              {result.model.objects.map((info, index) =>
                info.role === "heat" ? (
                  <div key={info.id} className="contents">
                    <dt className="truncate opacity-70" title={info.name}>
                      {info.name}
                    </dt>
                    <dd className="text-right font-mono">{(result.ambient + stats.perObject[index]).toFixed(1)} °C</dd>
                  </div>
                ) : null,
              )}
            </dl>
          )}
        </section>
      )}

      {result?.fields && (
        <section className="flex flex-col gap-2">
          <h3 className="font-semibold">Tampilan</h3>
          <div className="grid grid-cols-2 gap-2">
            <label className={fieldLabel}>
              Besaran
              <select className={`${inputClass} bg-background`} value={vis.field} onChange={(e) => setVis({ ...vis, field: e.target.value as CfdField, max: 0 })}>
                <option value="temp">Suhu</option>
                <option value="speed">Kecepatan udara</option>
              </select>
            </label>
            <label className={fieldLabel}>
              Arah irisan
              <select className={`${inputClass} bg-background`} value={vis.axis} onChange={(e) => setVis({ ...vis, axis: e.target.value as SliceAxis })}>
                <option value="y">Mendatar (tegak lurus Y)</option>
                <option value="x">Tegak lurus X</option>
                <option value="z">Tegak lurus Z</option>
              </select>
            </label>
          </div>
          <label className={fieldLabel}>
            Posisi irisan
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={vis.position}
              onChange={(e) => setVis({ ...vis, position: Number(e.target.value) })}
            />
          </label>
          <div>
            <div className="h-3 rounded" style={{ background: legendGradient() }} aria-hidden />
            <div className="mt-0.5 flex justify-between font-mono text-[11px] opacity-80">
              <span>{vis.field === "temp" ? `${result.ambient.toFixed(0)} °C` : "0 m/s"}</span>
              <span>{vis.field === "temp" ? `${(result.ambient + range).toFixed(0)} °C` : `${range.toFixed(2)} m/s`}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={vis.slice} onChange={(e) => setVis({ ...vis, slice: e.target.checked })} />
              Irisan berwarna
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={vis.streamlines} onChange={(e) => setVis({ ...vis, streamlines: e.target.checked })} />
              Garis aliran
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={vis.ghost} onChange={(e) => setVis({ ...vis, ghost: e.target.checked })} />
              Objek transparan
            </label>
          </div>
        </section>
      )}
    </div>
  );
}
