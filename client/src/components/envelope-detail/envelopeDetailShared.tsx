import { Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Send, Copy, FileText, Eye, AlertTriangle, CheckCircle2 } from "lucide-react";
import type { Envelope, Signer, CommunicationLog, AuditEvent } from "@shared/schema";

// Shared types, status styles and small display helpers for the envelope
// detail page. Moved word for word from pages/envelope-detail.tsx.

export const statusConfig: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline"; icon: any; color: string }> = {
  draft: { label: "Draft", variant: "secondary", icon: FileText, color: "text-muted-foreground" },
  sent: { label: "Sent", variant: "default", icon: Send, color: "text-primary" },
  viewed: { label: "Viewed", variant: "outline", icon: Eye, color: "text-blue-600 dark:text-blue-400" },
  queried: { label: "Queried", variant: "destructive", icon: AlertTriangle, color: "text-destructive" },
  signed: { label: "Signed", variant: "default", icon: CheckCircle2, color: "text-green-600 dark:text-green-400" },
  declined: { label: "Declined", variant: "destructive", icon: AlertTriangle, color: "text-destructive" },
  void: { label: "Cancelled", variant: "destructive", icon: Ban, color: "text-destructive" },
};

export type EnvelopeDetail = Envelope & {
  signers: Signer[];
  communicationLogs: CommunicationLog[];
  auditEvents: AuditEvent[];
};

export type PlacementReason = { code: string; message: string };

/** apiRequest errors look like "409: {json}"; surface the server's message. */
export function apiErrorMessage(err: Error): string {
  const match = err.message.match(/^\d{3}: ([\s\S]*)$/);
  if (!match) return err.message;
  try {
    const body = JSON.parse(match[1]);
    return typeof body?.message === "string" ? body.message : err.message;
  } catch {
    return match[1];
  }
}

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

export interface CredentialRowProps {
  label: string;
  value: string;
  signerId: number;
  field: string;
  onCopy: (value: string, label: string) => void;
  mono?: boolean;
  sensitive?: boolean;
}

export function CredentialRow({ label, value, signerId, field, onCopy, mono, sensitive }: CredentialRowProps) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground" data-testid={`label-cred-${field}-${signerId}`}>
        {label}
      </Label>
      <div className="flex items-center gap-2">
        <code
          className={`flex-1 min-w-0 truncate text-xs px-3 py-2 rounded-md bg-muted ${mono ? "font-mono" : ""} ${sensitive ? "select-all" : ""}`}
          data-testid={`text-cred-${field}-${signerId}`}
          title={value}
        >
          {value}
        </code>
        <Button
          size="sm"
          variant="outline"
          onClick={() => onCopy(value, label)}
          data-testid={`button-copy-${field}-${signerId}`}
        >
          <Copy className="h-3 w-3" />
        </Button>
      </div>
    </div>
  );
}

export function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-sm text-muted-foreground flex-shrink-0">{label}</span>
      <span className="text-sm text-right break-all">{value}</span>
    </div>
  );
}

export type StatusConfigEntry = (typeof statusConfig)[string];
