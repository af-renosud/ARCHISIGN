import type React from "react";
import { TabsContent } from "@/components/ui/tabs";
import { Card, CardContent } from "@/components/ui/card";
import { MessageSquare, Send } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { format } from "date-fns";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import type { UseMutationResult } from "@tanstack/react-query";
import type { EnvelopeDetail } from "./envelopeDetailShared";

interface CommunicationTabProps {
  envelope: EnvelopeDetail;
  replyMessage: string;
  setReplyMessage: React.Dispatch<React.SetStateAction<string>>;
  replyMutation: UseMutationResult<Response, Error, string, unknown>;
}

/**
 * Communication tab: message log and the reply box for queried envelopes.
 * Moved word for word from pages/envelope-detail.tsx; all state stays in the
 * page and arrives through props with the same names.
 */
export function CommunicationTab({
  envelope,
  replyMessage,
  setReplyMessage,
  replyMutation,
}: CommunicationTabProps) {
  return (
    <TabsContent value="communication" className="mt-4 space-y-4">
      {envelope.communicationLogs?.length > 0 ? (
        <div className="space-y-3">
          {envelope.communicationLogs.map((log) => (
            <Card key={log.id}>
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <div className={`flex h-8 w-8 items-center justify-center rounded-md flex-shrink-0 ${log.isExternalQuery ? "bg-destructive/10" : "bg-primary/10"}`}>
                    <MessageSquare className={`h-4 w-4 ${log.isExternalQuery ? "text-destructive" : "text-primary"}`} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium">{log.senderEmail}</span>
                      {log.isExternalQuery && <Badge variant="destructive" className="text-xs">Query</Badge>}
                      <span className="text-xs text-muted-foreground">{format(new Date(log.timestamp), "PPp")}</span>
                    </div>
                    <p className="text-sm mt-1 text-muted-foreground whitespace-pre-wrap">{log.messageBody}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <MessageSquare className="h-10 w-10 text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">No communication yet</p>
        </div>
      )}

      {envelope.status === "queried" && (
        <Card>
          <CardContent className="p-4 space-y-3">
            <h4 className="text-sm font-medium">Reply to Query</h4>
            <Textarea
              placeholder="Type your response to the signer's query..."
              value={replyMessage}
              onChange={(e) => setReplyMessage(e.target.value)}
              rows={3}
              data-testid="input-reply-message"
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                onClick={() => replyMutation.mutate(replyMessage)}
                disabled={!replyMessage.trim() || replyMutation.isPending}
                data-testid="button-send-reply"
              >
                <Send className="h-3 w-3 mr-1.5" />
                {replyMutation.isPending ? "Sending..." : "Send Reply"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </TabsContent>
  );
}
