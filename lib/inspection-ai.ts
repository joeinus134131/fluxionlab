import { z } from "zod";
import { AiError, askValidated, parseJson, type Provider } from "./ai";
import type { Attachment } from "./attachments";
import { buildBom } from "./bom";
import { CATEGORIES, MAX_INSPECTION_PHOTOS, SEVERITIES, type Finding } from "./inspection";
import { FOOTPRINT_GUIDE, type Board } from "./pcb";
import { analyzeBoard } from "./pcb-analysis";

// Inspeksi PCB dan saran BOM oleh AI. Penyedia, model, dan kunci dipilih pengguna di Pengaturan.

type Base = { provider: Provider; model: string; signal: AbortSignal };

export type AiFinding = Omit<Finding, "id" | "status" | "note" | "source">;
export type AiInspection = { verdict: "pass" | "fail" | "uncertain"; summary: string; findings: AiFinding[] };

const MAX_AI_FINDINGS = 60;

const COMMON = `Report only what you can actually support. Do not invent problems to look thorough, and do not report a pass for anything you cannot see or verify.
verdict: "fail" if there is at least one critical or major problem, "uncertain" if the evidence is too poor to decide, otherwise "pass".
severity: critical = board will not work or can be damaged/unsafe; major = likely functional or reliability problem; minor = cosmetic or low risk; info = observation.
confidence is 0..1: how sure you are. Write title, detail and summary in the user's language (Indonesian unless the request is in another language). detail says what you see or infer, why it matters, and how to fix or verify it. Keep detail under 400 characters, summary under 600.
Return at most ${MAX_AI_FINDINGS} findings, most severe first.`;

const PHOTO_SYSTEM = `You are an electronics manufacturing QA technician doing a visual inspection of a printed circuit board from photos, using IPC-A-610 style workmanship criteria.
Look for: solder bridges, cold or dull grainy joints, insufficient or excess solder, tombstoned or skewed SMD parts, missing parts, wrong or reversed parts (polarized capacitors, diodes, LEDs, ICs: check pin 1 marks and silkscreen), lifted or damaged pads, broken or scratched traces, burnt areas, flux residue and contamination, cracks, and silkscreen or mask defects.
Photos are numbered from 0 in the order given. For each finding set image to that photo's number and box to [x, y, w, h]: the top-left corner and the size of the affected area as fractions (0..1) of the photo width and height. Use an empty box [] only if the problem cannot be localized. A fuzzy, dark, glare-heavy, low-resolution or oblique photo limits what you can say: state that in the summary and lower confidence or answer "uncertain" instead of guessing.
When the expected design (components and nets) is given, use it only to recognize missing or wrong parts; a part that is hard to see is not a defect. refs lists the component references involved when you can tell them apart (for example from the silkscreen), otherwise [].
${COMMON}`;

const DESIGN_SYSTEM = `You are a senior electronics design reviewer inspecting a 2-layer PCB design given as JSON (units mm, origin at the top-left, Y down). You are given the automatic layout, connectivity and DRC results as well.
Check for: wrong or missing connections, pinout mistakes against what you know of the datasheets, missing decoupling, protection, pull-ups or current limiting, wrong polarity, component values, current and voltage limits versus track widths, thermal risk, placement and connector placement, manufacturability, and anything the automatic checks flagged. Mention footprint and package suitability when the footprint is wrong for the part.
There are no photos. Use image -1 and box [] for every finding. Put the involved component references in refs (for example ["R1","U2"]), nets can be named in detail. If something cannot be judged without a datasheet, say so in detail.
${FOOTPRINT_GUIDE}

${COMMON}`;

const str = { type: "string" };
const num = { type: "number" };
const object = (properties: Record<string, object>): Record<string, unknown> => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

const OUTPUT_SCHEMA = object({
  verdict: { type: "string", enum: ["pass", "fail", "uncertain"] },
  summary: str,
  findings: {
    type: "array",
    items: object({
      severity: { type: "string", enum: [...SEVERITIES] },
      category: { type: "string", enum: [...CATEGORIES] },
      title: str,
      detail: str,
      refs: { type: "array", items: str },
      image: { type: "integer" },
      box: { type: "array", items: num },
      confidence: num,
    }),
  },
});

// Dilonggarkan di sini karena model tanpa mode skema kadang menyimpang sedikit; hasilnya dirapikan di `tidy`.
const wireSchema = z.object({
  verdict: z.string(),
  summary: z.string().default(""),
  findings: z
    .array(
      z.object({
        severity: z.string().default("minor"),
        category: z.string().default("other"),
        title: z.string().default(""),
        detail: z.string().default(""),
        refs: z.array(z.string()).default([]),
        image: z.number().default(-1),
        box: z.array(z.number()).default([]),
        confidence: z.number().nullable().default(null),
      }),
    )
    .default([]),
});

const oneOf = <T extends string>(list: readonly T[], value: string, fallback: T): T =>
  (list as readonly string[]).includes(value) ? (value as T) : fallback;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const REF = /^[A-Za-z]{1,4}[0-9]{1,3}$/;

