import { z } from "zod";

// Skema scene dipakai bersama oleh UI, REST API, AI, dan server MCP.
export const SHAPES = [
  "box",
  "roundedBox",
  "sphere",
  "cylinder",
  "cone",
  "torus",
  "capsule",
  "extrude",
  "plane",
] as const;
export const MAX_OBJECTS = 500;

const num = z.number().min(-1000).max(1000);
const scaleNum = z.number().min(0.01).max(1000);
const vec2 = z.tuple([num, num]);
const vec3 = z.tuple([num, num, num]);
const scaleVec3 = z.tuple([scaleNum, scaleNum, scaleNum]);
const polygon2d = z.array(vec2).min(3).max(500);

// Tanpa nilai default, supaya update sebagian tidak menimpa field lain.
export const objectFields = {
  name: z.string().trim().min(1).max(80),
  type: z.enum(SHAPES),
  position: vec3,
  rotation: vec3.describe("Derajat, urutan XYZ"),
  scale: scaleVec3,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  metalness: z.number().min(0).max(1),
  roughness: z.number().min(0).max(1),
  points: polygon2d.optional().describe("Poligon 2D [x, z] untuk bentuk extrude"),
  holes: z.array(polygon2d).max(40).optional().describe("Lubang 2D [x, z] di dalam bentuk extrude"),
  bevel: z.number().min(0).max(0.25).optional().describe("Bevel tepi untuk bentuk extrude (0..0.25)"),
};

export const newObjectSchema = z.object({
  ...objectFields,
  rotation: objectFields.rotation.default([0, 0, 0]),
  scale: objectFields.scale.default([1, 1, 1]),
  color: objectFields.color.default("#8b9cf7"),
  metalness: objectFields.metalness.default(0.1),
  roughness: objectFields.roughness.default(0.7),
});

export const patchSchema = z.object(objectFields).partial();

export const sceneObjectSchema = newObjectSchema.extend({
  id: z.string().min(1).max(64),
});

export const sceneInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  objects: z.array(newObjectSchema).max(MAX_OBJECTS),
});

export const sceneSchema = z.object({
  name: z.string().trim().min(1).max(120),
  objects: z.array(sceneObjectSchema).max(MAX_OBJECTS),
});

export const operationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("replace"), scene: sceneInputSchema }),
  z.object({ op: z.literal("add"), objects: z.array(newObjectSchema).min(1).max(MAX_OBJECTS) }),
  z.object({ op: z.literal("update"), id: z.string(), patch: patchSchema }),
  z.object({ op: z.literal("remove"), ids: z.array(z.string()).min(1).max(MAX_OBJECTS) }),
  z.object({ op: z.literal("undo") }),
  z.object({ op: z.literal("redo") }),
]);

export type Scene = z.infer<typeof sceneSchema>;
export type SceneObject = z.infer<typeof sceneObjectSchema>;
export type SceneInput = z.infer<typeof sceneInputSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type SceneState = { version: number; scene: Scene; canUndo?: boolean; canRedo?: boolean };

/** Perkiraan cepat batas dimensi (mm) seluruh objek bervolume di scene (untuk HUD & MCP). */
export function sceneBounds(scene: Scene) {
  const solids = scene.objects.filter((o) => o.type !== "plane");
  if (solids.length === 0) {
    return { solids: 0, width: 0, height: 0, depth: 0, min: [0, 0, 0] as const, max: [0, 0, 0] as const };
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const o of solids) {
    let hx = o.scale[0] / 2;
    let hy = o.scale[1] / 2;
    let hz = o.scale[2] / 2;
    if (o.type === "extrude" && o.points && o.points.length >= 3) {
      const xs = o.points.map((p) => p[0]);
      const zs = o.points.map((p) => p[1]);
      minX = Math.min(minX, o.position[0] + Math.min(...xs) * o.scale[0]);
      maxX = Math.max(maxX, o.position[0] + Math.max(...xs) * o.scale[0]);
      minZ = Math.min(minZ, o.position[2] + Math.min(...zs) * o.scale[2]);
      maxZ = Math.max(maxZ, o.position[2] + Math.max(...zs) * o.scale[2]);
      minY = Math.min(minY, o.position[1] - hy);
      maxY = Math.max(maxY, o.position[1] + hy);
      continue;
    }
    if (o.rotation[0] || o.rotation[1] || o.rotation[2]) {
      const r = Math.hypot(hx, hy, hz);
      hx = r;
      hy = r;
      hz = r;
    }
    minX = Math.min(minX, o.position[0] - hx);
    maxX = Math.max(maxX, o.position[0] + hx);
    minY = Math.min(minY, o.position[1] - hy);
    maxY = Math.max(maxY, o.position[1] + hy);
    minZ = Math.min(minZ, o.position[2] - hz);
    maxZ = Math.max(maxZ, o.position[2] + hz);
  }
  const r = (v: number) => Number(v.toFixed(2));
  return {
    solids: solids.length,
    width: r(maxX - minX),
    height: r(maxY - minY),
    depth: r(maxZ - minZ),
    min: [r(minX), r(minY), r(minZ)] as const,
    max: [r(maxX), r(maxY), r(maxZ)] as const,
  };
}
