// Return targets are dashboard-only, never arbitrary URLs or other app routes.
export function dashboardReturnUrl(search: string): string | null {
  const candidate = new URLSearchParams(search).get("returnTo");
  if (!candidate || !(candidate === "/" || candidate.startsWith("/?"))) return null;
  try {
    const url = new URL(candidate, "https://dashboard.invalid");
    if (url.origin !== "https://dashboard.invalid" || url.pathname !== "/" || url.hash) return null;
    const params = new URLSearchParams();
    url.searchParams.forEach((value, key) => {
      if (["project", "partner", "q", "status", "statuses"].includes(key)) params.set(key, value);
    });
    return params.size ? `/?${params}` : "/";
  } catch {
    return null;
  }
}

const scrollPositions = new Map<string, number>();
const storageKey = "archisign:dashboard:lastScroll";

export function saveDashboardScroll(url: string, top: number) {
  scrollPositions.set(url, top);
  // Bound in-memory history; session storage holds only the most recent list.
  if (scrollPositions.size > 30) scrollPositions.delete(scrollPositions.keys().next().value!);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ url, top }));
  } catch { /* Scroll restoration still works in this tab without storage. */ }
}

export function loadDashboardScroll(url: string): number {
  if (scrollPositions.has(url)) return scrollPositions.get(url)!;
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) || "null");
    if (stored?.url === url && Number.isFinite(stored.top) && stored.top >= 0) return stored.top;
  } catch { /* Missing or disabled storage starts at the top. */ }
  return 0;
}
