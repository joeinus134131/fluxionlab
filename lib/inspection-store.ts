import { randomUUID } from "node:crypto";
import { createDocumentStore, DocumentError } from "./document-store";
import {
  EMPTY_INSPECTION,
  inspectionSchema,
  MAX_FINDINGS,
  type Finding,
  type Inspection,
  type InspectionOperation,
  type InspectionState,
} from "./inspection";

const documents = createDocumentStore<Inspection>({
  name: "inspection",
  key: "inspection",
  schema: inspectionSchema,
  empty: EMPTY_INSPECTION,
});

const toState = ({ version, value }: { version: number; value: Inspection }): InspectionState => ({
  version,
  inspection: value,
});

export const getInspectionState = (): InspectionState => toState(documents.get());

const newId = () => randomUUID().slice(0, 8);

/** Ganti seluruh temuan satu asal (hasil AI sebelumnya), dengan menyimpan temuan asal lain. */
export function replaceSource(
  source: "photo" | "design",
  verdict: Inspection["verdict"],
  summary: string,
  findings: Omit<Finding, "id" | "status" | "note" | "source">[],
): InspectionState {
  return toState(
    documents.commit((current) => ({
      verdict,
      summary,
      findings: [
        ...current.findings.filter((f) => f.source !== source),
        ...findings.map((f) => ({ ...f, source, id: newId(), status: "open" as const, note: "" })),
      ].slice(0, MAX_FINDINGS),
    })),
  );
}

export function applyInspectionOperation(operation: InspectionOperation): InspectionState {
  if (operation.op === "undo") return toState(documents.undo());
  if (operation.op === "redo") return toState(documents.redo());
  return toState(
    documents.commit((current) => {
      switch (operation.op) {
        case "add": {
          const findings = [
            ...current.findings,
            ...operation.findings.map((f) => ({ ...f, source: "manual" as const, id: newId() })),
          ];
          if (findings.length > MAX_FINDINGS) throw new DocumentError(`Maksimal ${MAX_FINDINGS} temuan.`);
          return { ...current, findings };
        }
        case "update": {
          if (!current.findings.some((f) => f.id === operation.id)) throw new DocumentError("Temuan tidak ditemukan.");
          return {
            ...current,
            findings: current.findings.map((f) => (f.id === operation.id ? { ...f, ...operation.patch } : f)),
          };
        }
        case "remove": {
          if (!current.findings.some((f) => f.id === operation.id)) throw new DocumentError("Temuan tidak ditemukan.");
          return { ...current, findings: current.findings.filter((f) => f.id !== operation.id) };
        }
        case "verdict":
          return { ...current, verdict: operation.verdict, summary: operation.summary ?? current.summary };
        case "clear":
          return operation.source
            ? { ...current, findings: current.findings.filter((f) => f.source !== operation.source) }
            : EMPTY_INSPECTION;
      }
    }),
  );
}
