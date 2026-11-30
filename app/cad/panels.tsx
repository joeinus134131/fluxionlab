"use client";

import { useRef, useState } from "react";
import {
  arcSpan,
  dimGeometry,
  lengthText,
  MAX_LAYERS,
  TYPE_LABEL,
  type Entity,
  type Sketch,
  type SketchRequest,
  type SketchState,
  type Unit,
  UNITS,
} from "@/lib/sketch";
import type { PublicSettings } from "@/lib/settings";
import { postAi } from "../components/ai-call";
import { AttachmentBar, AttachmentZone, useAttachments } from "../components/attachments";
import { ModelSelect, useModelChoice } from "../components/model-select";
import { buttonClass, inputClass, primaryClass } from "../components/ui";

type Send = (operation: SketchRequest) => void;

const EXAMPLES = [
  "Denah rumah tipe 36: ruang tamu, 2 kamar tidur, kamar mandi, dapur, dan teras, lengkap dengan pintu, jendela, dan ukuran",
  "Denah studio apartemen 6 x 8 m dengan dapur kecil, kamar mandi, dan area tidur",
  "Gambar flens bulat diameter 100 mm dengan lubang tengah 40 mm dan 4 lubang baut diameter 8 mm",
];

export function CadAiPanel({
  settings,
  onResult,
  onOpenSettings,
  conversationId,
  onBusyChange,
}: {
  settings: PublicSettings | null;
  onResult: (state: SketchState) => void;
  onOpenSettings: () => void;
  conversationId: string | undefined;
  onBusyChange: (busy: boolean) => void;
}) {
  const model = useModelChoice(settings);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const attachments = useAttachments();
  const canSend = !busy && !attachments.processing && (prompt.trim() !== "" || attachments.items.length > 0);

  const generate = async () => {
    const sent = attachments.items;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    onBusyChange(true);
    setMessage(null);
    try {
      const data = await postAi<SketchState>(
        "/api/sketch/ai",
        { prompt, attachments: sent, conversationId, ...model.request },
        controller.signal,
      );
      onResult(data);
      setPrompt("");
      attachments.removeSent(sent);
      setMessage({ text: "Sketsa diterapkan. Tulis lagi untuk merevisinya, atau edit manual di kanvas.", failed: false });
    } catch (error) {
      setMessage(
        controller.signal.aborted
          ? { text: "Dibatalkan.", failed: false }
          : { text: (error as Error).message || "Gagal membuat sketsa.", failed: true },
      );
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  };

  return (
    <AttachmentZone attachments={attachments}>
      <p className="text-xs opacity-70">
        AI itu opsional: semua alat gambar di kanvas bisa dipakai tanpa AI. Model dan API key diatur di tab Pengaturan.
      </p>
      <ModelSelect model={model} onOpenSettings={onOpenSettings} />
      <label className="block text-sm">
        Deskripsikan sketsa atau perubahan yang diinginkan
        <textarea
          className={`${inputClass} mt-1 min-h-32`}
          value={prompt}
          maxLength={4000}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSend) generate();
          }}
          placeholder="Contoh: geser dapur ke kanan dan tambahkan jendela di kamar utama. Bisa juga lampirkan foto sketsa tangan."
        />
      </label>
      <AttachmentBar attachments={attachments} />
      <div className="flex gap-2">
        <button className={`${primaryClass} flex-1`} disabled={!canSend} onClick={generate}>
          {busy ? "AI sedang menggambar…" : "Gambar dengan AI"}
        </button>
        {busy && (
          <button className={buttonClass} onClick={() => abortRef.current?.abort()}>
            Batal
          </button>
        )}
      </div>
      {message && (
        <p role="status" className={`text-sm ${message.failed ? "text-red-500" : "opacity-70"}`}>
          {message.text}
        </p>
      )}
      <p className="text-xs opacity-60">
        Ukuran dari AI perlu dicek sebelum dipakai membangun atau memproduksi sesuatu. AI membuat sketsa kasar, bukan gambar kerja yang sudah memenuhi aturan bangunan.
      </p>
      <div className="space-y-2 pt-2">
        <p className="text-xs opacity-60">Contoh</p>
        {EXAMPLES.map((example) => (
          <button key={example} className={`${buttonClass} block w-full text-left`} onClick={() => setPrompt(example)}>
            {example}
          </button>
        ))}
      </div>
    </AttachmentZone>
  );
}

