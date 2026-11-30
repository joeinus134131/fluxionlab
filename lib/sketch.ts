import { z } from "zod";

// Sketsa CAD 2D (denah rumah, bagian mekanik, diagram apa pun): skema, geometri, dan hit-test.
// Dipakai bersama oleh UI, REST API, AI, dan server MCP, jadi tanpa akses file.
// Sumbu X ke kanan dan Y ke atas (seperti CAD). Satuan mengikuti `unit` sketsa.

export const MAX_ENTITIES = 500;
export const MAX_LAYERS = 20;
export const MAX_POLYLINE_POINTS = 200;
export const UNITS = ["mm", "cm", "m"] as const;
const LIMIT = 1_000_000;

const n = z.number().min(-LIMIT).max(LIMIT);
const positive = z.number().gt(0).max(LIMIT);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Warna harus berformat #rrggbb");
const layerName = z.string().trim().min(1).max(40);
const angle = z.number().min(-720).max(720);

export const layerSchema = z.object({ name: layerName, color: hex, visible: z.boolean() });

const common = { layer: layerName, color: hex.optional() };

/** Bentuk setiap jenis entitas; `extra` menambahkan id untuk entitas yang sudah tersimpan. */
const variants = <E extends z.ZodRawShape>(extra: E) =>
  [
    z.object({ type: z.literal("line"), ...common, ...extra, x1: n, y1: n, x2: n, y2: n }),
    z.object({ type: z.literal("rect"), ...common, ...extra, x: n, y: n, w: positive, h: positive }),
    z.object({ type: z.literal("circle"), ...common, ...extra, cx: n, cy: n, r: positive }),
    z.object({
      type: z.literal("arc"),
      ...common,
      ...extra,
      cx: n,
      cy: n,
      r: positive,
      /** Derajat, berlawanan arah jarum jam dari sumbu X. Busur berjalan dari start ke end. */
      start: angle,
      end: angle,
    }),
    z.object({
      type: z.literal("polyline"),
      ...common,
      ...extra,
      points: z.array(z.tuple([n, n])).min(2).max(MAX_POLYLINE_POINTS),
      closed: z.boolean(),
    }),
    z.object({ type: z.literal("wall"), ...common, ...extra, x1: n, y1: n, x2: n, y2: n, thickness: positive }),
    z.object({
      type: z.literal("text"),
      ...common,
      ...extra,
      x: n,
      y: n,
      text: z.string().min(1).max(200),
      height: positive,
    }),
    /** Garis ukur lurus antara dua titik, digeser `offset` ke kiri arah p1→p2. Panjangnya dihitung otomatis. */
    z.object({ type: z.literal("dim"), ...common, ...extra, x1: n, y1: n, x2: n, y2: n, offset: n }),
  ] as const;

export const entitySchema = z.discriminatedUnion("type", variants({ id: z.string().min(1).max(16) }));
export const newEntitySchema = z.discriminatedUnion("type", variants({}));

export const sketchSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    unit: z.enum(UNITS),
    layers: z.array(layerSchema).min(1).max(MAX_LAYERS),
    entities: z.array(entitySchema).max(MAX_ENTITIES),
  })
  .superRefine((sketch, context) => {
    const names = new Set<string>();
    for (const layer of sketch.layers) {
      if (names.has(layer.name)) context.addIssue({ code: "custom", message: `Layer "${layer.name}" ganda`, path: ["layers"] });
      names.add(layer.name);
    }
    const ids = new Set<string>();
    for (const [index, entity] of sketch.entities.entries()) {
      if (!names.has(entity.layer)) {
        context.addIssue({ code: "custom", message: `Layer "${entity.layer}" tidak ada`, path: ["entities", index, "layer"] });
      }
      if (ids.has(entity.id)) context.addIssue({ code: "custom", message: `Id ${entity.id} ganda`, path: ["entities", index] });
      ids.add(entity.id);
    }
  });

