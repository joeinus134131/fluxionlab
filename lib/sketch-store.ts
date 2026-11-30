import { randomUUID } from "node:crypto";
import { createDocumentStore, DocumentError } from "./document-store";
import {
  completeLayers,
  DEFAULT_LAYER,
  EMPTY_SKETCH,
  entitySchema,
  MAX_ENTITIES,
  MAX_LAYERS,
  sketchSchema,
  translateEntity,
  type Entity,
  type NewEntity,
  type Sketch,
  type SketchOperation,
  type SketchState,
} from "./sketch";

const documents = createDocumentStore<Sketch>({
  name: "sketch",
  key: "sketch",
  schema: sketchSchema,
  empty: EMPTY_SKETCH,
});

const toState = ({ version, value }: { version: number; value: Sketch }): SketchState => ({ version, sketch: value });
const withId = (entity: NewEntity): Entity => ({ ...entity, id: randomUUID().slice(0, 8) }) as Entity;

export const getSketchState = (): SketchState => toState(documents.get());

/** Akses dokumen untuk penyimpanan percakapan. */
export const sketchDocument = {
  get: () => documents.get().value,
  isEmpty: () => documents.get().value.entities.length === 0,
  parse: (saved: unknown) => (saved === undefined ? EMPTY_SKETCH : sketchSchema.parse(saved)),
  reset: (value: unknown) => void documents.reset(sketchSchema.parse(value)),
  state: getSketchState,
};

/** Layer untuk semua entitas, dengan layer baru bagi nama yang belum terdaftar. */
function withLayers(sketch: Sketch): Sketch {
  const layers = completeLayers(sketch.layers, sketch.entities.map((e) => e.layer));
  if (layers.length > MAX_LAYERS) throw new DocumentError(`Maksimal ${MAX_LAYERS} layer.`);
  return { ...sketch, layers };
}

function change(sketch: Sketch, operation: Exclude<SketchOperation, { op: "undo" | "redo" }>): Sketch {
  const requireIds = (ids: string[]) => {
    const missing = ids.find((id) => !sketch.entities.some((e) => e.id === id));
    if (missing) throw new DocumentError(`Entitas dengan id "${missing}" tidak ditemukan.`);
  };
  switch (operation.op) {
    case "replace": {
      const { name, unit, layers, entities } = operation.sketch;
      // Mengganti seluruh sketsa: layer lama tidak dibawa, kecuali bila tidak ada layer sama sekali.
      const next = withLayers({ name, unit, layers, entities: entities.map(withId) });
      return next.layers.length > 0 ? next : { ...next, layers: [DEFAULT_LAYER] };
    }
    case "add":
      return withLayers({ ...sketch, entities: [...sketch.entities, ...operation.entities.map(withId)] });
    case "update": {
      requireIds([operation.id]);
      // id dan jenis entitas tidak boleh berubah.
      const patch = Object.fromEntries(Object.entries(operation.patch).filter(([key]) => key !== "id" && key !== "type"));
      const next = withLayers({
        ...sketch,
        entities: sketch.entities.map((e) => (e.id === operation.id ? ({ ...e, ...patch } as Entity) : e)),
      });
      // Validasi satu entitas di sini agar pesan galatnya menyebut bidang yang salah.
      const updated = next.entities.find((e) => e.id === operation.id)!;
      const result = entitySchema.safeParse(updated);
      if (!result.success) {
        const issue = result.error.issues[0];
        throw new DocumentError(`Perubahan tidak valid (${issue.path.join(".")}: ${issue.message}).`);
      }
      return next;
    }
    case "remove": {
      requireIds(operation.ids);
      const ids = new Set(operation.ids);
      return { ...sketch, entities: sketch.entities.filter((e) => !ids.has(e.id)) };
    }
    case "move": {
      requireIds(operation.ids);
      const ids = new Set(operation.ids);
      return {
        ...sketch,
        entities: sketch.entities.map((e) => (ids.has(e.id) ? translateEntity(e, operation.dx, operation.dy) : e)),
      };
    }
    case "layer": {
      const exists = sketch.layers.some((l) => l.name === operation.layer.name);
      if (!exists && sketch.layers.length >= MAX_LAYERS) throw new DocumentError(`Maksimal ${MAX_LAYERS} layer.`);
      return {
        ...sketch,
        layers: exists
          ? sketch.layers.map((l) => (l.name === operation.layer.name ? operation.layer : l))
          : [...sketch.layers, operation.layer],
      };
    }
    case "removeLayer": {
      if (sketch.layers.length <= 1) throw new DocumentError("Sketsa harus punya minimal satu layer.");
      if (!sketch.layers.some((l) => l.name === operation.name)) throw new DocumentError("Layer tidak ditemukan.");
      if (sketch.entities.some((e) => e.layer === operation.name)) {
        throw new DocumentError("Layer masih dipakai. Pindahkan atau hapus objeknya dulu.");
      }
      return { ...sketch, layers: sketch.layers.filter((l) => l.name !== operation.name) };
    }
    case "meta":
      return { ...sketch, name: operation.name ?? sketch.name, unit: operation.unit ?? sketch.unit };
  }
}

export function applySketchOperation(operation: SketchOperation): SketchState {
  if (operation.op === "undo") return toState(documents.undo());
  if (operation.op === "redo") return toState(documents.redo());
  return toState(
    documents.commit((sketch) => {
      const next = change(sketch, operation);
      if (next.entities.length > MAX_ENTITIES) throw new DocumentError(`Maksimal ${MAX_ENTITIES} objek per sketsa.`);
      return next;
    }),
  );
}
