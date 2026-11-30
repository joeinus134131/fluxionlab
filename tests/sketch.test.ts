import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arcSpan,
  dimGeometry,
  entityBounds,
  hitDistance,
  sketchBounds,
  sketchInputSchema,
  sketchOperationSchema,
  sketchSchema,
  translateEntity,
  wallCorners,
  type Entity,
  type NewEntity,
} from "@/lib/sketch";
import { sketchDxf, sketchSvg } from "@/lib/sketch-export";
import { enterTemporaryDirectory } from "./helpers";

enterTemporaryDirectory();
const { applySketchOperation, getSketchState } = await import("@/lib/sketch-store");
const { parseSketch, toWire } = await import("@/lib/sketch-ai");
const { AiError } = await import("@/lib/ai");

const room: NewEntity[] = [
  { type: "wall", layer: "Dinding", x1: 0, y1: 0, x2: 4000, y2: 0, thickness: 200 },
  { type: "wall", layer: "Dinding", x1: 4000, y1: 0, x2: 4000, y2: 3000, thickness: 200 },
  { type: "line", layer: "Pintu", x1: 500, y1: 0, x2: 1400, y2: 0 },
  { type: "arc", layer: "Pintu", cx: 500, cy: 0, r: 900, start: 0, end: 90 },
  { type: "rect", layer: "Perabot", x: 100, y: 100, w: 800, h: 600 },
  { type: "circle", layer: "Perabot", cx: 2000, cy: 1500, r: 300 },
  { type: "polyline", layer: "Perabot", points: [[0, 0], [100, 0], [100, 100]], closed: true },
  { type: "text", layer: "Teks", x: 1500, y: 1500, text: "Kamar <A> & B", height: 200 },
  { type: "dim", layer: "Dimensi", x1: 0, y1: 0, x2: 4000, y2: 0, offset: -500 },
];

const withIds = (entities: NewEntity[]) => entities.map((entity, i) => ({ ...entity, id: `e${i}` })) as Entity[];
const sketchOf = (entities: NewEntity[]) => ({
  name: "Uji",
  unit: "mm" as const,
  layers: ["Dinding", "Pintu", "Perabot", "Teks", "Dimensi"].map((name) => ({ name, color: "#60a5fa", visible: true })),
  entities: withIds(entities),
});

test("skema menolak ukuran nol, warna salah, dan layer yang tidak ada", () => {
  assert.equal(sketchSchema.safeParse(sketchOf(room)).success, true);
  const bad = (entity: object) => sketchOperationSchema.safeParse({ op: "add", entities: [entity] }).success;
  assert.equal(bad({ type: "circle", layer: "a", cx: 0, cy: 0, r: 0 }), false);
  assert.equal(bad({ type: "line", layer: "a", x1: 0, y1: 0, x2: 1e9, y2: 0 }), false);
  assert.equal(bad({ type: "line", layer: "a", color: "merah", x1: 0, y1: 0, x2: 1, y2: 0 }), false);
  assert.equal(bad({ type: "polyline", layer: "a", points: [[0, 0]], closed: false }), false);
  assert.equal(bad({ type: "kubus", layer: "a" }), false);
  const orphan = { ...sketchOf(room), layers: [{ name: "Lain", color: "#ffffff", visible: true }] };
  assert.equal(sketchSchema.safeParse(orphan).success, false);
});

test("geometri: batas, geser, busur, dinding, dan dimensi", () => {
  const entities = withIds(room);
  const [wall, , , arc, rect, circle, , text, dim] = entities;
  assert.deepEqual(entityBounds(rect), [100, 100, 900, 700]);
  assert.deepEqual(entityBounds(circle), [1700, 1200, 2300, 1800]);
  assert.deepEqual(wallCorners(wall as Extract<Entity, { type: "wall" }>).map((p) => p[1]), [100, 100, -100, -100]);
  assert.equal(arcSpan({ start: 350, end: 10 }), 20);
  assert.equal(arcSpan({ start: 30, end: 30 }), 360);
  const [ax1, ay1, ax2, ay2] = entityBounds(arc);
  assert.ok(ax1 >= 499 && ax2 <= 1401 && ay1 >= -1 && ay2 <= 901, "busur seperempat di kuadran kanan atas");
  const geometry = dimGeometry(dim as Extract<Entity, { type: "dim" }>);
  assert.equal(geometry.length, 4000);
  assert.deepEqual(geometry.a, [0, -500], "offset negatif ke kanan arah p1→p2 (di bawah garis)");
  assert.equal(geometry.rotation, 0);
  assert.deepEqual(entityBounds(translateEntity(text, 10, -20)), entityBounds(text).map((v, i) => v + (i % 2 ? -20 : 10)));
  assert.equal(sketchBounds({ name: "x", unit: "mm", layers: [{ name: "Dinding", color: "#ffffff", visible: false }], entities: [wall] }), null);
});

