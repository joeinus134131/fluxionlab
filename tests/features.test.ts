import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { inspectionReport } from "@/lib/inspection";
import { blinker, enterTemporaryDirectory, part } from "./helpers";

enterTemporaryDirectory();

const inspectionRoute = await import("@/app/api/inspection/route");
const inspectRoute = await import("@/app/api/pcb/inspect/route");
const pcbRoute = await import("@/app/api/pcb/route");
const sketchRoute = await import("@/app/api/sketch/route");
const sketchAiRoute = await import("@/app/api/sketch/ai/route");
const settingsRoute = await import("@/app/api/settings/route");
const conversationsRoute = await import("@/app/api/conversations/route");
const mcpRoute = await import("@/app/api/mcp/route");
const { replaceSource } = await import("@/lib/inspection-store");
const { parseInspection } = await import("@/lib/inspection-ai");

const KEY = "sk-fitur-1234567890abcdef";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const photo = { kind: "image", name: "papan.png", mediaType: "image/png", data: PNG };

type Reply = { status?: number; content?: string };
let replies: Reply[] = [];
let received: { body: Record<string, unknown> }[] = [];

const provider = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    received.push({ body: JSON.parse(body) });
    const reply = replies.shift() ?? { status: 500, content: "tidak ada balasan" };
    response.writeHead(reply.status ?? 200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: reply.content } }] }));
  });
});

let connection = "";

