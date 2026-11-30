import {
  arcPoint,
  arcSpan,
  dimGeometry,
  lengthText,
  sketchBounds,
  wallCorners,
  type Entity,
  type Layer,
  type Point,
  type Sketch,
} from "./sketch";

// Ekspor sketsa: SVG (tampilan untuk cetak) dan DXF (untuk aplikasi CAD lain).
// Sumbu Y sketsa ke atas; SVG dibalik, DXF memakai Y ke atas apa adanya.

const num = (value: number) => String(Number(value.toFixed(4)));
const escapeXml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

function rgb(color: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as [number, number, number];
}

/** Warna terang (yang cocok untuk latar gelap) digelapkan agar terbaca di kertas putih. */
function printColor(color: string) {
  const [r, g, b] = rgb(color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 170 ? "#1f2937" : color;
}

const layerColor = (entity: Entity, layers: Layer[]) =>
  entity.color ?? layers.find((layer) => layer.name === entity.layer)?.color ?? "#000000";

/** Tinggi teks dimensi: sebanding dengan ukuran gambar, supaya terbaca saat dicetak. */
export const dimensionTextHeight = (extent: number) => Math.max(extent, 1) * 0.022;

export function sketchSvg(sketch: Sketch): string {
  const hidden = new Set(sketch.layers.filter((l) => !l.visible).map((l) => l.name));
  const entities = sketch.entities.filter((e) => !hidden.has(e.layer));
  const bounds = sketchBounds(sketch) ?? [0, 0, 100, 100];
  const extent = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1], 1);
  const margin = extent * 0.08;
  const [x1, y1, x2, y2] = [bounds[0] - margin, bounds[1] - margin, bounds[2] + margin, bounds[3] + margin];
  const stroke = num(extent / 700);
  const textSize = dimensionTextHeight(extent);
  // Y dibalik: titik (x, y) digambar di (x, -y).
  const p = ([x, y]: Point) => `${num(x)},${num(-y)}`;
  const lines: string[] = [];

  for (const entity of entities) {
    const color = printColor(layerColor(entity, sketch.layers));
    const style = `stroke="${color}" stroke-width="${stroke}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
    const attr = `data-layer="${escapeXml(entity.layer)}"`;
    switch (entity.type) {
      case "line":
        lines.push(`<line x1="${num(entity.x1)}" y1="${num(-entity.y1)}" x2="${num(entity.x2)}" y2="${num(-entity.y2)}" ${style} ${attr}/>`);
        break;
      case "rect":
        lines.push(`<rect x="${num(entity.x)}" y="${num(-(entity.y + entity.h))}" width="${num(entity.w)}" height="${num(entity.h)}" ${style} ${attr}/>`);
        break;
      case "circle":
        lines.push(`<circle cx="${num(entity.cx)}" cy="${num(-entity.cy)}" r="${num(entity.r)}" ${style} ${attr}/>`);
        break;
      case "arc": {
        const span = arcSpan(entity);
        const start = arcPoint(entity, entity.start);
        if (span >= 360) {
          lines.push(`<circle cx="${num(entity.cx)}" cy="${num(-entity.cy)}" r="${num(entity.r)}" ${style} ${attr}/>`);
        } else {
          const end = arcPoint(entity, entity.start + span);
          // Sumbu Y dibalik, jadi busur berlawanan arah jarum jam tetap memakai sweep 0 di SVG.
          lines.push(`<path d="M${p(start)} A${num(entity.r)},${num(entity.r)} 0 ${span > 180 ? 1 : 0} 0 ${p(end)}" ${style} ${attr}/>`);
        }
        break;
      }
      case "polyline":
        lines.push(`<${entity.closed ? "polygon" : "polyline"} points="${entity.points.map(p).join(" ")}" ${style} ${attr}/>`);
        break;
      case "wall":
        lines.push(`<polygon points="${wallCorners(entity).map(p).join(" ")}" ${style.replace('fill="none"', `fill="${color}" fill-opacity="0.3"`)} ${attr}/>`);
        break;
      case "text":
        lines.push(
          `<text x="${num(entity.x)}" y="${num(-entity.y)}" font-size="${num(entity.height)}" font-family="sans-serif" fill="${color}" ${attr}>${escapeXml(entity.text)}</text>`,
        );
        break;
      case "dim": {
        const { p1, p2, a, b, label, rotation, length } = dimGeometry(entity);
        const tick = textSize * 0.4;
        lines.push(
          `<g ${style} ${attr}>` +
            `<line x1="${num(p1[0])}" y1="${num(-p1[1])}" x2="${num(a[0])}" y2="${num(-a[1])}"/>` +
            `<line x1="${num(p2[0])}" y1="${num(-p2[1])}" x2="${num(b[0])}" y2="${num(-b[1])}"/>` +
            `<line x1="${num(a[0])}" y1="${num(-a[1])}" x2="${num(b[0])}" y2="${num(-b[1])}"/>` +
            `<line x1="${num(a[0] - tick)}" y1="${num(-a[1] - tick)}" x2="${num(a[0] + tick)}" y2="${num(-a[1] + tick)}"/>` +
            `<line x1="${num(b[0] - tick)}" y1="${num(-b[1] - tick)}" x2="${num(b[0] + tick)}" y2="${num(-b[1] + tick)}"/>` +
            `</g>`,
          `<text transform="translate(${num(label[0])} ${num(-label[1])}) rotate(${num(-rotation)})" text-anchor="middle" dy="${num(-textSize * 0.3)}" font-size="${num(textSize)}" font-family="sans-serif" fill="${color}" ${attr}>${escapeXml(lengthText(length, sketch.unit))}</text>`,
        );
        break;
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(x1)} ${num(-y2)} ${num(x2 - x1)} ${num(y2 - y1)}" width="${num(x2 - x1)}${sketch.unit}" height="${num(y2 - y1)}${sketch.unit}">`,
    `<title>${escapeXml(sketch.name)}</title>`,
    `<rect x="${num(x1)}" y="${num(-y2)}" width="${num(x2 - x1)}" height="${num(y2 - y1)}" fill="#ffffff"/>`,
    ...lines,
    `</svg>`,
    "",
  ].join("\n");
}

