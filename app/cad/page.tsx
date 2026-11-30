import type { Metadata } from "next";
import CadEditor from "./cad-editor";

export const metadata: Metadata = { title: "Sketsa CAD · FluxionLab" };

export default function CadPage() {
  return <CadEditor />;
}
