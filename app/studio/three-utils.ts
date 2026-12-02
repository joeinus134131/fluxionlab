import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { OBJExporter } from "three/addons/exporters/OBJExporter.js";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import type { Scene, SceneObject } from "@/lib/scene";

function roundedRectShape(w: number, h: number, r: number) {
  const s = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  const radius = Math.min(r, hw, hh);
  s.moveTo(-hw + radius, -hh);
  s.lineTo(hw - radius, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + radius);
  s.lineTo(hw, hh - radius);
  s.quadraticCurveTo(hw, hh, hw - radius, hh);
  s.lineTo(-hw + radius, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - radius);
  s.lineTo(-hw, -hh + radius);
  s.quadraticCurveTo(-hw, -hh, -hw + radius, -hh);
  return s;
}

function extrudeGeometry(object: SceneObject): THREE.BufferGeometry {
  const pts =
    object.points && object.points.length >= 3
      ? object.points
      : ([
          [0.5, 0],
          [0.25, 0.433],
          [-0.25, 0.433],
          [-0.5, 0],
          [-0.25, -0.433],
          [0.25, -0.433],
        ] as [number, number][]);
  const shape = new THREE.Shape();
  // Koordinat 2D [x, z] dipetakan ke (x, -z) supaya setelah rotateX(-PI/2) cocok tepat dengan XZ studio.
  shape.moveTo(pts[0][0], -pts[0][1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], -pts[i][1]);
  shape.closePath();

  for (const holePts of object.holes ?? []) {
    if (holePts.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(holePts[0][0], -holePts[0][1]);
    for (let i = 1; i < holePts.length; i++) path.lineTo(holePts[i][0], -holePts[i][1]);
    path.closePath();
    shape.holes.push(path);
  }

  const bevel = object.bevel ?? 0;
  const depth = Math.max(0.05, 1 - bevel * 2);
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 16,
  });
  geom.translate(0, 0, -depth / 2);
  geom.rotateX(-Math.PI / 2);
  geom.computeVertexNormals();
  return geom;
}

function createGeometry(object: SceneObject): THREE.BufferGeometry {
  switch (object.type) {
    case "box":
      return new THREE.BoxGeometry(1, 1, 1);
    case "roundedBox": {
      const geom = new THREE.ExtrudeGeometry(roundedRectShape(0.84, 0.84, 0.14), {
        depth: 0.84,
        bevelEnabled: true,
        bevelThickness: 0.08,
        bevelSize: 0.08,
        bevelSegments: 3,
      });
      geom.translate(0, 0, -0.42);
      geom.rotateX(-Math.PI / 2);
      geom.computeVertexNormals();
      return geom;
    }
    case "sphere":
      return new THREE.SphereGeometry(0.5, 48, 32);
    case "cylinder":
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 48);
    case "cone":
      return new THREE.ConeGeometry(0.5, 1, 48);
    case "torus":
      return new THREE.TorusGeometry(0.35, 0.15, 24, 64);
    case "capsule":
      return new THREE.CapsuleGeometry(0.3, 0.4, 12, 32);
    case "extrude":
      return extrudeGeometry(object);
    case "plane":
      return new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  }
}

export function buildGroup(scene: Scene): THREE.Group {
  const group = new THREE.Group();
  group.name = scene.name;
  for (const object of scene.objects) {
    const material = new THREE.MeshStandardMaterial({
      color: object.color,
      metalness: object.metalness,
      roughness: object.roughness,
      side: object.type === "plane" ? THREE.DoubleSide : THREE.FrontSide,
    });
    const mesh = new THREE.Mesh(createGeometry(object), material);
    mesh.name = object.name;
    mesh.userData.id = object.id;
    mesh.position.set(...object.position);
    const [x, y, z] = object.rotation.map(THREE.MathUtils.degToRad);
    mesh.rotation.set(x, y, z);
    mesh.scale.set(...object.scale);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

export function disposeGroup(group: THREE.Group) {
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
  });
}