// ---------- DXF (ASCII, versi R12: terbaca hampir semua aplikasi CAD) ----------

/** Warna indeks AutoCAD (ACI) terdekat dari warna hex. */
const ACI: [number, [number, number, number]][] = [
  [1, [255, 0, 0]],
  [2, [255, 255, 0]],
  [3, [0, 255, 0]],
  [4, [0, 255, 255]],
  [5, [0, 0, 255]],
  [6, [255, 0, 255]],
  [7, [255, 255, 255]],
  [8, [128, 128, 128]],
];

function nearestAci(color: string) {
  const [r, g, b] = rgb(color);
  let best = 7;
  let bestDistance = Infinity;
  for (const [index, [cr, cg, cb]] of ACI) {
    const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
    if (d < bestDistance) {
      best = index;
      bestDistance = d;
    }
  }
  return best;
}

const dxfLayer = (name: string) => name.replace(/[<>/\\":;?*|=`,]/g, "_").slice(0, 80) || "0";

export function sketchDxf(sketch: Sketch): string {
  const out: string[] = [];
  const pair = (code: number, value: string | number) => out.push(String(code), String(typeof value === "number" ? num(value) : value));
  const hidden = new Set(sketch.layers.filter((l) => !l.visible).map((l) => l.name));
  const entities = sketch.entities.filter((e) => !hidden.has(e.layer));
  const bounds = sketchBounds(sketch) ?? [0, 0, 100, 100];
  const extent = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1], 1);

  pair(0, "SECTION");
  pair(2, "HEADER");
  pair(9, "$ACADVER");
  pair(1, "AC1009");
  pair(0, "ENDSEC");

  pair(0, "SECTION");
  pair(2, "TABLES");
  pair(0, "TABLE");
  pair(2, "LAYER");
  pair(70, sketch.layers.length);
  for (const layer of sketch.layers) {
    pair(0, "LAYER");
    pair(2, dxfLayer(layer.name));
    pair(70, 0);
    pair(62, nearestAci(layer.color));
    pair(6, "CONTINUOUS");
  }
  pair(0, "ENDTAB");
  pair(0, "ENDSEC");

  pair(0, "SECTION");
  pair(2, "ENTITIES");

  const head = (type: string, entity: Entity) => {
    pair(0, type);
    pair(8, dxfLayer(entity.layer));
    if (entity.color) pair(62, nearestAci(entity.color));
  };
  const line = (entity: Entity, a: Point, b: Point) => {
    head("LINE", entity);
    pair(10, a[0]);
    pair(20, a[1]);
    pair(30, 0);
    pair(11, b[0]);
    pair(21, b[1]);
    pair(31, 0);
  };
  const polyline = (entity: Entity, points: Point[], closed: boolean) => {
    head("POLYLINE", entity);
    pair(66, 1);
    pair(70, closed ? 1 : 0);
    for (const [x, y] of points) {
      head("VERTEX", entity);
      pair(10, x);
      pair(20, y);
      pair(30, 0);
    }
    head("SEQEND", entity);
  };
  const text = (entity: Entity, at: Point, height: number, value: string, rotation = 0) => {
    head("TEXT", entity);
    pair(10, at[0]);
    pair(20, at[1]);
    pair(30, 0);
    pair(40, height);
    pair(1, value);
    if (rotation) pair(50, rotation);
  };

  for (const entity of entities) {
    switch (entity.type) {
      case "line":
        line(entity, [entity.x1, entity.y1], [entity.x2, entity.y2]);
        break;
      case "rect":
        polyline(entity, [[entity.x, entity.y], [entity.x + entity.w, entity.y], [entity.x + entity.w, entity.y + entity.h], [entity.x, entity.y + entity.h]], true);
        break;
      case "circle":
        head("CIRCLE", entity);
        pair(10, entity.cx);
        pair(20, entity.cy);
        pair(30, 0);
        pair(40, entity.r);
        break;
      case "arc": {
        const span = arcSpan(entity);
        if (span >= 360) {
          head("CIRCLE", entity);
          pair(10, entity.cx);
          pair(20, entity.cy);
          pair(30, 0);
          pair(40, entity.r);
        } else {
          head("ARC", entity);
          pair(10, entity.cx);
          pair(20, entity.cy);
          pair(30, 0);
          pair(40, entity.r);
          pair(50, ((entity.start % 360) + 360) % 360);
          pair(51, (((entity.start + span) % 360) + 360) % 360);
        }
        break;
      }
      case "polyline":
        polyline(entity, entity.points, entity.closed);
        break;
      case "wall":
        polyline(entity, wallCorners(entity), true);
        break;
      case "text":
        text(entity, [entity.x, entity.y], entity.height, entity.text);
        break;
      case "dim": {
        // Dimensi ditulis sebagai garis dan teks biasa; aplikasi CAD menampilkannya apa adanya.
        const { p1, p2, a, b, label, rotation, length } = dimGeometry(entity);
        line(entity, p1, a);
        line(entity, p2, b);
        line(entity, a, b);
        text(entity, label, dimensionTextHeight(extent), lengthText(length, sketch.unit), rotation);
        break;
      }
    }
  }
  pair(0, "ENDSEC");
  pair(0, "EOF");
  return out.join("\n") + "\n";
}

