"use client";

import { useRef, useState } from "react";
import {
  activeFindings,
  CATEGORIES,
  CATEGORY_LABEL,
  inspectionReport,
  MAX_INSPECTION_PHOTOS,
  SEVERITIES,
  SEVERITY_LABEL,
  STATUS_LABEL,
  STATUSES,
  VERDICT_LABEL,
  VERDICTS,
  type Finding,
  type Inspection,
  type InspectionRequest,
  type InspectionState,
} from "@/lib/inspection";
import type { Board } from "@/lib/pcb";
import type { PublicSettings } from "@/lib/settings";
import { postAi } from "../components/ai-call";
import { AttachmentZone, useAttachments } from "../components/attachments";
import { ModelSelect, useModelChoice } from "../components/model-select";
import { buttonClass, inputClass, primaryClass } from "../components/ui";
import { download } from "../studio/three-utils";

const TONE: Record<Finding["severity"], { text: string; border: string; fill: string }> = {
  critical: { text: "text-red-500", border: "border-red-500", fill: "bg-red-500/15" },
  major: { text: "text-orange-500", border: "border-orange-500", fill: "bg-orange-500/15" },
  minor: { text: "text-amber-500", border: "border-amber-500", fill: "bg-amber-500/15" },
  info: { text: "text-sky-500", border: "border-sky-500", fill: "bg-sky-500/15" },
};
const VERDICT_TONE = { none: "opacity-60", pass: "text-emerald-500", fail: "text-red-500", uncertain: "text-amber-500" };

type Box = NonNullable<Finding["box"]>;
type Props = {
  board: Board;
  fileName: string;
  inspection: Inspection;
  send: (operation: InspectionRequest) => void;
  onResult: (state: InspectionState) => void;
  settings: PublicSettings | null;
  onOpenSettings: () => void;
  onBusyChange: (busy: boolean) => void;
};

const isImage = (file: File) => file.type.startsWith("image/");

