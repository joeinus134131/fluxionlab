import { z } from "zod";

// Skema PCB, pustaka footprint, geometri, dan pemeriksaan desain.
// Dipakai bersama oleh UI, REST API, AI, dan server MCP.
// Satuan mm. Titik (0,0) di pojok kiri atas papan, X ke kanan, Y ke bawah.

export const MAX_COMPONENTS = 80;
export const MAX_NETS = 150;
export const MAX_BOARD_MM = 150;
export const MAX_VALUE_CHARS = 60;
export const MAX_BOARD_NAME_CHARS = 120;
export const MAX_NOTES_CHARS = 4000;

export type Pad = {
  pin: string;
  x: number;
  y: number;
  w: number;
  h: number;
  round: boolean;
  /** Diameter bor. 0 berarti pad SMD di lapisan atas. */
  drill: number;
  /** false untuk lubang tanpa tembaga (lubang baut). */
  plated: boolean;
};

function smd(pin: number, x: number, y: number, w: number, h: number): Pad {
  return { pin: String(pin), x, y, w, h, round: false, drill: 0, plated: true };
}

/** Pad tembus lubang. Pin 1 dibuat kotak sebagai penanda orientasi. */
function tht(pin: number, x: number, y: number, size: number, drill: number): Pad {
  return { pin: String(pin), x, y, w: size, h: size, round: pin !== 1, drill, plated: true };
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const inline = (count: number, size: number, drill: number) =>
  range(count).map((i) => tht(i + 1, (i - (count - 1) / 2) * 2.54, 0, size, drill));
const chip = (offset: number, w: number, h: number) => [smd(1, -offset, 0, w, h), smd(2, offset, 0, w, h)];

const FIXED: Record<string, () => Pad[]> = {
  "0603": () => chip(0.8, 0.9, 0.95),
  "0805": () => chip(0.95, 1.0, 1.3),
  "1206": () => chip(1.5, 1.15, 1.8),
  AXIAL: () => [tht(1, -5.08, 0, 1.8, 0.9), tht(2, 5.08, 0, 1.8, 0.9)],
  RADIAL: () => [tht(1, -1.27, 0, 1.6, 0.8), tht(2, 1.27, 0, 1.6, 0.8)],
  LED_5MM: () => [tht(1, -1.27, 0, 1.7, 0.9), tht(2, 1.27, 0, 1.7, 0.9)],
  TO92: () => inline(3, 1.7, 0.8),
  TO220: () => inline(3, 1.9, 1.1),
  SOT23: () => [smd(1, -0.95, 1.1, 0.6, 0.9), smd(2, 0.95, 1.1, 0.6, 0.9), smd(3, 0, -1.1, 0.6, 0.9)],
  SOT223: () => [
    smd(1, -2.3, 3.15, 1.2, 2.2),
    smd(2, 0, 3.15, 1.2, 2.2),
    smd(3, 2.3, 3.15, 1.2, 2.2),
    smd(4, 0, -3.15, 3.6, 2.2),
  ],
  TACT_6MM: () => [
    tht(1, -3.25, -2.25, 2, 1.1),
    tht(2, 3.25, -2.25, 2, 1.1),
    tht(3, -3.25, 2.25, 2, 1.1),
    tht(4, 3.25, 2.25, 2, 1.1),
  ],
  // Modul siap colok. Pad adalah lubang untuk header; ukuran badan ada di MODULE_OUTLINES.
  ARDUINO_NANO: () => dualRow(30, 2.54, 7.62, (pin, x, y) => tht(pin, x, y, 1.7, 1.0)),
  DFPLAYER_MINI: () => dualRow(16, 2.54, 8.89, (pin, x, y) => tht(pin, x, y, 1.7, 1.0)),
  RTC_DS3231: () => inline(6, 1.7, 1.0).map((pad) => ({ ...pad, x: 0, y: pad.x })),
  MOUNTING_HOLE_M3: () => [{ pin: "", x: 0, y: 0, w: 3.2, h: 3.2, round: true, drill: 3.2, plated: false }],
};

/**
 * Batas badan modul pada rotasi 0, relatif terhadap x,y komponen. Badan modul lebih besar
 * daripada barisan pinnya, jadi ikut dihitung saat cek tabrakan. Ukurannya nominal dan
 * bisa berbeda antar merek.
 */
export const MODULE_OUTLINES: Record<string, Box> = {
  ARDUINO_NANO: { x1: -9.25, y1: -22.5, x2: 9.25, y2: 22.5 },
  DFPLAYER_MINI: { x1: -10.5, y1: -10.5, x2: 10.5, y2: 10.5 },
  RTC_DS3231: { x1: -1.5, y1: -11, x2: 36.5, y2: 11 },
};

/** Dua baris, pin 1 di kiri atas, bernomor turun di kiri lalu naik di kanan. */
function dualRow(count: number, pitch: number, halfSpan: number, make: (pin: number, x: number, y: number) => Pad) {
  const half = count / 2;
  return range(count).map((i) => {
    const left = i < half;
    const row = left ? i : count - 1 - i;
    return make(i + 1, left ? -halfSpan : halfSpan, (row - (half - 1) / 2) * pitch);
  });
}

export const FOOTPRINT_GUIDE = `Footprints (use these exact strings):
- 0603, 0805, 1206: SMD 2-pin chip for resistor, capacitor, LED. For LED and diode, pin 1 = cathode, pin 2 = anode. For polarized capacitor, pin 1 = positive.
- AXIAL: through-hole resistor or diode, 10.16 mm pitch (diode pin 1 = cathode).
- RADIAL: through-hole capacitor, 2.54 mm pitch (pin 1 = positive).
- LED_5MM: through-hole LED, pin 1 = cathode, pin 2 = anode.
- TO92, TO220: 3 pins in a row. Pin order depends on the exact part; follow its datasheet.
- SOT23: 3 pins (pins 1 and 2 on one side, pin 3 opposite). SOT223: pins 1,2,3 plus tab pin 4.
- DIP-4 to DIP-40 (even count), SOIC-8 to SOIC-28 (even count): standard IC numbering.
- PINHEADER-1 to PINHEADER-40: single row, 2.54 mm pitch, pin 1 at the top at rotation 0. Use for connectors, power input, and plug-in modules.
- TACT_6MM: push button. Pins 1-2 are internally connected, pins 3-4 are internally connected; pressing joins the two pairs.
- MOUNTING_HOLE_M3: 3.2 mm screw hole, no pins.

Plug-in modules. Use these instead of pin headers when the module itself sits on this board. Their outline covers the whole module body, so no other component may be placed inside it.
- ARDUINO_NANO: 18.5 x 45 mm at rotation 0, two rows of 15 pins 15.24 mm apart. At rotation 0 the USB port is at the bottom (use rotation 180 for USB at the top). Pins: 1 D1/TX, 2 D0/RX, 3 RST, 4 GND, 5 D2, 6 D3, 7 D4, 8 D5, 9 D6, 10 D7, 11 D8, 12 D9, 13 D10, 14 D11, 15 D12, 16 D13, 17 3V3, 18 AREF, 19 A0, 20 A1, 21 A2, 22 A3, 23 A4/SDA, 24 A5/SCL, 25 A6, 26 A7, 27 5V, 28 RST, 29 GND, 30 VIN.
- DFPLAYER_MINI: 21 x 21 mm, two rows of 8 pins 17.78 mm apart. At rotation 0 the SD card slot is at the top. Pins: 1 VCC, 2 RX, 3 TX, 4 DAC_R, 5 DAC_L, 6 SPK_2, 7 GND, 8 SPK_1, 9 IO1, 10 GND, 11 IO2, 12 ADKEY1, 13 ADKEY2, 14 USB+, 15 USB-, 16 BUSY.
- RTC_DS3231: ZS-042 style module plugged in by its 6-pin side. x,y is the center of the pin row, NOT of the body: at rotation 0 the row is vertical and the 38 x 22 mm body extends toward +X (rotation 90: toward +Y, 180: toward -X, 270: toward -Y). Pins: 1 32K, 2 SQW, 3 SCL, 4 SDA, 5 VCC, 6 GND. If the user has a different RTC module or wires it with a cable, use a PINHEADER instead.
When replacing pin headers with a module, remove those headers and move every net pin to the matching module pin number by signal name.`;

/** Pad dari sebuah footprint pada rotasi 0, atau null bila nama tidak dikenal. */
export function footprintPads(name: string): Pad[] | null {
  if (Object.hasOwn(FIXED, name)) return FIXED[name]();
  const match = /^(DIP|SOIC|PINHEADER)-([1-9]\d?)$/.exec(name);
  if (!match) return null;
  const count = Number(match[2]);
  if (match[1] === "PINHEADER") {
    if (count > 40) return null;
    return range(count).map((i) => tht(i + 1, 0, (i - (count - 1) / 2) * 2.54, 1.7, 1.0));
  }
  if (count % 2 !== 0) return null;
  if (match[1] === "DIP") {
    if (count < 4 || count > 40) return null;
    return dualRow(count, 2.54, count >= 32 ? 7.62 : 3.81, (pin, x, y) => tht(pin, x, y, 1.6, 0.8));
  }
  if (count < 8 || count > 28) return null;
  return dualRow(count, 1.27, 2.7, (pin, x, y) => smd(pin, x, y, 1.5, 0.6));
}

const coord = z.number().min(-50).max(MAX_BOARD_MM + 50);

export const componentSchema = z.object({
  ref: z.string().regex(/^[A-Za-z]{1,4}[0-9]{1,3}$/, "Gunakan format seperti R1 atau U2"),
  value: z.string().max(MAX_VALUE_CHARS),
  footprint: z.string().refine((name) => footprintPads(name) !== null, "Footprint tidak dikenal"),
  x: coord,
  y: coord,
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
});

export const netSchema = z.object({
  name: z.string().min(1).max(40),
  pins: z.array(z.string().max(12)).max(80).describe('Format "REF.PIN", contoh "R1.2"'),
  width: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe("Lebar jalur net ini dalam mm. 0 atau kosong berarti memakai trackWidth papan."),
});

export const boardSchema = z.object({
  name: z.string().min(1).max(MAX_BOARD_NAME_CHARS),
  width: z.number().min(10).max(MAX_BOARD_MM),
  height: z.number().min(10).max(MAX_BOARD_MM),
  trackWidth: z.number().min(0.2).max(1),
  components: z.array(componentSchema).max(MAX_COMPONENTS),
  nets: z.array(netSchema).max(MAX_NETS),
  notes: z.string().max(MAX_NOTES_CHARS),
});

export const boardOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("replace"), board: boardSchema }),
  z.object({
    op: z.literal("move"),
    ref: z.string(),
    x: coord,
    y: coord,
    rotation: componentSchema.shape.rotation,
  }),
  z.object({ op: z.literal("remove"), ref: z.string() }),
  z.object({
    op: z.literal("rules"),
    rules: boardSchema.pick({ name: true, width: true, height: true, trackWidth: true }).partial(),
  }),
  z.object({ op: z.literal("undo") }),
  z.object({ op: z.literal("redo") }),
]);

