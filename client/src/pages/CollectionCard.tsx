import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, Printer, Settings2, X, Check, Edit3, AlertCircle } from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { formatShortLoanNumber } from '../utils/loanNumber';
import { isMonthlyLoan } from '../utils/scheduleLabel';
import { BranchCardConfig, EMPTY_COLLECTION_CARD_CONFIG, formatCardGroupName, mergeCardConfig } from '../utils/collectionCardConfig';
import { splitAiswaryaPulliRuns, splitAiswaryaSegments } from '../utils/tamilAiswarya';
import { generateCollectionCardVectorPdf } from '../utils/collectionCardPdf';
import { sanitizePhoneInput, validateOptionalPhone10, formatGuardianDisplay } from '../utils/phoneValidation';
import { uiAlert } from '../utils/uiConfirm';

const AiswaryaText: React.FC<{ text: string; color?: string }> = ({ text, color }) => {
  const segments = useMemo(() => splitAiswaryaSegments(text), [text]);
  return (
    <>
      {segments.map((seg, idx) => {
        if (!seg.isTamil) {
          return (
            <span
              key={idx}
              style={{
                fontFamily: "'Times New Roman', serif",
                ...(color ? { color } : {})
              }}
            >
              {seg.text}
            </span>
          );
        }
        const parts = splitAiswaryaPulliRuns(seg.text);
        return (
          <span
            key={idx}
            style={{
              fontFamily: "'Tamil-Aiswarya', 'Noto Serif Tamil', serif",
              ...(color ? { color } : {})
            }}
          >
            {parts.map((part, pIdx) =>
              part.pulliShiftEm !== undefined ? (
                <span key={pIdx} style={{ position: 'relative', left: `${part.pulliShiftEm}em`, ...(color ? { color } : {}) }}>
                  {part.text}
                </span>
              ) : (
                <React.Fragment key={pIdx}>{part.text}</React.Fragment>
              )
            )}
          </span>
        );
      })}
    </>
  );
};

