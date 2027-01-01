'use client';

import axios from 'axios';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, Layers, ReceiptText, Search, SearchX, UserRoundCheck, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { VOUCHER_METHOD, type PrepaidPlan } from '@shared/prepaid-types';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { printBill } from '@/lib/printing';
import { offers, termsFor } from '@/lib/staff';
import type { Bill, CartLine, Category, Customer, Order, OrderItem, Product, StaffMember } from '@/lib/types';
import { cn, requestId } from '@/lib/utils';
import { useAuthStore, useCan } from '@/store/auth';
import { ClientAlerts } from '@/components/clients/ClientAlerts';
import { usePointsPayment } from '@/components/loyalty/usePointsPayment';
import { PhoneInput } from '@/components/PhoneInput';
import { SoldPrepaid } from '@/components/prepaid/Send';
import { categoryTint, ProductTile } from '@/components/pos/ProductTile';
import { offersFromSales, planSale, PlanShelf, SaleLine, shareOffers, useShelf, VoucherDialog, type Sale } from '@/components/pos/selling';
import { TicketLine } from '@/components/pos/TicketLine';
import { TipActions } from '@/components/pay/TipActions';
import { TipField } from '@/components/pay/TipField';
import { BillActions } from '@/components/tickets/BillActions';
import { CashFields } from '@/components/tickets/CashFields';
import { ApprovalFields, useApproval } from '@/components/tickets/DiscountDialog';
import { PaymentMethodSelect } from '@/components/tickets/PaymentMethodSelect';
import { CoverNotes, offersFor, useHoldings, UseOffers } from '@/components/tickets/prepaid';
import { isRefusal, useSellError } from '@/components/tickets/useSellError';
import { useVoucher, VoucherField } from '@/components/tickets/voucher';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Skeleton } from '@/components/ui/skeleton';

interface PreviewLine {
  total: number;
  prepaid_cover?: number;
  member_discount?: number;
}

interface TaxSummary {
  inclusive_tax_amount?: number;
  round_off?: number;
  tax_breakdown: { title: string; rate: number; amount: number }[];
  total: number;
}

const CHIP = 'inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 text-sm font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50';
const CHIP_ON = 'border-primary bg-primary text-primary-foreground';

export default function PosPage() {
  // The desktop build is a static export, so the query is read under Suspense.
  return <Suspense><Pos /></Suspense>;
}

