import "./_group.css";
import { useState } from "react";
import { format } from "date-fns";
import {
  ArrowLeft, FileText, CheckCircle2, SendHorizonal, Trash2,
  Users, MessageSquare, Shield, Award, ExternalLink,
} from "lucide-react";
import { Card, CardContent } from "./_shared/ui/card";
import { Button } from "./_shared/ui/button";
import { Badge } from "./_shared/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./_shared/ui/tabs";
import { Separator } from "./_shared/ui/separator";

const demoPdfUrl = `${import.meta.env.BASE_URL}documents/document-review-demo.pdf`;
const envelope = {
  subject: "DEMO — Sample document approval",
  externalRef: "DEMO-2026-001",
  status: "signed",
  totalPages: 3,
  webhookUrl: null,
  createdAt: "2026-01-12T09:00:00",
  updatedAt: "2026-01-14T14:30:00",
  originalPdfUrl: demoPdfUrl,
  signedPdfUrl: demoPdfUrl,
  communicationLogs: [{ id: 1 }, { id: 2 }],
  auditEvents: [
    { id: 1, eventType: "Sent for signing", timestamp: "2026-01-12T10:00:00" },
    { id: 2, eventType: "Invitations resent", timestamp: "2026-01-13T11:00:00" },
  ],
  signers: [
    { id: 1, lastViewedAt: "2026-01-14T14:00:00", signedAt: "2026-01-14T14:30:00" },
  ],
};
const config = { label: "Signed", variant: "default" as const, icon: CheckCircle2 };

export function Current() {
  const [notice, setNotice] = useState("");
  const stub = (action: string) => setNotice(`${action} is outside this extraction; no live account or backend is connected.`);
  const backLabel = "Back to dashboard";
  const backButton = (
    <Button variant="outline" onClick={() => stub("Dashboard navigation")} data-testid="button-back-detail">
      <ArrowLeft className="h-4 w-4 mr-2" aria-hidden="true" />
      {backLabel}
    </Button>
  );
  const StatusIcon = config.icon;

  return (
    <div className="document-review-extraction min-h-screen">
      <div className="px-6 pt-3 text-xs text-muted-foreground" role="status">
        Source extraction · fictional DEMO data · not a live account
        {notice && <span className="block mt-1">{notice}</span>}
      </div>
      <div className="flex flex-col h-full overflow-auto">
        <div className="p-6 space-y-6">
          {backButton}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-2xl font-semibold truncate" data-testid="text-envelope-subject">{envelope.subject}</h1>
                <Badge variant={config.variant} data-testid="badge-envelope-detail-status">
                  <StatusIcon className="h-3 w-3 mr-1" />
                  {config.label}
                </Badge>
              </div>
              <div className="flex items-center gap-4 mt-1 text-sm text-muted-foreground flex-wrap">
                {envelope.externalRef && <span>Ref: {envelope.externalRef}</span>}
                <span>Created {format(new Date(envelope.createdAt), "MMM d, yyyy 'at' h:mm a")}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => stub("Send for Further Signature")} data-testid="button-continue-envelope">
                <SendHorizonal className="h-4 w-4 mr-2" />
                Send for Further Signature
              </Button>
              <Button variant="ghost" size="icon" onClick={() => stub("Delete envelope")} data-testid="button-delete-envelope">
                <Trash2 className="h-4 w-4 text-destructive" />
              </Button>
            </div>
          </div>

          <Tabs value="overview" onValueChange={(value) => { if (value !== "overview") stub(`${value} tab`); }} className="w-full">
            <TabsList data-testid="tabs-envelope-detail">
              <TabsTrigger value="overview" data-testid="tab-overview">
                <FileText className="h-3.5 w-3.5 mr-1.5" />
                Overview
              </TabsTrigger>
              <TabsTrigger value="signers" data-testid="tab-signers">
                <Users className="h-3.5 w-3.5 mr-1.5" />
                Signers
              </TabsTrigger>
              <TabsTrigger value="communication" data-testid="tab-communication">
                <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
                Communication
                {envelope.communicationLogs?.length > 0 && (
                  <Badge variant="secondary" className="ml-1.5 text-xs">{envelope.communicationLogs.length}</Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="audit" data-testid="tab-audit">
                <Shield className="h-3.5 w-3.5 mr-1.5" />
                Audit Trail
              </TabsTrigger>
              <TabsTrigger value="certificate" data-testid="tab-certificate">
                <Award className="h-3.5 w-3.5 mr-1.5" />
                Certificate
              </TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="mt-4 space-y-4">
              <div className="grid md:grid-cols-2 gap-4">
                <Card>
                  <CardContent className="p-5 space-y-3">
                    <h3 className="font-medium text-sm">Document Info</h3>
                    <Separator />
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
              {envelope.originalPdfUrl && (
                <Card>
                  <CardContent className="p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <FileText className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm font-medium">Original PDF</span>
                      </div>
                      <a href={envelope.originalPdfUrl} target="_blank" rel="noopener noreferrer">
                        <Button variant="outline" size="sm" data-testid="button-view-original-pdf">
                          <ExternalLink className="h-3 w-3 mr-1.5" />
                          Open in New Tab
                        </Button>
                      </a>
                    </div>
                    <iframe
                      src={envelope.originalPdfUrl}
                      className="w-full border rounded-md"
                      style={{ height: "500px" }}
                      title="Document preview"
                      data-testid="pdf-preview"
                    />
                  </CardContent>
                </Card>
              )}
              {envelope.signedPdfUrl && (
                <Card>
                  <CardContent className="p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400" />
                        <span className="text-sm font-medium">Signed PDF</span>
                      </div>
                      <a href={envelope.signedPdfUrl} target="_blank" rel="noopener noreferrer">
                        <Button variant="outline" size="sm" data-testid="button-view-signed-pdf">
                          <ExternalLink className="h-3 w-3 mr-1.5" />
                          Open in New Tab
                        </Button>
                      </a>
                    </div>
                    <iframe
                      src={envelope.signedPdfUrl}
                      className="w-full border rounded-md"
                      style={{ height: "500px" }}
                      title="Signed document preview"
                      data-testid="signed-pdf-preview"
                    />
                  </CardContent>
                </Card>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-sm text-muted-foreground flex-shrink-0">{label}</span>
      <span className="text-sm text-right break-all">{value}</span>
    </div>
  );
}