function formatCardDate(val?: string | Date | null): string {
  if (!val) return '';
  const d = new Date(val);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

function getFrequencyTenureText(loan: any): string {
  if (!loan) return '';
  if (isMonthlyLoan(loan)) {
    return `MONTHLY    /    ${loan.tenureWeeks || 0} MONTHS`;
  }
  return `WEEKLY    /    ${loan.tenureWeeks || 0} WEEKS`;
}

interface CardSheetProps {
  loan: any;
  installments: any[];
  cardConfig: BranchCardConfig;
  overrides: {
    guardianRelation: string;
    guardianName: string;
    memberAddress: string;
    memberCount: string;
    centerName: string;
  };
  sheet1Ref?: React.RefObject<HTMLDivElement | null>;
  sheet2Ref?: React.RefObject<HTMLDivElement | null>;
}

const CardSheets: React.FC<CardSheetProps> = ({
  loan,
  installments,
  cardConfig,
  overrides,
  sheet1Ref,
  sheet2Ref
}) => {
  const customer = loan.customerId || {};
  const group = loan.groupId || {};

  const instMap = useMemo(() => {
    const m = new Map<number, any>();
    for (const inst of installments || []) {
      m.set(Number(inst.installmentNumber), inst);
    }
    return m;
  }, [installments]);

  const leftRows = useMemo(() => Array.from({ length: 35 }, (_, i) => i + 1), []);
  const rightRows = useMemo(() => Array.from({ length: 25 }, (_, i) => i + 36), []);

  const closedDateText =
    (loan.status === 'CLOSED' || loan.status === 'SETTLED') && (loan.closedDate || loan.settledDate)
      ? formatCardDate(loan.closedDate || loan.settledDate)
      : '';

  const centerDisplay = overrides.centerName ?? formatCardGroupName(group.name || '');
  const memberNameDisplay = customer.name || loan.customerName || '';
  const guardianDisplay = formatGuardianDisplay(overrides.guardianName, overrides.guardianRelation);
  const addressDisplay = overrides.memberAddress;
  const memberPhoneDisplay = customer.phone && customer.phone !== '-' ? customer.phone : '';
  const nomineePhoneDisplay = customer.nomineePhone && customer.nomineePhone !== '-' ? customer.nomineePhone : '';
  const loanDateDisplay = formatCardDate(loan.disbursedDate || loan.loanDate || loan.createdAt);
  const loanAmountDisplay = `${Number(loan.principal || 0).toLocaleString('en-IN')}/-`;
  const tenureDisplay = getFrequencyTenureText(loan);
  const memberCountDisplay = overrides.memberCount;

  const baseSheetStyle: React.CSSProperties = {
    width: '355.6mm',
    height: '215.9mm',
    padding: '10.45mm 11.1mm 10.45mm 24.5mm',
    boxSizing: 'border-box',
    backgroundColor: '#ffffff',
    color: '#003399',
    fontFamily: "'Times New Roman', 'Noto Serif Tamil', 'Vijaya', 'Latha', 'Nirmala UI', Georgia, serif",
    overflow: 'hidden',
    position: 'relative',
    WebkitPrintColorAdjust: 'exact',
    printColorAdjust: 'exact'
  };

  const renderLedgerTable = (
    rowNumbers: number[],
    isRightHalf: boolean,
    closingFooterContent?: React.ReactNode
  ) => {
    const colWidths = isRightHalf
      ? ['14.5mm', '29mm', '14.5mm', '17mm', '17mm', '26mm', '33mm']
      : ['14.5mm', '27mm', '14.5mm', '17mm', '17mm', '26mm', '35mm'];
    const rowHeight = '5.05mm';

    return (
      <div style={{ width: '151mm', backgroundColor: '#ffffff' }}>
        <table
          style={{
            width: '151mm',
            borderCollapse: 'collapse',
            tableLayout: 'fixed',
            backgroundColor: '#ffffff',
            color: '#000000',
            fontSize: '11.5pt',
            lineHeight: 1.15
          }}
        >
          <colgroup>
            {colWidths.map((w, idx) => (
              <col key={idx} style={{ width: w }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ height: '8mm' }}>
              <th
                rowSpan={2}
                style={{
                  border: '1px solid #000000',
                  backgroundColor: '#ffffff',
                  color: '#000000',
                  padding: '0.5mm 1mm',
                  textAlign: 'center',
                  verticalAlign: 'middle',
                  fontWeight: 700,
                  fontSize: '12pt',
                  lineHeight: 1.2
                }}
              >
                <AiswaryaText text="வ.எண்" color="#000000" />
              </th>
              <th
                rowSpan={2}
                style={{
                  border: '1px solid #000000',
                  backgroundColor: '#ffffff',
                  color: '#000000',
                  padding: '0.5mm 0.5mm',
                  textAlign: 'center',
                  verticalAlign: 'middle',
                  fontWeight: 700,
                  fontSize: '11pt',
                  lineHeight: 1.2
                }}
              >
                <AiswaryaText text="பணம் செலுத்த" color="#000000" />
                <br />
                <AiswaryaText text="வேண்டிய தேதி" color="#000000" />
              </th>
              <th
                colSpan={4}
                style={{
                  border: '1px solid #000000',
                  backgroundColor: '#ffffff',
                  color: '#000000',
                  height: '8mm',
                  padding: '0.5mm 1mm',
                  textAlign: 'center',
                  verticalAlign: 'middle',
                  fontWeight: 700,
                  fontSize: '12pt',
                  lineHeight: 1.2
                }}
              >
                <AiswaryaText text="தொகை செலுத்தியது" color="#000000" />
              </th>
              <th
                rowSpan={2}
                style={{
                  border: '1px solid #000000',
                  backgroundColor: '#ffffff',
                  color: '#000000',
                  padding: '0.5mm 1mm',
                  textAlign: 'center',
                  verticalAlign: 'middle',
                  fontWeight: 700,
                  fontSize: '12pt',
                  lineHeight: 1.2
                }}
              >
                <AiswaryaText text="கையொப்பம்" color="#000000" />
              </th>
            </tr>
            <tr style={{ height: '8mm' }}>
              {['அசல்', 'வட்டி', 'சேமிப்பு', 'மொத்தம்'].map((hdr) => (
                <th
                  key={hdr}
                  style={{
                    border: '1px solid #000000',
                    backgroundColor: '#ffffff',
                    color: '#000000',
                    height: '8mm',
                    padding: '0.5mm',
                    textAlign: 'center',
                    verticalAlign: 'middle',
                    fontWeight: 700,
                    fontSize: '12pt',
                    lineHeight: 1.2
                  }}
                >
                  <AiswaryaText text={hdr} color="#000000" />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowNumbers.map((num) => {
              const inst = instMap.get(num);
              const hasInst = Boolean(inst);
              const dueDateStr = inst && inst.dueDate ? formatCardDate(inst.dueDate) : '';

              return (
                <tr key={num} style={{ height: rowHeight }}>
                  <td
                    style={{
                      border: '1px solid #000000',
                      textAlign: 'center',
                      verticalAlign: 'middle',
                      fontWeight: 400,
                      fontSize: '11.5pt',
                      padding: '0 0.5mm',
                      fontFamily: "'Times New Roman', serif"
                    }}
                  >
                    {num}
                  </td>
                  <td
                    style={{
                      border: '1px solid #000000',
                      textAlign: 'center',
                      verticalAlign: 'middle',
                      fontSize: '9.5pt',
                      padding: '0 0.5mm',
                      fontFamily: "'Times New Roman', serif"
                    }}
                  >
                    {dueDateStr}
                  </td>
                  <td
                    style={{
                      border: '1px solid #000000',
                      textAlign: 'center',
                      verticalAlign: 'middle',
                      fontSize: '11.5pt',
                      padding: '0 0.5mm',
                      fontFamily: "'Times New Roman', serif"
                    }}
                  >
                    {hasInst ? Number(inst.allocatedPrincipal ?? 0) : ''}
                  </td>
                  <td
                    style={{
                      border: '1px solid #000000',
                      textAlign: 'center',
                      verticalAlign: 'middle',
                      fontSize: '11.5pt',
                      padding: '0 0.5mm',
                      fontFamily: "'Times New Roman', serif"
                    }}
                  >
                    {hasInst ? Number(inst.allocatedInterest ?? 0) : ''}
                  </td>
                  <td
                    style={{
                      border: '1px solid #000000',
                      textAlign: 'center',
                      verticalAlign: 'middle',
                      fontSize: '11.5pt',
                      padding: '0 0.5mm',
                      fontFamily: "'Times New Roman', serif"
                    }}
                  >
                    {hasInst ? Number(inst.allocatedSavings ?? 0) : ''}
                  </td>
                  <td
                    style={{
                      border: '1px solid #000000',
                      textAlign: 'center',
                      verticalAlign: 'middle',
                      fontWeight: 400,
                      fontSize: '11.5pt',
                      padding: '0 0.5mm',
                      fontFamily: "'Times New Roman', serif"
                    }}
                  >
                    {hasInst ? Number(inst.expectedAmount ?? 0) : ''}
                  </td>
                  <td
                    style={{
                      border: '1px solid #000000',
                      textAlign: 'center',
                      verticalAlign: 'middle',
                      fontSize: '8.5pt',
                      padding: '0 0.5mm'
                    }}
                  />
                </tr>
              );
            })}
            {isRightHalf && closingFooterContent && (
              <tr>
                <td
                  colSpan={7}
                  style={{
                    border: '1px solid #000000',
                    backgroundColor: '#ffffff',
                    padding: 0,
                    verticalAlign: 'top'
                  }}
                >
                  {closingFooterContent}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <div className="collection-card-sheets space-y-6 print:space-y-0">
      {/* ==================== PAGE 1: BACK COVER (LEFT) + FRONT COVER (RIGHT) ==================== */}
      <div ref={sheet1Ref} className="collection-card-sheet shadow-lg print:shadow-none" style={baseSheetStyle}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'stretch',
            width: '100%',
            height: '100%'
          }}
        >
          {/* LEFT HALF: BACK COVER (AIM, PLEDGE, RULES) - 151mm symmetric with Front Cover & Page 2 */}
          <div
            style={{
              width: '151mm',
              height: '195mm',
              border: '1px solid #000000',
              padding: '3.5mm 4.5mm 5mm',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              color: '#003399'
            }}
          >
            <div>
              <div
                style={{
                  textAlign: 'center',
                  fontSize: '14pt',
                  fontWeight: 700,
                  textDecoration: 'underline',
                  marginBottom: '2mm',
                  color: '#003399'
                }}
              >
                <AiswaryaText text={cardConfig.aimTitle} color="#003399" />
              </div>
              <div style={{ textAlign: 'center', fontSize: '12pt', lineHeight: 1.4, marginBottom: '2mm', color: '#003399' }}>
                <AiswaryaText text={cardConfig.aimText} color="#003399" />
              </div>
            </div>

            <div style={{ borderTop: '1px solid #003399', margin: '0 -5mm' }} />

            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-evenly', padding: '1mm 0' }}>
              <div
                style={{
                  textAlign: 'center',
                  fontSize: '14pt',
                  fontWeight: 700,
                  textDecoration: 'underline',
                  color: '#003399'
                }}
              >
                <AiswaryaText text={cardConfig.pledgeTitle} color="#003399" />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '2.6mm', fontSize: '12pt', lineHeight: 1.28, color: '#003399' }}>
                {cardConfig.pledgeItems.map((item, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: '2.5mm', color: '#003399' }}>
                    <span style={{ fontSize: '9pt', lineHeight: 1.4, flexShrink: 0, color: '#003399', fontFamily: 'Wingdings, serif' }}>❖</span>
                    <span style={{ color: '#003399' }}>
                      <AiswaryaText text={item} color="#003399" />
                    </span>
                  </div>
                ))}

                {/* Insurance selection row with exact diamond bullet & 2 checkboxes matching docx */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '2.5mm', paddingTop: '0.5mm', color: '#003399' }}>
                  <span style={{ fontSize: '9pt', lineHeight: 1.4, flexShrink: 0, color: '#003399', fontFamily: 'Wingdings, serif' }}>❖</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '5mm', fontSize: '12pt', color: '#003399' }}>
                    <span style={{ color: '#003399', whiteSpace: 'nowrap' }}>
                      <AiswaryaText text={cardConfig.insuranceLabel} color="#003399" />
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2mm', color: '#003399', whiteSpace: 'nowrap' }}>
                      <span
                        style={{
                          display: 'inline-block',
                          width: '5.3mm',
                          height: '3.7mm',
                          border: '1px solid #000000',
                          backgroundColor: '#ffffff',
                          flexShrink: 0
                        }}
                      />
                      <span style={{ color: '#003399' }}>
                        <AiswaryaText text={cardConfig.customerSignLabel} color="#003399" />
                      </span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2mm', color: '#003399', whiteSpace: 'nowrap' }}>
                      <span
                        style={{
                          display: 'inline-block',
                          width: '5.3mm',
                          height: '3.7mm',
                          border: '1px solid #000000',
                          backgroundColor: '#ffffff',
                          flexShrink: 0
                        }}
                      />
                      <span style={{ color: '#003399' }}>
                        <AiswaryaText text={cardConfig.guarantorSignLabel} color="#003399" />
                      </span>
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div style={{ borderTop: '2px solid #003399', margin: '0 -5mm' }} />

            <div style={{ paddingTop: '1.5mm', display: 'flex', flexDirection: 'column', gap: '2.5mm' }}>
              <div
                style={{
                  textAlign: 'center',
                  fontSize: '14pt',
                  fontWeight: 700,
                  textDecoration: 'underline',
                  color: '#003399'
                }}
              >
                <AiswaryaText text={cardConfig.rulesTitle} color="#003399" />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '2.8mm', fontSize: '12pt', lineHeight: 1.38, color: '#003399' }}>
                {cardConfig.rulesItems.map((item, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: '2.5mm', color: '#003399' }}>
                    <span style={{ fontSize: '9pt', lineHeight: 1.4, flexShrink: 0, color: '#003399', fontFamily: 'Wingdings, serif' }}>❖</span>
                    <span style={{ color: '#003399' }}>
                      <AiswaryaText text={item} color="#003399" />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* RIGHT HALF: FRONT COVER (EXACT DOCX LAYOUT) */}
          <div
            style={{
              width: '151mm',
              height: '195mm',
              border: '1px solid #000000',
              padding: '3.5mm 4.5mm 6.5mm',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              color: '#003399',
              position: 'relative'
            }}
          >
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
              {/* TOP-RIGHT SINGLE PHOTO BOX (46.2mm x 36mm matching docx) */}
              <div
                style={{
                  position: 'absolute',
                  top: '3.5mm',
                  right: '3.5mm',
                  width: '44mm',
                  height: '35mm',
                  border: '1px solid #4472c4',
                  backgroundColor: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '11pt',
                  color: '#1e293b',
                  fontWeight: 500,
                  fontFamily: "'Times New Roman', serif"
                }}
              >
                PHOTO
              </div>

              {/* TOP-LEFT/CENTER LOGO + TITLE + BRANCH ADDRESS + PHONE (aligned to docx ~61mm center, clearing PHOTO at 107.8mm) */}
              <div style={{ paddingRight: '36mm', textAlign: 'center', marginTop: '-1mm' }}>
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', marginBottom: '0.5mm' }}>
                  <img
                    src="/collection-card-logo.png"
                    alt="Vigo Micro Finance Logo"
                    style={{ width: '32mm', height: '18.5mm', objectFit: 'contain' }}
                  />
                </div>
                <div style={{ color: '#800000', fontWeight: 700, lineHeight: 1.0, marginBottom: '1mm' }}>
                  <span style={{ fontSize: '40pt', color: '#800000' }}>
                    <AiswaryaText text={cardConfig.orgTitle} color="#800000" />
                  </span>
                  <span style={{ fontSize: '18pt', color: '#800000', marginLeft: '2.5mm', fontFamily: "'Times New Roman', serif", fontWeight: 700 }}>
                    MFI
                  </span>
                </div>
                <div style={{ fontSize: '14pt', color: '#003399', lineHeight: 1.25 }}>
                  <AiswaryaText text={`${cardConfig.headOfficeLabel} : ${cardConfig.headOfficeValue}`} color="#003399" />
                </div>
                <div style={{ fontSize: '13pt', color: '#003399', lineHeight: 1.26, marginTop: '0.5mm', whiteSpace: 'pre-line' }}>
                  <AiswaryaText text={`${cardConfig.branchLabel} : ${cardConfig.branchAddress}`} color="#003399" />
                </div>
                <div style={{ fontSize: '16pt', fontWeight: 700, color: '#C45911', marginTop: '0.8mm', marginBottom: '1.2mm', lineHeight: 1.2 }}>
                  <AiswaryaText text={`${cardConfig.phoneLabel} : ${cardConfig.phone}`} color="#C45911" />
                </div>
              </div>

              <div style={{ borderTop: '1px solid #003399', margin: '2mm -4.5mm 1.5mm -4.5mm' }} />

              <div
                style={{
                  textAlign: 'center',
                  fontSize: '12pt',
                  fontWeight: 700,
                  color: '#0070C0',
                  textDecoration: 'underline',
                  fontFamily: "'Times New Roman', serif",
                  marginBottom: '2mm'
                }}
              >
                {cardConfig.bookletTitle}
              </div>

              {/* 10 MEMBER & LOAN DETAIL FIELDS (Stretched cleanly across remaining height to match docx) */}
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  paddingTop: '1mm',
                  paddingBottom: '22mm',
                  color: '#003399'
                }}
              >
                {[
                  { label: 'மையத்தின் பெயர்', value: centerDisplay, bold: true },
                  { label: 'உறுப்பினர் பெயர்', value: memberNameDisplay, bold: true },
                  { label: 'கணவர் / தந்தை பெயர்', value: guardianDisplay, bold: false },
                  { label: 'உறுப்பினர் முகவரி', value: addressDisplay, bold: false },
                  { label: 'உறுப்பினர் தொலைபேசி எண்', value: memberPhoneDisplay, bold: true },
                  { label: 'வாரிசு தொலைபேசி எண்', value: nomineePhoneDisplay, bold: true },
                  { label: 'கடன் பெற்ற தேதி', value: loanDateDisplay, bold: false },
                  { label: 'கடன் தொகை', value: loanAmountDisplay, bold: true },
                  { label: 'தவணை முறை / தவணைக்காலம்', value: tenureDisplay, bold: false },
                  { label: 'உறுப்பினர் எண்ணிக்கை', value: memberCountDisplay, bold: false }
                ].map((row) => (
                  <div
                    key={row.label}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '73mm 4mm 1fr',
                      alignItems: 'baseline',
                      lineHeight: 1.25,
                      color: '#003399'
                    }}
                  >
                    <span style={{ color: '#003399', fontSize: '14pt', whiteSpace: 'nowrap' }}>
                      <AiswaryaText text={row.label} color="#003399" />
                    </span>
                    <span style={{ fontWeight: 700, fontSize: '14pt', color: '#003399', fontFamily: "'Times New Roman', serif" }}>:</span>
                    <span style={{ fontWeight: row.bold ? 700 : 400, fontSize: '12pt', paddingLeft: '3.5mm', wordBreak: 'break-word', whiteSpace: 'pre-wrap', color: '#003399' }}>
                      <AiswaryaText text={row.value} color="#003399" />
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* FRONT COVER BOTTOM SIGNATURES (Equal ~9.8mm gaps at 12pt) */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-end',
                gap: '4mm',
                fontSize: '12pt',
                fontWeight: 500,
                padding: '1mm 3.5mm 0',
                color: '#003399'
              }}
            >
              <span style={{ color: '#003399', whiteSpace: 'nowrap' }}>
                <AiswaryaText text="உறுப்பினர் கையொப்பம்" color="#003399" />
              </span>
              <span style={{ color: '#003399', whiteSpace: 'nowrap' }}>
                <AiswaryaText text="மைய தலைவி கையொப்பம்" color="#003399" />
              </span>
              <span style={{ color: '#003399', whiteSpace: 'nowrap' }}>
                <AiswaryaText text="மேலாளர் கையொப்பம்" color="#003399" />
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ==================== PAGE 2: INSIDE LEDGER 1-35 (LEFT) + 36-60 (RIGHT) ==================== */}
      <div
        ref={sheet2Ref}
        className="collection-card-sheet shadow-lg print:shadow-none"
        style={{
          ...baseSheetStyle,
          color: '#000000',
          pageBreakBefore: 'always',
          breakBefore: 'page'
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            width: '100%',
            height: '100%'
          }}
        >
          {/* LEFT HALF: INSTALLMENTS 1 TO 35 */}
          <div>{renderLedgerTable(leftRows, false)}</div>

          {/* RIGHT HALF: INSTALLMENTS 36 TO 60 + CLOSING SIGN-OFF */}
          <div>
            {renderLedgerTable(
              rightRows,
              true,
              <div
                style={{
                  height: '50.5mm',
                  padding: '8mm 8mm 6mm',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  color: '#000000',
                  fontSize: '11.5pt',
                  boxSizing: 'border-box'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '2mm', fontWeight: 400, color: '#000000' }}>
                  <span style={{ color: '#000000' }}>
                    <AiswaryaText text="கடன் தொகை முழுவதையும் செலுத்தி முடித்த நாள் :" color="#000000" />
                  </span>
                  <span
                    style={{
                      flex: 1,
                      fontWeight: 700,
                      paddingLeft: '2mm',
                      color: '#000000',
                      fontFamily: "'Times New Roman', serif"
                    }}
                  >
                    {closedDateText}
                  </span>
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-end',
                    fontWeight: 400,
                    padding: '0 6mm',
                    color: '#000000'
                  }}
                >
                  <span style={{ color: '#000000' }}>
                    <AiswaryaText text="உறுப்பினர் கையொப்பம்" color="#000000" />
                  </span>
                  <span style={{ color: '#000000' }}>
                    <AiswaryaText text="மேலாளர் கையொப்பம்" color="#000000" />
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export const CollectionCard: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { selectedBranchId, refreshBranches } = useBranch();
  const queryClient = useQueryClient();
  const { canEdit: canEditBranches } = usePagePermission('branches');
  const { canEdit: canEditLoans } = usePagePermission('loans');

  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [isPrintingPdf, setIsPrintingPdf] = useState(false);
  const [isEditCardModalOpen, setIsEditCardModalOpen] = useState(false);
  const [isFieldEditOpen, setIsFieldEditOpen] = useState(false);
  const [previewScale, setPreviewScale] = useState(1);
  const [sheetSizePx, setSheetSizePx] = useState<{ width: number; height: number }>({
    width: 1344,
    height: 1656
  });

  const previewWrapperRef = useRef<HTMLDivElement | null>(null);
  const sheetsContentRef = useRef<HTMLDivElement | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['loan', id],
    queryFn: () => api.getLoan(id!),
    enabled: Boolean(id)
  });

  const loan = data?.loan;
  const installments = data?.installments || [];
  const branchObj = typeof loan?.branchId === 'object' ? loan.branchId : null;
  const branchIdStr = extractBranchId(loan?.branchId) || selectedBranchId;

  const branchCaps = getPageCapabilities(user, 'branches', branchIdStr);
  const loanCaps = getPageCapabilities(user, 'loans', branchIdStr);
  const allowEditBranchCard = canEditBranches && branchCaps.canEdit;
  const allowPrintOrPdf = canEditLoans && loanCaps.canEdit;

  const cardConfig: BranchCardConfig = useMemo(
    () => mergeCardConfig(branchObj?.cardConfig, branchObj),
    [branchObj]
  );

  const [userOverrides, setUserOverrides] = useState<
    Partial<{
      guardianRelation: string;
      guardianName: string;
      memberAddress: string;
      memberCount: string;
      centerName: string;
    }>
  >({});

  const overrides = useMemo(() => {
    const cust = loan?.customerId || {};
    const grp = loan?.groupId || {};
    const rawCount = Number(loan?.groupMemberCount || 0);
    return {
      guardianRelation: userOverrides.guardianRelation ?? (cust.guardianRelation || loan?.guardianRelation || ''),
      guardianName: userOverrides.guardianName ?? (cust.spouseName || cust.nomineeName || ''),
      memberAddress: userOverrides.memberAddress ?? (cust.address || cust.area || ''),
      memberCount: userOverrides.memberCount ?? (rawCount > 0 ? String(rawCount).padStart(2, '0') : '01'),
      centerName: userOverrides.centerName ?? formatCardGroupName(grp.name || '')
    };
  }, [loan, userOverrides]);

  // Responsive preview zoom so 355.6mm Legal fits comfortably inside the viewport without horizontal scrolling or affecting PDF export
  useEffect(() => {
    const updateScale = () => {
      const wrapperEl = previewWrapperRef.current;
      if (!wrapperEl) return;
      const contentEl = sheetsContentRef.current;
      const fallbackWidthPx = (355.6 / 25.4) * 96; // Legal Landscape 355.6mm at 96dpi (~1344px)
      const measuredWidth = contentEl && contentEl.offsetWidth > 0 ? contentEl.offsetWidth : fallbackWidthPx;
      const measuredHeight = contentEl && contentEl.offsetHeight > 0 ? contentEl.offsetHeight : ((2 * 215.9) / 25.4) * 96 + 24;
      setSheetSizePx((prev) =>
        Math.abs(prev.width - measuredWidth) < 1 && Math.abs(prev.height - measuredHeight) < 1
          ? prev
          : { width: measuredWidth, height: measuredHeight }
      );
      const availPx = Math.max(200, wrapperEl.clientWidth - 24);
      const nextScale = Math.min(0.95, Math.max(0.22, availPx / measuredWidth));
      setPreviewScale(nextScale);
    };
    updateScale();
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            updateScale();
          })
        : null;
    if (observer) {
      if (previewWrapperRef.current) observer.observe(previewWrapperRef.current);
      if (sheetsContentRef.current) observer.observe(sheetsContentRef.current);
    }
    window.addEventListener('resize', updateScale);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateScale);
    };
  }, [loan?._id]);

  const [cardForm, setCardForm] = useState<BranchCardConfig>(EMPTY_COLLECTION_CARD_CONFIG);
  const [pledgeText, setPledgeText] = useState('');
  const [rulesText, setRulesText] = useState('');

  const handleOpenCardEditor = () => {
    setCardForm(cardConfig);
    setPledgeText(cardConfig.pledgeItems.join('\n'));
    setRulesText(cardConfig.rulesItems.join('\n'));
    setIsEditCardModalOpen(true);
  };

  const saveBranchCardMutation = useMutation({
    mutationFn: (payload: BranchCardConfig) => api.updateBranch(branchIdStr, { cardConfig: payload }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loan', id] });
      queryClient.invalidateQueries({ queryKey: ['branchesList'] });
      queryClient.invalidateQueries({ queryKey: ['branches'] });
      refreshBranches();
      setIsEditCardModalOpen(false);
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to save branch collection card settings');
    }
  });

  const handleSaveCardSettings = (e: React.FormEvent) => {
    e.preventDefault();
    const cardPhErr = validateOptionalPhone10(cardForm.phone, 'Branch Phone', cardConfig.phone || '');
    if (cardPhErr) {
      uiAlert(cardPhErr);
      return;
    }
    const pledgeItems = pledgeText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const rulesItems = rulesText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    saveBranchCardMutation.mutate({
      ...cardForm,
      pledgeItems: pledgeItems.length > 0 ? pledgeItems : cardConfig.pledgeItems,
      rulesItems: rulesItems.length > 0 ? rulesItems : cardConfig.rulesItems
    });
  };

  const buildCardPdfDoc = async () => {
    const safeCust = String(loan.customerId?.name || loan.customerName || 'Customer')
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, '_');
    const safeLoan = formatShortLoanNumber(loan.loanNumber).replace(/[^A-Za-z0-9._-]+/g, '_');
    const fileName = `${safeLoan}_${safeCust}_Collection_Card.pdf`;

    const pdf = await generateCollectionCardVectorPdf({
      loan,
      installments,
      cardConfig,
      overrides,
      fileName
    });
    return { pdf, fileName };
  };

  const handleDownloadPdf = async () => {
    if (!loan) return;
    setIsGeneratingPdf(true);
    try {
      const { pdf, fileName } = await buildCardPdfDoc();
      pdf.save(fileName);
    } catch (err: any) {
      console.error('Collection card PDF error:', err);
      uiAlert(err?.message || 'Could not generate PDF. You can use Print Card -> Save as PDF.');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handlePrintCard = async () => {
    if (!loan) return;
    setIsPrintingPdf(true);
    try {
      const { pdf } = await buildCardPdfDoc();
      const blob = pdf.output('blob');
      const blobUrl = URL.createObjectURL(blob);
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      const cleanup = () => {
        setTimeout(() => {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // ignore
          }
          iframe.remove();
        }, 60_000);
      };
      iframe.onload = () => {
        try {
          const win = iframe.contentWindow;
          if (win) {
            win.focus();
            win.print();
            cleanup();
            return;
          }
        } catch {
          // Fallback to new tab if browser blocks iframe printing
        }
        window.open(blobUrl, '_blank', 'noopener,noreferrer');
        cleanup();
      };
      iframe.src = blobUrl;
      document.body.appendChild(iframe);
    } catch (err: any) {
      console.error('Collection card print error:', err);
      window.print();
    } finally {
      setIsPrintingPdf(false);
    }
  };

  if (isLoading) {
    return (
      <div className="p-8 text-center text-xs font-semibold text-stone-500">
        Loading Collection Card...
      </div>
    );
  }

  if (isError || !loan) {
    return (
      <div className="bg-white p-8 rounded-xl text-center space-y-3">
        <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
        <h3 className="text-base font-bold text-slate-800">Loan Not Found</h3>
        <Link to="/loans" className="text-xs text-brand-600 hover:underline">
          &larr; Back to Loans
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Dynamic Print Page Size Lock: Legal Landscape (355.6mm x 215.9mm) w/ 151mm halves shifted 0.5cm outward (24.5mm L, 11.1mm R -> 18mm center gap) on both pages */}
      <style>{`
        @media print {
          @page {
            size: legal landscape;
            margin: 0;
          }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            width: 355.6mm !important;
          }
          .collection-card-preview-frame {
            width: 355.6mm !important;
            height: auto !important;
            overflow: visible !important;
            margin: 0 !important;
          }
          .collection-card-preview-zoom {
            zoom: 1 !important;
            transform: none !important;
            width: 355.6mm !important;
            margin: 0 !important;
          }
          .collection-card-sheet {
            width: 355.6mm !important;
            height: 215.9mm !important;
            page-break-inside: avoid;
            break-inside: avoid;
            box-shadow: none !important;
          }
        }
      `}</style>

      {/* Toolbar (Hidden when printing) */}
      <div className="no-print bg-white dark:bg-[#1e1510] p-3 sm:p-3.5 rounded-2xl border border-stone-200 dark:border-amber-900/40 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              to={`/loans/${id}`}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-stone-600 dark:text-stone-300 hover:text-amber-700 transition whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Loan</span>
            </Link>
            <div className="h-4 w-px bg-stone-200 dark:bg-stone-700 shrink-0" />
            <div className="min-w-0">
              <h1 className="text-sm font-black text-stone-900 dark:text-amber-100 truncate">
                Collection Card ({formatShortLoanNumber(loan.loanNumber)})
              </h1>
              <p className="text-[11px] text-stone-500 dark:text-stone-400 truncate">
                {branchObj?.name || 'Branch'} &bull; 355.6 &times; 215.9 mm (Legal &bull; 34.1 cm Safe Margins)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsFieldEditOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 dark:bg-stone-900 dark:hover:bg-stone-800 text-stone-800 dark:text-stone-200 border border-stone-200 dark:border-stone-700 text-xs font-bold cursor-pointer transition whitespace-nowrap"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Adjust Details</span>
            </button>

            {allowEditBranchCard && (
              <button
                type="button"
                onClick={handleOpenCardEditor}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 text-xs font-bold cursor-pointer transition whitespace-nowrap"
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>Branch Card Address Edit</span>
              </button>
            )}

            {allowPrintOrPdf && (
              <>
                <button
                  type="button"
                  disabled={isPrintingPdf}
                  onClick={handlePrintCard}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs cursor-pointer transition disabled:opacity-50 whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{isPrintingPdf ? 'Preparing Print...' : 'Print Card'}</span>
                </button>

                <button
                  type="button"
                  disabled={isGeneratingPdf}
                  onClick={handleDownloadPdf}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs cursor-pointer transition disabled:opacity-50 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isGeneratingPdf ? 'Creating PDF...' : 'Download PDF'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Optional Quick Inline Overrides */}
        {isFieldEditOpen && (
          <div className="pt-2 border-t border-stone-200 dark:border-stone-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
            <div>
              <label className="block font-bold text-stone-600 dark:text-stone-300 mb-0.5">மையத்தின் பெயர் (Group)</label>
              <input
                type="text"
                value={overrides.centerName}
                onChange={(e) => setUserOverrides((prev) => ({ ...prev, centerName: e.target.value }))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 font-semibold"
              />
            </div>
            <div>
              <label className="block font-bold text-stone-600 dark:text-stone-300 mb-0.5">கணவர் / தந்தை பெயர்</label>
              <div className="flex gap-1.5">
                <select
                  value={overrides.guardianRelation}
                  onChange={(e) => setUserOverrides((prev) => ({ ...prev, guardianRelation: e.target.value }))}
                  className="w-20 shrink-0 px-1.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 font-bold"
                >
                  <option value="">—</option>
                  <option value="W/O">W/O</option>
                  <option value="D/O">D/O</option>
                  <option value="S/O">S/O</option>
                  <option value="C/O">C/O</option>
                </select>
                <input
                  type="text"
                  value={overrides.guardianName}
                  onChange={(e) => setUserOverrides((prev) => ({ ...prev, guardianName: e.target.value }))}
                  placeholder="e.g. KITTUSAMY.A"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 font-semibold"
                />
              </div>
            </div>
            <div>
              <label className="block font-bold text-stone-600 dark:text-stone-300 mb-0.5">உறுப்பினர் முகவரி</label>
              <input
                type="text"
                value={overrides.memberAddress}
                onChange={(e) => setUserOverrides((prev) => ({ ...prev, memberAddress: e.target.value }))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 font-semibold"
              />
            </div>
            <div>
              <label className="block font-bold text-stone-600 dark:text-stone-300 mb-0.5">உறுப்பினர் எண்ணிக்கை</label>
              <input
                type="text"
                value={overrides.memberCount}
                onChange={(e) => setUserOverrides((prev) => ({ ...prev, memberCount: e.target.value }))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 font-semibold"
              />
            </div>
          </div>
        )}
      </div>

      {/* Responsive Screen Preview + Print Target */}
      <div
        ref={previewWrapperRef}
        className="w-full overflow-hidden pb-4 flex justify-center print:block print:overflow-visible print:pb-0"
      >
        <div
          className="collection-card-preview-frame overflow-hidden print:overflow-visible"
          style={{
            width: `${Math.floor(sheetSizePx.width * previewScale)}px`,
            height: `${Math.ceil(sheetSizePx.height * previewScale)}px`
          }}
        >
          <div
            ref={sheetsContentRef}
            className="collection-card-preview-zoom"
            style={{
              width: '355.6mm',
              transform: `scale(${previewScale})`,
              transformOrigin: 'top left'
            }}
          >
            <CardSheets
              loan={loan}
              installments={installments}
              cardConfig={cardConfig}
              overrides={overrides}
            />
          </div>
        </div>
      </div>

      {/* Branch Card Address & Text Editor Modal (Saves to MongoDB Branch.cardConfig) */}
      {isEditCardModalOpen && (
        <div className="no-print fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="modal-dialog-responsive bg-white dark:bg-[#1e1510] rounded-2xl border border-stone-200 dark:border-amber-900/50 shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-stone-200 dark:border-stone-800 pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 dark:text-amber-100">
                  Branch Card Address Edit ({branchObj?.name || 'Branch'})
                </h3>
                <p className="text-[11px] text-stone-500 dark:text-stone-400">
                  Stored permanently in database for all loans in this branch.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsEditCardModalOpen(false)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 dark:hover:bg-stone-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCardSettings} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Organization Title (Tamil)</label>
                  <input
                    type="text"
                    value={cardForm.orgTitle}
                    onChange={(e) => setCardForm({ ...cardForm, orgTitle: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-900 font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Passbook Title</label>
                  <input
                    type="text"
                    value={cardForm.bookletTitle}
                    onChange={(e) => setCardForm({ ...cardForm, bookletTitle: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-900 font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Head Office (தலைமை அலுவலகம்)</label>
                  <input
                    type="text"
                    value={cardForm.headOfficeValue}
                    onChange={(e) => setCardForm({ ...cardForm, headOfficeValue: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-900 font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Branch Phone (தொலைபேசி எண்)</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={cardForm.phone}
                    onChange={(e) => setCardForm({ ...cardForm, phone: sanitizePhoneInput(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-900 font-semibold"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Branch Card Address (கிளை முகவரி)</label>
                <textarea
                  rows={2}
                  value={cardForm.branchAddress}
                  onChange={(e) => setCardForm({ ...cardForm, branchAddress: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-900 font-semibold"
                />
              </div>

              <div>
                <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Our Aim (எமது நோக்கம்)</label>
                <input
                  type="text"
                  value={cardForm.aimText}
                  onChange={(e) => setCardForm({ ...cardForm, aimText: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-900 font-semibold"
                />
              </div>

              <div>
                <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Member Pledge Clauses (One per line)</label>
                <textarea
                  rows={4}
                  value={pledgeText}
                  onChange={(e) => setPledgeText(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-900 font-medium"
                />
              </div>

              <div>
                <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Rules & Terms (One per line)</label>
                <textarea
                  rows={4}
                  value={rulesText}
                  onChange={(e) => setRulesText(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-900 font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-stone-200 dark:border-stone-800">
                <button
                  type="button"
                  onClick={() => setIsEditCardModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-stone-200 dark:border-stone-700 font-bold text-stone-600 dark:text-stone-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saveBranchCardMutation.isPending}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{saveBranchCardMutation.isPending ? 'Saving...' : 'Save Card Settings to DB'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