export function download(data: BlobPart, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export type PrintReport = {
  size: [number, number, number];
  solids: number;
  warnings: string[];
};

/** Pemeriksaan kesiapan cetak 3D sebelum ekspor STL (ukuran mm & deteksi bagian melayang). */
export function inspectPrintability(scene: Scene, scaleFactor = 1): PrintReport {
  const solids = scene.objects.filter((o) => o.type !== "plane");
  if (solids.length === 0) return { size: [0, 0, 0], solids: 0, warnings: ["Tidak ada objek bervolume untuk dicetak."] };
  const group = buildGroup({ ...scene, objects: solids });
  try {
    group.scale.setScalar(scaleFactor);
    group.rotation.x = Math.PI / 2;
    group.updateMatrixWorld(true);
    const total = new THREE.Box3().setFromObject(group, true);
    const dim = total.getSize(new THREE.Vector3());
    const warnings: string[] = [];
    const maxDim = Math.max(dim.x, dim.y, dim.z);
    const minDim = Math.min(dim.x, dim.y, dim.z);
    if (maxDim < 5) warnings.push(`Ukuran sangat kecil (${dim.x.toFixed(1)}×${dim.y.toFixed(1)}×${dim.z.toFixed(1)} mm). Coba ubah skala ekspor.`);
    if (maxDim > 250) warnings.push(`Ukuran melebihi bed cetak standar 250 mm (${maxDim.toFixed(0)} mm).`);
    if (minDim < 0.8) warnings.push(`Ketebalan tipis (${minDim.toFixed(2)} mm < 0,8 mm), rawan gagal cetak.`);

    // Cek apakah ada bagian yang melayang terpisah di atas dasar.
    const boxes = group.children.map((c) => new THREE.Box3().setFromObject(c, true));
    let floating = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.min.z - total.min.z <= 0.5) continue;
      const touchesOther = boxes.some((other, j) => j !== i && b.clone().expandByScalar(0.2).intersectsBox(other));
      if (!touchesOther) floating++;
    }
    if (floating > 0) warnings.push(`Ada ${floating} objek melayang/tidak menempel ke bagian lain.`);
    return {
      size: [Number(dim.x.toFixed(1)), Number(dim.y.toFixed(1)), Number(dim.z.toFixed(1))],
      solids: solids.length,
      warnings,
    };
  } finally {
    disposeGroup(group);
  }
}

/**
 * STL untuk cetak 3D: Z menghadap atas, titik terendah di Z=0, 1 satuan = 1 mm (dikalikan scaleFactor).
 * Bidang (plane) dilewati karena tidak punya ketebalan.
 */
function toPrintableStl(scene: Scene, scaleFactor = 1): DataView<ArrayBuffer> {
  const solids = scene.objects.filter((object) => object.type !== "plane");
  if (solids.length === 0) throw new Error("Tidak ada objek bervolume untuk dicetak.");
  const group = buildGroup({ ...scene, objects: solids });
  try {
    group.scale.setScalar(scaleFactor);
    group.rotation.x = Math.PI / 2; // Y-up (studio) menjadi Z-up (slicer).
    group.updateMatrixWorld(true);
    group.position.z = -new THREE.Box3().setFromObject(group, true).min.z;
    group.updateMatrixWorld(true);
    return new STLExporter().parse(group, { binary: true }) as DataView<ArrayBuffer>;
  } finally {
    disposeGroup(group);
  }
}

export type ExportFormat = "glb" | "stl" | "obj" | "json";

export async function exportScene(scene: Scene, format: ExportFormat, scaleFactor = 1) {
  const base =
    scene.name
      .replace(/[^\p{L}\p{N}_-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "scene";
  if (format === "json") {
    download(JSON.stringify(scene, null, 2), `${base}.json`, "application/json");
    return;
  }
  if (format === "stl") {
    download(toPrintableStl(scene, scaleFactor), `${base}.stl`, "model/stl");
    return;
  }
  // Group baru: tanpa grid, lampu, atau sorotan seleksi dari viewer.
  const group = buildGroup(scene);
  group.updateMatrixWorld(true);
  try {
    if (format === "glb") {
      const result = await new GLTFExporter().parseAsync(group, { binary: true });
      download(result as ArrayBuffer, `${base}.glb`, "model/gltf-binary");
    } else {
      const obj = new OBJExporter().parse(group);
      download(`mtllib ${base}.mtl\n${obj}`, `${base}.obj`, "text/plain");
      const mtl = scene.objects
        .map((o, i) => {
          const c = new THREE.Color(o.color);
          return `newmtl mat_${i}\nKd ${c.r.toFixed(4)} ${c.g.toFixed(4)} ${c.b.toFixed(4)}\n`;
        })
        .join("\n");
      download(mtl, `${base}.mtl`, "text/plain");
    }
  } finally {
    disposeGroup(group);
  }
}
