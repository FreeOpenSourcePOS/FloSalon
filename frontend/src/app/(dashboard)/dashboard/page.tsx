'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface Summary {
  orders: { count: number; total: number };
  bills: { count: number; total: number; collected: number };
  customers: { new: number };
}

interface TopService {
  product_name: string;
  quantity: number;
  revenue: number;
}

interface StaffPerf {
  id: string;
  name: string;
  services_performed: number;
  total_sales: number;
}

export default function DashboardPage() {
  const t = useTranslations('dashboard');
  const { money, number } = useFormat();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [topServices, setTopServices] = useState<TopService[]>([]);
  const [staffPerf, setStaffPerf] = useState<StaffPerf[]>([]);
  const [runningTickets, setRunningTickets] = useState<number | null>(null);

  useEffect(() => {
    Promise.all([
      api.get('/reports/summary').then((res) => setSummary(res.data.summary)),
      api.get('/reports/top-services').then((res) => setTopServices(res.data.topServices)),
      api.get('/reports/staff-performance').then((res) => setStaffPerf(res.data.performance)),
      api.get('/reports/daily-stats').then((res) => setRunningTickets(res.data.runningOrders)),
    ]).catch(() => toast.error(t('loadFailed')));
  }, [t]);

  const count = (value?: number | null) => (value === undefined || value === null ? '—' : number(value));

  return (
    <div>
      <h1 className="text-xl font-semibold mb-4">{t('title')}</h1>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <StatCard label={t('salesToday')} value={money(summary?.bills.collected || 0)} />
        <StatCard label={t('tickets')} value={count(summary?.orders.count)} />
        <StatCard label={t('inService')} value={count(runningTickets)} />
        <StatCard label={t('newCustomers')} value={count(summary?.customers.new)} />
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('topServices')}</CardTitle>
          </CardHeader>
          <CardContent>
            {topServices.length === 0 && <p className="text-sm text-[var(--muted-foreground)]">{t('noSales')}</p>}
            <div className="space-y-2">
              {topServices.map((s) => (
                <div key={s.product_name} className="flex justify-between text-sm">
                  <span>{s.product_name} × {number(s.quantity)}</span>
                  <span className="font-medium">{money(s.revenue)}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('staffPerformance')}</CardTitle>
          </CardHeader>
          <CardContent>
            {staffPerf.length === 0 && <p className="text-sm text-[var(--muted-foreground)]">{t('noStylists')}</p>}
            <div className="space-y-2">
              {staffPerf.map((s) => (
                <div key={s.id} className="flex justify-between text-sm">
                  <span>{s.name} ({number(s.services_performed)})</span>
                  <span className="font-medium">{money(s.total_sales)}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent className="pt-4">
        <div className="text-sm text-[var(--muted-foreground)]">{label}</div>
        <div className="text-2xl font-semibold mt-1">{value}</div>
      </CardContent>
    </Card>
  );
}
