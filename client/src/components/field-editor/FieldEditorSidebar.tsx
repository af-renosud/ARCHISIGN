import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { FIELD_ICONS, FIELD_BUTTON_COLORS, FIELD_DEFAULTS, FIELD_DOT_COLORS, type EditorMode, type SignaturePlacementMode, type FieldType, type EditorEnvelope, type IndexedField, type PlacedField } from "./fieldEditorConfig";
import { Sparkles, Unlock, Lock, Move, Trash2, AlertTriangle, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import type { UseMutationResult } from "@tanstack/react-query";
import type { Annotation } from "@shared/schema";

interface FieldEditorSidebarProps {
  selectedSignerId: number | null;
  setSelectedSignerId: React.Dispatch<React.SetStateAction<number | null>>;
  envelope: EditorEnvelope;
  editorMode: EditorMode;
  setEditorMode: React.Dispatch<React.SetStateAction<EditorMode>>;
  setMaxUnlockedPage: React.Dispatch<React.SetStateAction<number>>;
  totalPages: number;
  currentPage: number;
  placementMode: SignaturePlacementMode;
  setPlacementMode: React.Dispatch<React.SetStateAction<SignaturePlacementMode>>;
  placementModeMutation: UseMutationResult<{ mode: SignaturePlacementMode; previous: SignaturePlacementMode; }, Error, { mode: SignaturePlacementMode; previous: SignaturePlacementMode; }, unknown>;
  addField: (type: FieldType) => void;
  autoInitialIds: number[];
  pdfIsLocal: boolean;
  autoInitialsMutation: UseMutationResult<{ created: Annotation[]; skipped: number; }, Error, void, unknown>;
  removeAutoInitialsMutation: UseMutationResult<number[], Error, number[], unknown>;
  currentPageFields: IndexedField[];
  selectedFieldIndex: number | null;
  sidebarFieldRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  onSidebarFieldClick: (index: number, page: number) => void;
  signerName: (signerId: number) => string;
  removeField: (index: number) => void;
  fields: PlacedField[];
  setFields: React.Dispatch<React.SetStateAction<PlacedField[]>>;
  expandedSigners: Set<number>;
  toggleSignerExpanded: (signerId: number) => void;
}

/**
 * Left sidebar: signer, editor mode, placement mode, add-field buttons, footer initials, fields on the current page and the per-signer checklist.
 * Moved word for word from pages/envelope-field-editor.tsx; all state stays
 * in the page and arrives through props with the same names.
 */
export function FieldEditorSidebar({
  selectedSignerId,
  setSelectedSignerId,
  envelope,
  editorMode,
  setEditorMode,
  setMaxUnlockedPage,
  totalPages,
  currentPage,
  placementMode,
  setPlacementMode,
  placementModeMutation,
  addField,
  autoInitialIds,
  pdfIsLocal,
  autoInitialsMutation,
  removeAutoInitialsMutation,
  currentPageFields,
  selectedFieldIndex,
  sidebarFieldRefs,
  onSidebarFieldClick,
  signerName,
  removeField,
  fields,
  setFields,
  expandedSigners,
  toggleSignerExpanded,
}: FieldEditorSidebarProps) {
  return (
    <div className="w-64 border-r bg-muted/30 p-4 flex flex-col gap-4 overflow-y-auto flex-shrink-0">
      <div>
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
          Assign to Signer
        </label>
        <Select
          value={selectedSignerId?.toString() ?? ""}
          onValueChange={(v) => setSelectedSignerId(Number(v))}
        >
          <SelectTrigger data-testid="select-signer">
            <SelectValue placeholder="Select signer" />
          </SelectTrigger>
          <SelectContent>
            {envelope.signers.map((s) => (
              <SelectItem key={s.id} value={s.id.toString()}>
                {s.fullName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
          Editor Mode
        </label>
        <Select
          value={editorMode}
          onValueChange={(v) => {
            const next = v as EditorMode;
            setEditorMode(next);
            if (next === "free") {
              setMaxUnlockedPage(totalPages);
            } else {
              // Free → Guided: clamp gating back to the current page so
              // earlier progress is preserved but later pages re-lock.
              setMaxUnlockedPage((prev) =>
                Math.min(prev, Math.max(currentPage, 1))
              );
            }
          }}
        >
          <SelectTrigger data-testid="select-editor-mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="guided" data-testid="option-editor-mode-guided">
              <span className="flex items-center gap-2">
                <Sparkles className="h-3.5 w-3.5" />
                Guided (page-by-page)
              </span>
            </SelectItem>
            <SelectItem value="free" data-testid="option-editor-mode-free">
              <span className="flex items-center gap-2">
                <Unlock className="h-3.5 w-3.5" />
                Free (all pages)
              </span>
            </SelectItem>
          </SelectContent>
        </Select>
        <p className="text-[11px] text-muted-foreground/80 mt-1.5 leading-snug">
          {editorMode === "guided"
            ? "Confirm each page complete before the next unlocks."
            : "All pages are scrollable and editable at once."}
        </p>
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
          Signature Placement
        </label>
        <Select
          value={placementMode}
          onValueChange={(v) => {
            const mode = v as SignaturePlacementMode;
            const previous = placementMode;
            setPlacementMode(mode);
            placementModeMutation.mutate({ mode, previous });
          }}
          disabled={placementModeMutation.isPending}
        >
          <SelectTrigger data-testid="select-placement-mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="fixed_bottom_centre" data-testid="option-mode-fixed">
              <span className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5" />
                Bottom-centre (locked)
              </span>
            </SelectItem>
            <SelectItem value="admin_placed" data-testid="option-mode-admin">
              <span className="flex items-center gap-2">
                <Move className="h-3.5 w-3.5" />
                Admin-placed (free)
              </span>
            </SelectItem>
          </SelectContent>
        </Select>
        <p className="text-[11px] text-muted-foreground/80 mt-1.5 leading-snug">
          {placementMode === "admin_placed"
            ? "Signature box uses the field position you drag below."
            : "Signature box is forced to the page bottom regardless of where you drop the field."}
        </p>
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
          Add Field
        </label>
        <div className="flex flex-col gap-2">
          {(["signature", "initial", "date", "text"] as FieldType[]).map((type) => {
            const Icon = FIELD_ICONS[type];
            return (
              <Button
                key={type}
                variant="outline"
                size="sm"
                className={`justify-start gap-2 font-semibold shadow-sm ${FIELD_BUTTON_COLORS[type]}`}
                onClick={() => addField(type)}
                disabled={!selectedSignerId}
                data-testid={`button-add-${type}`}
              >
                <Icon className="h-4 w-4" />
                {FIELD_DEFAULTS[type].label}
              </Button>
            );
          })}
        </div>
      </div>

      <div className="border-t pt-4">
        <div className="flex items-start gap-2">
          <Checkbox
            id="auto-initials"
            checked={autoInitialIds.length > 0}
            disabled={
              !pdfIsLocal ||
              autoInitialsMutation.isPending ||
              removeAutoInitialsMutation.isPending
            }
            onCheckedChange={(checked) => {
              if (checked) {
                autoInitialsMutation.mutate();
              } else if (autoInitialIds.length > 0) {
                removeAutoInitialsMutation.mutate(autoInitialIds);
              }
            }}
            data-testid="checkbox-auto-initials"
          />
          <div className="min-w-0">
            <label
              htmlFor="auto-initials"
              className={`text-xs font-medium block ${pdfIsLocal ? "cursor-pointer" : "cursor-not-allowed text-muted-foreground"}`}
            >
              Initials in every page footer
            </label>
            {pdfIsLocal ? (
              <p className="text-[11px] text-muted-foreground/80 mt-0.5 leading-snug">
                Adds one initial box per signer at the bottom of each page. Boxes stay
                editable — drag or delete any of them afterwards.
              </p>
            ) : (
              <p
                className="text-[11px] text-muted-foreground/80 mt-0.5 leading-snug"
                data-testid="text-auto-initials-unavailable"
              >
                Unavailable for this envelope: its PDF is hosted externally and not stored
                in Archisign, so footer positions cannot be computed. Place initial boxes
                manually instead.
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="border-t pt-4">
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
          Fields on Page {currentPage}
        </label>
        {currentPageFields.length === 0 ? (
          <p className="text-xs text-muted-foreground/60">No fields placed on this page</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {currentPageFields.map((f) => {
              const Icon = FIELD_ICONS[f.type];
              const isSelected = selectedFieldIndex === f.index;
              return (
                <div
                  key={f.index}
                  ref={(el) => {
                    if (el) sidebarFieldRefs.current.set(f.index, el);
                    else sidebarFieldRefs.current.delete(f.index);
                  }}
                  onClick={() => onSidebarFieldClick(f.index, f.pageNumber)}
                  className={`flex items-center justify-between gap-1 text-xs rounded p-1.5 border cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-primary/10 border-primary ring-1 ring-primary"
                      : "bg-background hover:bg-muted/40"
                  }`}
                  data-testid={`sidebar-field-row-${f.index}`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Icon className="h-3 w-3 flex-shrink-0" />
                    <span className="truncate">
                      {f.type === "text" ? (f.value || "Fixed text") : signerName(f.signerId)}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-5 w-5 p-0"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeField(f.index);
                    }}
                    data-testid={`button-remove-field-${f.index}`}
                  >
                    <Trash2 className="h-3 w-3 text-destructive" />
                  </Button>
                </div>
              );
            })}
          </div>
        )}
        {selectedFieldIndex !== null && (
          <p className="text-[10px] text-muted-foreground/70 mt-1.5 italic">
            Press Delete or Backspace to remove the selected field.
          </p>
        )}
        {selectedFieldIndex !== null && fields[selectedFieldIndex]?.type === "text" && (
          <div className="mt-3 space-y-1.5">
            <Label htmlFor="fixed-text-value" className="text-xs">Fixed text</Label>
            <Input
              id="fixed-text-value"
              value={fields[selectedFieldIndex].value ?? ""}
              maxLength={500}
              onChange={(event) => {
                const value = event.target.value.replace(/[\r\n]/g, " ");
                setFields((current) => current.map((field, index) =>
                  index === selectedFieldIndex ? { ...field, value } : field
                ));
              }}
              placeholder="Enter text shown on the document"
              data-testid="input-fixed-text-value"
            />
            <p className="text-[10px] text-muted-foreground">
              Visible to every signer and locked after sending.
            </p>
          </div>
        )}
      </div>

      <div className="border-t pt-4">
        <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
          Per-Signer Checklist
        </label>
        <div className="flex flex-col gap-2">
          {envelope.signers.map((s) => {
            const expanded = expandedSigners.has(s.id);
            const sigCount = fields.filter((f) => f.signerId === s.id && f.type === "signature").length;
            const initCount = fields.filter((f) => f.signerId === s.id && f.type === "initial").length;
            const dateCount = fields.filter((f) => f.signerId === s.id && f.type === "date").length;
            const pagesWithoutInitial: number[] = [];
            for (let p = 1; p <= totalPages; p++) {
              if (!fields.some((f) => f.signerId === s.id && f.type === "initial" && f.pageNumber === p)) {
                pagesWithoutInitial.push(p);
              }
            }
            const missingSig = placementMode === "admin_placed" && sigCount === 0;
            return (
              <div
                key={s.id}
                className="rounded border bg-background"
                data-testid={`checklist-signer-${s.id}`}
              >
                <button
                  type="button"
                  onClick={() => toggleSignerExpanded(s.id)}
                  className="w-full flex items-center justify-between gap-2 p-2 text-left"
                  data-testid={`button-toggle-signer-${s.id}`}
                >
                  <span className="text-xs font-medium truncate flex-1">{s.fullName}</span>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {missingSig && (
                      <AlertTriangle className="h-3 w-3 text-amber-500" />
                    )}
                    <Badge variant="secondary" className="text-[10px] h-4 px-1.5">
                      {sigCount + initCount + dateCount}
                    </Badge>
                    <ChevronDown
                      className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}
                    />
                  </div>
                </button>
                {expanded && (
                  <div className="px-2 pb-2 text-[11px] space-y-1 text-muted-foreground">
                    <div className="flex justify-between">
                      <span className="flex items-center gap-1">
                        <span className={`h-1.5 w-1.5 rounded-full ${FIELD_DOT_COLORS.signature}`} />
                        Signatures
                      </span>
                      <span>{sigCount}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="flex items-center gap-1">
                        <span className={`h-1.5 w-1.5 rounded-full ${FIELD_DOT_COLORS.initial}`} />
                        Initials
                      </span>
                      <span>{initCount}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="flex items-center gap-1">
                        <span className={`h-1.5 w-1.5 rounded-full ${FIELD_DOT_COLORS.date}`} />
                        Dates
                      </span>
                      <span>{dateCount}</span>
                    </div>
                    {pagesWithoutInitial.length > 0 && (
                      <div className="pt-1 border-t">
                        <p className="text-amber-600 dark:text-amber-400">
                          No initial on page{pagesWithoutInitial.length > 1 ? "s" : ""}: {pagesWithoutInitial.join(", ")}
                        </p>
                      </div>
                    )}
                    {missingSig && (
                      <p className="text-amber-600 dark:text-amber-400 pt-1 border-t">
                        No signature placed.
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
