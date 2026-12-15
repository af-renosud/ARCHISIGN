import { useState } from "react";
import { Ban } from "lucide-react";

// A cancelled response must replace the page even when a query still has
// previously cached data, or when an action was submitted from an open tab.
export function useInvitationAccess(token: string | undefined) {
  const [revoked, setRevoked] = useState<string>();
  async function request(url: string, init?: RequestInit) {
    const response = await fetch(url, { ...init, cache: "no-store" });
    if (response.status === 410) {
      setRevoked(token);
      throw new Error("This signing request has been cancelled.");
    }
    return response;
  }
  return { cancelled: !!token && revoked === token, request };
}

export function CancelledInvitation() {
  return <main className="min-h-[100dvh] bg-background flex items-center justify-center p-5">
    <section role="alert" className="max-w-md rounded-xl border bg-card p-8 text-center shadow-sm">
      <Ban className="mx-auto mb-4 size-9 text-muted-foreground" aria-hidden="true" />
      <h1 className="text-xl font-semibold">Signing request cancelled</h1>
      <p className="mt-3 text-sm text-muted-foreground">The sender cancelled this request. This link and any verification codes no longer work. Contact the sender if you need a new invitation.</p>
    </section>
  </main>;
}