test("hit-test memilih tepi, bukan isi bentuk", () => {
  const [wall, , line, arc, rect, circle] = withIds(room);
  assert.equal(hitDistance(line, [900, 0]), 0);
  assert.equal(hitDistance(rect, [500, 100]), 0);
  assert.equal(hitDistance(rect, [500, 400]), 300, "tengah persegi jauh dari tepinya");
  assert.equal(hitDistance(circle, [2300, 1500]), 0);
  assert.ok(hitDistance(circle, [2000, 1500]) === 300);
  assert.equal(hitDistance(arc, [500, 900]), 0);
  assert.ok(hitDistance(arc, [500 - 900, 0]) > 800, "di luar rentang sudut busur");
  assert.equal(hitDistance(wall, [2000, 90]), 0, "dalam ketebalan dinding");
});

test("ekspor SVG: Y dibalik, teks di-escape, layer tersembunyi dilewati", () => {
  const sketch = sketchOf(room);
  const svg = sketchSvg(sketch);
  assert.match(svg, /^<svg xmlns=/);
  assert.match(svg, /Kamar &lt;A&gt; &amp; B/);
  assert.ok(!svg.includes("Kamar <A>"));
  assert.match(svg, /4000 mm/, "panjang dimensi otomatis");
  assert.match(svg, /<rect x="100" y="-700" width="800" height="600"/);
  assert.match(svg, /<path d="M1400,0 A900,900 0 0 0 500,-900"/);
  const hidden = sketchSvg({ ...sketch, layers: sketch.layers.map((l) => ({ ...l, visible: l.name !== "Perabot" })) });
  assert.ok(!hidden.includes("<circle"));
});

test("ekspor DXF: struktur lengkap, jumlah entitas, dan nama layer aman", () => {
  const sketch = { ...sketchOf(room), layers: [...sketchOf(room).layers.slice(1), { name: "Dinding<>/x", color: "#ff0000", visible: true }] };
  sketch.entities = sketch.entities.map((e) => (e.layer === "Dinding" ? { ...e, layer: "Dinding<>/x" } : e));
  const dxf = sketchDxf(sketch);
  const lines = dxf.split("\n");
  assert.equal(lines.at(-2), "EOF");
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i], lines[i + 1]]);
  const count = (name: string) => pairs.filter(([code, value]) => code === "0" && value === name).length;
  assert.equal(count("SECTION"), 3);
  assert.equal(count("ENDSEC"), 3);
  // garis + 3 garis dimensi; dinding, persegi, dan polyline menjadi POLYLINE.
  assert.equal(count("LINE"), 1 + 3);
  assert.equal(count("POLYLINE"), 4);
  assert.equal(count("SEQEND"), 4);
  assert.equal(count("ARC"), 1);
  assert.equal(count("CIRCLE"), 1);
  assert.equal(count("TEXT"), 2);
  assert.ok(pairs.some(([code, value]) => code === "8" && value === "Dinding___x"));
  assert.ok(!dxf.includes("<>"));
  assert.ok(pairs.some(([code, value]) => code === "1" && value === "4000 mm"));
  assert.ok(pairs.some(([code, value]) => code === "51" && value === "90"));
});