/** Masukan lengkap (tanpa id). Layer yang dipakai entitas tetapi belum didefinisikan dibuat otomatis. */
export const sketchInputSchema = z.object({
  name: sketchSchema.shape.name,
  unit: sketchSchema.shape.unit,
  layers: z.array(layerSchema).max(MAX_LAYERS).default([]),
  entities: z.array(newEntitySchema).max(MAX_ENTITIES),
});

const patchValue = z.union([z.number(), z.string(), z.boolean(), z.array(z.tuple([n, n]))]);

export const sketchOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("replace"), sketch: sketchInputSchema }),
  z.object({ op: z.literal("add"), entities: z.array(newEntitySchema).min(1).max(MAX_ENTITIES) }),
  /** `id` dan `type` tidak bisa diubah; hasilnya divalidasi ulang sebagai entitas utuh. */
  z.object({ op: z.literal("update"), id: z.string(), patch: z.record(z.string(), patchValue) }),
  z.object({ op: z.literal("remove"), ids: z.array(z.string()).min(1).max(MAX_ENTITIES) }),
  z.object({ op: z.literal("move"), ids: z.array(z.string()).min(1).max(MAX_ENTITIES), dx: n, dy: n }),
  z.object({ op: z.literal("layer"), layer: layerSchema }),
  z.object({ op: z.literal("removeLayer"), name: layerName }),
  z.object({ op: z.literal("meta"), name: sketchSchema.shape.name.optional(), unit: sketchSchema.shape.unit.optional() }),
  z.object({ op: z.literal("undo") }),
  z.object({ op: z.literal("redo") }),
]);

export type Entity = z.infer<typeof entitySchema>;
export type NewEntity = z.infer<typeof newEntitySchema>;
export type EntityType = Entity["type"];
export type Layer = z.infer<typeof layerSchema>;
export type Sketch = z.infer<typeof sketchSchema>;
export type SketchInput = z.input<typeof sketchInputSchema>;
/** Masukan lengkap setelah validasi (layer selalu berupa daftar). */
export type SketchData = z.infer<typeof sketchInputSchema>;
export type SketchOperation = z.infer<typeof sketchOperationSchema>;
export type SketchRequest = z.input<typeof sketchOperationSchema>;
export type SketchState = { version: number; sketch: Sketch };
export type Unit = (typeof UNITS)[number];

export const DEFAULT_LAYER: Layer = { name: "Gambar", color: "#e4e4e7", visible: true };
export const EMPTY_SKETCH: Sketch = { name: "Sketsa baru", unit: "mm", layers: [DEFAULT_LAYER], entities: [] };

export const TYPE_LABEL: Record<EntityType, string> = {
  line: "Garis",
  rect: "Persegi",
  circle: "Lingkaran",
  arc: "Busur",
  polyline: "Polyline",
  wall: "Dinding",
  text: "Teks",
  dim: "Dimensi",
};

const AUTO_COLORS = ["#60a5fa", "#f87171", "#34d399", "#fbbf24", "#c084fc", "#f472b6", "#22d3ee", "#a3e635"];

/** Layer yang sudah ada ditambah layer baru untuk nama yang belum terdaftar. */
export function completeLayers(layers: Layer[], used: Iterable<string>): Layer[] {
  const result = [...layers];
  for (const name of used) {
    if (!result.some((layer) => layer.name === name)) {
      result.push({ name, color: AUTO_COLORS[result.length % AUTO_COLORS.length], visible: true });
    }
  }
  return result;
}

// ---------- Geometri ----------

export type Point = [number, number];
export type Bounds = [number, number, number, number];