export type Board = z.infer<typeof boardSchema>;
export type Component = z.infer<typeof componentSchema>;
export type BoardOperation = z.infer<typeof boardOperationSchema>;
export type BoardState = { version: number; board: Board };

export const EMPTY_BOARD: Board = {
  name: "Papan baru",
  width: 50,
  height: 40,
  trackWidth: 0.25,
  components: [],
  nets: [],
  notes: "",
};

/** Lebar jalur sebuah net, tidak pernah lebih kecil dari lebar dasar papan. Dibulatkan ke atas per 0,05 mm. */
export const netWidth = (board: Board, net: { width?: number }) =>
  Math.max(board.trackWidth, Math.ceil((net.width ?? 0) * 20 - 1e-9) / 20);

export type PlacedPad = Pad & { ref: string; /** "R1.2" */ id: string };

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Putar titik sebesar rotasi komponen (searah jarum jam pada koordinat papan). */
function turn(x: number, y: number, rotation: number): [number, number] {
  for (let angle = 0; angle < rotation; angle += 90) [x, y] = [-y, x];
  return [x, y];
}

/** Pad satu komponen dalam koordinat papan. */
export function placedPads(component: Component): PlacedPad[] {
  return (footprintPads(component.footprint) ?? []).map((pad) => {
    const [x, y] = turn(pad.x, pad.y, component.rotation);
    const [w, h] = component.rotation % 180 === 0 ? [pad.w, pad.h] : [pad.h, pad.w];
    return {
      ...pad,
      x: round(component.x + x),
      y: round(component.y + y),
      w,
      h,
      ref: component.ref,
      id: `${component.ref}.${pad.pin}`,
    };
  });
}