function call(handler: (request: Request) => Promise<Response>, body?: unknown, headers: Record<string, string> = {}) {
  return handler(
    new Request("http://localhost:3000/api", {
      method: body === undefined ? "GET" : "POST",
      headers: { host: "localhost:3000", "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}
const ok = async (response: Response) => {
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data;
};
const say = (value: unknown): Reply => ({ content: JSON.stringify(value) });
const ai = { provider: "compatible", get model() { return connection; } };
const systemOf = (index = 0) => (received[index].body.messages as { role: string; content: string }[])[0].content;

before(async () => {
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
  const response = await call(settingsRoute.POST, {
    op: "saveConnection",
    connection: { name: "tiruan", baseUrl, model: "mock", apiKey: KEY },
  });
  connection = (await response.json()).connections[0].id;
});
after(() => {
  provider.closeAllConnections();
  provider.close();
});
beforeEach(() => {
  replies = [];
  received = [];
});

// ---------- Pengaturan AI ----------

test("pengaturan AI: tersimpan, dikirim ke penyedia, dan dibatasi nilainya", async () => {
  const options = { timeoutSec: 30, maxTokens: 2048, temperature: 0.3, extraInstructions: "Jawab singkat." };
  const saved = await ok(await call(settingsRoute.POST, { op: "setAiOptions", options }));
  assert.deepEqual(saved.ai, options);
  assert.deepEqual((await ok(await call(settingsRoute.GET))).ai, options);

  replies = [say({ name: "Uji", unit: "mm", layers: [], entities: [] })];
  await ok(await call(sketchAiRoute.POST, { prompt: "uji", ...ai }));
  const body = received[0].body;
  assert.equal(body.max_tokens, 2048);
  assert.equal(body.temperature, 0.3);
  assert.match(systemOf(), /User preferences[\s\S]*Jawab singkat\./);

  for (const bad of [{ timeoutSec: 0 }, { timeoutSec: 901 }, { temperature: 3 }, { maxTokens: 10 }, { extraInstructions: "x".repeat(2001) }]) {
    assert.equal((await call(settingsRoute.POST, { op: "setAiOptions", options: { ...options, ...bad } })).status, 400, JSON.stringify(bad));
  }
  // Kosong berarti bawaan penyedia: tidak ada max_tokens dan temperature di permintaan.
  await ok(await call(settingsRoute.POST, { op: "setAiOptions", options: { timeoutSec: 30, maxTokens: null, temperature: null, extraInstructions: "" } }));
  received = [];
  replies = [say({ name: "Uji", unit: "mm", layers: [], entities: [] })];
  await ok(await call(sketchAiRoute.POST, { prompt: "uji", ...ai }));
  assert.ok(!("max_tokens" in received[0].body) && !("temperature" in received[0].body));
  assert.ok(!systemOf().includes("User preferences"));
});

test("settings.json lama tanpa bagian ai tetap terbaca dengan nilai bawaan", async () => {
  const file = path.join(process.cwd(), ".data", "settings.json");
  const current = JSON.parse(await (await import("node:fs/promises")).readFile(file, "utf8"));
  delete current.ai;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(current));
  const data = await ok(await call(settingsRoute.GET));
  assert.deepEqual(data.ai, { timeoutSec: 280, maxTokens: null, temperature: null, extraInstructions: "" });
});

// ---------- Inspeksi PCB ----------

test("parseInspection merapikan balasan model", () => {
  const result = parseInspection(
    JSON.stringify({
      verdict: "bagus",
      summary: "ringkas",
      findings: [
        { severity: "ngeri", category: "aneh", title: "  Jembatan solder  ", detail: "d", refs: ["U1", "u 1", "U1", "bukan ref"], image: 0, box: [0.9, 0.9, 0.5, 0.5], confidence: 1.7 },
        { severity: "major", category: "cold_joint", title: "Di luar foto", detail: "", refs: [], image: 3, box: [0.1, 0.1, 0.2, 0.2], confidence: null },
        { severity: "minor", category: "silkscreen", title: "Tanpa kotak", detail: "", refs: [], image: 0, box: [], confidence: 0.4 },
        { severity: "info", category: "other", title: "", detail: "dibuang", refs: [], image: 0, box: [], confidence: 0 },
      ],
    }),
    1,
  );
  assert.equal(result.verdict, "uncertain", "penilaian tidak dikenal menjadi belum pasti");
  assert.equal(result.findings.length, 3, "temuan tanpa judul dibuang");
  const [first, outside, plain] = result.findings;
  assert.deepEqual([first.severity, first.category, first.title, first.refs], ["minor", "other", "Jembatan solder", ["U1"]]);
  assert.equal(first.confidence, 1);
  const box = first.box!;
  assert.ok(box.x + box.w <= 1 && box.y + box.h <= 1, "kotak dipotong agar di dalam foto");
  assert.deepEqual([outside.image, outside.box], [null, null], "nomor foto di luar jangkauan");
  assert.equal(plain.box, null);
});

test("API inspeksi: temuan manual, ubah, hapus, urungkan, dan validasi", async () => {
  const finding = { source: "manual", severity: "major", category: "solder_bridge", title: "Jembatan di U1", detail: "", refs: ["U1"], image: 0, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, confidence: null };
  let state = await ok(await call(inspectionRoute.POST, { op: "add", findings: [finding] }));
  const [added] = state.inspection.findings;
  assert.equal(added.source, "manual");
  assert.equal(added.status, "open");
  state = await ok(await call(inspectionRoute.POST, { op: "update", id: added.id, patch: { status: "fixed", note: "disolder ulang" } }));
  assert.equal(state.inspection.findings[0].status, "fixed");
  state = await ok(await call(inspectionRoute.POST, { op: "verdict", verdict: "fail", summary: "perlu perbaikan" }));
  assert.equal(state.inspection.verdict, "fail");
  assert.match(inspectionReport(state.inspection, "Uji"), /\[Besar\] Jembatan di U1[\s\S]*Catatan: disolder ulang/);

  assert.equal((await call(inspectionRoute.POST, { op: "add", findings: [{ ...finding, box: { x: 0.9, y: 0.9, w: 0.5, h: 0.5 } }] })).status, 400);
  assert.equal((await call(inspectionRoute.POST, { op: "add", findings: [{ ...finding, severity: "gawat" }] })).status, 400);
  assert.equal((await call(inspectionRoute.POST, { op: "update", id: "tidak-ada", patch: { status: "open" } })).status, 400);
  assert.equal((await call(inspectionRoute.POST, { op: "remove", id: "tidak-ada" })).status, 400);

  state = await ok(await call(inspectionRoute.POST, { op: "remove", id: added.id }));
  assert.equal(state.inspection.findings.length, 0);
  state = await ok(await call(inspectionRoute.POST, { op: "undo" }));
  assert.equal(state.inspection.findings.length, 1);
  await ok(await call(inspectionRoute.POST, { op: "clear" }));
});

test("inspeksi foto: gambar dikirim ke model, hasil AI mengganti hasil AI lama saja", async () => {
  await ok(await call(inspectionRoute.POST, {
    op: "add",
    findings: [{ source: "manual", severity: "minor", category: "other", title: "Catatan saya", detail: "", refs: [], image: null, box: null, confidence: null }],
  }));
  replaceSource("design", "pass", "", [{ severity: "info", category: "design_rule", title: "Dari desain", detail: "", refs: [], image: null, box: null, confidence: null }]);

  replies = [
    say({
      verdict: "fail",
      summary: "Ada satu masalah.",
      findings: [{ severity: "major", category: "solder_bridge", title: "Jembatan solder di U1", detail: "Pin 3 dan 4 menyatu.", refs: ["U1"], image: 0, box: [0.2, 0.3, 0.1, 0.05], confidence: 0.8 }],
    }),
  ];
  const data = await ok(await call(inspectRoute.POST, { mode: "photo", photos: [photo], notes: "sisi atas", compare: false, ...ai }));
  const { findings, verdict } = data.inspection.inspection;
  assert.equal(verdict, "fail");
  assert.deepEqual(findings.map((f: { title: string }) => f.title).sort(), ["Catatan saya", "Dari desain", "Jembatan solder di U1"]);
  const sent = JSON.stringify(received[0].body);
  assert.match(sent, /data:image\/png;base64,/);
  assert.match(sent, /sisi atas/);
  assert.ok(!sent.includes("Expected design"), "tanpa pembanding, desain tidak dikirim");
  assert.ok(sent.includes("QA technician"));

  // Jalankan ulang: hasil foto lama diganti, bukan ditumpuk.
  replies = [say({ verdict: "pass", summary: "Bersih.", findings: [] })];
  const again = await ok(await call(inspectRoute.POST, { mode: "photo", photos: [photo], notes: "", compare: false, ...ai }));
  assert.deepEqual(again.inspection.inspection.findings.map((f: { title: string }) => f.title).sort(), ["Catatan saya", "Dari desain"]);
});

test("inspeksi foto: pembanding desain, validasi masukan, dan kesalahan model", async () => {
  await ok(await call(pcbRoute.POST, { op: "replace", board: blinker }));
  replies = [say({ verdict: "pass", summary: "", findings: [] })];
  await ok(await call(inspectRoute.POST, { mode: "photo", photos: [photo], notes: "", compare: true, ...ai }));
  assert.match(JSON.stringify(received[0].body), /Expected design[\s\S]*NE555|Expected design[\s\S]*DIP-8/);

  assert.equal((await call(inspectRoute.POST, { mode: "photo", photos: [], notes: "", ...ai })).status, 400, "tanpa foto");
  assert.equal((await call(inspectRoute.POST, { mode: "photo", photos: Array(5).fill(photo), ...ai })).status, 400, "lebih dari 4 foto");
  const text = await call(inspectRoute.POST, { mode: "photo", photos: [{ kind: "text", name: "a.txt", data: "halo" }], ...ai });
  assert.equal(text.status, 502);
  assert.match((await text.json()).error, /hanya menerima gambar/);

  // Balasan bukan JSON diberi satu kesempatan memperbaiki, lalu gagal dengan pesan jelas.
  received = [];
  replies = [{ content: "maaf" }, { content: "masih maaf" }];
  const bad = await call(inspectRoute.POST, { mode: "photo", photos: [photo], ...ai });
  assert.equal(bad.status, 502);
  assert.equal(received.length, 2);
});

test("inspeksi desain: butuh desain, mengirim hasil cek otomatis, dan menyimpan temuan", async () => {
  await ok(await call(pcbRoute.POST, { op: "replace", board: { ...blinker, components: [], nets: [] } }));
  assert.equal((await call(inspectRoute.POST, { mode: "design", ...ai })).status, 400);

  await ok(await call(pcbRoute.POST, { op: "replace", board: { ...blinker, components: blinker.components.map((c) => (c.ref === "C2" ? { ...c, x: 16, y: 9 } : c)) } }));
  replies = [say({ verdict: "fail", summary: "C2 menimpa R1.", findings: [{ severity: "critical", category: "design_rule", title: "C2 bertabrakan dengan R1", detail: "Geser C2.", refs: ["C2", "R1"], image: -1, box: [], confidence: 0.9 }] })];
  const data = await ok(await call(inspectRoute.POST, { mode: "design", notes: "", ...ai }));
  const [finding] = data.inspection.inspection.findings.filter((f: { source: string }) => f.source === "design");
  assert.deepEqual([finding.refs, finding.image, finding.box], [["C2", "R1"], null, null]);
  assert.match(JSON.stringify(received[0].body), /bertabrakan dengan/);
});

// ---------- BOM ----------

test("saran BOM dari AI hanya mengisi kolom kosong dan tidak menimpa isian pengguna", async () => {
  const board = {
    ...blinker,
    components: [
      { ...part("U1", "DIP-8", 25, 20), value: "NE555" },
      { ...part("R1", "0805", 16, 9), value: "10k", mpn: "PUNYA-SAYA", description: "" },
      { ...part("R2", "0805", 16, 31), value: "1k", description: "Sudah ada", mpn: "" },
    ],
    nets: [],
  };
  const before = await ok(await call(pcbRoute.POST, { op: "replace", board }));
  replies = [
    say({
      suggestions: [
        { id: 0, mpn: "NE555P", description: "Timer IC" },
        { id: 1, mpn: "TIMPA", description: "Resistor 10k 0805" },
        { id: 2, mpn: "RC0805FR-071KL", description: "ABAIKAN" },
        { id: 9, mpn: "ASING", description: "id tidak ada" },
      ],
    }),
  ];
  const data = await ok(await call(inspectRoute.POST, { mode: "bom", ...ai }));
  assert.equal(data.version, before.version + 1);
  const byRef = Object.fromEntries(data.board.components.map((c: { ref: string }) => [c.ref, c]));
  assert.deepEqual([byRef.U1.mpn, byRef.U1.description], ["NE555P", "Timer IC"]);
  assert.deepEqual([byRef.R1.mpn, byRef.R1.description], ["PUNYA-SAYA", "Resistor 10k 0805"], "MPN pengguna tidak ditimpa");
  assert.deepEqual([byRef.R2.mpn, byRef.R2.description], ["RC0805FR-071KL", "Sudah ada"], "deskripsi pengguna tidak ditimpa");
  assert.equal(data.filled, 3);
  const sent = JSON.stringify(received[0].body);
  assert.ok(!sent.includes("TIMPA"));

  // Semua kolom sudah terisi: AI tidak dipanggil.
  received = [];
  const full = await ok(await call(inspectRoute.POST, { mode: "bom", ...ai }));
  assert.equal(received.length, 0);
  assert.equal(full.filled, 0);
});

// ---------- Sketsa CAD ----------

const plan = {
  name: "Denah uji",
  unit: "mm",
  layers: [{ name: "Dinding", color: "#f87171" }],
  entities: [
    { type: "wall", layer: "Dinding", points: [[0, 0], [4000, 0]], value: 200, start: 0, end: 0, text: "", closed: false },
    { type: "text", layer: "Teks", points: [[500, 500]], value: 250, start: 0, end: 0, text: "Kamar", closed: false },
  ],
};

test("API sketsa: AI menggambar, dicatat di percakapan, dan konflik versi ditolak", async () => {
  replies = [say(plan)];
  const data = await ok(await call(sketchAiRoute.POST, { prompt: "denah kamar 4 m", attachments: [photo], ...ai }));
  assert.equal(data.sketch.entities.length, 2);
  assert.deepEqual(data.sketch.layers.map((l: { name: string }) => l.name), ["Dinding", "Teks"]);
  assert.match(JSON.stringify(received[0].body), /CAD draftsman/);
  assert.match(JSON.stringify(received[0].body), /data:image\/png;base64,/);

  const conversations = await conversationsRoute.GET(
    new Request("http://localhost:3000/api/conversations?kind=sketch", { headers: { host: "localhost:3000" } }),
  );
  const listed = await conversations.json();
  assert.match(listed.messages.at(-2).text, /denah kamar 4 m/);
  assert.match(listed.messages.at(-1).text, /Denah uji/);

  // Revisi: sketsa saat ini ikut dikirim dalam bentuk datar.
  received = [];
  replies = [say({ ...plan, entities: plan.entities.slice(0, 1) })];
  await ok(await call(sketchAiRoute.POST, { prompt: "hapus teks", ...ai }));
  assert.match(JSON.stringify(received[0].body), /Current drawing:[\s\S]*Kamar/);
  assert.equal((await (await call(sketchRoute.GET)).json()).sketch.entities.length, 1);

  assert.equal((await call(sketchAiRoute.POST, { prompt: "", attachments: [], ...ai })).status, 400);
  assert.equal((await call(sketchAiRoute.POST, { prompt: "x", conversationId: "lain", ...ai })).status, 409);
});

test("API sketsa: operasi manual dan penolakan masukan buruk", async () => {
  let state = await ok(await call(sketchRoute.POST, { op: "replace", sketch: { name: "Manual", unit: "cm", entities: [] } }));
  assert.equal(state.sketch.unit, "cm");
  state = await ok(await call(sketchRoute.POST, { op: "add", entities: [{ type: "circle", layer: "Gambar", cx: 0, cy: 0, r: 5 }] }));
  const [circle] = state.sketch.entities;
  assert.equal((await call(sketchRoute.POST, { op: "update", id: circle.id, patch: { r: 0 } })).status, 400);
  assert.equal((await call(sketchRoute.POST, { op: "add", entities: [{ type: "circle", layer: "Gambar", cx: 0, cy: 0 }] })).status, 400);
  assert.equal((await call(sketchRoute.POST, { op: "move", ids: ["tidak-ada"], dx: 1, dy: 1 })).status, 400);
  state = await ok(await call(sketchRoute.POST, { op: "meta", name: "Baru", unit: "m" }));
  assert.deepEqual([state.sketch.name, state.sketch.unit], ["Baru", "m"]);
  assert.equal((await ok(await call(sketchRoute.GET))).version, state.version);
});

test("permintaan lintas situs ditolak di API baru", async () => {
  for (const handler of [inspectionRoute.POST, inspectRoute.POST, sketchRoute.POST, sketchAiRoute.POST]) {
    assert.equal((await call(handler, {}, { origin: "http://evil.test" })).status, 403);
    assert.equal((await call(handler, {}, { "sec-fetch-site": "cross-site" })).status, 403);
  }
});

test("MCP: tool sketsa, BOM, dan inspeksi tersedia dan bekerja", async () => {
  const rpc = async (method: string, params?: object) => {
    const response = await call(mcpRoute.POST, { jsonrpc: "2.0", id: 1, method, params }, { accept: "application/json, text/event-stream" });
    return (await response.json()).result;
  };
  const names = (await rpc("tools/list")).tools.map((t: { name: string }) => t.name);
  for (const name of ["get_sketch", "set_sketch", "add_entities", "update_entity", "move_entities", "remove_entities", "undo_sketch", "redo_sketch", "get_bom", "get_inspection"]) {
    assert.ok(names.includes(name), name);
  }
  await rpc("tools/call", { name: "set_sketch", arguments: { name: "MCP", unit: "mm", entities: [] } });
  const added = await rpc("tools/call", {
    name: "add_entities",
    arguments: { entities: [{ type: "line", layer: "Gambar", x1: 0, y1: 0, x2: 100, y2: 0 }] },
  });
  const sketch = JSON.parse(added.content[0].text).sketch;
  assert.equal(sketch.entities.length, 1);
  const moved = await rpc("tools/call", { name: "move_entities", arguments: { ids: [sketch.entities[0].id], dx: 10, dy: 5 } });
  assert.equal(JSON.parse(moved.content[0].text).sketch.entities[0].x1, 10);
  const failed = await rpc("tools/call", { name: "update_entity", arguments: { id: "x", patch: { x1: 1 } } });
  assert.equal(failed.isError, true);
  const bom = await rpc("tools/call", { name: "get_bom", arguments: {} });
  assert.ok(Array.isArray(JSON.parse(bom.content[0].text).rows));
});