const RAD = Math.PI / 180;
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Titik dengan jarak `d` ke kiri arah a→b (Y ke atas). */
function leftNormal(a: Point, b: Point): Point {
  const length = distance(a, b);
  return length === 0 ? [0, 1] : [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
}

export function wallCorners(wall: Extract<Entity, { type: "wall" }>): Point[] {
  const a: Point = [wall.x1, wall.y1];
  const b: Point = [wall.x2, wall.y2];
  const [nx, ny] = leftNormal(a, b);
  const h = wall.thickness / 2;
  return [
    [a[0] + nx * h, a[1] + ny * h],
    [b[0] + nx * h, b[1] + ny * h],
    [b[0] - nx * h, b[1] - ny * h],
    [a[0] - nx * h, a[1] - ny * h],
  ];
}

export function dimGeometry(dim: Extract<Entity, { type: "dim" }>) {
  const p1: Point = [dim.x1, dim.y1];
  const p2: Point = [dim.x2, dim.y2];
  const [nx, ny] = leftNormal(p1, p2);
  const a: Point = [p1[0] + nx * dim.offset, p1[1] + ny * dim.offset];
  const b: Point = [p2[0] + nx * dim.offset, p2[1] + ny * dim.offset];
  let rotation = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) / RAD;
  // Teks selalu terbaca dari bawah.
  if (rotation > 90) rotation -= 180;
  if (rotation <= -90) rotation += 180;
  return {
    p1,
    p2,
    a,
    b,
    length: distance(p1, p2),
    label: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Point,
    rotation,
  };
}

/** Panjang busur dalam derajat, 0 < span <= 360 (start = end berarti lingkaran penuh). */
export const arcSpan = (arc: { start: number; end: number }) => ((arc.end - arc.start) % 360 + 360) % 360 || 360;

export function arcPoint(arc: Extract<Entity, { type: "arc" }>, degrees: number): Point {
  return [arc.cx + arc.r * Math.cos(degrees * RAD), arc.cy + arc.r * Math.sin(degrees * RAD)];
}

/** Titik sepanjang busur, untuk batas gambar dan hit-test. */
function arcSamples(arc: Extract<Entity, { type: "arc" }>, steps = 48): Point[] {
  const span = arcSpan(arc);
  return Array.from({ length: steps + 1 }, (_, i) => arcPoint(arc, arc.start + (span * i) / steps));
}

const TEXT_WIDTH = 0.6;
export const textWidth = (text: string, height: number) => text.length * height * TEXT_WIDTH;

function entityPoints(entity: Entity): Point[] {
  switch (entity.type) {
    case "line":
      return [[entity.x1, entity.y1], [entity.x2, entity.y2]];
    case "rect":
      return [[entity.x, entity.y], [entity.x + entity.w, entity.y + entity.h]];
    case "circle":
      return [[entity.cx - entity.r, entity.cy - entity.r], [entity.cx + entity.r, entity.cy + entity.r]];
    case "arc":
      return arcSamples(entity);
    case "polyline":
      return entity.points;
    case "wall":
      return wallCorners(entity);
    case "text":
      return [[entity.x, entity.y], [entity.x + textWidth(entity.text, entity.height), entity.y + entity.height]];
    case "dim": {
      const { p1, p2, a, b } = dimGeometry(entity);
      return [p1, p2, a, b];
    }
  }
}

export function entityBounds(entity: Entity): Bounds {
  const points = entityPoints(entity);
  return [
    Math.min(...points.map((p) => p[0])),
    Math.min(...points.map((p) => p[1])),
    Math.max(...points.map((p) => p[0])),
    Math.max(...points.map((p) => p[1])),
  ];
}

/** Kotak pembatas semua entitas yang terlihat, atau null bila kosong. */
export function sketchBounds(sketch: Sketch, visibleOnly = true): Bounds | null {
  const hidden = new Set(visibleOnly ? sketch.layers.filter((l) => !l.visible).map((l) => l.name) : []);
  const boxes = sketch.entities.filter((e) => !hidden.has(e.layer)).map(entityBounds);
  if (boxes.length === 0) return null;
  return [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3])),
  ];
}

