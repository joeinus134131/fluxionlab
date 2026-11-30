import assert from "node:assert/strict";
import { test } from "node:test";
import { applyBomFields, bomCsv, bomTotals, buildBom } from "@/lib/bom";
import { productionFiles } from "@/lib/pcb-export";
import { routeBoard } from "@/lib/pcb-router";
import { boardSchema } from "@/lib/pcb";
import { blinker, enterTemporaryDirectory, part } from "./helpers";

enterTemporaryDirectory();
const { carryParts } = await import("@/lib/pcb-ai");

test("BOM menggabungkan komponen yang sama dan melewati lubang baut", () => {
  const board = {
    ...blinker,
    components: [part("R1", "0805", 5, 5), part("R2", "0805", 15, 5), part("R3", "0603", 25, 5), part("H1", "MOUNTING_HOLE_M3", 5, 30)],
  };
  const rows = buildBom({ ...board, components: board.components.map((c) => ({ ...c, value: c.footprint === "0805" ? "10k" : "1k" })) });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].refs, ["R1", "R2"]);
  assert.equal(rows[0].quantity, 2);
  assert.ok(!rows.some((row) => row.refs.includes("H1")));
});

test("isian manual memisahkan baris, bisa dihapus, dan lolos skema", () => {
  const board = { ...blinker, components: [part("R1", "0805", 5, 5), part("R2", "0805", 15, 5)] };
  const filled = applyBomFields(board, ["R1"], { mpn: "RC0805FR-0710KL", price: 0.02 });
  assert.equal(boardSchema.safeParse(filled).success, true);
  assert.equal(buildBom(filled).length, 2);
  const merged = applyBomFields(filled, ["R2"], { mpn: "RC0805FR-0710KL", price: 0.02 });
  assert.equal(buildBom(merged).length, 1);
  assert.equal(buildBom(merged)[0].quantity, 2);
  const cleared = applyBomFields(merged, ["R1", "R2"], { mpn: "", price: null });
  assert.ok(cleared.components.every((c) => c.mpn === undefined && c.price === undefined));
});

test("total biaya hanya menghitung baris yang berharga dan melaporkan sisanya", () => {
  const board = {
    ...blinker,
    components: [
      { ...part("R1", "0805", 5, 5), price: 0.1 },
      { ...part("R2", "0805", 15, 5), price: 0.1 },
      part("C1", "0603", 25, 5),
    ],
  };
  const totals = bomTotals(buildBom(board));
  assert.deepEqual(totals, { parts: 3, cost: 0.2, unpriced: 1 });
});

test("CSV BOM memuat MPN dan harga serta menetralkan rumus", () => {
  const board = {
    ...blinker,
    components: [{ ...part("U1", "DIP-8", 20, 20), value: "NE555", mpn: "=cmd|' /C calc'!A0", description: "Timer, DIP", price: 0.5 }],
  };
  const text = bomCsv(board);
  assert.match(text.split("\n")[0], /^Referensi,Nilai,Footprint,MPN,Deskripsi,Jumlah,Harga satuan,Subtotal$/);
  assert.match(text, /'=cmd/);
  assert.match(text, /"Timer, DIP",1,0.5,0.5/);
  assert.equal(productionFiles(board, routeBoard(board))["bom.csv"], text);
});

test("isian BOM tetap ada setelah AI merancang ulang komponen yang sama", () => {
  const before = { ...blinker, components: [{ ...part("R1", "0805", 5, 5), mpn: "ABC", price: 1 }, part("R2", "0805", 15, 5)] };
  const aiResult = { ...before, components: [part("R1", "0805", 8, 8), { ...part("R2", "1206", 15, 5) }] };
  const carried = carryParts(before, aiResult);
  assert.equal(carried.components[0].mpn, "ABC");
  assert.equal(carried.components[0].x, 8);
  const changed = carryParts({ ...before, components: [{ ...part("R2", "0805", 15, 5), mpn: "X" }] }, aiResult);
  assert.equal(changed.components[1].mpn, undefined, "footprint berubah, isian tidak ikut");
});
