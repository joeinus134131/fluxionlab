import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { guard } from "@/lib/guard";
import { MAX_BODY_BYTES, readText, respond } from "@/lib/http";
import { MAX_OBJECTS, newObjectSchema, patchSchema, sceneInputSchema, type Operation } from "@/lib/scene";
import { applyOperation, getState } from "@/lib/scene-store";
import { boardSchema, componentSchema, FOOTPRINT_GUIDE, type BoardOperation } from "@/lib/pcb";
import { analyzeBoard } from "@/lib/pcb-analysis";
import { applyBoardOperation, getBoardState } from "@/lib/pcb-store";
import { buildBom, bomTotals } from "@/lib/bom";
import { getInspectionState } from "@/lib/inspection-store";
import { MAX_ENTITIES, newEntitySchema, sketchInputSchema, type SketchOperation } from "@/lib/sketch";
import { applySketchOperation, getSketchState } from "@/lib/sketch-store";

export const dynamic = "force-dynamic";

const GUIDE =
  "Y is up, ground is y=0, units are meters, position is the object center. At scale [1,1,1] every shape fits a 1m cube; " +
  "torus lies in the XY plane, plane lies flat on XZ. Rotation is in degrees.";

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

function run(operation: Operation) {
  try {
    return text(applyOperation(operation));
  } catch (error) {
    return { ...text({ error: (error as Error).message }), isError: true };
  }
}

const PCB_GUIDE =
  "2-layer PCB. Units are mm, (0,0) is the top-left corner, Y goes down, x,y is the component center. " +
  'Nets list pins as "REF.PIN". Tracks are autorouted.';

/** Papan beserta hasil cek dan routing, agar asisten bisa memperbaiki desainnya. */
function report(state = getBoardState()) {
  const { issues, routing } = analyzeBoard(state.board);
  return { ...state, issues, unrouted: routing.unrouted.map(({ net, from, to }) => ({ net, from, to })) };
}

function runBoard(operation: BoardOperation) {
  try {
    return text(report(applyBoardOperation(operation)));
  } catch (error) {
    return { ...text({ error: (error as Error).message }), isError: true };
  }
}

function registerBoardTools(server: McpServer) {
  server.registerTool(
    "get_board",
    {
      description: `Read the current PCB with check results and unrouted connections. ${PCB_GUIDE}`,
      annotations: { readOnlyHint: true },
    },
    async () => text(report()),
  );
  server.registerTool(
    "set_board",
    { description: `Replace the whole PCB. ${PCB_GUIDE}\n${FOOTPRINT_GUIDE}`, inputSchema: boardSchema.shape },
    async (board) => runBoard({ op: "replace", board }),
  );
  const { ref, x, y, rotation } = componentSchema.shape;
  server.registerTool(
    "move_component",
    { description: "Move or rotate one PCB component.", inputSchema: { ref, x, y, rotation } },
    async (args) => runBoard({ op: "move", ...args }),
  );
  server.registerTool(
    "remove_component",
    { description: "Delete one PCB component and its net connections.", inputSchema: { ref } },
    async (args) => runBoard({ op: "remove", ...args }),
  );
  server.registerTool("undo_board", { description: "Revert the last PCB change." }, async () =>
    runBoard({ op: "undo" }),
  );
  server.registerTool("redo_board", { description: "Reapply the last undone PCB change." }, async () =>
    runBoard({ op: "redo" }),
  );
}

const SKETCH_GUIDE =
  "2D CAD sketch (floor plans, parts, diagrams). X right, Y up, unit is the sketch unit (mm, cm or m). " +
  "Entity types: line(x1,y1,x2,y2), rect(x,y,w,h), circle(cx,cy,r), arc(cx,cy,r,start,end in degrees counter-clockwise), " +
  "polyline(points,closed), wall(x1,y1,x2,y2,thickness), text(x,y,text,height), dim(x1,y1,x2,y2,offset; length is automatic). Every entity has a layer name.";

function runSketch(operation: SketchOperation) {
  try {
    return text(applySketchOperation(operation));
  } catch (error) {
    return { ...text({ error: (error as Error).message }), isError: true };
  }
}

