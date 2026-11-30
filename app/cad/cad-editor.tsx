"use client";

import { useState } from "react";
import { sketchDxf, sketchSvg } from "@/lib/sketch-export";
import { EMPTY_SKETCH, translateEntity, type Entity, type NewEntity, type SketchRequest, type SketchState } from "@/lib/sketch";
import { ConversationPanel, useConversations } from "../components/conversations";
import { historyShortcut, useDocument, useSettings, useShortcuts } from "../components/hooks";
import { buttonClass, Tabs } from "../components/ui";
import { SettingsPanel } from "../studio/settings-panel";
import { download } from "../studio/three-utils";
import CadCanvas, { type Tool } from "./cad-canvas";
import { CadAiPanel, DrawingPanel, InspectorPanel } from "./panels";

const TABS = [
  ["ai", "AI"],
  ["objects", "Objek"],
  ["drawing", "Gambar"],
  ["settings", "Pengaturan"],
] as const;

const TOOLS: [Tool, string, string][] = [
  ["select", "Pilih", "V"],
  ["line", "Garis", "L"],
  ["wall", "Dinding", "W"],
  ["rect", "Persegi", "R"],
  ["circle", "Lingkaran", "O"],
  ["arc", "Busur", "A"],
  ["polyline", "Polyline", "P"],
  ["text", "Teks", "T"],
  ["dim", "Ukuran", "D"],
];

const HOTKEYS = Object.fromEntries(TOOLS.map(([tool, , key]) => [key.toLowerCase(), tool])) as Record<string, Tool>;

/** Entitas tanpa id, siap dikirim sebagai objek baru. */
const withoutId = ({ id, ...entity }: Entity) => (void id, entity as NewEntity);

