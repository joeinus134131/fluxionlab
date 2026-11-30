"use client";

import { useEffect, useRef, useState } from "react";
import {
  arcPoint,
  arcSpan,
  dimGeometry,
  hitDistance,
  lengthText,
  sketchBounds,
  snapTargets,
  wallCorners,
  type Entity,
  type NewEntity,
  type Point,
  type Sketch,
} from "@/lib/sketch";
import { ViewButton, ViewControls } from "../components/view-controls";

export type Tool = "select" | "line" | "rect" | "circle" | "arc" | "polyline" | "wall" | "text" | "dim";

type View = { cx: number; cy: number; scale: number };
type Size = { w: number; h: number };

export type CanvasSettings = {
  grid: number;
  snap: boolean;
  layer: string;
  wallThickness: number;
};

type Props = {
  sketch: Sketch;
  tool: Tool;
  selected: string[];
  settings: CanvasSettings;
  /** Naik tiap kali pengguna meminta tampilan dipusatkan. */
  fitRequest: number;
  onSelect: (ids: string[]) => void;
  onCreate: (entities: NewEntity[]) => void;
  onMove: (ids: string[], dx: number, dy: number) => void;
  /** Escape ditekan saat tidak sedang menggambar. */
  onCancel: () => void;
};

const DEFAULT_SPAN = { mm: 12_000, cm: 1_200, m: 12 };
/** Jumlah titik yang dibutuhkan alat untuk menyelesaikan satu bentuk. Polyline selesai lewat Enter. */
const NEEDED: Partial<Record<Tool, number>> = { line: 2, wall: 2, rect: 2, circle: 2, arc: 3, dim: 2 };
const SELECT_COLOR = "#818cf8";
const PICK_PIXELS = 8;
const SNAP_PIXELS = 10;

