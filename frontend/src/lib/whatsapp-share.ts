/** Shares a bill through a wa.me link. Nothing is sent by FloSalon itself: WhatsApp opens with the text filled in. */

export interface BillShareText {
  businessName: string;
  /** Already translated and formatted lines; empty strings make blank lines. */
  lines: string[];
}

export function getWhatsAppShareUrl(text: BillShareText, phoneE164: string): string {
  const message = [`*${text.businessName}*`, ...text.lines].join('\n');
  return `https://wa.me/${phoneE164.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
}

/** Opens the share link and reports whether it opened. Call it directly from a click, or browsers block the window. */
export async function shareBillViaWhatsApp(text: BillShareText, phoneE164: string): Promise<boolean> {
  const url = getWhatsAppShareUrl(text, phoneE164);
  if (window.electronAPI?.openWhatsAppShare) {
    const result = await window.electronAPI.openWhatsAppShare(url);
    return result?.success === true;
  }
  const popup = window.open('', '_blank');
  if (!popup) return false;
  popup.opener = null;
  popup.location.href = url;
  return true;
}