export type Box = { x1: number; y1: number; x2: number; y2: number };

/** Badan modul, atau kotak pembatas pad ditambah 0,25 mm. Dipakai untuk silkscreen dan cek tabrakan. */
export function courtyard(component: Component): Box {
  if (Object.hasOwn(MODULE_OUTLINES, component.footprint)) {
    const outline = MODULE_OUTLINES[component.footprint];
    const [ax, ay] = turn(outline.x1, outline.y1, component.rotation);
    const [bx, by] = turn(outline.x2, outline.y2, component.rotation);
    return {
      x1: round(component.x + Math.min(ax, bx)),
      y1: round(component.y + Math.min(ay, by)),
      x2: round(component.x + Math.max(ax, bx)),
      y2: round(component.y + Math.max(ay, by)),
    };
  }
  const pads = placedPads(component);
  const margin = 0.25;
  return {
    x1: round(Math.min(...pads.map((p) => p.x - p.w / 2)) - margin),
    y1: round(Math.min(...pads.map((p) => p.y - p.h / 2)) - margin),
    x2: round(Math.max(...pads.map((p) => p.x + p.w / 2)) + margin),
    y2: round(Math.max(...pads.map((p) => p.y + p.h / 2)) + margin),
  };
}

export type Issue = { level: "error" | "warning"; message: string };