function Pos() {
  const t = useTranslations('pos');
  const tb = useTranslations('bill');
  const tc = useTranslations('common');
  const tp = useTranslations('payment');
  const te = useTranslations('errors');
  const ts = useTranslations('sell');
  const apiError = useApiError();
  const sellError = useSellError();
  const router = useRouter();
  const { money, number, roundMoney } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const user = useAuthStore((state) => state.user);
  const canBill = useCan('bills.manage');
  const canSell = useCan('prepaid.use');
  const canSetTax = useCan('tax.manage');
  const tt = useTranslations('tax');
  const [needsPack, setNeedsPack] = useState(false);

  // Said here too, so that an owner hears of it before the first bill.
  useEffect(() => {
    if (canSetTax && country === 'IN') api.get('/tax-packs').then(({ data }) => setNeedsPack(!!data.needs_pack)).catch(() => {});
  }, [canSetTax, country]);

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loaded, setLoaded] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [stylists, setStylists] = useState<StaffMember[]>([]);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [voucherOpen, setVoucherOpen] = useState(false);
  const [discountPercent, setDiscountPercent] = useState(0);
  const [discountReason, setDiscountReason] = useState('');
  const approval = useApproval();
  const td = useTranslations('discounts');
  const tl = useTranslations('loyalty');
  const [phone, setPhone] = useState('');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [cash, setCash] = useState('');
  const [tip, setTip] = useState('');
  const [preview, setPreview] = useState<{ summary: TaxSummary; lines: Map<string, PreviewLine> } | null>(null);
  const tax = preview?.summary ?? null;
  const [checkingOut, setCheckingOut] = useState(false);
  const [finished, setFinished] = useState<{ order: Order; bill: Bill; phone: string | null; change: number; earned: number } | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [catsRes, prodsRes, staffRes] = await Promise.all([
        api.get('/categories', { params: { active: 'true' } }),
        api.get('/products', { params: { active: 'true' } }),
        api.get('/staff', { params: { active: 'true' } }),
      ]);
      // Staff limited to some categories only see those.
      const allowed = user?.category_ids?.length ? new Set(user.category_ids) : null;
      setCategories(catsRes.data.categories.filter((c: Category) => !allowed || allowed.has(c.id)));
      setProducts(prodsRes.data.products.filter((p: Product) => !allowed || (p.category_id !== null && allowed.has(p.category_id))));
      // Whoever does services, whatever their role. Stylists come first.
      const staff = (staffRes.data.staff as StaffMember[]).filter((s) => s.does_services);
      setStylists([...staff.filter((s) => s.role === 'stylist'), ...staff.filter((s) => s.role !== 'stylist')]);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    } finally {
      setLoaded(true);
    }
  }, [user, apiError, tc]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // "/" jumps to the search, unless someone is typing or a dialog is open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (target.closest('input:not([type=radio]), textarea, select, [contenteditable], [role=dialog], [role=menu]')) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const e164 = toE164(phone, country);

  // The client card opens a ticket here with ?client=<id>.
  const linked = useSearchParams().get('client');
  useEffect(() => {
    if (!linked) return;
    let current = true;
    api.get(`/customers/${encodeURIComponent(linked)}`)
      .then(({ data }) => {
        if (!current) return;
        const known = toE164(data.customer.phone || '', country);
        // Without a number to type, the client is chosen directly.
        if (known) setPhone(known);
        else setCustomer(data.customer);
      })
      .catch((err) => { if (current) toast.error(apiError(err, tc('loadFailed'))); });
    return () => { current = false; };
  }, [linked, country, apiError, tc]);

  // A known number brings its customer; a new one asks for a name.
  useEffect(() => {
    setCustomer(null);
    if (!e164) return;
    let current = true;
    api.get('/crm/lookup', { params: { phone: e164 } })
      .then(({ data }) => { if (current) setCustomer(data.customer); })
      .catch(() => {});
    return () => { current = false; };
  }, [e164]);

  useEffect(() => {
    if (!customer && paymentMethod === 'wallet') setPaymentMethod('cash');
  }, [customer, paymentMethod]);

  const stylistsFor = (product: Product) => stylists.filter((s) => offers(s, product));
  /** At the price of the person chosen for the line. */
  const priceOf = useCallback((line: CartLine) => termsFor(stylists.find((s) => s.id === line.stylist_id), line.product).price, [stylists]);

  const filteredProducts = products.filter((p) => {
    if (activeCategory && p.category_id !== activeCategory) return false;
    if (search && !p.name.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const inCart = new Map(cart.map((line) => [line.product.id, line.quantity]));
  const pieces = cart.reduce((sum, line) => sum + line.quantity, 0) + sales.length;

  function addToCart(product: Product) {
    setCart((prev) => {
      const existing = prev.find((l) => l.product.id === product.id);
      if (existing) {
        return prev.map((l) => (l.product.id === product.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      const able = stylistsFor(product);
      const own = able.find((s) => s.id === user?.id);
      const first = able.find((s) => s.role === 'stylist');
      const stylist = own?.role === 'stylist' ? own : first ?? own;
      return [...prev, { product, quantity: 1, discount_amount: 0, stylist_id: product.kind === 'service' ? stylist?.id : undefined }];
    });
  }

  function updateQuantity(productId: string, delta: number) {
    setCart((prev) =>
      prev.map((l) => (l.product.id === productId ? { ...l, quantity: l.quantity + delta } : l)).filter((l) => l.quantity > 0)
    );
  }

  function updateStylist(productId: string, stylistId: string) {
    setCart((prev) => prev.map((l) => (l.product.id === productId ? { ...l, stylist_id: stylistId } : l)));
  }

  const setUse = (productId: string, use?: string) => setCart((prev) => prev.map((l) => (l.product.id === productId ? { ...l, use } : l)));

  const { shelf, failed: shelfFailed, reload: reloadShelf } = useShelf(canSell);
  const { holdings, reload: reloadHoldings } = useHoldings(canSell ? customer?.id : undefined);
  const { used, open: openOffers } = useMemo(() => shareOffers(cart, (productId) => [
    ...(customer ? offersFor(holdings, customer.id, productId) : []), ...offersFromSales(sales, shelf, productId),
  ]), [cart, customer, holdings, sales, shelf]);
  // A package or membership is kept on a client card.
  const needsCard = !customer && sales.some((sale) => sale.kind !== 'voucher');

  /** One for each line of the ticket, in the order they are sent. */
  const entries = useMemo(() => {
    const off = (amount: number) => roundMoney((amount * discountPercent) / 100);
    return [
      ...cart.map((l) => {
        const offer = used.get(l.product.id);
        return {
          key: l.product.id,
          offer,
          item: {
            product_id: l.product.id,
            quantity: l.quantity,
            performed_by_user_id: l.stylist_id,
            discount_amount: offer ? 0 : off(priceOf(l) * l.quantity),
            ...(offer?.holdingId ? { use: { prepaid_id: offer.holdingId, group: offer.group } } : {}),
          },
        };
      }),
      ...sales.map((sale) => ({
        key: sale.key,
        offer: undefined,
        item: {
          product_id: sale.productId,
          quantity: 1,
          discount_amount: sale.kind === 'voucher' ? 0 : off(sale.price),
          sale: { ...sale.request, ...(sale.kind === 'package' && sale.people.length ? { people: sale.people.map((person) => person.id) } : {}) },
        },
      })),
    ];
  }, [cart, sales, used, discountPercent, roundMoney, priceOf]);

  // The API works out tax, so the ticket shows what the bill will charge.
  useEffect(() => {
    setPreview(null);
    // A session sold on this ticket covers all of its line, and the sale is not there yet to name.
    const sent = entries.filter((entry) => !entry.offer?.saleKey);
    if (sent.length === 0 || needsCard) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = (firstTry: boolean) => {
      api.post('/tax/preview', { items: sent.map((entry) => entry.item), customer_id: customer?.id })
        .then(({ data }) => {
          if (current) setPreview({ summary: data.summary, lines: new Map(sent.map((entry, index) => [entry.key, data.items[index]])) });
        })
        .catch((err) => {
          if (!current) return;
          if (isRefusal(err)) {
            toast.error(sellError(err, tc('loadFailed')));
            // Chosen again from what is there now.
            if (sent.some((entry) => entry.offer)) {
              setCart((prev) => prev.map((line) => ({ ...line, use: undefined })));
              void reloadHoldings();
            }
            return;
          }
          if (firstTry) toast.error(sellError(err, tc('loadFailed')));
          timer = setTimeout(() => ask(false), 3000);
        });
    };
    timer = setTimeout(() => ask(true), 200);
    return () => { current = false; clearTimeout(timer); };
  }, [entries, customer, needsCard, sellError, tc, reloadHoldings]);

  const empty = cart.length === 0 && sales.length === 0;
  const subtotal = cart.reduce((sum, l) => sum + priceOf(l) * l.quantity, 0) + sales.reduce((sum, sale) => sum + sale.price, 0);
  // A member's percent replaces a smaller discount given by hand.
  const shown = entries.map((entry) => ({ ...entry, line: preview?.lines.get(entry.key) }));
  const discountAmount = shown.reduce((sum, { item, line }) => sum + (line?.member_discount ? 0 : item.discount_amount), 0);
  const memberAmount = shown.reduce((sum, { line }) => sum + (line?.member_discount ?? 0), 0);
  /** What a use takes off its line. */
  const coverOf = (line: CartLine) => (used.get(line.product.id)?.saleKey
    ? priceOf(line) * line.quantity : preview?.lines.get(line.product.id)?.prepaid_cover ?? 0);
  const coverAmount = cart.reduce((sum, l) => sum + coverOf(l), 0);
  const total = tax?.total ?? subtotal - discountAmount;
  // A session taxed when used is on the bill, and the package pays it; the bill's rounding too when it pays it all.
  const fromPackage = !empty && shown.every(({ offer }) => offer?.taxAt === 'use') ? total
    : shown.reduce((sum, { offer, line }) => sum + (offer?.taxAt === 'use' ? line?.total ?? 0 : 0), 0);
  const due = roundMoney(total - fromPackage);
  const covered = used.size > 0 && !!tax && due <= 0;
  const sellsVoucher = sales.some((sale) => sale.kind === 'voucher');
  // Points buy nothing prepaid, and a voucher buys no voucher.
  const method = (paymentMethod === 'wallet' && sales.length > 0) || (paymentMethod === VOUCHER_METHOD && sellsVoucher) ? 'cash' : paymentMethod;
  const payingCash = canBill && !covered && method === 'cash';
  // Points and vouchers pay the bill only, never a tip.
  const tipped = canBill && !covered && method !== 'wallet' && method !== VOUCHER_METHOD ? Number(tip) || 0 : 0;
  const cashShort = payingCash && cash !== '' && Number(cash) < due + tipped;
  const points = usePointsPayment(canBill && !covered && method === 'wallet' && !empty ? customer?.id : undefined, due);
  const pointsShort = canBill && !covered && method === 'wallet' && points.amount <= 0 && due > 0;
  const voucher = useVoucher(due);
  const voucherShort = canBill && !covered && method === VOUCHER_METHOD && !voucher.ready;
  // A service nobody on the staff does can still be sold.
  const missingStylist = cart.some((l) => l.product.kind === 'service' && !l.stylist_id && stylistsFor(l.product).length > 0);

  function clearTicket() {
    setCart([]);
    setSales([]);
    setShelfOpen(false);
    setDiscountPercent(0);
    setDiscountReason('');
    approval.reset();
    setPhone('');
    setCustomer(null);
    setCustomerName('');
    setPaymentMethod('cash');
    setCash('');
    setTip('');
    voucher.reset();
    loadData();
  }

  /** Runs beside the checkout, so a printer problem never holds it up. */
  function autoPrint(billId: number) {
    printBill(billId)
      .then((warnings) => warnings.forEach((warning) => toast(warning, { duration: 8000 })))
      .catch((err) => {
        const noPrinter = axios.isAxiosError(err) && err.response?.status === 400;
        if (!noPrinter) toast.error(tb('printFailed'));
      });
  }

  async function findOrCreateCustomer(): Promise<string | undefined> {
    if (customer) return customer.id;
    if (!e164) return undefined;
    const { data: found } = await api.get('/crm/lookup', { params: { phone: e164 } });
    if (found.customer) return found.customer.id;
    const { data } = await api.post('/customers', { name: customerName.trim() || t('walkIn'), phone: e164 });
    return data.customer.id;
  }

  async function saveClient() {
    try {
      await findOrCreateCustomer();
      const { data } = await api.get('/crm/lookup', { params: { phone: e164 } });
      setCustomer(data.customer);
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  function addPlan(plan: PrepaidPlan) {
    if (!e164 && !customer) {
      toast.error(ts('errors.needs_client'));
      document.getElementById('pos_phone')?.focus();
      return;
    }
    setSales((prev) => [...prev, planSale(plan, requestId())]);
  }

  async function submit() {
    if (empty) return;
    if (missingStylist) {
      toast.error(t('stylistMissing'));
      return;
    }
    if (phone && !e164) {
      toast.error(te('invalidPhone'));
      return;
    }
    if (discountAmount > 0 && !discountReason.trim() && user?.role !== 'owner') {
      toast.error(td('reasonNeeded'));
      document.getElementById('pos_discount_reason')?.focus();
      return;
    }
    setCheckingOut(true);
    let order: Order | null = null;
    try {
      const { data: orderRes } = await api.post('/orders', {
        customer_id: await findOrCreateCustomer(),
        user_id: user?.id,
        stylist_id: cart.find((l) => l.stylist_id)?.stylist_id,
        items: entries.map((entry) => entry.item),
        ...(discountAmount > 0 ? { discount_reason: discountReason.trim(), approval: approval.approval } : {}),
      });
      order = orderRes.order as Order;
      // What was sold just now can be named only once the ticket holds it.
      const written = order.items as OrderItem[];
      for (const [index, { offer }] of entries.entries()) {
        if (!offer?.saleKey) continue;
        const sold = written[entries.findIndex((entry) => entry.key === offer.saleKey)];
        const { data } = await api.put(`/orders/${order.id}/items/${written[index].id}/prepaid`, { prepaid_id: sold.prepaid_id, group: offer.group });
        order = data.order as Order;
      }
      if (canBill) {
        const { data: billRes } = await api.post('/bills/generate', { order_id: order.id });
        const rest = roundMoney(billRes.bill.balance - (order.prepaid_due ?? 0));
        const { data: paidRes } = await api.post(`/bills/${billRes.bill.id}/payment`, covered
          // No amount: there is nothing to ask the client for.
          ? { method: 'cash' }
          : {
            // The API records at most the balance and says how much change to give back.
            method,
            amount: method === 'wallet' ? Math.min(rest, points.amount)
              : method === VOUCHER_METHOD ? Math.min(rest, voucher.amount)
                : !payingCash ? rest : cash !== '' ? Number(cash) : rest + tipped,
            ...(method === VOUCHER_METHOD ? { code: voucher.code } : {}),
            ...(tipped > 0 ? { tip: tipped } : {}),
          });
        if (paidRes.bill.payment_status === 'paid') {
          autoPrint(billRes.bill.id);
          setFinished({
            order, bill: paidRes.bill, phone: e164, change: paidRes.change ?? 0, earned: paidRes.points_earned ?? 0,
          });
        } else if (method === VOUCHER_METHOD) {
          // The ticket takes the rest by another method.
          toast(ts('stillToPay', { amount: money(paidRes.bill.balance) }), { duration: 8000 });
          router.push(`/orders?ticket=${order.id}`);
        } else {
          toast(t('savedUnpaid', { number: order.order_number }), { duration: 8000 });
        }
      } else {
        toast.success(t('ticketSaved', { number: order.order_number }));
      }
      clearTicket();
    } catch (err) {
      // No ticket yet: the same checkout goes again with the approval.
      if (!order && approval.refused(err)) return;
      toast.error(sellError(err, t('checkoutFailed')));
      if (isRefusal(err)) {
        void reloadHoldings();
        void reloadShelf();
        voucher.refresh();
      }
      if (order) {
        // The ticket exists already; trying again here would create a second one.
        toast(t('savedUnpaid', { number: order.order_number }), { duration: 8000 });
        clearTicket();
      }
    } finally {
      setCheckingOut(false);
    }
  }

  return (
    <div className="flex h-full min-h-[30rem] gap-5">
      {/* Service / product browser */}
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {needsPack && (
          <Notice role="status">
            <p className="min-w-0 flex-1">{tt('needsPack')}</p>
            <Link href="/settings?tab=tax"className="font-semibold underline">{tt('openTax')}</Link>
          </Notice>
        )}
        <div className="relative shrink-0">
          <Search aria-hidden="true" className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef}
            placeholder={t('search')}
            aria-label={t('search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { setSearch(''); e.currentTarget.blur(); } }}
            className="h-11 rounded-xl ps-10 pe-12"
          />
          <kbd aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 flex h-6 min-w-6 -translate-y-1/2 items-center justify-center rounded-md border border-border bg-secondary font-sans text-xs text-muted-foreground">/</kbd>
        </div>

        <div className="flex max-h-21 shrink-0 flex-wrap gap-2 overflow-y-auto p-px">
          <button type="button" aria-pressed={!activeCategory && !shelfOpen} onClick={() => { setActiveCategory(null); setShelfOpen(false); }} className={cn(CHIP, !activeCategory && !shelfOpen ? CHIP_ON : 'border-border bg-card hover:bg-secondary')}>{t('all')}</button>
          {canSell && (
            <button type="button" aria-pressed={shelfOpen} onClick={() => { setShelfOpen(true); setActiveCategory(null); }} className={cn(CHIP, shelfOpen ? CHIP_ON : 'border-border bg-card hover:bg-secondary')}>
              <Layers aria-hidden="true" className="size-4" /> {ts('shelf')}
            </button>
          )}
          {categories.map((c) => {
            const active = activeCategory === c.id;
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={active}
                onClick={() => { setActiveCategory(c.id); setShelfOpen(false); }}
                className={cn(CHIP, active ? CHIP_ON : 'hover:brightness-95 dark:hover:brightness-125')}
                style={active ? undefined : { backgroundColor: categoryTint(c.color, 10), borderColor: categoryTint(c.color, 35) }}
              >
                {c.icon && <span aria-hidden="true">{c.icon}</span>}{c.name}
              </button>
            );
          })}
        </div>

        {shelfOpen ? (
          <PlanShelf shelf={shelf} failed={shelfFailed} search={search} onRetry={() => void reloadShelf()} onPlan={addPlan} onVoucher={() => setVoucherOpen(true)} />
        ) : loaded && filteredProducts.length === 0 ? (
          <EmptyState icon={SearchX} text={tc('noResults')} className="flex-1" />
        ) : (
          <div className="-m-1 grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3 overflow-y-auto p-1 pb-2">
            {!loaded && Array.from({ length: 10 }, (_, index) => <Skeleton key={index} className="h-40 rounded-2xl" />)}
            {filteredProducts.map((p) => (
              <ProductTile
                key={p.id}
                product={p}
                category={p.category_id === null ? undefined : categoryById.get(p.category_id)}
                inCart={inCart.get(p.id) ?? 0}
                onAdd={() => addToCart(p)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Ticket */}
      <Card className="flex w-80 shrink-0 flex-col overflow-y-auto xl:w-96">
        <div className="flex h-13 shrink-0 items-center gap-2 border-b border-border px-4">
          <h2 className="font-semibold">{t('ticket')}</h2>
          {pieces > 0 && <Badge tone="accent" className="tabular-nums">{number(pieces)}</Badge>}
          {pieces > 0 && (
            <Button variant="ghost" size="sm" className="ms-auto -me-2 text-muted-foreground" disabled={checkingOut} onClick={() => { setCart([]); setSales([]); }}>{tc('clear')}</Button>
          )}
        </div>

        <div className="shrink-0 space-y-2 border-b border-border px-4 py-3">
          <PhoneInput id="pos_phone" value={phone} onChange={setPhone} defaultCountry={country} placeholder={t('customerPhone')} />
          {customer && (
            <p className="flex items-center gap-2 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground">
              <UserRoundCheck aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate">{customer.name}</span>
              {!phone && (
                <button type="button" aria-label={`${tc('remove')}: ${customer.name}`} onClick={() => setCustomer(null)}
                  className="-my-1 ms-auto flex size-7 shrink-0 items-center justify-center rounded-lg outline-none hover:bg-card focus-visible:ring-2 focus-visible:ring-ring">
                  <X aria-hidden="true" className="size-4" />
                </button>
              )}
            </p>
          )}
          {e164 && !customer && (
            <Input placeholder={t('customerName')} aria-label={t('customerName')} value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          )}
          {needsCard && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-xs text-muted-foreground">{ts('errors.needs_client')}</p>
              {e164 && <Button type="button" variant="outline" size="sm" onClick={() => void saveClient()}>{ts('saveClient')}</Button>}
            </div>
          )}
          <ClientAlerts customerId={customer?.id} serviceIds={cart.filter((l) => l.product.kind === 'service').map((l) => l.product.id)} />
        </div>

        {empty ? (
          <EmptyState icon={ReceiptText} text={t('empty')} className="min-h-36 flex-1" />
        ) : (
          <ul className={cn('flex-1 space-y-2 overflow-y-auto p-3', method === VOUCHER_METHOD ? 'min-h-20' : 'min-h-36')}>
            {cart.map((l) => (
              <TicketLine
                key={l.product.id}
                line={l}
                price={priceOf(l)}
                stylists={stylistsFor(l.product)}
                onQuantity={(delta) => updateQuantity(l.product.id, delta)}
                onStylist={(id) => updateStylist(l.product.id, id)}
                onRemove={() => setCart((prev) => prev.filter((line) => line.product.id !== l.product.id))}
              >
                <UseOffers service={l.product.name} offers={canSell ? openOffers(l) : []} disabled={checkingOut}
                  onUse={(offer) => setUse(l.product.id, offer.key)} />
                <CoverNotes name={l.product.name} fromSession={used.has(l.product.id)} cover={coverOf(l)}
                  member={preview?.lines.get(l.product.id)?.member_discount} disabled={checkingOut}
                  onTakeOff={() => setUse(l.product.id)} />
              </TicketLine>
            ))}
            {sales.map((sale) => (
              <SaleLine key={sale.key} sale={sale} discount={shown.find((entry) => entry.key === sale.key)!.item.discount_amount}
                onRemove={() => setSales((prev) => prev.filter((other) => other.key !== sale.key))}
                onPeople={(people) => setSales((prev) => prev.map((other) => (other.key === sale.key ? { ...other, people } : other)))} />
            ))}
          </ul>
        )}

        <div className="shrink-0 space-y-3 border-t border-border px-4 py-3">
          <dl className="space-y-1.5 text-sm tabular-nums">
            <Row label={t('subtotal')} value={money(subtotal)} />
            <div className="flex items-center justify-between gap-3">
              <dt><label htmlFor="pos_discount">{tb('discount')}</label></dt>
              <dd className="flex items-center gap-3">
                <span className="relative">
                  <Input
                    id="pos_discount"
                    type="number"
                    min={0}
                    max={100}
                    value={discountPercent}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => { setDiscountPercent(Math.min(100, Math.max(0, Number(e.target.value) || 0))); approval.reset(); }}
                    className="h-8 w-18 pe-7 text-end"
                  />
                  <span aria-hidden="true" className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-muted-foreground">%</span>
                </span>
                {discountAmount > 0 && <span className="text-emerald-700 dark:text-emerald-300">−{money(discountAmount)}</span>}
              </dd>
            </div>
            {discountAmount > 0 && (
              <div>
                <Input id="pos_discount_reason" className="h-8" aria-label={td('reason')} placeholder={td('reason')} maxLength={200}
                  value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} />
              </div>
            )}
            {tax?.tax_breakdown.map((line) => (
              <Row key={`${line.title}_${line.rate}`} muted label={`${line.title} ${number(line.rate)}%`} value={money(line.amount)} />
            ))}
            {!!tax?.round_off && <Row muted label={tb('roundOff')} value={money(tax.round_off)} />}
            {coverAmount > 0 && <Row label={ts('fromPackage')} value={`−${money(coverAmount)}`} />}
            {memberAmount > 0 && <Row label={ts('memberDiscount')} value={`−${money(memberAmount)}`} />}
            <div className="flex items-baseline justify-between border-t border-dashed border-border pt-2.5">
              <dt className="text-base font-semibold">{tb('total')}</dt>
              <dd className="text-2xl font-bold tracking-tight">{money(total)}</dd>
            </div>
            {fromPackage > 0 && !covered && (
              <>
                <Row label={ts('paidFromPackage')} value={`−${money(fromPackage)}`} />
                <div className="flex justify-between gap-3 font-semibold"><dt>{ts('toPay')}</dt><dd>{money(due)}</dd></div>
              </>
            )}
          </dl>
          {!!tax?.inclusive_tax_amount && <p className="text-xs text-muted-foreground">{t('taxIncluded')} ({money(tax.inclusive_tax_amount)})</p>}

          {covered && <p role="status" className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground">{ts('paidFromPackage')}</p>}
          {canBill && !covered && (
            <>
              <PaymentMethodSelect value={method} onChange={setPaymentMethod} allowWallet={!!customer && !sales.length} allowVoucher={canSell && !sellsVoucher} />
              {method !== 'wallet' && method !== VOUCHER_METHOD && !empty && <TipField id="pos_tip" value={tip} onChange={setTip} />}
              {payingCash && !empty && <CashFields id="pos_cash" due={due + tipped} value={cash} onChange={setCash} />}
              {method === VOUCHER_METHOD && <VoucherField id="pos_voucher" state={voucher} />}
              {points.note}
            </>
          )}
        </div>
        <div className="sticky bottom-0 shrink-0 bg-card px-4 pb-4">
          <Button className="w-full tabular-nums" size="xl" onClick={submit}
            disabled={empty || checkingOut || cashShort || pointsShort || voucherShort || needsCard || tipped < 0 || (canBill && !tax)}>
            {checkingOut ? t('processing') : canBill ? t('checkout') : t('saveTicket')}
          </Button>
        </div>
      </Card>

      <VoucherDialog open={voucherOpen} onClose={() => setVoucherOpen(false)} onAdd={(sale) => {
        setSales((prev) => [...prev, { ...sale, key: requestId(), productId: shelf!.voucherProductId }]);
        setVoucherOpen(false);
      }} />

      <Modal open={!!approval.need} onClose={approval.reset} title={td('approveTitle')} className="max-w-md">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <ApprovalFields state={approval} />
          <Button type="submit" className="w-full" size="xl" disabled={checkingOut || !approval.approval}>{td('approve')}</Button>
        </form>
      </Modal>

      <Modal open={!!finished} onClose={() => setFinished(null)} title={t('ticketComplete')} className="max-w-md">
        {finished && (
          <div className="space-y-5">
            <div className="flex flex-col items-center gap-1 text-center">
              <CircleCheck aria-hidden="true" className="size-12 text-emerald-600 animate-in zoom-in-50 dark:text-emerald-400" />
              <span className="mt-1 text-3xl font-bold tabular-nums tracking-tight">{money(finished.bill.total)}</span>
              <bdi className="text-sm text-muted-foreground">{finished.order.order_number}</bdi>
            </div>
            {finished.change > 0 && (
              <p className="rounded-xl bg-accent p-3 text-center text-lg font-semibold tabular-nums text-accent-foreground">{tp('change', { amount: money(finished.change) })}</p>
            )}
            {finished.earned > 0 && <p className="text-center text-sm font-medium tabular-nums">{tl('earned', { points: number(finished.earned) })}</p>}
            <SoldPrepaid items={finished.order.items || []} />
            <BillActions order={finished.order} bill={finished.bill} customerPhone={finished.phone} />
            <TipActions bill={finished.bill} />
            <Button className="w-full" size="xl" onClick={() => setFinished(null)}>{tc('done')}</Button>
          </div>
        )}
      </Modal>
    </div>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className={cn('flex justify-between gap-3', muted && 'text-muted-foreground')}>
      <dt className="min-w-0 truncate">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
