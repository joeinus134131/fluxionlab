"use client";

import { useRef, useState } from "react";
import { applyBomFields, bomCsv, bomTotals, buildBom, type BomFields, type BomRow } from "@/lib/bom";
import type { Board, BoardOperation, BoardState } from "@/lib/pcb";
import type { PublicSettings } from "@/lib/settings";
import { postAi } from "../components/ai-call";
import { ModelSelect, useModelChoice } from "../components/model-select";
import { buttonClass, inputClass } from "../components/ui";
import { download } from "../studio/three-utils";

type Props = {
  board: Board;
  fileName: string;
  settings: PublicSettings | null;
  send: (operation: BoardOperation) => void;
  onResult: (state: BoardState) => void;
  onOpenSettings: () => void;
};

function Row({ row, board, send }: { row: BomRow; board: Board; send: Props["send"] }) {
  const save = (fields: Partial<BomFields>) => send({ op: "replace", board: applyBomFields(board, row.refs, fields) });
  return (
    <li className="space-y-1.5 rounded-md border border-current/15 p-2 text-sm">
      <p className="flex items-baseline gap-2">
        <strong className="truncate" title={row.refs.join(", ")}>
          {row.refs.join(", ")}
        </strong>
        <span className="ml-auto shrink-0 text-xs opacity-60">
          {row.quantity} × {row.value} · {row.footprint}
        </span>
      </p>
      <div className="grid grid-cols-[1fr_6rem] gap-2">
        <input
          aria-label={`MPN ${row.refs.join(", ")}`}
          className={inputClass}
          placeholder="MPN (nomor part)"
          maxLength={80}
          defaultValue={row.mpn}
          onBlur={(e) => e.target.value.trim() !== row.mpn && save({ mpn: e.target.value.trim() })}
        />
        <input
          aria-label={`Harga satuan ${row.refs.join(", ")}`}
          className={inputClass}
          type="number"
          min={0}
          step="any"
          placeholder="Harga/unit"
          defaultValue={row.price ?? ""}
          onBlur={(e) => {
            const value = e.target.value.trim() === "" ? null : Number(e.target.value);
            if (value !== row.price && (value === null || (Number.isFinite(value) && value >= 0))) save({ price: value });
          }}
        />
      </div>
      <input
        aria-label={`Deskripsi ${row.refs.join(", ")}`}
        className={inputClass}
        placeholder="Deskripsi pembelian"
        maxLength={200}
        defaultValue={row.description}
        onBlur={(e) => e.target.value.trim() !== row.description && save({ description: e.target.value.trim() })}
      />
    </li>
  );
}

export function BomPanel({ board, fileName, settings, send, onResult, onOpenSettings }: Props) {
  const model = useModelChoice(settings);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const rows = buildBom(board);
  const totals = bomTotals(rows);
  const missing = rows.filter((row) => !row.mpn || !row.description).length;

  const suggest = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setMessage(null);
    try {
      const data = await postAi<BoardState & { filled: number }>(
        "/api/pcb/inspect",
        { mode: "bom", ...model.request },
        controller.signal,
      );
      onResult(data);
      setMessage({
        text: data.filled
          ? `AI mengisi ${data.filled} baris yang kosong. Periksa semuanya sebelum memesan.`
          : "AI tidak punya saran yang yakin untuk baris yang kosong.",
        failed: false,
      });
    } catch (error) {
      setMessage(
        controller.signal.aborted
          ? { text: "Dibatalkan.", failed: false }
          : { text: (error as Error).message || "Gagal menghubungi AI.", failed: true },
      );
    } finally {
      setBusy(false);
    }
  };

  if (rows.length === 0) {
    return <p className="text-sm opacity-60">Belum ada komponen. Buat desain lewat tab AI atau MCP.</p>;
  }

  return (
    <div className="space-y-4">
      <section className="space-y-1">
        <h3 className="text-sm font-semibold">Daftar komponen (BOM)</h3>
        <p className="text-xs opacity-70">
          {totals.parts} komponen, {rows.length} baris. Total biaya {totals.cost}
          {totals.unpriced > 0 ? ` (belum termasuk ${totals.unpriced} baris tanpa harga)` : ""}. Isi MPN, deskripsi, dan
          harga sendiri; perubahan tersimpan saat kolom ditinggalkan dan ikut ekspor CSV serta ZIP Gerber.
        </p>
      </section>

      <ul className="space-y-2">
        {rows.map((row) => (
          <Row key={`${row.refs.join(",")}|${row.mpn}|${row.description}|${row.price}`} row={row} board={board} send={send} />
        ))}
      </ul>

      <div className="flex flex-wrap gap-2">
        <button className={buttonClass} onClick={() => download(bomCsv(board), `${fileName}-bom.csv`, "text/csv")}>
          Unduh BOM (CSV)
        </button>
      </div>

      <section className="space-y-2 rounded-md border border-current/15 p-3">
        <h3 className="text-sm font-semibold">Isi otomatis dengan AI (opsional)</h3>
        <p className="text-xs opacity-70">
          AI menyarankan MPN dan deskripsi hanya untuk kolom yang masih kosong ({missing} baris). Isian Anda tidak
          ditimpa. Nomor part dari AI bisa keliru: cek ke datasheet dan toko sebelum membeli. Memakai model dan kunci dari
          Pengaturan.
        </p>
        <ModelSelect model={model} onOpenSettings={onOpenSettings} />
        <div className="flex gap-2">
          <button className={buttonClass} disabled={busy || missing === 0} onClick={suggest}>
            {busy ? "AI bekerja…" : "Isi saran AI"}
          </button>
          {busy && (
            <button className={buttonClass} onClick={() => abortRef.current?.abort()}>
              Batal
            </button>
          )}
        </div>
        {message && (
          <p role="status" className={`text-sm ${message.failed ? "text-red-500" : "opacity-70"}`}>
            {message.text}
          </p>
        )}
      </section>
    </div>
  );
}