const FIELDS: Record<Entity["type"], [string, string][]> = {
  line: [["x1", "X1"], ["y1", "Y1"], ["x2", "X2"], ["y2", "Y2"]],
  rect: [["x", "X"], ["y", "Y"], ["w", "Lebar"], ["h", "Tinggi"]],
  circle: [["cx", "Pusat X"], ["cy", "Pusat Y"], ["r", "Jari-jari"]],
  arc: [["cx", "Pusat X"], ["cy", "Pusat Y"], ["r", "Jari-jari"], ["start", "Sudut awal °"], ["end", "Sudut akhir °"]],
  polyline: [],
  wall: [["x1", "X1"], ["y1", "Y1"], ["x2", "X2"], ["y2", "Y2"], ["thickness", "Tebal"]],
  text: [["x", "X"], ["y", "Y"], ["height", "Tinggi teks"]],
  dim: [["x1", "X1"], ["y1", "Y1"], ["x2", "X2"], ["y2", "Y2"], ["offset", "Jarak garis ukur"]],
};

/** Ukuran turunan yang membantu memeriksa gambar. */
function measurements(entity: Entity, unit: Unit): string[] {
  const length = (value: number) => lengthText(value, unit);
  const area = (value: number) => `${Number(value.toFixed(2))} ${unit}²`;
  switch (entity.type) {
    case "line":
    case "wall":
      return [`Panjang ${length(Math.hypot(entity.x2 - entity.x1, entity.y2 - entity.y1))}`];
    case "rect":
      return [`Luas ${area(entity.w * entity.h)}`, `Keliling ${length(2 * (entity.w + entity.h))}`];
    case "circle":
      return [`Diameter ${length(entity.r * 2)}`, `Luas ${area(Math.PI * entity.r ** 2)}`];
    case "arc":
      return [`Panjang busur ${length((entity.r * Math.PI * arcSpan(entity)) / 180)}`];
    case "polyline": {
      const pairs = entity.points.map((p, i) => [p, entity.points[(i + 1) % entity.points.length]] as const);
      const open = entity.closed ? pairs : pairs.slice(0, -1);
      const result = [`Panjang ${length(open.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0))}`];
      if (entity.closed) {
        const twice = pairs.reduce((sum, [a, b]) => sum + a[0] * b[1] - b[0] * a[1], 0);
        result.push(`Luas ${area(Math.abs(twice) / 2)}`);
      }
      return result;
    }
    case "dim":
      return [`Terukur ${length(dimGeometry(entity).length)}`];
    default:
      return [];
  }
}