function registerSketchTools(server: McpServer) {
  server.registerTool(
    "get_sketch",
    { description: `Read the current 2D CAD sketch, including entity ids. ${SKETCH_GUIDE}`, annotations: { readOnlyHint: true } },
    async () => text(getSketchState()),
  );
  server.registerTool(
    "set_sketch",
    { description: `Replace the whole sketch. ${SKETCH_GUIDE}`, inputSchema: sketchInputSchema.shape },
    async (sketch) => runSketch({ op: "replace", sketch }),
  );
  server.registerTool(
    "add_entities",
    {
      description: `Add entities to the sketch. ${SKETCH_GUIDE}`,
      inputSchema: { entities: z.array(newEntitySchema).min(1).max(MAX_ENTITIES) },
    },
    async ({ entities }) => runSketch({ op: "add", entities }),
  );
  server.registerTool(
    "update_entity",
    {
      description: "Change fields of one sketch entity (not id or type), for example {x1: 0, y2: 3000}.",
      inputSchema: { id: z.string(), patch: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])) },
    },
    async ({ id, patch }) => runSketch({ op: "update", id, patch }),
  );
  server.registerTool(
    "move_entities",
    {
      description: "Move sketch entities by (dx, dy) in sketch units.",
      inputSchema: { ids: z.array(z.string()).min(1), dx: z.number(), dy: z.number() },
    },
    async (args) => runSketch({ op: "move", ...args }),
  );
  server.registerTool(
    "remove_entities",
    { description: "Delete sketch entities by id.", inputSchema: { ids: z.array(z.string()).min(1) } },
    async ({ ids }) => runSketch({ op: "remove", ids }),
  );
  server.registerTool("undo_sketch", { description: "Revert the last sketch change." }, async () => runSketch({ op: "undo" }));
  server.registerTool("redo_sketch", { description: "Reapply the last undone sketch change." }, async () => runSketch({ op: "redo" }));
}

function registerReadTools(server: McpServer) {
  server.registerTool(
    "get_bom",
    {
      description: "Read the PCB bill of materials: rows grouped by value and footprint, with MPN, description, unit price and totals.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const rows = buildBom(getBoardState().board);
      return text({ rows, totals: bomTotals(rows) });
    },
  );
  server.registerTool(
    "get_inspection",
    {
      description: "Read the PCB inspection report: verdict, summary and findings (from photos, design review or manual entries).",
      annotations: { readOnlyHint: true },
    },
    async () => text(getInspectionState()),
  );
}

function createServer() {
  const server = new McpServer({ name: "fluxion3d", version: "0.1.0" });

  server.registerTool(
    "get_scene",
    { description: `Read the current 3D scene, including object ids. ${GUIDE}`, annotations: { readOnlyHint: true } },
    async () => text(getState()),
  );
  server.registerTool(
    "set_scene",
    { description: `Replace the whole scene. ${GUIDE}`, inputSchema: sceneInputSchema.shape },
    async (scene) => run({ op: "replace", scene }),
  );
  server.registerTool(
    "add_objects",
    {
      description: `Add primitive objects to the scene. ${GUIDE}`,
      inputSchema: { objects: z.array(newObjectSchema).min(1).max(MAX_OBJECTS) },
    },
    async ({ objects }) => run({ op: "add", objects }),
  );
  server.registerTool(
    "update_object",
    { description: "Change fields of one object.", inputSchema: { id: z.string(), patch: patchSchema } },
    async ({ id, patch }) => run({ op: "update", id, patch }),
  );
  server.registerTool(
    "remove_objects",
    { description: "Delete objects by id.", inputSchema: { ids: z.array(z.string()).min(1) } },
    async ({ ids }) => run({ op: "remove", ids }),
  );
  server.registerTool("undo", { description: "Revert the last scene change." }, async () => run({ op: "undo" }));
  server.registerTool("redo", { description: "Reapply the last undone scene change." }, async () => run({ op: "redo" }));

  registerBoardTools(server);
  registerReadTools(server);
  registerSketchTools(server);

  return server;
}

// Streamable HTTP tanpa sesi: satu server dan transport per permintaan.
export async function POST(request: Request) {
  return (
    guard(request) ??
    respond(async () => {
      const body = await readText(request, MAX_BODY_BYTES);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await createServer().connect(transport);
      return transport.handleRequest(new Request(request.url, { method: "POST", headers: request.headers, body }));
    })
  );
}

function methodNotAllowed() {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}

export { methodNotAllowed as GET, methodNotAllowed as DELETE };
