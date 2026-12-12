import { PenTool, Type, Calendar } from "lucide-react";
import type { Envelope, Signer } from "@shared/schema";

// Field editor types, colours and geometry constants. Moved word for word
// from pages/envelope-field-editor.tsx (now exported for its components).

export type FieldType = "signature" | "initial" | "date" | "text";
export type SignaturePlacementMode = "fixed_bottom_centre" | "admin_placed";
export type EditorMode = "guided" | "free";

export interface PlacedField {
  id?: number;
  type: FieldType;
  signerId: number;
  pageNumber: number;
  xPos: number;
  yPos: number;
  width: number;
  height: number;
  value?: string;
  isNew?: boolean;
}

export type PlacementReason = { code: string; message: string };

export function parsePlacementReasons(value: string | null | undefined): PlacementReason[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((reason) => reason && typeof reason.message === "string")
      : [];
  } catch {
    return [];
  }
}

export const FIELD_DEFAULTS: Record<FieldType, { width: number; height: number; label: string }> = {
  signature: { width: 0.25, height: 0.08, label: "Signature" },
  initial: { width: 0.08, height: 0.04, label: "Initial" },
  date: { width: 0.15, height: 0.03, label: "Date" },
  text: { width: 0.3, height: 0.04, label: "Fixed Text" },
};

export const FIELD_COLORS: Record<FieldType, string> = {
  signature: "border-red-500 bg-red-50 dark:bg-red-950/30",
  initial: "border-blue-500 bg-blue-50 dark:bg-blue-950/30",
  date: "border-green-500 bg-green-50 dark:bg-green-950/30",
  text: "border-purple-500 bg-purple-50 dark:bg-purple-950/30",
};

export const FIELD_DOT_COLORS: Record<FieldType, string> = {
  signature: "bg-red-500",
  initial: "bg-blue-500",
  date: "bg-green-500",
  text: "bg-purple-500",
};

export const FIELD_BUTTON_COLORS: Record<FieldType, string> = {
  signature:
    "border-2 border-red-500 bg-red-50 hover:bg-red-100 text-red-700 dark:bg-red-950/40 dark:hover:bg-red-950/60 dark:text-red-200 dark:border-red-400",
  initial:
    "border-2 border-blue-500 bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:hover:bg-blue-950/60 dark:text-blue-200 dark:border-blue-400",
  date:
    "border-2 border-green-500 bg-green-50 hover:bg-green-100 text-green-700 dark:bg-green-950/40 dark:hover:bg-green-950/60 dark:text-green-200 dark:border-green-400",
  text:
    "border-2 border-purple-500 bg-purple-50 hover:bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:hover:bg-purple-950/60 dark:text-purple-200 dark:border-purple-400",
};

export const FIELD_ICONS: Record<FieldType, typeof PenTool> = {
  signature: PenTool,
  initial: Type,
  date: Calendar,
  text: Type,
};

export const CLICK_THRESHOLD_PX = 4;
export const MIN_FIELD_W = 0.03;
export const MIN_FIELD_H = 0.015;

export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const RESIZE_HANDLES: { handle: ResizeHandle; style: React.CSSProperties; cursor: string }[] = [
  { handle: "nw", style: { left: 0, top: 0, transform: "translate(-50%, -50%)" }, cursor: "nwse-resize" },
  { handle: "n", style: { left: "50%", top: 0, transform: "translate(-50%, -50%)" }, cursor: "ns-resize" },
  { handle: "ne", style: { right: 0, top: 0, transform: "translate(50%, -50%)" }, cursor: "nesw-resize" },
  { handle: "e", style: { right: 0, top: "50%", transform: "translate(50%, -50%)" }, cursor: "ew-resize" },
  { handle: "se", style: { right: 0, bottom: 0, transform: "translate(50%, 50%)" }, cursor: "nwse-resize" },
  { handle: "s", style: { left: "50%", bottom: 0, transform: "translate(-50%, 50%)" }, cursor: "ns-resize" },
  { handle: "sw", style: { left: 0, bottom: 0, transform: "translate(-50%, 50%)" }, cursor: "nesw-resize" },
  { handle: "w", style: { left: 0, top: "50%", transform: "translate(-50%, -50%)" }, cursor: "ew-resize" },
];

export type EditorEnvelope = Envelope & { signers: Signer[] };
export type IndexedField = PlacedField & { index: number };
export type SavePrompt = {
  missingSignature: string[];
  pagesMissingInitial: { signer: string; pages: number[] }[];
  intent: "save" | "send";
};
