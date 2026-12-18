export interface BranchCardConfig {
  orgTitle: string;
  headOfficeLabel: string;
  headOfficeValue: string;
  branchLabel: string;
  branchAddress: string;
  phoneLabel: string;
  phone: string;
  bookletTitle: string;
  aimTitle: string;
  aimText: string;
  pledgeTitle: string;
  pledgeItems: string[];
  insuranceLabel: string;
  customerSignLabel: string;
  guarantorSignLabel: string;
  rulesTitle: string;
  rulesItems: string[];
}

export const EMPTY_COLLECTION_CARD_CONFIG: BranchCardConfig = {
  orgTitle: '',
  headOfficeLabel: '',
  headOfficeValue: '',
  branchLabel: '',
  branchAddress: '',
  phoneLabel: '',
  phone: '',
  bookletTitle: '',
  aimTitle: '',
  aimText: '',
  pledgeTitle: '',
  pledgeItems: [],
  insuranceLabel: '',
  customerSignLabel: '',
  guarantorSignLabel: '',
  rulesTitle: '',
  rulesItems: []
};

export function formatCardGroupName(name?: string | null): string {
  return String(name ?? '')
    .replace(/[^A-Za-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function mergeCardConfig(
  raw?: Partial<BranchCardConfig> | null,
  branchFallback?: { address?: string; phone?: string } | string | null
): BranchCardConfig {
  const fbAddr = typeof branchFallback === 'object' && branchFallback ? String(branchFallback.address || '').trim() : '';
  const fbPhone = typeof branchFallback === 'object' && branchFallback ? String(branchFallback.phone || '').trim() : '';
  const defaults: BranchCardConfig = {
    ...EMPTY_COLLECTION_CARD_CONFIG,
    branchAddress: fbAddr,
    phone: fbPhone,
    pledgeItems: [],
    rulesItems: []
  };
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  return {
    orgTitle: raw.orgTitle || defaults.orgTitle,
    headOfficeLabel: raw.headOfficeLabel || defaults.headOfficeLabel,
    headOfficeValue: raw.headOfficeValue || defaults.headOfficeValue,
    branchLabel: raw.branchLabel || defaults.branchLabel,
    branchAddress: raw.branchAddress || defaults.branchAddress,
    phoneLabel: raw.phoneLabel || defaults.phoneLabel,
    phone: raw.phone || defaults.phone,
    bookletTitle: raw.bookletTitle || defaults.bookletTitle,
    aimTitle: raw.aimTitle || defaults.aimTitle,
    aimText: raw.aimText || defaults.aimText,
    pledgeTitle: raw.pledgeTitle || defaults.pledgeTitle,
    pledgeItems:
      Array.isArray(raw.pledgeItems) && raw.pledgeItems.length > 0
        ? raw.pledgeItems
        : [],
    insuranceLabel: raw.insuranceLabel || defaults.insuranceLabel,
    customerSignLabel: raw.customerSignLabel || defaults.customerSignLabel,
    guarantorSignLabel: raw.guarantorSignLabel || defaults.guarantorSignLabel,
    rulesTitle: raw.rulesTitle || defaults.rulesTitle,
    rulesItems:
      Array.isArray(raw.rulesItems) && raw.rulesItems.length > 0
        ? raw.rulesItems
        : []
  };
}
