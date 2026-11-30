import { z } from "zod";
import { aiRoute } from "@/lib/ai-route";
import { attachmentsSchema, DEFAULT_ATTACHMENT_PROMPT } from "@/lib/attachments";
import { activeConversationId, conversationHistory, recordExchange } from "@/lib/conversation-store";
import { guard } from "@/lib/guard";
import { HttpError, MAX_AI_BODY_BYTES, readBody } from "@/lib/http";
import { generateSketch } from "@/lib/sketch-ai";
import { applySketchOperation, getSketchState } from "@/lib/sketch-store";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const bodySchema = z
  .object({
    prompt: z.string().trim().max(4000),
    attachments: attachmentsSchema,
    provider: z.enum(["claude", "compatible"]),
    model: z.string().max(100).default(""),
    /** Percakapan yang sedang dilihat pengirim. Kosong berarti percakapan aktif. */
    conversationId: z.string().max(64).optional(),
  })
  .refine((body) => body.prompt || body.attachments.length > 0, "Tulis permintaan atau lampirkan file.");

export async function POST(request: Request) {
  return (
    guard(request) ??
    aiRoute(async () => {
      const body = await readBody(request, bodySchema, MAX_AI_BODY_BYTES);
      const conversationId = activeConversationId("sketch");
      if (body.conversationId && body.conversationId !== conversationId) {
        throw new HttpError(409, "Percakapan aktif sudah berganti. Muat ulang lalu kirim lagi.");
      }
      const before = getSketchState();
      const prompt = body.prompt || DEFAULT_ATTACHMENT_PROMPT;
      const sketch = await generateSketch({
        ...body,
        prompt,
        history: conversationHistory("sketch", conversationId, body.attachments),
        current: before.sketch,
        signal: request.signal,
      });
      // Jangan menimpa perubahan yang masuk (UI atau MCP) selama AI bekerja.
      if (getSketchState().version !== before.version) {
        throw new HttpError(409, "Sketsa berubah saat AI bekerja, hasil tidak diterapkan. Kirim ulang permintaan.");
      }
      const state = applySketchOperation({ op: "replace", sketch });
      recordExchange(
        "sketch",
        conversationId,
        { text: prompt, attachments: body.attachments },
        `Sketsa "${state.sketch.name}" diterapkan (${state.sketch.entities.length} objek, ${state.sketch.layers.length} layer).`,
      );
      return state;
    })
  );
}