/** Pemeriksaan tata letak dan netlist. Bukan pemeriksaan kebenaran rangkaian. */
export function checkBoard(board: Board): Issue[] {
  const issues: Issue[] = [];
  const error = (message: string) => issues.push({ level: "error", message });
  const warning = (message: string) => issues.push({ level: "warning", message });

  const pins = new Set<string>();
  const refs = new Set<string>();
  for (const component of board.components) {
    if (refs.has(component.ref)) error(`Referensi ${component.ref} dipakai lebih dari sekali.`);
    refs.add(component.ref);
    for (const pad of placedPads(component)) if (pad.pin) pins.add(pad.id);
  }

  const boxes = board.components.map((component) => ({ ref: component.ref, ...courtyard(component) }));
  for (const [i, a] of boxes.entries()) {
    if (a.x1 < 0 || a.y1 < 0 || a.x2 > board.width || a.y2 > board.height) {
      error(`${a.ref} keluar dari tepi papan.`);
    }
    for (const b of boxes.slice(i + 1)) {
      if (a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2) error(`${a.ref} bertabrakan dengan ${b.ref}.`);
    }
  }

  const netOfPin = new Map<string, string>();
  const names = new Set<string>();
  for (const net of board.nets) {
    if (names.has(net.name)) error(`Nama net ${net.name} ganda.`);
    names.add(net.name);
    if (new Set(net.pins).size < 2) warning(`Net ${net.name} hanya punya satu pin.`);
    for (const pin of new Set(net.pins)) {
      if (!pins.has(pin)) error(`Net ${net.name}: pin ${pin} tidak ada.`);
      const other = netOfPin.get(pin);
      if (other) error(`Pin ${pin} ada di dua net: ${other} dan ${net.name}.`);
      netOfPin.set(pin, net.name);
    }
  }
  if (board.nets.length > 0) {
    const wired = new Set([...netOfPin.keys()].map((pin) => pin.split(".")[0]));
    for (const component of board.components) {
      if (component.footprint !== "MOUNTING_HOLE_M3" && !wired.has(component.ref)) {
        warning(`${component.ref} tidak tersambung ke net mana pun.`);
      }
    }
  }
  return issues;
}
