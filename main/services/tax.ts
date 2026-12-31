// Tax of orders that carry no snapshot: every order outside India without a tax pack, and older India orders still
// open. Who may charge it at all is decided in order-totals.
interface TenantInfo {
  country: string;
  business_type: string;
  state_code: string;
}

interface Product {
  tax_type: string;
  tax_rate: number;
  kind?: 'service' | 'retail';
}

interface Customer {
  gstin?: string;
  customer_state_code?: string;
}

interface TaxResult {
  tax_amount: number;
  tax_breakdown: TaxBreakdown[];
  tax_type: string;
}

export interface TaxBreakdown {
  title: string;
  rate: number;
  amount: number;
}

const THAILAND_VAT_RATE = 7.0;

function round(value: number, decimals: number = 2): number {
  return Math.round(value * Math.pow(10, decimals)) / Math.pow(10, decimals);
}

export function calculateItemTax(
  tenant: TenantInfo,
  product: Product,
  taxableAmount: number,
  customer: Customer | null,
  digits = 2
): TaxResult {
  if (product.tax_type === 'none') {
    return { tax_amount: 0, tax_breakdown: [], tax_type: 'none' };
  }

  switch (tenant.country) {
    case 'IN':
      return calculateIndiaTax(tenant, product, taxableAmount, customer, digits);
    case 'TH':
      return calculateThailandTax(product, taxableAmount, digits);
    default:
      return calculateDefaultTax(product, taxableAmount, digits);
  }
}

function calculateIndiaTax(
  tenant: TenantInfo,
  product: Product,
  taxableAmount: number,
  customer: Customer | null,
  digits: number
): TaxResult {
  const rate = product.tax_rate || 0;

  if (rate <= 0) {
    return { tax_amount: 0, tax_breakdown: [], tax_type: product.tax_type };
  }

  const taxAmount = computeTaxAmount(product.tax_type, taxableAmount, rate);

  // Inter-state: IGST. A service is supplied where it is performed, so only goods can be.
  if (product.kind !== 'service' && customer?.gstin && customer?.customer_state_code && tenant.state_code) {
    if (customer.customer_state_code !== tenant.state_code) {
      return {
        tax_amount: round(taxAmount, digits),
        tax_breakdown: [{ title: 'IGST', rate, amount: round(taxAmount, digits) }],
        tax_type: product.tax_type,
      };
    }
  }

  // Intra-state: CGST + SGST
  const halfRate = round(rate / 2, 2);
  const halfAmount = round(taxAmount / 2, digits);
  const otherHalf = round(taxAmount - halfAmount, digits);

  return {
    tax_amount: round(taxAmount, digits),
    tax_breakdown: [
      { title: 'CGST', rate: halfRate, amount: halfAmount },
      { title: 'SGST', rate: halfRate, amount: otherHalf },
    ],
    tax_type: product.tax_type,
  };
}

function calculateThailandTax(product: Product, taxableAmount: number, digits: number): TaxResult {
  const rate = THAILAND_VAT_RATE;
  const taxAmount = computeTaxAmount(product.tax_type, taxableAmount, rate);

  return {
    tax_amount: round(taxAmount, digits),
    tax_breakdown: [{ title: 'VAT', rate, amount: round(taxAmount, digits) }],
    tax_type: product.tax_type,
  };
}

function calculateDefaultTax(product: Product, taxableAmount: number, digits: number): TaxResult {
  const rate = product.tax_rate || 0;

  if (rate <= 0) {
    return { tax_amount: 0, tax_breakdown: [], tax_type: product.tax_type };
  }

  const taxAmount = computeTaxAmount(product.tax_type, taxableAmount, rate);

  return {
    tax_amount: round(taxAmount, digits),
    tax_breakdown: [{ title: 'Tax', rate, amount: round(taxAmount, digits) }],
    tax_type: product.tax_type,
  };
}

function computeTaxAmount(taxType: string, amount: number, rate: number): number {
  if (taxType === 'inclusive') {
    return amount - (amount / (1 + rate / 100));
  }
  return amount * rate / 100;
}

export function aggregateTaxBreakdown(itemBreakdowns: any[], digits = 2): TaxBreakdown[] {
  const merged: Record<string, TaxBreakdown> = {};

  for (const breakdown of itemBreakdowns) {
    if (!Array.isArray(breakdown)) continue;
    for (const line of breakdown) {
      const key = `${line.title}_${line.rate}`;
      if (!merged[key]) {
        merged[key] = { title: line.title, rate: line.rate, amount: 0 };
      }
      merged[key].amount += line.amount;
    }
  }

  return Object.values(merged).map((line) => ({
    ...line,
    amount: round(line.amount, digits),
  }));
}
