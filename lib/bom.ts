import { csv } from "./csv";
import type { Board } from "./pcb";

// Daftar komponen (BOM). Isian manual (MPN, deskripsi, harga) disimpan pada komponen papan,
// jadi ikut urungkan/ulangi dan ekspor JSON. Aman dipakai di browser.

export type BomRow = {
  refs: string[];
  value: string;
  footprint: string;
  mpn: string;
  description: string;
  /** Harga satuan; null bila belum diisi. Mata uang bebas, sama untuk semua baris. */
  price: number | null;
  quantity: number;
};

export type BomFields = Pick<BomRow, "mpn" | "description" | "price">;

const SKIPPED = "MOUNTING_HOLE_M3";

/** Komponen dengan nilai, footprint, dan isian BOM yang sama digabung satu baris. */
export function buildBom(board: Board): BomRow[] {
  const groups = new Map<string, BomRow>();
  for (const { ref, value, footprint, mpn = "", description = "", price } of board.components) {
    if (footprint === SKIPPED) continue;
    const key = JSON.stringify([value, footprint, mpn, description, price ?? null]);
    const group = groups.get(key) ?? { refs: [], value, footprint, mpn, description, price: price ?? null, quantity: 0 };
    group.refs.push(ref);
    group.quantity += 1;
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Isi komponen dengan ref tertentu. Nilai kosong menghapus isian. */
export function applyBomFields(board: Board, refs: string[], fields: Partial<BomFields>): Board {
  const targets = new Set(refs);
  return {
    ...board,
    components: board.components.map((component) => {
      if (!targets.has(component.ref)) return component;
      const { mpn, description, price, ...rest } = component;
      const next = { mpn, description, price, ...fields };
      return {
        ...rest,
        ...(next.mpn ? { mpn: next.mpn } : {}),
        ...(next.description ? { description: next.description } : {}),
        ...(next.price === null || next.price === undefined ? {} : { price: next.price }),
      };
    }),
  };
}

const round = (value: number) => Math.round(value * 100) / 100;

export function bomTotals(rows: BomRow[]) {
  const priced = rows.filter((row) => row.price !== null);
  return {
    parts: rows.reduce((sum, row) => sum + row.quantity, 0),
    cost: round(priced.reduce((sum, row) => sum + row.quantity * (row.price ?? 0), 0)),
    /** Baris yang harganya belum diisi, sehingga total biaya belum lengkap. */
    unpriced: rows.length - priced.length,
  };
}

export function bomCsv(board: Board) {
  const rows = buildBom(board);
  return csv([
    ["Referensi", "Nilai", "Footprint", "MPN", "Deskripsi", "Jumlah", "Harga satuan", "Subtotal"],
    ...rows.map((row) => [
      row.refs.join(" "),
      row.value,
      row.footprint,
      row.mpn,
      row.description,
      row.quantity,
      row.price ?? "",
      row.price === null ? "" : round(row.price * row.quantity),
    ]),
  ]);
}