export default function CadEditor() {
  const { state, accept, send, error, setError, offline } = useDocument<SketchState, SketchRequest>("/api/sketch");
  const [tool, setTool] = useState<Tool>("select");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("ai");
  const [fitRequest, setFitRequest] = useState(0);
  const [layerName, setLayerName] = useState("");
  const [grid, setGrid] = useState(100);
  const [snap, setSnap] = useState(true);
  const [wallThickness, setWallThickness] = useState(150);
  const [settings, setSettings] = useSettings();
  const conversations = useConversations("sketch", state?.version, accept);
  const [aiBusy, setAiBusy] = useState(false);

  const sketch = state?.sketch ?? EMPTY_SKETCH;
  // Pilihan yang sudah dihapus (urungkan, MCP, atau ganti percakapan) dilepas.
  const selected = sketch.entities.filter((entity) => selectedIds.includes(entity.id));
  const activeLayer = sketch.layers.some((l) => l.name === layerName) ? layerName : sketch.layers[0].name;
  const conversationId = conversations.view?.activeId;
  const [shownConversation, setShownConversation] = useState(conversationId);
  if (shownConversation !== conversationId) {
    setShownConversation(conversationId);
    setSelectedIds([]);
  }

  const duplicate = () => {
    if (selected.length === 0) return;
    // Salinan digeser satu kisi agar terlihat terpisah dari aslinya.
    send({ op: "add", entities: selected.map((entity) => translateEntity(withoutId(entity) as Entity, grid, grid) as NewEntity) });
  };

  useShortcuts((event) => {
    const history = historyShortcut(event);
    if (history) {
      send({ op: history });
      return true;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      setSelectedIds(sketch.entities.map((e) => e.id));
      return true;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    if ((event.key === "Delete" || event.key === "Backspace") && selected.length > 0) {
      send({ op: "remove", ids: selected.map((e) => e.id) });
      setSelectedIds([]);
      return true;
    }
    const next = HOTKEYS[event.key.toLowerCase()];
    // C dipakai canvas untuk menutup polyline.
    if (next && !(event.key.toLowerCase() === "c")) {
      setTool(next);
      return true;
    }
    return false;
  });

  if (!state) {
    return <p className="p-8 text-sm">{offline ? "Tidak bisa memuat sketsa. Cek server." : "Memuat sketsa…"}</p>;
  }

  const empty = sketch.entities.length === 0;
  const fileName = sketch.name.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 60) || "sketsa";

  const importJson = async (file: File) => {
    try {
      await send({ op: "replace", sketch: JSON.parse(await file.text()) });
      setFitRequest((n) => n + 1);
    } catch {
      setError("File JSON tidak bisa dibaca.");
    }
  };

  return (
    <div className="flex flex-col lg:h-[calc(100dvh-3.5rem)] lg:flex-row">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-1 border-b border-current/15 p-2">
          <strong className="mr-auto truncate px-1 text-sm">{sketch.name}</strong>
          <div role="group" aria-label="Alat gambar" className="flex flex-wrap gap-1">
            {TOOLS.map(([key, label, hotkey]) => (
              <button
                key={key}
                title={`${label} (${hotkey})`}
                aria-pressed={tool === key}
                className={`rounded-md border px-2.5 py-1.5 text-sm ${tool === key ? "border-indigo-500 bg-indigo-500/20 font-medium" : "border-current/20 hover:bg-current/10"}`}
                onClick={() => setTool(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="h-[60vh] min-h-0 lg:h-auto lg:flex-1">
          <CadCanvas
            sketch={sketch}
            tool={tool}
            selected={selected.map((e) => e.id)}
            settings={{ grid, snap, layer: activeLayer, wallThickness }}
            fitRequest={fitRequest}
            onSelect={(ids) => {
              setSelectedIds(ids);
              if (ids.length > 0) setTab("objects");
            }}
            onCreate={(entities) => send({ op: "add", entities })}
            onMove={(ids, dx, dy) => send({ op: "move", ids, dx, dy })}
            onCancel={() => {
              setTool("select");
              setSelectedIds([]);
            }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-current/15 p-2">
          <span className="mr-auto px-1 text-xs opacity-60">
            {sketch.entities.length} objek · {sketch.layers.length} layer · {sketch.unit}
            {offline && " · koneksi ke server terputus"}
          </span>
          <button className={buttonClass} disabled={empty} onClick={() => setFitRequest((n) => n + 1)}>
            Pusatkan tampilan
          </button>
          <button className={buttonClass} onClick={() => send({ op: "undo" })}>
            Urungkan
          </button>
          <button className={buttonClass} onClick={() => send({ op: "redo" })}>
            Ulangi
          </button>
          <button
            className={buttonClass}
            disabled={empty}
            onClick={() => window.confirm("Hapus semua objek? Layer tetap ada.") && send({ op: "remove", ids: sketch.entities.map((e) => e.id) })}
          >
            Kosongkan
          </button>
          <label className={`${buttonClass} cursor-pointer`}>
            Impor JSON
            <input
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) importJson(file);
                event.target.value = "";
              }}
            />
          </label>
          <button className={buttonClass} disabled={empty} onClick={() => download(sketchSvg(sketch), `${fileName}.svg`, "image/svg+xml")}>
            Ekspor SVG
          </button>
          <button className={buttonClass} disabled={empty} onClick={() => download(sketchDxf(sketch), `${fileName}.dxf`, "application/dxf")}>
            Ekspor DXF
          </button>
          <button
            className={buttonClass}
            disabled={empty}
            onClick={() => download(JSON.stringify(sketch, null, 2), `${fileName}.json`, "application/json")}
          >
            Ekspor JSON
          </button>
        </div>
      </section>

      <aside className="flex min-h-0 flex-col border-current/15 lg:w-96 lg:border-l">
        <Tabs label="Panel sketsa CAD" tabs={TABS} active={tab} onChange={setTab} />
        {error && <p role="alert" className="m-3 rounded-md bg-red-500/15 p-2 text-sm text-red-500">{error}</p>}
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto p-3">
          {/* Panel AI tetap terpasang agar prompt dan prosesnya tidak hilang saat pindah tab. */}
          <div hidden={tab !== "ai"}>
            <ConversationPanel conversations={conversations} locked={aiBusy} />
            {/* Ganti percakapan mengosongkan prompt dan lampiran. */}
            <CadAiPanel
              key={conversationId}
              settings={settings}
              conversationId={conversationId}
              onBusyChange={setAiBusy}
              onResult={(next) => {
                accept(next);
                // Hasil AI bisa berada di mana saja, jadi tampilan dipusatkan ke sana.
                setFitRequest((n) => n + 1);
              }}
              onOpenSettings={() => setTab("settings")}
            />
          </div>
          {tab === "objects" && (
            <InspectorPanel sketch={sketch} selected={selected} send={send} onDuplicate={duplicate} onSelect={setSelectedIds} />
          )}
          {tab === "drawing" && (
            <DrawingPanel
              sketch={sketch}
              send={send}
              activeLayer={activeLayer}
              onActiveLayer={setLayerName}
              wallThickness={wallThickness}
              onWallThickness={setWallThickness}
              grid={grid}
              onGrid={setGrid}
              snap={snap}
              onSnap={setSnap}
            />
          )}
          {tab === "settings" && <SettingsPanel settings={settings} onChange={setSettings} />}
        </div>
      </aside>
    </div>
  );
}
