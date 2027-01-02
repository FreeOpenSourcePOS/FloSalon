/**
 * Columns, cutter and code page data derived from escpos-printer-db by Michael Billington and
 * contributors (https://github.com/receipt-print-hq/escpos-printer-db), licensed CC-BY-4.0.
 * `drawer` is not in that data: it is false only for portable printers without a drawer port.
 */
export type CutMode = 'partial' | 'full' | 'none';
export type PaperWidth = '58mm' | '80mm';

export interface PrinterProfile {
  id: string;
  label: string;
  make: string;
  columns: Record<PaperWidth, number>;
  cut: CutMode;
  drawer: boolean;
  /** The printer has code page 850 (`ESC t 2`); otherwise only ASCII is safe. */
  latin: boolean;
  /** The printer takes `GS v 0` images. Impact printers do not. */
  raster: boolean;
}

const profile = (
  id: string, make: string, label: string, wide: number, narrow: number, cut: CutMode, latin = true, drawer = true, raster = true,
): PrinterProfile => ({ id, make, label, columns: { '58mm': narrow, '80mm': wide }, cut, drawer, latin, raster });

export const PRINTER_PROFILES: readonly PrinterProfile[] = [
  profile('generic-escpos-80', 'Generic', 'Generic 80mm ESC/POS', 42, 32, 'full', false),
  profile('generic-escpos-58', 'Generic', 'Generic 58mm ESC/POS', 32, 32, 'none', false),
  profile('epson-tm-t20', 'Epson', 'Epson TM-T20 / T82', 48, 32, 'partial'),
  profile('epson-tm-t70', 'Epson', 'Epson TM-T70', 42, 32, 'partial'),
  profile('epson-tm-t88', 'Epson', 'Epson TM-T88', 42, 32, 'partial'),
  profile('epson-tm-m30', 'Epson', 'Epson TM-m30', 48, 32, 'partial'),
  profile('epson-tm-p80', 'Epson', 'Epson TM-P80 (portable)', 42, 32, 'partial', true, false),
  profile('escpos-impact-76', 'Epson', 'Epson TM-U220 / 76mm impact', 32, 32, 'partial', false, true, false),
  profile('xprinter-xp-v320m-v330m', 'Xprinter', 'Xprinter XP-V320M / XP-V330M', 48, 32, 'partial'),
  profile('xprinter-58', 'Xprinter', 'Xprinter XP-58', 32, 32, 'none', false),
  profile('zjiang-58', 'Zjiang', 'Zjiang ZJ-58 / POS-5890', 32, 32, 'none'),
  profile('rongta-rp326', 'Rongta', 'Rongta RP326 / RP332', 42, 32, 'full'),
  profile('bixolon-srp', 'Bixolon', 'Bixolon SRP-S300', 48, 32, 'partial'),
  profile('citizen-ct-s651', 'Citizen', 'Citizen CT-S651', 48, 32, 'partial'),
  profile('munbyn-itpp047', 'Munbyn', 'Munbyn ITPP047', 42, 32, 'partial'),
  profile('sunmi-v2', 'Sunmi', 'Sunmi V2 (built in)', 32, 32, 'none', true, false),
];

const MATCHES: readonly [RegExp, string][] = [
  [/tm-?u2\d\d/, 'escpos-impact-76'],
  [/tm-?t(20|82)/, 'epson-tm-t20'],
  [/tm-?t70/, 'epson-tm-t70'],
  [/tm-?t88/, 'epson-tm-t88'],
  [/tm-?m30/, 'epson-tm-m30'],
  [/tm-?p80/, 'epson-tm-p80'],
  [/v3[23]0m/, 'xprinter-xp-v320m-v330m'],
  [/xp-?58/, 'xprinter-58'],
  [/zj-?58|pos-?58/, 'zjiang-58'],
  [/rp-?3(26|32)/, 'rongta-rp326'],
  [/srp-?s300/, 'bixolon-srp'],
  [/ct-?s651/, 'citizen-ct-s651'],
  [/itpp-?047/, 'munbyn-itpp047'],
  [/sunmi.?v2/, 'sunmi-v2'],
];

export function findPrinterProfile(id: unknown): PrinterProfile | undefined {
  return PRINTER_PROFILES.find((candidate) => candidate.id === id);
}

export function matchPrinterProfile(...names: (string | null | undefined)[]): PrinterProfile | undefined {
  const text = names.filter(Boolean).join(' ').toLowerCase().replace(/[\s_]+/g, '-');
  return findPrinterProfile(MATCHES.find(([pattern]) => pattern.test(text))?.[1]);
}

