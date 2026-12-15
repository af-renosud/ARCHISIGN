import { TabsContent } from "@/components/ui/tabs";
import { Card, CardContent } from "@/components/ui/card";
import { format } from "date-fns";
import { Shield } from "lucide-react";
import type { EnvelopeDetail } from "./envelopeDetailShared";

interface AuditTabProps {
  envelope: EnvelopeDetail;
}

/**
 * Audit trail tab.
 * Moved word for word from pages/envelope-detail.tsx; all state stays in the
 * page and arrives through props with the same names.
 */
export function AuditTab({
  envelope,
}: AuditTabProps) {
  return (
    <TabsContent value="audit" className="mt-4">
      {envelope.auditEvents?.length > 0 ? (
        <Card>
          <CardContent className="p-0">
            <div className="divide-y">
              {envelope.auditEvents.map((event) => (
                <div key={event.id} className="flex items-center gap-3 p-4">
                  <div className="flex h-2 w-2 rounded-full bg-primary flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm">{event.eventType}</p>
                    {event.eventType === "Envelope cancelled" && envelope.declineReason && (
                      <p className="text-sm break-words text-muted-foreground">{envelope.declineReason}</p>
                    )}
                    {event.actorEmail && <p className="text-xs text-muted-foreground">{event.actorEmail}</p>}
                  </div>
                  <span className="text-xs text-muted-foreground flex-shrink-0">
                    {format(new Date(event.timestamp), "PPp")}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <Shield className="h-10 w-10 text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">No audit events yet</p>
        </div>
      )}
    </TabsContent>
  );
}
