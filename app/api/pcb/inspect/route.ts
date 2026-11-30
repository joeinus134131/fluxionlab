import { z } from "zod";
import { aiRoute } from "@/lib/ai-route";
import { attachmentsSchema } from "@/lib/attachments";
import { applyBomFields } from "@/lib/bom";
import { guard } from "@/lib/guard";
import { HttpError, MAX_AI_BODY_BYTES, readBody } from "@/lib/http";
import { inspectDesign, inspectPhotos, suggestBomParts } from "@/lib/inspection-ai";
import { MAX_INSPECTION_PHOTOS } from "@/lib/inspection";
import { replaceSource } from "@/lib/inspection-store";
import { applyBoardOperation, getBoardState } from "@/lib/pcb-store";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Inspeksi dan saran BOM bukan percakapan, jadi tidak masuk riwayat chat.
const model = {
  provider: z.enum(["claude", "compatible"]),
  model: z.string().max(100).default(""),
};
const notes = z.string().trim().max(1000).default("");

const bodySchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("photo"),
    photos: attachmentsSchema.refine((list) => list.length > 0 && list.length <= MAX_INSPECTION_PHOTOS, {
      message: `Unggah 1 sampai ${MAX_INSPECTION_PHOTOS} foto.`,
    }),
    notes,
    /** Kirim komponen dan net desain di layar sebagai pembanding. */
    compare: z.boolean().default(false),
    ...model,
  }),
  z.object({ mode: z.literal("design"), notes, ...model }),
  z.object({ mode: z.literal("bom"), ...model }),
]);

export async function POST(request: Request) {
  return (
    guard(request) ??
    aiRoute(async () => {
      const body = await readBody(request, bodySchema, MAX_AI_BODY_BYTES);
      const before = getBoardState();
      const base = { provider: body.provider, model: body.model, signal: request.signal };

      if (body.mode === "photo") {
        const result = await inspectPhotos({
          ...base,
          photos: body.photos,
          notes: body.notes,
          board: body.compare ? before.board : null,
        });
        return { inspection: replaceSource("photo", result.verdict, result.summary, result.findings) };
      }

      if (before.board.components.length === 0) throw new HttpError(400, "Belum ada desain untuk diperiksa.");

      if (body.mode === "design") {
        const result = await inspectDesign({ ...base, board: before.board, notes: body.notes });
        return { inspection: replaceSource("design", result.verdict, result.summary, result.findings) };
      }

      const suggestions = await suggestBomParts({ ...base, board: before.board });
      // Jangan menimpa perubahan yang masuk selama AI bekerja.
      if (getBoardState().version !== before.version) {
        throw new HttpError(409, "Papan berubah saat AI bekerja, saran tidak diterapkan. Coba lagi.");
      }
      if (suggestions.length === 0) return { ...before, filled: 0 };
      let board = before.board;
      for (const { refs, mpn, description } of suggestions) {
        const first = board.components.find((c) => c.ref === refs[0]);
        board = applyBomFields(board, refs, {
          ...(mpn ? { mpn } : { mpn: first?.mpn ?? "" }),
          ...(description ? { description } : { description: first?.description ?? "" }),
          price: first?.price ?? null,
        });
      }
      return { ...applyBoardOperation({ op: "replace", board }), filled: suggestions.length };
    })
  );
}
