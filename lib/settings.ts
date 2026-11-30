// Tipe dan validasi pengaturan AI. Aman dipakai di browser (tidak berisi akses file).
import { z } from "zod";

const apiKey = z.string().trim().max(500).regex(/^[\x21-\x7e]*$/, "API key tidak boleh berisi spasi.");

export const connectionInputSchema = z.object({
  id: z.string().max(64).optional(),
  name: z.string().trim().min(1).max(60),
  baseUrl: z
    .url({ protocol: /^https?$/ })
    .max(300)
    .transform((url) => url.replace(/\/+$/, "")),
  model: z.string().trim().min(1).max(150),
  // Kosong berarti: pertahankan kunci yang sudah tersimpan.
  apiKey: apiKey.optional(),
});

/** Pengaturan perilaku AI. Semuanya diisi pengguna di tab Pengaturan, bukan dari environment. */
export const aiOptionsSchema = z.object({
  /** Batas waktu satu panggilan AI, dalam detik. */
  timeoutSec: z.number().min(1).max(900),
  /** Batas token jawaban. null: 64000 untuk Claude, bawaan penyedia untuk model lain. */
  maxTokens: z.number().int().min(256).max(128_000).nullable(),
  /** Hanya untuk model API kompatibel OpenAI. null: bawaan penyedia. */
  temperature: z.number().min(0).max(2).nullable(),
  /** Preferensi tambahan yang ditambahkan ke setiap permintaan AI. */
  extraInstructions: z.string().trim().max(2000),
});

export type AiOptions = z.infer<typeof aiOptionsSchema>;

export const DEFAULT_AI_OPTIONS: AiOptions = {
  timeoutSec: 280,
  maxTokens: null,
  temperature: null,
  extraInstructions: "",
};

export const settingsOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("setClaudeKey"), apiKey }),
  z.object({ op: z.literal("saveConnection"), connection: connectionInputSchema }),
  z.object({ op: z.literal("deleteConnection"), id: z.string() }),
  z.object({ op: z.literal("setAiOptions"), options: aiOptionsSchema }),
]);

export type SettingsOperation = z.infer<typeof settingsOperationSchema>;

/** Yang boleh dilihat browser: tanpa isi kunci. */
export type PublicSettings = {
  claude: { hasKey: boolean; hint: string };
  connections: { id: string; name: string; baseUrl: string; model: string; hasKey: boolean; hint: string }[];
  ai: AiOptions;
};