/**
 * System queues known not to take raw ESC/POS: Star's own command set, inkjets, lasers, label printers
 * and document writers. Unknown names are not flagged, and nor is anything that looks like a receipt printer.
 */
const DRIVER_ONLY = new RegExp([
  /\b(star micronics|tsp ?-?\d{3}\w*|sp7\d\d|mc-?print\d*|mcp[23]\d)\b/,
  /\b(ecotank|workforce|stylus|expression|inkjet|laserjet|deskjet|officejet|pixma|maxify|imageclass)\b/,
  /\b(et-\d\w*|wf-\d\w*|l[34]\d{3}|tm[- ]?l\d+)\b/,
  /\b(zebra|zd\d+|gk420\w*|gx420\w*|zp450|zt\d+|dymo|labelwriter|rollo|brother|ql-\d+|td-\d+|bixolon slp|label)\b/,
  /\b(canon|hewlett|hp|lexmark|ricoh|kyocera|xerox|konica|minolta|pantum)\b/,
  /\b(pdf\w*|xps|onenote|fax|microsoft print|send to|save as|cups-pdf)\b/,
].map((part) => part.source).join('|'));

const RECEIPT_NAME = /(?<![a-z])pos(?![a-z])|receipt|thermal|(?<!\d)(58|80) ?mm|(?<!\d)58(?!\d)/;

export function isKnownDriverOnlyPrinter(name: string, ...details: (string | null | undefined)[]): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/(%20|_)+/g, ' ');
  if (matchPrinterProfile(name, ...details) || RECEIPT_NAME.test(plain(name))) return false;
  return DRIVER_ONLY.test(plain([name, ...details].filter(Boolean).join(' ')));
}

export interface PrinterRow {
  id: string;
  name: string;
  connection_type: 'network' | 'usb' | 'webusb';
  ip_address: string | null;
  port: number | null;
  /** The operating system's print queue name; the printer's own name is used when empty. */
  usb_device_path: string | null;
  is_default: number;
  paper_width: string | null;
  profile_id: string | null;
  columns: number | null;
  copies: number;
  cut_mode: string;
  cash_drawer_enabled: number;
}

export function paperWidthOf(value: string | null | undefined): PaperWidth {
  return value === '58mm' ? '58mm' : '80mm';
}

/** An unconfigured printer gets the narrow generic layout, which also fits wider ones. */
export function resolvePrinterProfile(printer: Pick<PrinterRow, 'profile_id' | 'paper_width'>): PrinterProfile {
  return findPrinterProfile(printer.profile_id)
    ?? findPrinterProfile(paperWidthOf(printer.paper_width) === '58mm' ? 'generic-escpos-58' : 'generic-escpos-80')!;
}

export function resolveColumns(printer: Pick<PrinterRow, 'profile_id' | 'paper_width' | 'columns'>): number {
  return printer.columns || resolvePrinterProfile(printer).columns[paperWidthOf(printer.paper_width)];
}

/**
 * Dots for `GS W` when 58 mm paper sits in wider hardware, which would otherwise centre across 80 mm.
 * Undefined for every other setup. Wide enough for the text columns, so also for `resolveRasterWidth`.
 */
export function resolvePrintArea(printer: Pick<PrinterRow, 'profile_id' | 'paper_width' | 'columns'>): number | undefined {
  const { columns, raster } = resolvePrinterProfile(printer);
  const narrowed = raster && paperWidthOf(printer.paper_width) === '58mm' && columns['80mm'] > columns['58mm'];
  return narrowed ? resolveColumns(printer) * 12 : undefined;
}

/** These print 180 dots per inch, the others 203, so 58 mm paper holds fewer dots. */
const FEWER_DOTS = ['epson-tm-t70', 'epson-tm-t88'];

/**
 * Dots of a printed image. A printer drops what is beyond its edge, amounts first, so this is never
 * wider than the text columns the printer is known to have (12 dots each).
 */
export function resolveRasterWidth(printer: Pick<PrinterRow, 'profile_id' | 'paper_width' | 'columns'>): number {
  const profile = resolvePrinterProfile(printer);
  const paper = paperWidthOf(printer.paper_width);
  // An unknown 80 mm printer may have 48 columns, but only the user can tell.
  const known = profile.id === 'generic-escpos-80' && paper === '80mm' ? 48 : profile.columns[paper];
  const dots = Math.min(resolveColumns(printer), known) * 12;
  return paper === '58mm' && FEWER_DOTS.includes(profile.id) ? Math.min(dots, 360) : dots - (dots % 8);
}