export function InspectorPanel({
  sketch,
  selected,
  send,
  onDuplicate,
  onSelect,
}: {
  sketch: Sketch;
  selected: Entity[];
  send: Send;
  onDuplicate: () => void;
  onSelect: (ids: string[]) => void;
}) {
  const [one] = selected;
  const update = (patch: Record<string, string | number | boolean>) => send({ op: "update", id: one.id, patch });
  return (
    <div className="space-y-4">
      <ul className="max-h-48 overflow-y-auto rounded-md border border-current/15">
        {sketch.entities.length === 0 && <li className="p-2 text-sm opacity-60">Belum ada objek. Gambar di kanvas atau minta AI.</li>}
        {sketch.entities.map((entity, index) => (
          <li key={entity.id}>
            <button
              className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm ${selected.some((s) => s.id === entity.id) ? "bg-indigo-500/20" : "hover:bg-current/5"}`}
              onClick={() => onSelect([entity.id])}
            >
              <span className="w-6 shrink-0 text-xs opacity-50">{index + 1}</span>
              <span className="truncate">{entity.type === "text" ? `“${entity.text}”` : TYPE_LABEL[entity.type]}</span>
              <span className="ml-auto truncate text-xs opacity-50">{entity.layer}</span>
            </button>
          </li>
        ))}
      </ul>

      {selected.length === 0 && <p className="text-sm opacity-60">Pilih objek di kanvas atau dari daftar.</p>}

      {selected.length > 1 && (
        <div className="space-y-2 text-sm">
          <p>{selected.length} objek dipilih. Seret di kanvas untuk memindahkan semuanya.</p>
          <div className="flex gap-2">
            <button className={buttonClass} onClick={onDuplicate}>
              Gandakan
            </button>
            <button className={buttonClass} onClick={() => send({ op: "remove", ids: selected.map((s) => s.id) })}>
              Hapus
            </button>
          </div>
        </div>
      )}

      {selected.length === 1 && (
        <div className="space-y-3 text-sm" key={`${one.id}-${JSON.stringify(one)}`}>
          <p>
            <strong>{TYPE_LABEL[one.type]}</strong>
            <span className="ml-2 text-xs opacity-60">{measurements(one, sketch.unit).join(" · ")}</span>
          </p>
          <div className="grid grid-cols-2 gap-2">
            {FIELDS[one.type].map(([key, label]) => (
              <label key={key} className="block text-xs">
                {label}
                <input
                  className={`${inputClass} mt-1`}
                  type="number"
                  step="any"
                  defaultValue={(one as unknown as Record<string, number>)[key]}
                  onBlur={(e) => {
                    const value = Number(e.target.value);
                    if (e.target.value.trim() !== "" && Number.isFinite(value) && value !== (one as unknown as Record<string, number>)[key]) {
                      update({ [key]: value });
                    }
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
              </label>
            ))}
          </div>
          {one.type === "text" && (
            <label className="block text-xs">
              Teks
              <input
                className={`${inputClass} mt-1`}
                maxLength={200}
                defaultValue={one.text}
                onBlur={(e) => e.target.value.trim() && e.target.value !== one.text && update({ text: e.target.value })}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </label>
          )}
          {one.type === "polyline" && (
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={one.closed} onChange={(e) => update({ closed: e.target.checked })} />
              Tertutup ({one.points.length} titik)
            </label>
          )}
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <label className="block text-xs">
              Layer
              <select className={`${inputClass} mt-1 bg-background`} value={one.layer} onChange={(e) => update({ layer: e.target.value })}>
                {sketch.layers.map((layer) => (
                  <option key={layer.name} value={layer.name}>
                    {layer.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs">
              Warna
              <input
                type="color"
                className="mt-1 block h-8 w-12 cursor-pointer rounded border border-current/20 bg-transparent"
                defaultValue={one.color ?? sketch.layers.find((l) => l.name === one.layer)?.color ?? "#e4e4e7"}
                onBlur={(e) => e.target.value !== one.color && update({ color: e.target.value })}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button className={buttonClass} onClick={onDuplicate}>
              Gandakan
            </button>
            <button className={buttonClass} onClick={() => send({ op: "remove", ids: [one.id] })}>
              Hapus
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function DrawingPanel({
  sketch,
  send,
  activeLayer,
  onActiveLayer,
  wallThickness,
  onWallThickness,
  grid,
  onGrid,
  snap,
  onSnap,
}: {
  sketch: Sketch;
  send: Send;
  activeLayer: string;
  onActiveLayer: (name: string) => void;
  wallThickness: number;
  onWallThickness: (value: number) => void;
  grid: number;
  onGrid: (value: number) => void;
  snap: boolean;
  onSnap: (value: boolean) => void;
}) {
  const [name, setName] = useState("");
  const used = (layer: string) => sketch.entities.filter((e) => e.layer === layer).length;
  const grids = [...new Set([1, 5, 10, 50, 100, 250, 500, 1000, grid])].sort((a, b) => a - b);

  return (
    <div className="space-y-6">
      <form
        key={`${sketch.name}|${sketch.unit}`}
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          send({ op: "meta", name: String(data.get("name")), unit: String(data.get("unit")) as Unit });
        }}
      >
        <h3 className="text-sm font-semibold">Sketsa</h3>
        <label className="block text-sm">
          Nama
          <input name="name" className={`${inputClass} mt-1`} required maxLength={120} defaultValue={sketch.name} />
        </label>
        <label className="block text-sm">
          Satuan gambar
          <select name="unit" className={`${inputClass} mt-1 bg-background`} defaultValue={sketch.unit}>
            {UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {unit}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs opacity-60">Mengubah satuan tidak mengubah angka di gambar, hanya cara membacanya.</p>
        <button className={buttonClass}>Terapkan</button>
      </form>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Alat gambar</h3>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={snap} onChange={(e) => onSnap(e.target.checked)} />
          Tempel ke kisi dan ujung objek
        </label>
        <label className="block text-sm">
          Jarak kisi ({sketch.unit})
          <select className={`${inputClass} mt-1 bg-background`} value={grid} onChange={(e) => onGrid(Number(e.target.value))}>
            {grids.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          Tebal dinding baru ({sketch.unit})
          <input
            className={`${inputClass} mt-1`}
            type="number"
            min={0.0001}
            step="any"
            value={wallThickness}
            onChange={(e) => Number(e.target.value) > 0 && onWallThickness(Number(e.target.value))}
          />
        </label>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">
          Layer ({sketch.layers.length}/{MAX_LAYERS})
        </h3>
        <p className="text-xs opacity-60">Objek baru masuk ke layer yang dipilih (titik).</p>
        <ul className="space-y-1">
          {sketch.layers.map((layer) => (
            <li key={layer.name} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="active-layer"
                aria-label={`Gambar di layer ${layer.name}`}
                checked={activeLayer === layer.name}
                onChange={() => onActiveLayer(layer.name)}
              />
              <input
                type="color"
                aria-label={`Warna layer ${layer.name}`}
                className="h-6 w-8 shrink-0 cursor-pointer rounded border border-current/20 bg-transparent"
                defaultValue={layer.color}
                onBlur={(e) => e.target.value !== layer.color && send({ op: "layer", layer: { ...layer, color: e.target.value } })}
              />
              <span className="mr-auto truncate" title={layer.name}>
                {layer.name} <span className="text-xs opacity-50">({used(layer.name)})</span>
              </span>
              <label className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={layer.visible}
                  onChange={(e) => send({ op: "layer", layer: { ...layer, visible: e.target.checked } })}
                />
                Tampil
              </label>
              <button
                className="text-xs text-red-500 underline disabled:opacity-30"
                disabled={sketch.layers.length <= 1 || used(layer.name) > 0}
                title={used(layer.name) > 0 ? "Layer masih dipakai" : "Hapus layer"}
                onClick={() => send({ op: "removeLayer", name: layer.name })}
              >
                Hapus
              </button>
            </li>
          ))}
        </ul>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const layerName = name.trim();
            if (!layerName) return;
            send({ op: "layer", layer: { name: layerName, color: "#60a5fa", visible: true } });
            onActiveLayer(layerName);
            setName("");
          }}
        >
          <input
            className={inputClass}
            aria-label="Nama layer baru"
            placeholder="Nama layer baru"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className={buttonClass} disabled={!name.trim() || sketch.layers.length >= MAX_LAYERS}>
            Tambah
          </button>
        </form>
      </section>
    </div>
  );
}