test("toko: tambah, ubah, geser, hapus, layer, dan urungkan", () => {
  applySketchOperation({ op: "replace", sketch: { name: "Rumah", unit: "mm", layers: [], entities: room } });
  let state = getSketchState();
  assert.equal(state.sketch.entities.length, room.length);
  assert.deepEqual(state.sketch.layers.map((l) => l.name).sort(), ["Dimensi", "Dinding", "Perabot", "Pintu", "Teks"], "layer dibuat otomatis");
  assert.ok(state.sketch.entities.every((e) => e.id.length > 0));

  const circle = state.sketch.entities.find((e) => e.type === "circle")!;
  state = applySketchOperation({ op: "update", id: circle.id, patch: { r: 450, id: "palsu", type: "line" } });
  const updated = state.sketch.entities.find((e) => e.id === circle.id)!;
  assert.equal(updated.type, "circle", "id dan jenis tidak bisa diubah lewat patch");
  assert.equal((updated as Extract<Entity, { type: "circle" }>).r, 450);
  assert.throws(() => applySketchOperation({ op: "update", id: circle.id, patch: { r: -5 } }), /tidak valid/);
  assert.throws(() => applySketchOperation({ op: "update", id: "tidak-ada", patch: { r: 1 } }), /tidak ditemukan/);

  state = applySketchOperation({ op: "move", ids: [circle.id], dx: 100, dy: -50 });
  const moved = state.sketch.entities.find((e) => e.id === circle.id) as Extract<Entity, { type: "circle" }>;
  assert.deepEqual([moved.cx, moved.cy], [2100, 1450]);

  assert.throws(() => applySketchOperation({ op: "removeLayer", name: "Perabot" }), /masih dipakai/);
  state = applySketchOperation({ op: "add", entities: [{ type: "line", layer: "Baru", x1: 0, y1: 0, x2: 1, y2: 1 }] });
  assert.ok(state.sketch.layers.some((l) => l.name === "Baru"));
  state = applySketchOperation({ op: "layer", layer: { name: "Baru", color: "#00ff00", visible: false } });
  assert.equal(state.sketch.layers.find((l) => l.name === "Baru")!.visible, false);

  const before = state.sketch.entities.length;
  state = applySketchOperation({ op: "remove", ids: [circle.id] });
  assert.equal(state.sketch.entities.length, before - 1);
  state = applySketchOperation({ op: "undo" });
  assert.equal(state.sketch.entities.length, before);
  state = applySketchOperation({ op: "redo" });
  assert.equal(state.sketch.entities.length, before - 1);
});

test("toko menolak melebihi batas objek dan layer", () => {
  const many = Array.from({ length: 501 }, () => ({ type: "line" as const, layer: "Gambar", x1: 0, y1: 0, x2: 1, y2: 1 }));
  assert.equal(sketchInputSchema.safeParse({ name: "x", unit: "mm", entities: many }).success, false);
  const layers = Array.from({ length: 21 }, (_, i) => ({ type: "line" as const, layer: `L${i}`, x1: 0, y1: 0, x2: 1, y2: 1 }));
  assert.throws(() => applySketchOperation({ op: "replace", sketch: { name: "x", unit: "mm", layers: [], entities: layers } }), /Maksimal 20 layer/);
});

const wire = (entities: object[], extra: object = {}) =>
  JSON.stringify({ name: "Denah", unit: "mm", layers: [{ name: "Dinding", color: "#ff0000" }], entities, ...extra });
const base = { layer: "Dinding", points: [], value: 0, start: 0, end: 0, text: "", closed: false };

test("AI: bentuk datar dikonversi ke entitas bertipe dan bisa dikembalikan (round trip)", () => {
  const sketch = parseSketch(
    wire([
      { ...base, type: "wall", points: [[0, 0], [3000, 0]], value: 200 },
      { ...base, type: "rect", points: [[1000, 1000], [0, 0]] },
      { ...base, type: "circle", points: [[500, 500]], value: 100 },
      { ...base, type: "arc", points: [[0, 0]], value: 900, start: 0, end: 90 },
      { ...base, type: "polyline", points: [[0, 0], [1, 0], [1, 1]], closed: true },
      { ...base, type: "text", points: [[10, 10]], text: "Dapur", value: 200 },
      { ...base, type: "dim", points: [[0, 0], [3000, 0]], value: -400 },
      { ...base, type: "line", layer: "Baru", points: [[0, 0], [5, 5]] },
    ]),
  );
  assert.equal(sketch.entities.length, 8);
  assert.deepEqual(sketch.entities[1], { type: "rect", layer: "Dinding", x: 0, y: 0, w: 1000, h: 1000 }, "sudut dinormalkan");
  // Round trip: bentuk datar dari sketsa tersimpan diterima kembali tanpa kehilangan isi.
  applySketchOperation({ op: "replace", sketch });
  const saved = getSketchState().sketch;
  const again = parseSketch(JSON.stringify(toWire(saved)));
  assert.deepEqual(again.entities, saved.entities.map(({ id, ...entity }) => (void id, entity)));
});

test("AI: balasan tidak lengkap atau tidak dikenal ditolak dengan pesan jelas", () => {
  const fails = (entities: object[], pattern: RegExp) =>
    assert.throws(() => parseSketch(wire(entities)), (error) => error instanceof AiError && pattern.test(error.message));
  fails([{ ...base, type: "line", points: [[0, 0]] }], /Entitas 0 \(line\).*titik ke-2/);
  fails([{ ...base, type: "kubus" }], /jenis tidak dikenal/);
  fails([{ ...base, type: "circle", points: [[0, 0]], value: 0 }], /tidak valid/);
  assert.throws(() => parseSketch("bukan json"), AiError);
});