const clean = (value: number) => Number(value.toFixed(6));
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const degrees = (from: Point, to: Point) => (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI;

function fitView(sketch: Sketch, size: Size): View {
  const bounds = sketchBounds(sketch);
  if (!bounds) return { cx: DEFAULT_SPAN[sketch.unit] / 2, cy: DEFAULT_SPAN[sketch.unit] / 3, scale: size.w / DEFAULT_SPAN[sketch.unit] };
  const [x1, y1, x2, y2] = bounds;
  const width = Math.max(x2 - x1, DEFAULT_SPAN[sketch.unit] / 1000);
  const height = Math.max(y2 - y1, DEFAULT_SPAN[sketch.unit] / 1000);
  return {
    cx: (x1 + x2) / 2,
    cy: (y1 + y2) / 2,
    scale: Math.min(size.w / (width * 1.25), size.h / (height * 1.25)),
  };
}

/** Bentuk yang dihasilkan alat dari titik-titik yang sudah ada, atau null bila belum lengkap. */
function buildEntity(tool: Tool, points: Point[], settings: CanvasSettings, dimOffset: number): NewEntity | null {
  const base = { layer: settings.layer };
  const [a, b, c] = points;
  switch (tool) {
    case "line":
      return a && b && dist(a, b) > 0 ? { type: "line", ...base, x1: a[0], y1: a[1], x2: b[0], y2: b[1] } : null;
    case "wall":
      return a && b && dist(a, b) > 0
        ? { type: "wall", ...base, x1: a[0], y1: a[1], x2: b[0], y2: b[1], thickness: settings.wallThickness }
        : null;
    case "rect": {
      if (!a || !b) return null;
      const [w, h] = [Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
      return w > 0 && h > 0 ? { type: "rect", ...base, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w, h } : null;
    }
    case "circle":
      return a && b && dist(a, b) > 0 ? { type: "circle", ...base, cx: a[0], cy: a[1], r: dist(a, b) } : null;
    case "arc":
      return a && b && c && dist(a, b) > 0
        ? { type: "arc", ...base, cx: a[0], cy: a[1], r: dist(a, b), start: clean(degrees(a, b)), end: clean(degrees(a, c)) }
        : null;
    case "polyline":
      return points.length >= 2 ? { type: "polyline", ...base, points, closed: false } : null;
    case "dim":
      return a && b && dist(a, b) > 0 ? { type: "dim", ...base, x1: a[0], y1: a[1], x2: b[0], y2: b[1], offset: dimOffset } : null;
    default:
      return null;
  }
}

function Shape({
  entity,
  color,
  selected,
  scale,
  unit,
  dashed = false,
}: {
  entity: Entity;
  color: string;
  selected: boolean;
  scale: number;
  unit: Sketch["unit"];
  dashed?: boolean;
}) {
  const stroke = selected ? SELECT_COLOR : color;
  const common = {
    stroke,
    strokeWidth: selected ? 3 : 1.5,
    fill: "none",
    vectorEffect: "non-scaling-stroke" as const,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    strokeDasharray: dashed ? "6 4" : undefined,
  };
  switch (entity.type) {
    case "line":
      return <line x1={entity.x1} y1={entity.y1} x2={entity.x2} y2={entity.y2} {...common} />;
    case "rect":
      return <rect x={entity.x} y={entity.y} width={entity.w} height={entity.h} {...common} />;
    case "circle":
      return <circle cx={entity.cx} cy={entity.cy} r={entity.r} {...common} />;
    case "arc": {
      const span = arcSpan(entity);
      if (span >= 360) return <circle cx={entity.cx} cy={entity.cy} r={entity.r} {...common} />;
      const [sx, sy] = arcPoint(entity, entity.start);
      const [ex, ey] = arcPoint(entity, entity.start + span);
      // Sumbu Y grup menghadap atas, jadi sweep 1 berarti berlawanan arah jarum jam.
      return <path d={`M${sx} ${sy} A${entity.r} ${entity.r} 0 ${span > 180 ? 1 : 0} 1 ${ex} ${ey}`} {...common} />;
    }
    case "polyline":
      return entity.closed ? (
        <polygon points={entity.points.map((p) => p.join(",")).join(" ")} {...common} />
      ) : (
        <polyline points={entity.points.map((p) => p.join(",")).join(" ")} {...common} />
      );
    case "wall":
      return (
        <polygon
          points={wallCorners(entity).map((p) => p.join(",")).join(" ")}
          {...common}
          fill={stroke}
          fillOpacity={0.3}
        />
      );
    case "text":
      return (
        <text
          transform={`translate(${entity.x} ${entity.y}) scale(${entity.height / 100} ${-entity.height / 100})`}
          fontSize={100}
          fontFamily="sans-serif"
          fill={stroke}
        >
          {entity.text}
        </text>
      );
    case "dim": {
      const { p1, p2, a, b, label, rotation, length } = dimGeometry(entity);
      const tick = 5 / scale;
      const textHeight = 12 / scale;
      return (
        <g {...common}>
          <line x1={p1[0]} y1={p1[1]} x2={a[0]} y2={a[1]} />
          <line x1={p2[0]} y1={p2[1]} x2={b[0]} y2={b[1]} />
          <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
          <line x1={a[0] - tick} y1={a[1] - tick} x2={a[0] + tick} y2={a[1] + tick} />
          <line x1={b[0] - tick} y1={b[1] - tick} x2={b[0] + tick} y2={b[1] + tick} />
          <text
            transform={`translate(${label[0]} ${label[1]}) rotate(${rotation}) scale(${textHeight / 100} ${-textHeight / 100})`}
            fontSize={100}
            fontFamily="sans-serif"
            textAnchor="middle"
            y={-30}
            fill={stroke}
            stroke="none"
          >
            {lengthText(length, unit)}
          </text>
        </g>
      );
    }
  }
}

const typing = (target: EventTarget | null) =>
  !!(target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable], [role="tablist"]');

export default function CadCanvas({ sketch, tool, selected, settings, fitRequest, onSelect, onCreate, onMove, onCancel }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 800, h: 600 });
  // null: ikuti pemusatan otomatis sampai pengguna menggeser atau memperbesar.
  const [manual, setManual] = useState<View | null>(null);
  const [seenFit, setSeenFit] = useState(fitRequest);
  const [seenTool, setSeenTool] = useState(tool);
  const [points, setPoints] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [shift, setShift] = useState<[number, number] | null>(null);
  /** Objek yang sedang diseret; dipakai untuk menampilkan pergeseran sementara. */
  const [dragging, setDragging] = useState<string[]>([]);
  const pan = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const drag = useRef<{ ids: string[]; origin: Point; moved: boolean; hit: string } | null>(null);
  const space = useRef(false);

  if (seenFit !== fitRequest) {
    setSeenFit(fitRequest);
    setManual(null);
  }
  if (seenTool !== tool) {
    setSeenTool(tool);
    setPoints([]);
  }

  const view = manual ?? fitView(sketch, size);
  const { scale } = view;
  const hidden = new Set(sketch.layers.filter((l) => !l.visible).map((l) => l.name));
  const visible = sketch.entities.filter((e) => !hidden.has(e.layer));
  const layerColor = (entity: Entity) => entity.color ?? sketch.layers.find((l) => l.name === entity.layer)?.color ?? "#e4e4e7";

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ w: width, h: height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const toWorld = (clientX: number, clientY: number, current = view): Point => {
    const rect = containerRef.current!.getBoundingClientRect();
    return [
      (clientX - rect.left - size.w / 2) / current.scale + current.cx,
      current.cy - (clientY - rect.top - size.h / 2) / current.scale,
    ];
  };

  // Zoom dengan roda di sekitar kursor. Perlu listener non-pasif agar halaman tidak ikut bergulir.
  const zoomRef = useRef<(event: WheelEvent) => void>(() => {});
  useEffect(() => {
    zoomRef.current = (event) => {
      const current = manual ?? fitView(sketch, size);
      const at = toWorld(event.clientX, event.clientY, current);
      const next = Math.min(1e5, Math.max(1e-5, current.scale * Math.exp(-event.deltaY * 0.0015)));
      const rect = containerRef.current!.getBoundingClientRect();
      setManual({
        scale: next,
        cx: at[0] - (event.clientX - rect.left - size.w / 2) / next,
        cy: at[1] + (event.clientY - rect.top - size.h / 2) / next,
      });
    };
  });
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const listen = (event: WheelEvent) => {
      event.preventDefault();
      zoomRef.current(event);
    };
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, []);

  const zoomBy = (factor: number) => setManual({ ...view, scale: Math.min(1e5, Math.max(1e-5, view.scale * factor)) });

  /** Titik dunia untuk sebuah kejadian, setelah snap ke ujung objek atau kisi, dan ortogonal bila Shift ditahan. */
  const resolve = (event: { clientX: number; clientY: number; shiftKey: boolean }): Point => {
    const raw = toWorld(event.clientX, event.clientY);
    let point: Point | null = null;
    if (settings.snap) {
      let best = SNAP_PIXELS / scale;
      const candidates = [...visible.flatMap(snapTargets), ...points];
      for (const target of candidates) {
        const d = dist(raw, target);
        if (d < best) {
          best = d;
          point = target;
        }
      }
    }
    point ??= settings.snap
      ? [clean(Math.round(raw[0] / settings.grid) * settings.grid), clean(Math.round(raw[1] / settings.grid) * settings.grid)]
      : [clean(raw[0]), clean(raw[1])];
    const last = points.at(-1);
    if (event.shiftKey && last && tool !== "select" && tool !== "text") {
      point = Math.abs(point[0] - last[0]) >= Math.abs(point[1] - last[1]) ? [point[0], last[1]] : [last[0], point[1]];
    }
    return point;
  };

  const pick = (world: Point): string | null => {
    const tolerance = PICK_PIXELS / scale;
    let best: string | null = null;
    let bestDistance = tolerance;
    for (const entity of visible) {
      const d = hitDistance(entity, world);
      if (d <= bestDistance) {
        best = entity.id;
        bestDistance = d;
      }
    }
    return best;
  };

  const finishPolyline = (closed: boolean) => {
    const unique = points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > 0);
    const entity = buildEntity("polyline", unique, settings, 0);
    if (entity && entity.type === "polyline" && unique.length >= (closed ? 3 : 2)) {
      onCreate([{ ...entity, closed }]);
    }
    setPoints([]);
  };

  const click = (point: Point) => {
    if (tool === "text") {
      const text = window.prompt("Teks:")?.trim();
      if (text) {
        const height = Number((18 / scale).toPrecision(2));
        onCreate([{ type: "text", layer: settings.layer, x: point[0], y: point[1], text: text.slice(0, 200), height }]);
      }
      return;
    }
    const next = [...points, point];
    if (tool === "polyline") {
      setPoints(next);
      return;
    }
    const needed = NEEDED[tool];
    if (!needed || next.length < needed) {
      setPoints(next);
      return;
    }
    const entity = buildEntity(tool, next, settings, Number((28 / scale).toPrecision(2)));
    if (entity) onCreate([entity]);
    // Garis dan dinding bersambung: ujung terakhir menjadi awal bentuk berikutnya.
    setPoints(entity && (tool === "line" || tool === "wall") ? [point] : []);
  };

  // Pintasan yang berkaitan dengan menggambar: Escape, Enter, C, dan spasi untuk menggeser.
  const keyRef = useRef<(event: KeyboardEvent, down: boolean) => void>(() => {});
  useEffect(() => {
    keyRef.current = (event, down) => {
      if (typing(event.target)) return;
      if (event.key === " ") {
        space.current = down;
        if (down) event.preventDefault();
        return;
      }
      if (!down) return;
      if (event.key === "Escape") {
        if (points.length > 0) setPoints([]);
        else onCancel();
      } else if (event.key === "Enter" && tool === "polyline" && points.length > 0) {
        finishPolyline(false);
        event.preventDefault();
      } else if (event.key.toLowerCase() === "c" && tool === "polyline" && points.length >= 3 && !event.metaKey && !event.ctrlKey) {
        finishPolyline(true);
        event.preventDefault();
      }
    };
  });
  useEffect(() => {
    const down = (event: KeyboardEvent) => keyRef.current(event, true);
    const up = (event: KeyboardEvent) => keyRef.current(event, false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  const onPointerDown = (event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    // Begitu pengguna berinteraksi, tampilan dikunci agar gambar tidak bergeser tiap objek bertambah.
    if (!manual) setManual(view);
    const panning = event.button === 1 || event.button === 2 || space.current;
    if (panning) {
      pan.current = { x: event.clientX, y: event.clientY, view, moved: false };
      return;
    }
    if (event.button !== 0) return;
    if (tool !== "select") {
      click(resolve(event));
      return;
    }
    const world = toWorld(event.clientX, event.clientY);
    const hit = pick(world);
    if (!hit) {
      pan.current = { x: event.clientX, y: event.clientY, view, moved: false };
      return;
    }
    if (event.shiftKey) {
      onSelect(selected.includes(hit) ? selected.filter((id) => id !== hit) : [...selected, hit]);
      return;
    }
    const ids = selected.includes(hit) ? selected : [hit];
    if (!selected.includes(hit)) onSelect(ids);
    drag.current = { ids, origin: world, moved: false, hit };
    setDragging(ids);
  };

  const onPointerMove = (event: React.PointerEvent) => {
    if (pan.current) {
      const { x, y, view: start } = pan.current;
      const [dx, dy] = [event.clientX - x, event.clientY - y];
      if (Math.hypot(dx, dy) > 3) pan.current.moved = true;
      setManual({ ...start, cx: start.cx - dx / start.scale, cy: start.cy + dy / start.scale });
      return;
    }
    if (drag.current) {
      const world = toWorld(event.clientX, event.clientY);
      const grid = settings.snap ? settings.grid : 0;
      const delta = (value: number) => clean(grid ? Math.round(value / grid) * grid : value);
      const [dx, dy] = [delta(world[0] - drag.current.origin[0]), delta(world[1] - drag.current.origin[1])];
      if (dx !== 0 || dy !== 0) drag.current.moved = true;
      setShift([dx, dy]);
      return;
    }
    setCursor(tool === "select" ? toWorld(event.clientX, event.clientY) : resolve(event));
  };

  const onPointerUp = () => {
    if (pan.current) {
      // Klik di area kosong (tanpa menggeser) membatalkan pilihan.
      if (!pan.current.moved && tool === "select" && !space.current) onSelect([]);
      pan.current = null;
    }
    if (drag.current) {
      const { ids, moved, hit } = drag.current;
      if (moved && shift) onMove(ids, shift[0], shift[1]);
      else if (!moved && ids.length > 1) onSelect([hit]);
      drag.current = null;
      setShift(null);
      setDragging([]);
    }
  };

  const preview = cursor && tool !== "select" && tool !== "text" ? [...points, cursor] : [];
  const ghost = preview.length > 0 ? buildEntity(tool, preview, settings, Number((28 / scale).toPrecision(2))) : null;
  const last = points.at(-1);
  const originX = size.w / 2 - view.cx * scale;
  const originY = size.h / 2 + view.cy * scale;
  const gridPixels = settings.grid * scale;
  const unit = sketch.unit;

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#15171c]">
      <svg
        className={`absolute inset-0 size-full touch-none select-none ${tool === "select" ? "cursor-default" : "cursor-crosshair"}`}
        role="img"
        aria-label="Kanvas sketsa CAD"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setCursor(null)}
        onDoubleClick={() => {
          if (tool === "polyline") finishPolyline(false);
          else if (tool === "line" || tool === "wall") setPoints([]);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (points.length > 0) {
            if (tool === "polyline") finishPolyline(false);
            else setPoints([]);
          }
        }}
      >
        {gridPixels >= 6 && (
          <>
            <defs>
              <pattern id="cad-grid" x={originX} y={originY} width={gridPixels} height={gridPixels} patternUnits="userSpaceOnUse">
                <circle cx={0} cy={0} r={1} fill="#52525b" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#cad-grid)" />
          </>
        )}
        <g transform={`translate(${originX} ${originY}) scale(${scale} ${-scale})`}>
          <line x1={-1e7} y1={0} x2={1e7} y2={0} stroke="#ef444466" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <line x1={0} y1={-1e7} x2={0} y2={1e7} stroke="#22c55e66" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {visible.map((entity) => {
            const moving = shift && dragging.includes(entity.id);
            return (
              <g key={entity.id} transform={moving ? `translate(${shift[0]} ${shift[1]})` : undefined}>
                <Shape entity={entity} color={layerColor(entity)} selected={selected.includes(entity.id)} scale={scale} unit={unit} />
              </g>
            );
          })}
          {last && cursor && tool !== "select" && (
            <line x1={last[0]} y1={last[1]} x2={cursor[0]} y2={cursor[1]} stroke="#a1a1aa" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          )}
          {tool === "polyline" && points.length > 1 && (
            <polyline points={points.map((p) => p.join(",")).join(" ")} fill="none" stroke="#a1a1aa" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          )}
          {ghost && (
            <Shape entity={{ ...ghost, id: "ghost" } as Entity} color="#a5b4fc" selected={false} scale={scale} unit={unit} dashed />
          )}
          {points.map((p, i) => (
            <circle key={i} cx={p[0]} cy={p[1]} r={3 / scale} fill="#a5b4fc" />
          ))}
        </g>
      </svg>

      <p className="pointer-events-none absolute top-2 left-2 rounded bg-black/70 px-2 py-1 font-mono text-xs text-zinc-200">
        {cursor ? `X ${Number(cursor[0].toFixed(2))}  Y ${Number(cursor[1].toFixed(2))} ${unit}` : `Satuan: ${unit}`}
        {last && cursor && ` · panjang ${lengthText(dist(last, cursor), unit)} · ${Number(degrees(last, cursor).toFixed(1))}°`}
      </p>

      <ViewControls
        hint={
          tool === "select"
            ? "Klik pilih (Shift tambah), seret pindah, seret kosong untuk geser, roda untuk zoom"
            : tool === "polyline"
              ? "Klik tiap titik. Enter atau klik ganda selesai, C menutup bentuk, Esc batal, Shift lurus"
              : tool === "text"
                ? "Klik untuk menaruh teks"
                : "Klik titik demi titik. Shift menahan lurus, Esc batal, klik kanan akhiri"
        }
      >
        <ViewButton label="Perkecil" onClick={() => zoomBy(1 / 1.4)}>
          −
        </ViewButton>
        <ViewButton label="Perbesar" onClick={() => zoomBy(1.4)}>
          +
        </ViewButton>
        <ViewButton label="Pusatkan tampilan" onClick={() => setManual(null)}>
          ⤢
        </ViewButton>
      </ViewControls>
    </div>
  );
}