export function InspectionPanel({
  board,
  fileName,
  inspection,
  send,
  onResult,
  settings,
  onOpenSettings,
  onBusyChange,
}: Props) {
  const model = useModelChoice(settings);
  const photos = useAttachments();
  const images = photos.items.filter((item) => item.kind === "image");
  const [photo, setPhoto] = useState(0);
  const [notes, setNotes] = useState("");
  const [compare, setCompare] = useState(true);
  const [task, setTask] = useState<"photo" | "design" | null>(null);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<Box | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const imageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  const room = MAX_INSPECTION_PHOTOS - photos.items.length;
  // Hanya gambar yang diterima, dan paling banyak empat foto.
  const zone = { ...photos, add: (files: File[]) => photos.add(files.filter(isImage).slice(0, Math.max(0, room))) };
  const current = images[Math.min(photo, Math.max(0, images.length - 1))];
  const shown = Math.min(photo, Math.max(0, images.length - 1));
  const empty = board.components.length === 0;
  const busy = task !== null;

  const run = async (kind: "photo" | "design") => {
    const controller = new AbortController();
    abortRef.current = controller;
    setTask(kind);
    onBusyChange(true);
    setMessage(null);
    try {
      const body =
        kind === "photo"
          ? { mode: "photo", photos: images.map(({ key, ...file }) => (void key, file)), notes, compare }
          : { mode: "design", notes };
      const data = await postAi<{ inspection: InspectionState }>(
        "/api/pcb/inspect",
        { ...body, ...model.request },
        controller.signal,
      );
      onResult(data.inspection);
      setMessage({ text: "Inspeksi selesai. Periksa tiap temuan: AI bisa keliru atau melewatkan masalah.", failed: false });
    } catch (error) {
      setMessage(
        controller.signal.aborted
          ? { text: "Dibatalkan.", failed: false }
          : { text: (error as Error).message || "Gagal menghubungi AI.", failed: true },
      );
    } finally {
      setTask(null);
      onBusyChange(false);
    }
  };

  const point = (event: React.PointerEvent) => {
    const rect = imageRef.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  };
  const boxOf = (a: { x: number; y: number }, b: { x: number; y: number }): Box => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.max(0.005, Math.abs(a.x - b.x)),
    h: Math.max(0.005, Math.abs(a.y - b.y)),
  });

  const visible = inspection.findings.filter((f) => f.image === shown && f.box && f.status !== "dismissed");
  const open = activeFindings(inspection).length;
  const sorted = inspection.findings.toSorted((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));

  return (
    <AttachmentZone attachments={zone}>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Foto papan</h3>
        <div className="flex flex-wrap items-center gap-2">
          <label className={`${buttonClass} cursor-pointer ${room <= 0 ? "pointer-events-none opacity-40" : ""}`}>
            📷 Tambah foto
            <input
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              disabled={room <= 0}
              onChange={(event) => {
                zone.add([...(event.target.files ?? [])]);
                event.target.value = "";
              }}
            />
          </label>
          <span className="text-xs opacity-60">
            {photos.processing ? "Memproses…" : `${images.length}/${MAX_INSPECTION_PHOTOS} foto, bisa tempel atau seret`}
          </span>
        </div>
        {photos.error && <p role="alert" className="text-sm text-red-500">{photos.error}</p>}
        {images.length > 0 && (
          <>
            <ul className="flex flex-wrap gap-2">
              {images.map((item, index) => (
                <li key={item.key} className="relative">
                  <button
                    className={`rounded border-2 ${index === shown ? "border-indigo-500" : "border-transparent"}`}
                    aria-label={`Foto ${index + 1}: ${item.name}`}
                    onClick={() => setPhoto(index)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- pratinjau data URL lokal */}
                    <img
                      src={`data:${item.mediaType};base64,${item.data}`}
                      alt=""
                      className="size-14 rounded object-cover"
                    />
                  </button>
                  <button
                    aria-label={`Hapus foto ${index + 1}`}
                    className="absolute -top-2 -right-2 grid size-5 place-items-center rounded-full bg-zinc-700 text-xs text-white"
                    onClick={() => {
                      photos.remove(item.key);
                      setDrawing(false);
                      setDraft(null);
                    }}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-xs opacity-60">
              Nomor foto mengikuti urutan di atas saat inspeksi dijalankan. Hapus foto sebelum menjalankan ulang, bukan setelahnya.
            </p>
            {current && (
              <div className="space-y-1">
                <div
                  ref={imageRef}
                  className={`relative select-none overflow-hidden rounded-md bg-black ${drawing ? "cursor-crosshair touch-none" : ""}`}
                  onPointerDown={(event) => {
                    if (!drawing) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    dragRef.current = point(event);
                    setDraft(null);
                  }}
                  onPointerMove={(event) => {
                    if (drawing && dragRef.current) setDraft(boxOf(dragRef.current, point(event)));
                  }}
                  onPointerUp={() => {
                    dragRef.current = null;
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- pratinjau data URL lokal */}
                  <img
                    src={`data:${current.mediaType};base64,${current.data}`}
                    alt={`Foto ${shown + 1}: ${current.name}`}
                    className="block w-full"
                    draggable={false}
                  />
                  {visible.map((finding) => (
                    <button
                      key={finding.id}
                      title={finding.title}
                      aria-label={finding.title}
                      className={`absolute border-2 ${TONE[finding.severity].border} ${selected === finding.id ? TONE[finding.severity].fill : ""}`}
                      style={{
                        left: `${finding.box!.x * 100}%`,
                        top: `${finding.box!.y * 100}%`,
                        width: `${finding.box!.w * 100}%`,
                        height: `${finding.box!.h * 100}%`,
                        pointerEvents: drawing ? "none" : "auto",
                      }}
                      onClick={() => setSelected(finding.id)}
                    />
                  ))}
                  {draft && (
                    <div
                      className="pointer-events-none absolute border-2 border-dashed border-white bg-white/10"
                      style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%`, width: `${draft.w * 100}%`, height: `${draft.h * 100}%` }}
                    />
                  )}
                </div>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={drawing}
                    onChange={(e) => {
                      setDrawing(e.target.checked);
                      if (!e.target.checked) setDraft(null);
                    }}
                  />
                  Gambar kotak di foto untuk temuan manual (seret di atas foto)
                </label>
              </div>
            )}
          </>
        )}
      </section>

      <section className="space-y-2 rounded-md border border-current/15 p-3">
        <h3 className="text-sm font-semibold">Inspeksi dengan AI (opsional)</h3>
        <ModelSelect model={model} onOpenSettings={onOpenSettings} />
        <label className="block text-sm">
          Catatan untuk AI (opsional)
          <textarea
            className={`${inputClass} mt-1 min-h-16`}
            maxLength={1000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Contoh: sisi atas, setelah reflow; curiga ada jembatan solder di IC"
          />
        </label>
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
          <span>Sertakan daftar komponen dan net desain di layar sebagai pembanding (untuk mengenali komponen hilang atau salah).</span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            className={primaryClass}
            disabled={busy || photos.processing || images.length === 0}
            onClick={() => run("photo")}
          >
            {task === "photo" ? "AI memeriksa foto…" : "Inspeksi foto"}
          </button>
          <button className={buttonClass} disabled={busy || empty} onClick={() => run("design")}>
            {task === "design" ? "AI memeriksa desain…" : "Inspeksi desain"}
          </button>
          {busy && (
            <button className={buttonClass} onClick={() => abortRef.current?.abort()}>
              Batal
            </button>
          )}
        </div>
        <p className="text-xs opacity-60">
          Menjalankan ulang mengganti hasil AI sebelumnya dari jenis yang sama; temuan manual dan dari jenis lain tetap ada.
          Pemakaian API dikenai biaya oleh penyedianya.
        </p>
        {message && (
          <p role="status" className={`text-sm ${message.failed ? "text-red-500" : "opacity-70"}`}>
            {message.text}
          </p>
        )}
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-semibold">
            Hasil: <span className={VERDICT_TONE[inspection.verdict]}>{VERDICT_LABEL[inspection.verdict]}</span>
            <span className="ml-2 text-xs font-normal opacity-60">{open} temuan aktif</span>
          </h3>
          <select
            aria-label="Penilaian akhir"
            className="rounded-md border border-current/20 bg-background px-2 py-1 text-sm"
            value={inspection.verdict}
            onChange={(e) => send({ op: "verdict", verdict: e.target.value as Inspection["verdict"] })}
          >
            {VERDICTS.map((verdict) => (
              <option key={verdict} value={verdict}>
                {VERDICT_LABEL[verdict]}
              </option>
            ))}
          </select>
        </div>
        {inspection.summary && <p className="whitespace-pre-wrap text-sm opacity-80">{inspection.summary}</p>}
        <ul className="space-y-2">
          {sorted.map((finding) => (
            <li
              key={finding.id}
              className={`rounded-md border p-2 text-sm ${selected === finding.id ? "border-indigo-500" : "border-current/15"} ${finding.status === "dismissed" || finding.status === "fixed" ? "opacity-50" : ""}`}
            >
              <button
                className="block w-full text-left"
                onClick={() => {
                  setSelected(finding.id);
                  if (finding.image !== null) setPhoto(finding.image);
                }}
              >
                <span className={`font-semibold ${TONE[finding.severity].text}`}>[{SEVERITY_LABEL[finding.severity]}]</span>{" "}
                <strong>{finding.title}</strong>
                <span className="block text-xs opacity-60">
                  {CATEGORY_LABEL[finding.category]}
                  {finding.refs.length > 0 && ` · ${finding.refs.join(", ")}`}
                  {finding.image !== null && ` · foto ${finding.image + 1}${finding.box ? "" : " (tanpa penanda)"}`}
                  {finding.confidence !== null && ` · yakin ${Math.round(finding.confidence * 100)}%`}
                  {` · ${finding.source === "manual" ? "manual" : "AI"}`}
                </span>
              </button>
              {finding.detail && <p className="mt-1 text-xs opacity-80">{finding.detail}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                <select
                  aria-label={`Status ${finding.title}`}
                  className="rounded-md border border-current/20 bg-background px-2 py-1 text-xs"
                  value={finding.status}
                  onChange={(e) => send({ op: "update", id: finding.id, patch: { status: e.target.value as Finding["status"] } })}
                >
                  {STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABEL[status]}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={`Catatan ${finding.title}`}
                  className={`${inputClass} min-w-0 flex-1 text-xs`}
                  placeholder="Catatan"
                  maxLength={500}
                  defaultValue={finding.note}
                  onBlur={(e) => e.target.value !== finding.note && send({ op: "update", id: finding.id, patch: { note: e.target.value } })}
                />
                <button
                  className="text-xs text-red-500 underline"
                  onClick={() => {
                    send({ op: "remove", id: finding.id });
                    if (selected === finding.id) setSelected(null);
                  }}
                >
                  Hapus
                </button>
              </div>
            </li>
          ))}
        </ul>
        {inspection.findings.length === 0 && <p className="text-sm opacity-60">Belum ada temuan.</p>}
        <div className="flex flex-wrap gap-2">
          <button
            className={buttonClass}
            onClick={() => download(inspectionReport(inspection, board.name), `${fileName}-inspeksi.md`, "text/markdown")}
          >
            Unduh laporan
          </button>
          <button
            className={buttonClass}
            disabled={inspection.findings.length === 0 && inspection.verdict === "none"}
            onClick={() => window.confirm("Hapus semua temuan dan penilaian?") && send({ op: "clear" })}
          >
            Kosongkan
          </button>
        </div>
      </section>

      <ManualForm
        key={inspection.findings.length}
        drawn={draft}
        photo={images.length > 0 ? shown : null}
        onAdd={(finding) => {
          send({ op: "add", findings: [finding] });
          setDraft(null);
        }}
      />
    </AttachmentZone>
  );
}

function ManualForm({
  drawn,
  photo,
  onAdd,
}: {
  drawn: Box | null;
  photo: number | null;
  onAdd: (finding: ReturnType<typeof newFinding>) => void;
}) {
  return (
    <form
      className="space-y-2 rounded-md border border-current/15 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        onAdd(
          newFinding({
            title: String(data.get("title")),
            severity: String(data.get("severity")) as Finding["severity"],
            category: String(data.get("category")) as Finding["category"],
            refs: String(data.get("refs")),
            detail: String(data.get("detail")),
            box: drawn,
            photo: drawn ? photo : null,
          }),
        );
      }}
    >
      <h3 className="text-sm font-semibold">Tambah temuan manual</h3>
      <input name="title" className={inputClass} required maxLength={120} placeholder="Judul, misalnya Jembatan solder di U1" />
      <div className="flex gap-2">
        <select name="severity" className={`${inputClass} bg-background`} defaultValue="minor" aria-label="Tingkat">
          {SEVERITIES.map((severity) => (
            <option key={severity} value={severity}>
              {SEVERITY_LABEL[severity]}
            </option>
          ))}
        </select>
        <select name="category" className={`${inputClass} bg-background`} defaultValue="other" aria-label="Kategori">
          {CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {CATEGORY_LABEL[category]}
            </option>
          ))}
        </select>
      </div>
      <input name="refs" className={inputClass} placeholder="Komponen terkait, pisahkan dengan koma (R1, U2)" />
      <textarea name="detail" className={`${inputClass} min-h-16`} maxLength={1000} placeholder="Keterangan" />
      <p className="text-xs opacity-60">
        {drawn && photo !== null ? `Kotak di foto ${photo + 1} akan ikut disimpan.` : "Aktifkan “Gambar kotak” lalu seret di foto untuk menandai area."}
      </p>
      <button className={buttonClass}>Tambah temuan</button>
    </form>
  );
}

function newFinding(input: {
  title: string;
  severity: Finding["severity"];
  category: Finding["category"];
  refs: string;
  detail: string;
  box: Box | null;
  photo: number | null;
}) {
  return {
    source: "manual" as const,
    title: input.title.trim(),
    severity: input.severity,
    category: input.category,
    detail: input.detail,
    refs: [...new Set(input.refs.split(/[\s,;]+/).filter(Boolean))].slice(0, 20),
    image: input.box ? input.photo : null,
    box: input.box,
    confidence: null,
  };
}
