import * as THREE from "three";
import type { CfdFields } from "@/lib/cfd/solver";
import type { Streamlines } from "@/lib/cfd/streamlines";
import type { VoxelModel } from "@/lib/cfd/voxel";

export type CfdField = "temp" | "speed";
export type SliceAxis = "x" | "y" | "z";

export type VisSettings = {
  field: CfdField;
  axis: SliceAxis;
  /** 0..1 sepanjang sumbu irisan. */
  position: number;
  slice: boolean;
  streamlines: boolean;
  /** Batas atas skala warna; 0 berarti otomatis dari data. */
  max: number;
};

/** Pendekatan polinomial peta warna "turbo": biru (rendah) sampai merah (tinggi). */
export function turbo(value: number): [number, number, number] {
  // Ujung bawah turbo hampir hitam; geser sedikit agar nilai terendah tetap biru dan terbaca sebagai "dingin".
  const x = 0.1 + 0.9 * Math.min(1, Math.max(0, value));
  const r = 0.13572138 + x * (4.6153926 + x * (-42.66032258 + x * (132.13108234 + x * (-152.94239396 + x * 59.28637943))));
  const g = 0.09140261 + x * (2.19418839 + x * (4.84296658 + x * (-14.18503333 + x * (4.27729857 + x * 2.82956604))));
  const b = 0.1066733 + x * (12.64194608 + x * (-60.58204836 + x * (110.36276771 + x * (-89.90310912 + x * 27.34824973))));
  const clamp = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));
  return [clamp(r), clamp(g), clamp(b)];
}

export function legendGradient() {
  const stops = Array.from({ length: 9 }, (_, i) => {
    const [r, g, b] = turbo(i / 8);
    return `rgb(${r} ${g} ${b}) ${(i / 8) * 100}%`;
  });
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

export function fieldRange(field: CfdField, fields: CfdFields, override: number) {
  const data = field === "temp" ? fields.temp : fields.speed;
  let max = 0;
  for (let i = 0; i < data.length; i++) if (data[i] > max) max = data[i];
  return override > 0 ? override : Math.max(max, field === "temp" ? 1 : 0.05);
}

function sliceTexture(model: VoxelModel, fields: CfdFields, vis: VisSettings, range: number, index: number) {
  const { nx, ny, nz, solid } = model.config;
  const data = vis.field === "temp" ? fields.temp : fields.speed;
  // Sumbu u (kolom) dan v (baris) pada tekstur.
  const [width, height] = vis.axis === "x" ? [nz, ny] : vis.axis === "y" ? [nx, nz] : [nx, ny];
  const pixels = new Uint8Array(width * height * 4);
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      const [i, j, k] = vis.axis === "x" ? [index, v, u] : vis.axis === "y" ? [u, index, v] : [u, v, index];
      const idx = i + nx * (j + ny * k);
      const at = (v * width + u) * 4;
      // Kecepatan di dalam padatan tidak bermakna; suhu padatan justru berguna, jadi tetap diwarnai.
      if (solid[idx] && vis.field === "speed") {
        pixels[at + 3] = 0;
        continue;
      }
      const [r, g, b] = turbo(data[idx] / range);
      pixels[at] = r;
      pixels[at + 1] = g;
      pixels[at + 2] = b;
      pixels[at + 3] = 235;
    }
  }
  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function sliceMesh(model: VoxelModel, fields: CfdFields, vis: VisSettings, range: number) {
  const { nx, ny, nz } = model.config;
  const { origin, cell } = model;
  const axisIndex = vis.axis === "x" ? 0 : vis.axis === "y" ? 1 : 2;
  const count = [nx, ny, nz][axisIndex];
  const index = Math.min(count - 1, Math.max(0, Math.round(vis.position * (count - 1))));
  const coord = origin[axisIndex] + (index + 0.5) * cell;
  const [x0, y0, z0] = origin;
  const [x1, y1, z1] = [x0 + nx * cell, y0 + ny * cell, z0 + nz * cell];
  // Empat sudut berurutan (u rendah v rendah, u tinggi v rendah, u tinggi v tinggi, u rendah v tinggi).
  const corners =
    vis.axis === "x"
      ? [[coord, y0, z0], [coord, y0, z1], [coord, y1, z1], [coord, y1, z0]]
      : vis.axis === "y"
        ? [[x0, coord, z0], [x1, coord, z0], [x1, coord, z1], [x0, coord, z1]]
        : [[x0, y0, coord], [x1, y0, coord], [x1, y1, coord], [x0, y1, coord]];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(corners.flat(), 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new THREE.MeshBasicMaterial({
    map: sliceTexture(model, fields, vis, range, index),
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 2;
  return mesh;
}

function streamlineObject(lines: Streamlines, speedRange: number) {
  const colors = new Float32Array(lines.speeds.length * 3);
  for (let i = 0; i < lines.speeds.length; i++) {
    const [r, g, b] = turbo(lines.speeds[i] / speedRange);
    colors[i * 3] = r / 255;
    colors[i * 3 + 1] = g / 255;
    colors[i * 3 + 2] = b / 255;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(lines.positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const object = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true }));
  object.renderOrder = 3;
  return object;
}

/** Overlay hasil simulasi dalam koordinat scene: kotak domain, irisan berwarna, dan streamline. */
export function buildOverlay(model: VoxelModel, fields: CfdFields, streamlines: Streamlines | null, vis: VisSettings) {
  const group = new THREE.Group();
  group.name = "cfd-overlay";
  const { nx, ny, nz } = model.config;
  const size = new THREE.Vector3(nx * model.cell, ny * model.cell, nz * model.cell);
  const center = new THREE.Vector3(...model.origin).addScaledVector(size, 0.5);
  const box = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z)),
    new THREE.LineBasicMaterial({ color: "#6b7280", transparent: true, opacity: 0.6 }),
  );
  box.position.copy(center);
  group.add(box);
  if (vis.slice) group.add(sliceMesh(model, fields, vis, fieldRange(vis.field, fields, vis.max)));
  if (streamlines && vis.streamlines && streamlines.lines > 0) {
    group.add(streamlineObject(streamlines, fieldRange("speed", fields, vis.field === "speed" ? vis.max : 0)));
  }
  return group;
}

export function disposeOverlay(group: THREE.Object3D) {
  group.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material as THREE.Material | (THREE.Material & { map?: THREE.Texture }) | undefined;
    if (material) {
      (material as THREE.MeshBasicMaterial).map?.dispose();
      material.dispose();
    }
  });
}
