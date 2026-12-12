import type React from "react";
import { TabsContent } from "@/components/ui/tabs";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { format } from "date-fns";
import { DocumentReview } from "@/components/document-review";
import { InfoRow, type EnvelopeDetail, type StatusConfigEntry } from "./envelopeDetailShared";

interface OverviewTabProps {
  envelope: EnvelopeDetail;
  config: StatusConfigEntry;
  setActiveTab: React.Dispatch<React.SetStateAction<string>>;
}

/**
 * Overview tab: envelope details, timeline and the document review panel.
 * Moved word for word from pages/envelope-detail.tsx; all state stays in the
 * page and arrives through props with the same names.
 */
export function OverviewTab({
  envelope,
  config,
  setActiveTab,
}: OverviewTabProps) {
  return (
    <TabsContent value="overview" className="mt-4 space-y-4">
      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardContent className="p-5 space-y-3">
            <h3 className="font-medium text-sm">Document Info</h3>
            <Separator />
            <div data-testid="summary-envelope-id">
              <InfoRow label="Envelope ID" value={`#${envelope.id}`} />
            </div>
            <InfoRow label="Subject" value={envelope.subject} />
            <InfoRow label="Reference" value={envelope.externalRef || "—"} />
            <InfoRow label="Total Pages" value={String(envelope.totalPages)} />
            <InfoRow label="Status" value={config.label} />
            {envelope.webhookUrl && <InfoRow label="Webhook" value={envelope.webhookUrl} />}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5 space-y-3">
            <h3 className="font-medium text-sm">Timeline</h3>
            <Separator />
            <InfoRow label="Created" value={format(new Date(envelope.createdAt), "PPp")} />
            {(() => {
              const evts = [...(envelope.auditEvents || [])].sort(
                (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
              );
              const sentEvt = evts.find((e) => /sent for signing|sent via api|invitation/i.test(e.eventType));
              const resentEvts = evts.filter((e) => /resent/i.test(e.eventType));
              return (
                <>
                  {sentEvt && (
                    <div data-testid="row-timeline-sent">
                      <InfoRow label="Sent" value={format(new Date(sentEvt.timestamp), "PPp")} />
                    </div>
                  )}
                  {resentEvts.map((e, i) => (
                    <div key={e.id ?? i} data-testid={`row-timeline-resent-${i}`}>
                      <InfoRow
                        label={resentEvts.length > 1 ? `Resent (${i + 1})` : "Resent"}
                        value={format(new Date(e.timestamp), "PPp")}
                      />
                    </div>
                  ))}
                </>
              );
            })()}
            <InfoRow label="Last Updated" value={format(new Date(envelope.updatedAt), "PPp")} />
            {envelope.signers?.some(s => s.lastViewedAt) && (
              <InfoRow label="Last Viewed" value={format(new Date(envelope.signers.find(s => s.lastViewedAt)!.lastViewedAt!), "PPp")} />
            )}
            {envelope.signers?.some(s => s.signedAt) && (
              <InfoRow label="Signed" value={format(new Date(envelope.signers.find(s => s.signedAt)!.signedAt!), "PPp")} />
            )}
          </CardContent>
        </Card>
      </div>
      <DocumentReview
        key={envelope.id}
        envelopeId={envelope.id}
        subject={envelope.subject}
        reference={envelope.externalRef}
        totalPages={envelope.totalPages}
        originalUrl={envelope.originalPdfUrl}
        signedUrl={envelope.signedPdfUrl}
        onCertificate={() => {
          setActiveTab("certificate");
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-testid="tab-certificate"]')?.focus());
        }}
      />
    </TabsContent>
  );
}
