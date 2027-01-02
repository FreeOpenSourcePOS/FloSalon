import type { VisitClientExtras } from '@shared/client-types';
import type { SeriesPlace } from '@shared/daily-types';
import type { PermissionId, Role } from '@shared/permissions';
import type { CancelReason, ClashType, LineStatus, VisitSource, VisitStage, VisitStatus } from '@shared/scheduling-types';

export type { Role };
export type * from '@shared/money-types';

export interface User {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  role: Role;
  category_ids?: string[];
  permissions: PermissionId[];
  /** Has a staff record that does services. */
  does_services?: boolean;
}

export interface Tenant {
  id: number;
  business_name: string;
  country: string;
  currency: string;
  currency_symbol: string;
  locale: string;
  timezone: string;
  language: string;
  theme_accent: string;
  theme_mode: string;
  role: Role;
}

export interface Category {
  id: string;
  name: string;
  description?: string;
  sort_order: number;
  is_active: number;
  color?: string;
  icon?: string;
  children?: Category[];
}

export interface Product {
  id: string;
  category_id: string | null;
  name: string;
  description?: string;
  price: number;
  cost: number;
  sku?: string;
  barcode?: string;
  kind: 'service' | 'retail';
  service_duration_minutes: number;
  processing_minutes?: number;
  finishing_minutes?: number;
  cleanup_minutes?: number;
  resource_group?: string | null;
  is_active: number;
  sort_order: number;
  track_inventory: number;
  stock_quantity: number;
  low_stock_threshold: number;
  tax_type: 'none' | 'inclusive' | 'exclusive';
  tax_rate: number;
  tax_category_id?: string | null;
  hsn_sac?: string | null;
  cb_percent: number;
  category?: Category;
}

export interface Customer {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  loyalty_points: number;
  notes?: string;
  gstin?: string;
  customer_state_code?: string;
  is_active: number;
  visits_count?: number;
  total_spent?: number;
}

export interface OrderItem {
  id: number;
  order_id: number;
  product_id: string;
  product_name: string;
  product_sku?: string;
  unit_price: number;
  /** The price before it was changed on the ticket. */
  list_price?: number | null;
  quantity: number;
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  total: number;
  performed_by_user_id?: string | null;
  status: 'pending' | 'in-service' | 'served' | 'cancelled';
  prepaid_id?: string | null;
  prepaid_group?: number | null;
  prepaid_cover?: number;
  member_discount?: number;
}

export interface Order {
  id: number;
  order_number: string;
  customer_id: string | null;
  user_id: string | null;
  stylist_id: string | null;
  special_instructions?: string;
  status: 'pending' | 'in-service' | 'completed' | 'cancelled';
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  discount_type?: string;
  discount_value?: number;
  discount_reason?: string;
  round_off: number;
  total: number;
  created_at: string;
  items?: OrderItem[];
  customer?: Customer | null;
  stylist?: { id: string; name: string; role: string } | null;
  bill?: Bill | null;
  /** Money given back: all of the bill, or part of it. */
  refund?: 'full' | 'part' | null;
  /** What a package pays of an unpaid ticket; only from the routes of one ticket. */
  prepaid_due?: number;
}

export interface Bill {
  id: number;
  bill_number: string;
  order_id: number;
  customer_id: string | null;
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  total: number;
  paid_amount: number;
  balance: number;
  payment_status: 'unpaid' | 'partial' | 'paid';
  payment_details?: string;
}

export type CutMode = 'partial' | 'full' | 'none';

export interface Printer {
  id: string;
  name: string;
  connection_type: 'network' | 'usb' | 'webusb';
  ip_address?: string | null;
  port: number;
  usb_device_path?: string | null;
  paper_width: string;
  is_default: number;
  profile_id?: string | null;
  /** The user's own setting; null means automatic. */
  columns?: number | null;
  effective_columns?: number;
  copies?: number;
  cut_mode?: CutMode;
  cash_drawer_enabled?: number;
}

export interface PrinterProfile {
  id: string;
  label: string;
  make: string;
  columns: Record<string, number>;
  cut: CutMode;
  drawer: boolean;
}

export interface TaxCategory {
  id: string;
  label: string;
  rate: number;
  kind_default?: ('product' | 'service')[];
}

export interface TaxPack {
  id: string;
  version: string;
  country: string;
  publisher: string;
  source_type: 'official' | 'community';
  origin: 'bundled' | 'signed' | 'local';
  registration_label: string;
  inclusive_default: boolean;
  categories: TaxCategory[];
  is_active: boolean;
  effective_from?: string;
  effective_to?: string | null;
  /** The rules have lapsed; they keep calculating until replaced. */
  expired?: boolean;
  reviewed_at?: string;
  sources?: string[];
  notes?: string;
}

export interface TaxPackList {
  country: string;
  active: TaxPack | null;
  available: TaxPack[];
  /** An Indian composition dealer, who charges no tax. */
  composition: boolean;
  /** A registered Indian store without tax rules turned on. */
  needs_pack: boolean;
  supported_countries: string[];
}

export interface StaffMember {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  role: Role;
  is_active: number;
  has_pin?: boolean;
  category_ids?: string[];
  job_title?: string | null;
  colour?: string | null;
  does_services: boolean;
  services: StaffService[];
  /** The fields below come only with `staff.manage`. */
  left_on?: string | null;
  version: number;
  sign_in: boolean;
  signin_phone?: string | null;
}

/** What one person does differently from the service's own settings. */
export interface StaffService {
  service_id: string;
  offered: boolean;
  price: number | null;
  duration_minutes: number | null;
}

/** One service of a visit: its person, time and room. */
export interface VisitLine {
  id: string;
  service_id: string;
  name: string;
  /** Left out for someone who reads only their own work. */
  price?: number;
  staff_id: string | null;
  staff_name: string | null;
  requested: boolean;
  resource_id: string | null;
  resource_name: string | null;
  starts_at: string | null;
  /** Wall time in the store's time zone, `YYYY-MM-DDTHH:MM`. */
  local_start: string | null;
  ends_at: string | null;
  duration: number;
  processing: number;
  finishing: number;
  cleanup: number;
  status: LineStatus;
  started_at: string | null;
  done_at: string | null;
}

/** A visit as the API answers it. The optional fields are only for those who manage appointments. */
export interface Visit extends Partial<VisitClientExtras> {
  id: string;
  customer_id?: string | null;
  customer_name: string;
  customer_phone: string | null;
  customer_notes: string | null;
  notes: string | null;
  lines: VisitLine[];
  starts_at: string;
  ends_at: string;
  local_start: string;
  business_date: string;
  duration_minutes: number;
  visit_status: VisitStatus;
  stage?: VisitStage;
  source: VisitSource;
  token: number | null;
  arrived_at: string | null;
  cancel_reason?: CancelReason | null;
  group_id?: string | null;
  /** Null for a single visit and in a stylist's own view. */
  series?: SeriesPlace | null;
  one_ticket?: boolean;
  order_id?: number | null;
  order_ids: number[];
  order_number?: string | null;
  version: number;
  client_record?: ClientRecord | null;
  needs_attention?: boolean;
  attention?: ClashType[];
}

export interface ClientRecord {
  no_shows: number;
  late_cancels: number;
}

export interface CartLine {
  product: Product;
  quantity: number;
  discount_amount: number;
  stylist_id?: string;
  /** The key of the package or membership session chosen for the line. */
  use?: string;
}