/** Rapikan balasan model menjadi temuan yang lolos skema aplikasi. */
export function parseInspection(text: string, photos: number): AiInspection {
  const result = wireSchema.safeParse(parseJson(text));
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new AiError(`Hasil inspeksi dari model tidak valid (${issue.path.join(".")}: ${issue.message}).`);
  }
  const { verdict, summary, findings } = result.data;
  return {
    verdict: oneOf(["pass", "fail", "uncertain"] as const, verdict, "uncertain"),
    summary: summary.slice(0, 2000),
    findings: findings
      .filter((f) => f.title.trim())
      .slice(0, MAX_AI_FINDINGS)
      .map((f) => {
        const image = Number.isInteger(f.image) && f.image >= 0 && f.image < photos ? f.image : null;
        const [x = 0, y = 0, w = 0, h = 0] = f.box;
        const hasBox = image !== null && f.box.length === 4 && f.box.every(Number.isFinite) && w > 0 && h > 0;
        const left = clamp(x, 0, 0.995);
        const top = clamp(y, 0, 0.995);
        return {
          severity: oneOf(SEVERITIES, f.severity, "minor"),
          category: oneOf(CATEGORIES, f.category, "other"),
          title: f.title.trim().slice(0, 120),
          detail: f.detail.slice(0, 1000),
          refs: [...new Set(f.refs.filter((ref) => REF.test(ref)))].slice(0, 20),
          image,
          box: hasBox ? { x: left, y: top, w: clamp(w, 0.005, 1 - left), h: clamp(h, 0.005, 1 - top) } : null,
          confidence: f.confidence === null || !Number.isFinite(f.confidence) ? null : clamp(f.confidence, 0, 1),
        };
      }),
  };
}

const boardSummary = (board: Board) =>
  JSON.stringify({
    components: board.components.map(({ ref, value, footprint }) => ({ ref, value, footprint })),
    nets: board.nets.map(({ name, pins }) => ({ name, pins })),
  });

export async function inspectPhotos({
  provider,
  model,
  signal,
  photos,
  notes,
  board,
}: Base & { photos: Attachment[]; notes: string; board: Board | null }): Promise<AiInspection> {
  if (photos.length === 0 || photos.length > MAX_INSPECTION_PHOTOS) {
    throw new AiError(`Unggah 1 sampai ${MAX_INSPECTION_PHOTOS} foto papan.`);
  }
  if (photos.some((photo) => photo.kind !== "image")) throw new AiError("Inspeksi foto hanya menerima gambar.");
  const parts = [
    `There ${photos.length === 1 ? "is 1 photo" : `are ${photos.length} photos`} of the board, numbered 0 to ${photos.length - 1}.`,
    notes ? `Notes from the user: ${notes}` : "",
    board && board.components.length > 0 ? `Expected design (for recognizing missing or wrong parts only):\n${boardSummary(board)}` : "",
    "Inspect the board and report your findings.",
  ].filter(Boolean);
  const { value } = await askValidated(
    provider,
    model,
    { system: PHOTO_SYSTEM, schema: OUTPUT_SCHEMA, message: parts.join("\n\n"), attachments: photos, signal },
    (text) => parseInspection(text, photos.length),
  );
  return value;
}

export async function inspectDesign({
  provider,
  model,
  signal,
  board,
  notes,
}: Base & { board: Board; notes: string }): Promise<AiInspection> {
  const automatic = analyzeBoard(board).issues.map((issue) => `${issue.level}: ${issue.message}`);
  const message = [
    `Board:\n${JSON.stringify(board)}`,
    `Automatic check results: ${JSON.stringify(automatic)}`,
    notes ? `Notes from the user: ${notes}` : "",
    "Inspect the design and report your findings.",
  ]
    .filter(Boolean)
    .join("\n\n");
  const { value } = await askValidated(
    provider,
    model,
    { system: DESIGN_SYSTEM, schema: OUTPUT_SCHEMA, message, signal },
    (text) => parseInspection(text, 0),
  );
  return value;
}

// ---------- Saran BOM ----------

const BOM_SYSTEM = `You help fill a bill of materials for a PCB. You get rows with an id, a value, a footprint and the component references.
For each row you may suggest: description (a short purchasing description in English, for example "Resistor 10 kOhm 1% 0.125 W 0805") and mpn (manufacturer part number).
Rules: suggest an mpn only if a real, commonly stocked part number clearly fits the value and footprint, for example a specific IC (NE555P, LM358N, ATmega328P-PU). For generic passives with a value only, leave mpn empty and give a description. If you are not sure, leave the field empty. Never invent part numbers. The user checks every suggestion before ordering.
Return every row id exactly once.`;

const BOM_SCHEMA = object({
  suggestions: { type: "array", items: object({ id: { type: "integer" }, mpn: str, description: str }) },
});

const bomWire = z.object({
  suggestions: z.array(z.object({ id: z.number(), mpn: z.string().default(""), description: z.string().default("") })),
});

export type BomSuggestion = { refs: string[]; mpn: string; description: string };

/** Saran untuk baris BOM yang MPN atau deskripsinya masih kosong. */
export async function suggestBomParts({ provider, model, signal, board }: Base & { board: Board }): Promise<BomSuggestion[]> {
  const rows = buildBom(board).filter((row) => !row.mpn || !row.description);
  if (rows.length === 0) return [];
  const message = `Rows:\n${JSON.stringify(
    rows.map((row, id) => ({ id, value: row.value, footprint: row.footprint, refs: row.refs, mpn: row.mpn, description: row.description })),
  )}\n\nFill in only the empty fields.`;
  const { value } = await askValidated(
    provider,
    model,
    { system: BOM_SYSTEM, schema: BOM_SCHEMA, message, signal },
    (text) => {
      const result = bomWire.safeParse(parseJson(text));
      if (!result.success) throw new AiError("Saran BOM dari model tidak valid.");
      return result.data;
    },
  );
  const seen = new Set<number>();
  return value.suggestions.flatMap((suggestion) => {
    const row = rows[suggestion.id];
    if (!row || seen.has(suggestion.id)) return [];
    seen.add(suggestion.id);
    const mpn = row.mpn ? "" : suggestion.mpn.trim().slice(0, 80);
    const description = row.description ? "" : suggestion.description.trim().slice(0, 200);
    return mpn || description ? [{ refs: row.refs, mpn, description }] : [];
  });
}