export function translateEntity<T extends Entity | NewEntity>(entity: T, dx: number, dy: number): T {
  switch (entity.type) {
    case "line":
    case "wall":
    case "dim":
      return { ...entity, x1: entity.x1 + dx, y1: entity.y1 + dy, x2: entity.x2 + dx, y2: entity.y2 + dy };
    case "rect":
    case "text":
      return { ...entity, x: entity.x + dx, y: entity.y + dy };
    case "circle":
    case "arc":
      return { ...entity, cx: entity.cx + dx, cy: entity.cy + dy };
    case "polyline":
      return { ...entity, points: entity.points.map(([x, y]): Point => [x + dx, y + dy]) };
  }
}

function segmentDistance(p: Point, a: Point, b: Point) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared));
  return distance(p, [a[0] + t * dx, a[1] + t * dy]);
}

const pathDistance = (p: Point, points: Point[], closed: boolean) =>
  Math.min(...points.map((a, i) => segmentDistance(p, a, points[(i + 1) % points.length])).slice(0, closed ? undefined : -1));

/** Jarak dari titik ke garis tepi entitas (0 bila tepat di atasnya). Dasar untuk memilih entitas dengan klik. */
export function hitDistance(entity: Entity, p: Point): number {
  switch (entity.type) {
    case "line":
      return segmentDistance(p, [entity.x1, entity.y1], [entity.x2, entity.y2]);
    case "rect": {
      const { x, y, w, h } = entity;
      return pathDistance(p, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true);
    }
    case "circle":
      return Math.abs(distance(p, [entity.cx, entity.cy]) - entity.r);
    case "arc": {
      const span = arcSpan(entity);
      const at = ((Math.atan2(p[1] - entity.cy, p[0] - entity.cx) / RAD - entity.start) % 360 + 360) % 360;
      if (at <= span) return Math.abs(distance(p, [entity.cx, entity.cy]) - entity.r);
      return Math.min(distance(p, arcPoint(entity, entity.start)), distance(p, arcPoint(entity, entity.end)));
    }
    case "polyline":
      return pathDistance(p, entity.points, entity.closed);
    case "wall":
      return Math.max(0, segmentDistance(p, [entity.x1, entity.y1], [entity.x2, entity.y2]) - entity.thickness / 2);
    case "text": {
      const [x1, y1, x2, y2] = entityBounds(entity);
      return Math.hypot(Math.max(x1 - p[0], 0, p[0] - x2), Math.max(y1 - p[1], 0, p[1] - y2));
    }
    case "dim": {
      const { p1, p2, a, b } = dimGeometry(entity);
      return Math.min(segmentDistance(p, a, b), segmentDistance(p, p1, a), segmentDistance(p, p2, b));
    }
  }
}

/** Titik sudut/ujung yang bisa dijadikan sasaran snap. */
export function snapTargets(entity: Entity): Point[] {
  switch (entity.type) {
    case "line":
    case "dim":
      return [[entity.x1, entity.y1], [entity.x2, entity.y2]];
    case "rect": {
      const { x, y, w, h } = entity;
      return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    }
    case "circle":
      return [[entity.cx, entity.cy]];
    case "arc":
      return [[entity.cx, entity.cy], arcPoint(entity, entity.start), arcPoint(entity, entity.end)];
    case "polyline":
      return entity.points;
    case "wall":
      return [[entity.x1, entity.y1], [entity.x2, entity.y2]];
    case "text":
      return [[entity.x, entity.y]];
  }
}

export const lengthText = (value: number, unit: Unit) => `${Number(value.toFixed(2))} ${unit}`;

/** Ringkasan teks untuk AI dan laporan. */
export function sketchStats(sketch: Sketch) {
  const count = (type: EntityType) => sketch.entities.filter((e) => e.type === type).length;
  const box = sketchBounds(sketch);
  return {
    entities: sketch.entities.length,
    walls: count("wall"),
    texts: count("text"),
    width: box ? box[2] - box[0] : 0,
    height: box ? box[3] - box[1] : 0,
  };
}
