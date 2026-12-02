export const QUOTE_WAIT_SECONDS = 90;
export const ASSISTANCE_PHONE = "+91 96259 17902";
export const ASSISTANCE_PHONE_URL = "tel:+919625917902";

export function quoteWaitProgress(startedAt: number, now: number) {
  const elapsed = Math.max(0, now - startedAt);
  return Math.min(100, elapsed / (QUOTE_WAIT_SECONDS * 1000) * 100);
}

export function quoteWaitStart(createdAt: string | undefined, fallback: number, now: number) {
  const saved = Date.parse(createdAt ?? "");
  return Number.isFinite(saved) ? Math.min(saved, now) : fallback;
}

export function assistanceWhatsAppUrl(requestId?: string) {
  const id = requestId?.trim();
  const message = "Hello Team Darji! I have submitted a tailoring request and would like assistance with my booking."
    + (id ? ` My Request ID is ${id}.` : "");
  return `https://wa.me/919625917902?text=${encodeURIComponent(message)}`;
}

export function quoteExperience(quoteCount: number, expired: boolean, showLateQuotes: boolean) {
  if (expired && !showLateQuotes) return "assistance";
  return quoteCount > 0 ? "quotes" : expired ? "assistance" : "waiting";
}

// Opening directly avoids canOpenURL false negatives from native app-query restrictions.
export async function openAssistanceLink(url: string, openURL: (url: string) => Promise<unknown>) {
  try {
    await openURL(url);
    return true;
  } catch {
    return false;
  }
}
