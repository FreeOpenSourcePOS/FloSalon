'use client';

import axios from 'axios';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Search, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { printBill } from '@/lib/printing';
import type { Bill, CartLine, Category, Customer, Order, Product, StaffMember } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useAuthStore, useCan } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';
import { BillActions } from '@/components/tickets/BillActions';
import { CashFields } from '@/components/tickets/CashFields';
import { PaymentMethodSelect } from '@/components/tickets/PaymentMethodSelect';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';

interface TaxSummary {
  inclusive_tax_amount?: number;
  round_off?: number;
  tax_breakdown: { title: string; rate: number; amount: number }[];
  total: number;
}

const chipClass = (active: boolean) =>
  cn('px-3 py-1.5 rounded-full text-sm whitespace-nowrap', active ? 'bg-[var(--primary)] text-[var(--primary-foreground)]' : 'bg-[var(--secondary)]');

export default function PosPage() {
  const t = useTranslations('pos');
  const tb = useTranslations('bill');
  const tc = useTranslations('common');
  const tp = useTranslations('payment');
  const te = useTranslations('errors');
  const apiError = useApiError();
  const { money, number, roundMoney } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const user = useAuthStore((state) => state.user);
  const canBill = useCan('bills.manage');

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [stylists, setStylists] = useState<StaffMember[]>([]);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discountPercent, setDiscountPercent] = useState(0);
  const [phone, setPhone] = useState('');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [cash, setCash] = useState('');
  const [tax, setTax] = useState<TaxSummary | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [finished, setFinished] = useState<{ order: Order; bill: Bill; phone: string | null; change: number } | null>(null);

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
      // Anyone can do the work, since owners often do in small salons. Stylists come first.
      const staff: StaffMember[] = staffRes.data.staff;
      setStylists([...staff.filter((s) => s.role === 'stylist'), ...staff.filter((s) => s.role !== 'stylist')]);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [user, apiError, tc]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const e164 = toE164(phone, country);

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

  const stylistsFor = (product: Product) =>
    stylists.filter((s) => !s.category_ids?.length || (product.category_id !== null && s.category_ids.includes(product.category_id)));

  const filteredProducts = products.filter((p) => {
    if (activeCategory && p.category_id !== activeCategory) return false;
    if (search && !p.name.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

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

  const items = useMemo(() => cart.map((l) => ({
    product_id: l.product.id,
    quantity: l.quantity,
    performed_by_user_id: l.stylist_id,
    discount_amount: roundMoney((l.product.price * l.quantity * discountPercent) / 100),
  })), [cart, discountPercent, roundMoney]);

  // The API works out tax, so the ticket shows what the bill will charge.
  useEffect(() => {
    setTax(null);
    if (items.length === 0) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const preview = (firstTry: boolean) => {
      api.post('/tax/preview', { items, customer_id: customer?.id })
        .then(({ data }) => { if (current) setTax(data.summary); })
        .catch((err) => {
          if (!current) return;
          if (firstTry) toast.error(apiError(err, tc('loadFailed')));
          timer = setTimeout(() => preview(false), 3000);
        });
    };
    timer = setTimeout(() => preview(true), 200);
    return () => { current = false; clearTimeout(timer); };
  }, [items, customer, apiError, tc]);

  const subtotal = cart.reduce((sum, l) => sum + l.product.price * l.quantity, 0);
  const discountAmount = items.reduce((sum, item) => sum + item.discount_amount, 0);
  const total = tax?.total ?? subtotal - discountAmount;
  const payingCash = canBill && paymentMethod === 'cash';
  const cashShort = payingCash && cash !== '' && Number(cash) < total;
  const missingStylist = cart.some((l) => l.product.kind === 'service' && !l.stylist_id);

  function clearTicket() {
    setCart([]);
    setDiscountPercent(0);
    setPhone('');
    setCustomerName('');
    setPaymentMethod('cash');
    setCash('');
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
    if (!e164) return undefined;
    if (customer) return customer.id;
    const { data: found } = await api.get('/crm/lookup', { params: { phone: e164 } });
    if (found.customer) return found.customer.id;
    const { data } = await api.post('/customers', { name: customerName.trim() || t('walkIn'), phone: e164 });
    return data.customer.id;
  }

  async function submit() {
    if (cart.length === 0) return;
    if (missingStylist) {
      toast.error(t('stylistMissing'));
      return;
    }
    if (phone && !e164) {
      toast.error(te('invalidPhone'));
      return;
    }
    setCheckingOut(true);
    let order: Order | null = null;
    try {
      const { data: orderRes } = await api.post('/orders', {
        customer_id: await findOrCreateCustomer(),
        user_id: user?.id,
        stylist_id: cart.find((l) => l.stylist_id)?.stylist_id,
        items,
      });
      order = orderRes.order as Order;
      if (canBill) {
        const { data: billRes } = await api.post('/bills/generate', { order_id: order.id });
        const { data: paidRes } = await api.post(`/bills/${billRes.bill.id}/payment`, {
          // The API records at most the balance and says how much change to give back.
          method: paymentMethod, amount: payingCash && cash !== '' ? Number(cash) : billRes.bill.balance,
        });
        if (paidRes.bill.payment_status === 'paid') {
          autoPrint(billRes.bill.id);
          setFinished({
            order, bill: paidRes.bill, phone: e164, change: paidRes.change ?? 0,
          });
        } else {
          toast(t('savedUnpaid', { number: order.order_number }), { duration: 8000 });
        }
      } else {
        toast.success(t('ticketSaved', { number: order.order_number }));
      }
      clearTicket();
    } catch (err) {
      toast.error(apiError(err, t('checkoutFailed')));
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
    <div className="flex gap-6 h-[calc(100vh-3rem)]">
      {/* Service / product browser */}
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="relative mb-4">
          <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
          <Input placeholder={t('search')} aria-label={t('search')} value={search} onChange={(e) => setSearch(e.target.value)} className="ps-8" />
        </div>

        <div className="flex gap-2 mb-4 overflow-x-auto pb-1 shrink-0">
          <button onClick={() => setActiveCategory(null)} className={chipClass(!activeCategory)}>{t('all')}</button>
          {categories.map((c) => (
            <button key={c.id} onClick={() => setActiveCategory(c.id)} className={chipClass(activeCategory === c.id)}>
              {c.icon} {c.name}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3 overflow-y-auto pe-1">
          {filteredProducts.map((p) => (
            <button
              key={p.id}
              onClick={() => addToCart(p)}
              className="text-start rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 hover:border-[var(--primary)] transition-colors"
            >
              <div className="font-medium text-sm line-clamp-2">{p.name}</div>
              <div className="text-xs text-[var(--muted-foreground)]">
                {p.kind === 'service' ? tc('minutes', { count: number(p.service_duration_minutes) }) : tc('retail')}
              </div>
              <div className="mt-1 font-semibold">{money(p.price)}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Ticket */}
      <div className="w-96 shrink-0 flex flex-col overflow-y-auto border-s border-[var(--border)] ps-6 pe-1">
        <h2 className="font-semibold mb-3">{t('ticket')}</h2>
        <div className="flex-1 min-h-36 overflow-y-auto space-y-3">
          {cart.length === 0 && <p className="text-sm text-[var(--muted-foreground)]">{t('empty')}</p>}
          {cart.map((l) => (
            <div key={l.product.id} className="text-sm space-y-1.5">
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <div className="truncate">{l.product.name}</div>
                  <div className="text-[var(--muted-foreground)]">{money(l.product.price)} × {number(l.quantity)}</div>
                </div>
                <button onClick={() => updateQuantity(l.product.id, -1)} aria-label={t('decrease')} className="p-1 hover:bg-[var(--secondary)] rounded">
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="w-5 text-center">{number(l.quantity)}</span>
                <button onClick={() => updateQuantity(l.product.id, 1)} aria-label={t('increase')} className="p-1 hover:bg-[var(--secondary)] rounded">
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <button onClick={() => setCart((prev) => prev.filter((line) => line.product.id !== l.product.id))} aria-label={tc('remove')} className="p-1 hover:bg-[var(--secondary)] text-[var(--destructive)] rounded">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {l.product.kind === 'service' && (
                <Select value={l.stylist_id || ''} aria-label={t('assignStylist')} onChange={(e) => updateStylist(l.product.id, e.target.value)} className="h-8 text-xs">
                  <option value="">{t('assignStylist')}</option>
                  {stylistsFor(l.product).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              )}
            </div>
          ))}
        </div>

        <div className="border-t border-[var(--border)] mt-3 pt-3 space-y-3">
          <Field label={t('customerPhone')} htmlFor="pos_phone">
            <PhoneInput id="pos_phone" value={phone} onChange={setPhone} defaultCountry={country} />
          </Field>
          {customer && <p className="text-sm font-medium">{customer.name}</p>}
          {e164 && !customer && (
            <Input placeholder={t('customerName')} aria-label={t('customerName')} value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          )}

          <div className="grid grid-cols-2 gap-2">
            <Field label={`${tb('discount')} %`} htmlFor="pos_discount">
              <Input
                id="pos_discount"
                type="number"
                min={0}
                max={100}
                value={discountPercent}
                onChange={(e) => setDiscountPercent(Math.min(100, Math.max(0, Number(e.target.value) || 0)))}
              />
            </Field>
            {canBill && (
              <Field label={tp('method')} htmlFor="pos_payment">
                <PaymentMethodSelect id="pos_payment" value={paymentMethod} onChange={setPaymentMethod} allowWallet={!!customer} />
              </Field>
            )}
          </div>

          <div className="flex justify-between text-sm">
            <span>{t('subtotal')}</span>
            <span>{money(subtotal)}</span>
          </div>
          {discountAmount > 0 && (
            <div className="flex justify-between text-sm text-[var(--muted-foreground)]">
              <span>{tb('discount')}</span>
              <span>-{money(discountAmount)}</span>
            </div>
          )}
          {tax?.tax_breakdown.map((line) => (
            <div key={`${line.title}_${line.rate}`} className="flex justify-between text-sm text-[var(--muted-foreground)]">
              <span>{line.title} {number(line.rate)}%</span>
              <span>{money(line.amount)}</span>
            </div>
          ))}
          {!!tax?.round_off && (
            <div className="flex justify-between text-sm text-[var(--muted-foreground)]">
              <span>{tb('roundOff')}</span>
              <span>{money(tax.round_off)}</span>
            </div>
          )}
          <div className="flex justify-between font-semibold text-lg">
            <span>{tb('total')}</span>
            <span>{money(total)}</span>
          </div>

          {!!tax?.inclusive_tax_amount && <p className="text-xs text-[var(--muted-foreground)]">{t('taxIncluded')} ({money(tax.inclusive_tax_amount)})</p>}
          {payingCash && cart.length > 0 && <CashFields id="pos_cash" due={total} value={cash} onChange={setCash} />}

          <Button className="w-full sticky bottom-0" size="lg" disabled={cart.length === 0 || checkingOut || cashShort || (canBill && !tax)} onClick={submit}>
            {checkingOut ? t('processing') : canBill ? t('checkout') : t('saveTicket')}
          </Button>
        </div>
      </div>

      <Modal open={!!finished} onClose={() => setFinished(null)} title={t('ticketComplete')}>
        {finished && (
          <div className="space-y-4">
            <div className="flex items-baseline justify-between">
              <bdi className="text-sm text-[var(--muted-foreground)]">{finished.order.order_number}</bdi>
              <span className="text-2xl font-semibold">{money(finished.bill.total)}</span>
            </div>
            {finished.change > 0 && (
              <p className="rounded-md bg-[var(--accent)] p-3 text-lg font-semibold text-[var(--accent-foreground)]">{tp('change', { amount: money(finished.change) })}</p>
            )}
            <BillActions order={finished.order} bill={finished.bill} customerPhone={finished.phone} />
            <Button className="w-full" onClick={() => setFinished(null)}>{tc('done')}</Button>
          </div>
        )}
      </Modal>
    </div>
  );
}
