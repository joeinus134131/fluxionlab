import { z } from "zod";

// Hasil inspeksi PCB: temuan dari foto papan, dari desain, atau ditulis manual.
// Aman dipakai di browser (tanpa akses file).

export const MAX_FINDINGS = 200;
export const MAX_INSPECTION_PHOTOS = 4;

export const SEVERITIES = ["critical", "major", "minor", "info"] as const;
export const STATUSES = ["open", "confirmed", "dismissed", "fixed"] as const;
export const VERDICTS = ["none", "pass", "fail", "uncertain"] as const;

export const CATEGORIES = [
  "solder_bridge",
  "cold_joint",
  "insufficient_solder",
  "missing_component",
  "wrong_component",
  "wrong_orientation",
  "damaged_trace",
  "lifted_pad",
  "contamination",
  "board_damage",
  "silkscreen",
  "design_rule",
  "connectivity",
  "other",
] as const;

export const SEVERITY_LABEL: Record<(typeof SEVERITIES)[number], string> = {
  critical: "Kritis",
  major: "Besar",
  minor: "Kecil",
  info: "Info",
};
export const STATUS_LABEL: Record<(typeof STATUSES)[number], string> = {
  open: "Terbuka",
  confirmed: "Dikonfirmasi",
  dismissed: "Diabaikan",
  fixed: "Selesai",
};
export const VERDICT_LABEL: Record<(typeof VERDICTS)[number], string> = {
  none: "Belum dinilai",
  pass: "Lolos",
  fail: "Gagal",
  uncertain: "Belum pasti",
};
export const CATEGORY_LABEL: Record<(typeof CATEGORIES)[number], string> = {
  solder_bridge: "Jembatan solder",
  cold_joint: "Solder dingin",
  insufficient_solder: "Solder kurang",
  missing_component: "Komponen hilang",
  wrong_component: "Komponen salah",
  wrong_orientation: "Orientasi salah",
  damaged_trace: "Jalur rusak",
  lifted_pad: "Pad terangkat",
  contamination: "Kotoran/residu",
  board_damage: "Papan rusak",
  silkscreen: "Silkscreen",
  design_rule: "Aturan desain",
  connectivity: "Sambungan",
  other: "Lainnya",
};

/** Kotak relatif terhadap foto: 0..1, (x, y) pojok kiri atas. */
export const boxSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().min(0.005).max(1),
    h: z.number().min(0.005).max(1),
  })
  .refine((box) => box.x + box.w <= 1.0001 && box.y + box.h <= 1.0001, "Kotak keluar dari foto");

export const findingSchema = z.object({
  id: z.string().min(1).max(16),
  /** photo/design: dari AI; manual: ditulis pengguna. */
  source: z.enum(["photo", "design", "manual"]),
  severity: z.enum(SEVERITIES),
  category: z.enum(CATEGORIES),
  title: z.string().trim().min(1).max(120),
  detail: z.string().max(1000),
  /** Referensi komponen terkait, misalnya R1. */
  refs: z.array(z.string().max(12)).max(20),
  /** Nomor foto (urutan unggah, mulai 0), atau null bila bukan temuan foto. */
  image: z.number().int().min(0).max(MAX_INSPECTION_PHOTOS - 1).nullable(),
  box: boxSchema.nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  status: z.enum(STATUSES),
  note: z.string().max(500),
});

export const inspectionSchema = z.object({
  verdict: z.enum(VERDICTS),
  summary: z.string().max(2000),
  findings: z.array(findingSchema).max(MAX_FINDINGS),
});

export const newFindingSchema = findingSchema.omit({ id: true, status: true, note: true }).extend({
  status: findingSchema.shape.status.default("open"),
  note: findingSchema.shape.note.default(""),
});

export const inspectionOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), findings: z.array(newFindingSchema).min(1).max(50) }),
  z.object({
    op: z.literal("update"),
    id: z.string(),
    patch: findingSchema.omit({ id: true, source: true }).partial(),
  }),
  z.object({ op: z.literal("remove"), id: z.string() }),
  z.object({ op: z.literal("verdict"), verdict: z.enum(VERDICTS), summary: z.string().max(2000).optional() }),
  /** Hapus semua temuan; `source` membatasi ke satu asal. */
  z.object({ op: z.literal("clear"), source: z.enum(["photo", "design", "manual"]).optional() }),
  z.object({ op: z.literal("undo") }),
  z.object({ op: z.literal("redo") }),
]);

export type Finding = z.infer<typeof findingSchema>;
export type NewFinding = z.input<typeof newFindingSchema>;
export type Inspection = z.infer<typeof inspectionSchema>;
export type InspectionOperation = z.infer<typeof inspectionOperationSchema>;
/** Bentuk yang dikirim klien: status dan catatan temuan baru boleh kosong. */
export type InspectionRequest = z.input<typeof inspectionOperationSchema>;
export type InspectionState = { version: number; inspection: Inspection };

export const EMPTY_INSPECTION: Inspection = { verdict: "none", summary: "", findings: [] };

const severityRank = Object.fromEntries(SEVERITIES.map((s, i) => [s, i]));

/** Temuan yang masih perlu perhatian (belum diabaikan atau selesai), terparah dahulu. */
export const activeFindings = (inspection: Inspection) =>
  inspection.findings
    .filter((f) => f.status === "open" || f.status === "confirmed")
    .toSorted((a, b) => severityRank[a.severity] - severityRank[b.severity]);

/** Laporan teks (Markdown) yang bisa disimpan atau ditempel ke dokumen lain. */
export function inspectionReport(inspection: Inspection, boardName: string) {
  const lines = [
    `# Laporan inspeksi PCB: ${boardName}`,
    "",
    `Penilaian: **${VERDICT_LABEL[inspection.verdict]}**`,
    "",
  ];
  if (inspection.summary) lines.push(inspection.summary, "");
  const sorted = inspection.findings.toSorted((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  lines.push(`## Temuan (${sorted.length})`, "");
  if (sorted.length === 0) lines.push("Tidak ada temuan.", "");
  sorted.forEach((f, index) => {
    const origin = f.source === "photo" ? "AI, foto" : f.source === "design" ? "AI, desain" : "manual";
    lines.push(
      `${index + 1}. **[${SEVERITY_LABEL[f.severity]}] ${f.title}** (${CATEGORY_LABEL[f.category]}, ${STATUS_LABEL[f.status]}, ${origin})`,
    );
    if (f.refs.length) lines.push(`   - Komponen: ${f.refs.join(", ")}`);
    if (f.image !== null) lines.push(`   - Foto ${f.image + 1}${f.box ? " (ada penanda area)" : ""}`);
    if (f.confidence !== null) lines.push(`   - Keyakinan AI: ${Math.round(f.confidence * 100)}%`);
    if (f.detail) lines.push(`   - ${f.detail.replace(/\s+/g, " ")}`);
    if (f.note) lines.push(`   - Catatan: ${f.note.replace(/\s+/g, " ")}`);
  });
  lines.push(
    "",
    "_Hasil AI adalah bantuan, bukan pengganti inspeksi AOI/visual oleh orang. Periksa ulang sebelum menyimpulkan._",
    "",
  );
  return lines.join("\n");
}
