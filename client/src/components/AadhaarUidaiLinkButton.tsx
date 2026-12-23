import React, { useState } from 'react';
import { Check, ExternalLink } from 'lucide-react';
import { sanitizeAadhaarInput } from '../utils/phoneValidation';

export const UIDAI_DOWNLOAD_URL = 'https://myaadhaar.uidai.gov.in/genricDownloadAadhaar/en';

interface AadhaarUidaiLinkButtonProps {
  aadhaar?: string | null;
  phone?: string | null;
  dark?: boolean;
}

/**
 * Small link button shown next to Aadhaar fields: opens the official UIDAI Download Aadhaar portal
 * and copies the customer's Aadhaar number to clipboard for immediate paste, with mobile info in tooltip.
 */
export const AadhaarUidaiLinkButton: React.FC<AadhaarUidaiLinkButtonProps> = ({
  aadhaar,
  phone,
  dark = false
}) => {
  const [copied, setCopied] = useState(false);

  const cleanAadhaar = sanitizeAadhaarInput(aadhaar || '');
  const cleanPhone = String(phone || '').trim();

  const handleOpenUidai = async () => {
    if (cleanAadhaar) {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(cleanAadhaar);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2500);
        }
      } catch {
        // Ignore clipboard errors in restricted browser contexts
      }
    }
    window.open(UIDAI_DOWNLOAD_URL, '_blank', 'noopener,noreferrer');
  };

  const titleParts = ['Open UIDAI Aadhaar Download page'];
  if (cleanAadhaar) titleParts.push(`Copies Aadhaar (${cleanAadhaar})`);
  if (cleanPhone) titleParts.push(`Mobile: ${cleanPhone}`);

  return (
    <button
      type="button"
      onClick={handleOpenUidai}
      title={titleParts.join(' • ')}
      className={
        dark
          ? 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-sky-500/40 bg-sky-950/60 hover:bg-sky-900/70 text-sky-300 text-[10px] font-bold cursor-pointer transition shrink-0'
          : 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 text-[10px] font-bold cursor-pointer transition shrink-0'
      }
    >
      {copied ? <Check className="w-2.5 h-2.5 text-emerald-500" /> : <ExternalLink className="w-2.5 h-2.5" />}
      <span>{copied ? 'Copied & Opened' : 'UIDAI'}</span>
    </button>
  );
};
