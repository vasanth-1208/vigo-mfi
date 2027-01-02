import React, { useEffect, useState } from 'react';
import { MessageCircle, MessageSquareText } from 'lucide-react';
import { useAuth, useBranch } from '../context/appContexts';
import {
  CustomerMessagePayload,
  CustomerMsgKind,
  CustomerMsgLang,
  buildSmsUrl,
  buildWhatsAppUrl,
  formatCustomerMessage,
  normalizeIndianPhone
} from '../utils/customerMessaging';

interface CustomerContactActionsProps {
  phone?: string | null;
  branchId?: string | null;
  kind: CustomerMsgKind;
  payload: CustomerMessagePayload;
  compact?: boolean;
  defaultLang?: CustomerMsgLang;
  showLangToggle?: boolean;
}

export const CustomerContactActions: React.FC<CustomerContactActionsProps> = ({
  phone,
  branchId,
  kind,
  payload,
  compact = false,
  defaultLang,
  showLangToggle = true
}) => {
  const { user } = useAuth();
  const { branches, selectedBranch, selectedBranchId } = useBranch();
  const resolvedDefaultLang: CustomerMsgLang =
    defaultLang ?? (user?.messageLanguage === 'TA' ? 'TA' : 'EN');
  const [lang, setLang] = useState<CustomerMsgLang>(resolvedDefaultLang);
  useEffect(() => {
    setLang(resolvedDefaultLang);
  }, [resolvedDefaultLang]);
  const validPhone = normalizeIndianPhone(phone);
  if (!validPhone) return null;

  const cleanTargetBranchId = branchId ? String(branchId) : '';
  const targetBranch =
    (cleanTargetBranchId && branches.find((b) => String(b._id) === cleanTargetBranchId)) ||
    (selectedBranchId && selectedBranchId !== 'ALL' && selectedBranch) ||
    branches.find((b) => b.active !== false) ||
    branches[0] ||
    null;

  const enrichedPayload: CustomerMessagePayload = {
    ...payload,
    branchName: payload.branchName || targetBranch?.name || '',
    branchPhone:
      payload.branchPhone ||
      (targetBranch?.cardConfig?.phone ? String(targetBranch.cardConfig.phone) : '') ||
      targetBranch?.phone ||
      ''
  };

  const msg = formatCustomerMessage(kind, lang, enrichedPayload, targetBranch?.messageTemplates);
  const smsHref = buildSmsUrl(validPhone, msg);
  const waHref = buildWhatsAppUrl(validPhone, msg);

  return (
    <div
      className={`inline-flex items-center ${compact ? 'gap-1' : 'gap-1.5'} flex-wrap`}
      onClick={(e) => e.stopPropagation()}
    >
      {showLangToggle && (
        <button
          type="button"
          onClick={() => setLang((prev) => (prev === 'EN' ? 'TA' : 'EN'))}
          className={`${
            compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-1 text-[10px]'
          } rounded-lg font-black border border-[#cde0d3] dark:border-[#244733] bg-[#f4faf6] dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] transition cursor-pointer`}
          title={lang === 'EN' ? 'Switch message to Tamil' : 'Switch message to English'}
        >
          {lang === 'EN' ? 'EN' : 'தமிழ்'}
        </button>
      )}
      <a
        href={smsHref}
        className={`inline-flex items-center gap-1 ${
          compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
        } rounded-lg font-bold bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 transition`}
        title={`Send 1-Tap SMS (${lang === 'TA' ? 'Tamil' : 'English'}) to ${validPhone}`}
      >
        <MessageSquareText className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
        <span>SMS</span>
      </a>
      <a
        href={waHref}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-1 ${
          compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
        } rounded-lg font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 transition`}
        title={`Send WhatsApp (${lang === 'TA' ? 'Tamil' : 'English'}) to ${validPhone}`}
      >
        <MessageCircle className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
        <span>WA</span>
      </a>
    </div>
  );
};
