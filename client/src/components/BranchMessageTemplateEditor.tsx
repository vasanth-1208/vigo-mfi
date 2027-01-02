import React, { useRef, useState } from 'react';
import { MessageSquareText, RotateCcw, Plus } from 'lucide-react';
import { BranchMessageTemplateKey, BranchMessageTemplates } from '../types';
import {
  ALL_MESSAGE_FIELDS,
  CustomerMsgLang,
  DEFAULT_MESSAGE_TEMPLATES,
  MESSAGE_CASE_LIST,
  estimateSmsSegmentInfo,
  formatCustomerMessage
} from '../utils/customerMessaging';

interface BranchMessageTemplateEditorProps {
  value: BranchMessageTemplates;
  onChange: (next: BranchMessageTemplates) => void;
  applyToAllBranches: boolean;
  onToggleApplyToAllBranches: (val: boolean) => void;
  branchName?: string;
  branchPhone?: string;
  branchCount?: number;
}

export const BranchMessageTemplateEditor: React.FC<BranchMessageTemplateEditorProps> = ({
  value,
  onChange,
  applyToAllBranches,
  onToggleApplyToAllBranches,
  branchName,
  branchPhone,
  branchCount = 1
}) => {
  const [activeCase, setActiveCase] = useState<BranchMessageTemplateKey>('RECEIPT');
  const [activeLang, setActiveLang] = useState<CustomerMsgLang>('EN');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const activeMeta =
    MESSAGE_CASE_LIST.find((c) => c.key === activeCase) || MESSAGE_CASE_LIST[0];
  const savedVal = value?.[activeCase]?.[activeLang] || '';
  const isCustom = savedVal.trim().length > 0;
  const effectiveText = isCustom ? savedVal : DEFAULT_MESSAGE_TEMPLATES[activeCase][activeLang];

  const previewMsg = formatCustomerMessage(
    activeCase,
    activeLang,
    {
      ...activeMeta.samplePayload,
      branchName: branchName || activeMeta.samplePayload.branchName,
      branchPhone: branchPhone || activeMeta.samplePayload.branchPhone
    },
    value
  );
  const segInfo = estimateSmsSegmentInfo(previewMsg);

  const setTemplateValue = (nextText: string) => {
    onChange({
      ...value,
      [activeCase]: {
        ...(value?.[activeCase] || { EN: '', TA: '' }),
        [activeLang]: nextText
      }
    });
  };

  const handleInsertField = (token: string) => {
    const snippet = `{{${token}}}`;
    const el = textareaRef.current;
    const baseText = isCustom ? savedVal : effectiveText;
    if (!el) {
      setTemplateValue(`${baseText}${baseText && !baseText.endsWith(' ') ? ' ' : ''}${snippet}`);
      return;
    }
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : baseText.length;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : baseText.length;
    const before = baseText.slice(0, start);
    const after = baseText.slice(end);
    const updated = `${before}${snippet}${after}`;
    setTemplateValue(updated);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        const cursor = start + snippet.length;
        textareaRef.current.setSelectionRange(cursor, cursor);
      }
    });
  };

  return (
    <div className="p-3.5 rounded-xl bg-[#f4faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquareText className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
          <div>
            <div className="text-[11px] font-black text-emerald-950 dark:text-emerald-200 uppercase tracking-wide">
              SMS & WhatsApp Message Layouts (Stored in DB)
            </div>
            <p className="text-[10px] text-stone-500 dark:text-stone-400">
              Select a scenario & language, tap field chips to insert dynamically, and preview the exact message.
            </p>
          </div>
        </div>
        <div className="inline-flex items-center gap-1 bg-white dark:bg-[#173122] p-0.5 rounded-lg border border-[#cde0d3] dark:border-[#244733]">
          {(['EN', 'TA'] as const).map((lng) => (
            <button
              key={lng}
              type="button"
              onClick={() => setActiveLang(lng)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                activeLang === lng
                  ? 'bg-[#1f6337] dark:bg-emerald-600 text-white'
                  : 'text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-[#1e3d2b]'
              }`}
            >
              {lng === 'EN' ? 'English' : 'தமிழ்'}
            </button>
          ))}
        </div>
      </div>

      {/* Case Selector Pills */}
      <div className="flex flex-wrap gap-1.5">
        {MESSAGE_CASE_LIST.map((item) => {
          const hasCustom = Boolean(
            (value?.[item.key]?.EN || '').trim() || (value?.[item.key]?.TA || '').trim()
          );
          const isSelected = activeCase === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveCase(item.key)}
              className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer inline-flex items-center gap-1 ${
                isSelected
                  ? 'bg-[#1f6337] text-white border-emerald-700 shadow-xs'
                  : 'bg-white dark:bg-[#13291c] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-emerald-50 dark:hover:bg-[#1e3d2b]'
              }`}
            >
              <span>{item.shortLabel}</span>
              {hasCustom && (
                <span
                  className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-amber-300' : 'bg-emerald-500'}`}
                  title="Custom template saved"
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="text-[11px] font-semibold text-stone-600 dark:text-stone-300 bg-white/80 dark:bg-[#13291c] px-2.5 py-1.5 rounded-lg border border-[#cde0d3] dark:border-[#244733] flex items-center justify-between gap-2">
        <span>
          <strong className="text-stone-900 dark:text-emerald-200">{activeMeta.label}:</strong> {activeMeta.description}
        </span>
        {isCustom ? (
          <button
            type="button"
            onClick={() => setTemplateValue('')}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[10px] font-bold shrink-0 cursor-pointer"
            title="Clear custom text and revert to built-in default"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset Default</span>
          </button>
        ) : (
          <span className="text-[10px] font-bold text-stone-400 dark:text-stone-500 shrink-0">
            Using Built-in Default
          </span>
        )}
      </div>

      {/* Clickable Dynamic Field Chips */}
      <div className="space-y-1">
        <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 block">
          Click Fields to Insert into Message:
        </span>
        <div className="flex flex-wrap gap-1">
          {ALL_MESSAGE_FIELDS.map((fld) => {
            const isRecommended = activeMeta.recommendedFields.includes(fld.token);
            return (
              <button
                key={fld.token}
                type="button"
                onClick={() => handleInsertField(fld.token)}
                title={`${fld.label}: ${fld.hint}`}
                className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[10px] font-semibold border transition cursor-pointer ${
                  isRecommended
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100'
                    : 'bg-white dark:bg-[#13291c] text-stone-600 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-stone-100'
                }`}
              >
                <Plus className="w-2.5 h-2.5 opacity-70" />
                <span>{fld.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Template Textarea */}
      <div>
        <textarea
          ref={textareaRef}
          rows={3}
          value={effectiveText}
          onChange={(e) => setTemplateValue(e.target.value)}
          placeholder="Type message layout or tap field buttons above..."
          className="w-full px-3 py-2 bg-white dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-lg font-medium text-xs text-slate-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
        />
      </div>

      {/* Live Preview */}
      <div className="p-2.5 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50 space-y-1">
        <div className="flex items-center justify-between text-[10px] font-bold text-emerald-900 dark:text-emerald-300">
          <span>LIVE PREVIEW ({activeLang === 'EN' ? 'English' : 'தமிழ்'})</span>
          <span className="font-mono text-stone-600 dark:text-stone-400">
            {segInfo.chars} chars • {segInfo.segments} {segInfo.isUnicode ? 'Unicode' : 'GSM'} SMS part{segInfo.segments === 1 ? '' : 's'}
          </span>
        </div>
        <p className="text-xs text-slate-800 dark:text-stone-200 whitespace-pre-wrap break-words leading-relaxed">
          {previewMsg || '—'}
        </p>
      </div>

      {branchCount > 1 && (
        <label className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50/80 dark:bg-[#1b2e1b] border border-amber-300 dark:border-[#ecc26a]/40 text-amber-950 dark:text-[#ecc26a] cursor-pointer text-[11px] font-bold">
          <input
            type="checkbox"
            checked={applyToAllBranches}
            onChange={(e) => onToggleApplyToAllBranches(e.target.checked)}
            className="rounded accent-emerald-600 w-4 h-4 cursor-pointer"
          />
          <span>Apply these SMS &amp; WhatsApp message templates to ALL {branchCount} active branches</span>
        </label>
      )}
    </div>
  );
};
