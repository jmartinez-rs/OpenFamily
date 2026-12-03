import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Clock,
    Paperclip,
    Receipt,
    Settings2,
    Wallet,
} from 'lucide-react';
import { Badge, Button, Card, CardContent } from '../components/ui';
import EmptyState from '../components/app/EmptyState';
import { useAuth } from '../contexts/AuthContext';
import { useWebSocketUpdates } from '../hooks/useWebSocketUpdates';
import { api } from '../lib/api';
import { formatCurrency } from '../lib/utils';
import { intlLocale } from '../i18n/format';
import { MonthDetailDialog } from './bills/MonthDetailDialog';
import { PaymentDialog } from './bills/PaymentDialog';
import { ReceiptViewerDialog } from './bills/ReceiptViewerDialog';
import { ServicesDialog } from './bills/ServicesDialog';
import type { BillPayment, BillYearResponse, PaymentDialogTarget } from './bills/types';

const monthName = (month: number): string => {
    const raw = new Intl.DateTimeFormat(intlLocale(), { month: 'long' }).format(new Date(2026, month - 1, 1));
    return raw.charAt(0).toUpperCase() + raw.slice(1);
};

const Bills: React.FC = () => {
    const { t } = useTranslation(['bills', 'common']);
    const { user } = useAuth();
    const isParent = Boolean(user?.is_owner) || (user?.role ?? '').toLowerCase() !== 'enfant';
    const currency = user?.currency || 'EUR';

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    const [year, setYear] = useState(currentYear);
    const [data, setData] = useState<BillYearResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const [servicesOpen, setServicesOpen] = useState(false);
    const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
    const [paymentTarget, setPaymentTarget] = useState<PaymentDialogTarget | null>(null);
    const [viewingReceipt, setViewingReceipt] = useState<BillPayment | null>(null);

    const loadYear = useCallback(async (targetYear: number) => {
        try {
            const res = await api.get<{ success: boolean; data: BillYearResponse }>(`/api/bills/year/${targetYear}`);
            if (res.success && res.data) {
                setData(res.data);
            }
            setError('');
        } catch {
            setError(t('bills:errors.load'));
        } finally {
            setLoading(false);
        }
    }, [t]);

    useEffect(() => {
        setLoading(true);
        void loadYear(year);
    }, [year, loadYear]);

    useWebSocketUpdates('bills', () => {
        void loadYear(year);
    });

    const summary = data?.summary;
    const months = data?.months ?? [];
    const services = data?.services ?? [];
    const payments = data?.payments ?? [];

    const pendingOrPartialMonths = (summary?.partialMonths ?? 0) + (summary?.pendingMonths ?? 0);
    const billsRatio =
        summary && summary.totalBillsCount > 0
            ? Math.round((summary.paidBillsCount / summary.totalBillsCount) * 100)
            : 0;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h1 className="text-h1 font-semibold text-foreground">{t('bills:title')}</h1>
                    <p className="mt-1 text-caption text-muted-foreground">{t('bills:subtitle')}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center rounded-input border border-border bg-card">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => setYear((y) => Math.max(2000, y - 1))}
                            aria-label={t('bills:prevYear')}
                        >
                            <ChevronLeft className="h-4 w-4" />
                        </Button>
                        <span className="min-w-[4.5rem] text-center text-body font-semibold text-foreground">
                            {year}
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => setYear((y) => Math.min(2100, y + 1))}
                            aria-label={t('bills:nextYear')}
                        >
                            <ChevronRight className="h-4 w-4" />
                        </Button>
                    </div>

                    {isParent ? (
                        <Button type="button" variant="secondary" onClick={() => setServicesOpen(true)}>
                            <Settings2 className="mr-1.5 h-4 w-4" />
                            {t('bills:manageServices')}
                        </Button>
                    ) : null}
                </div>
            </div>

            {error ? (
                <div className="rounded-card border border-destructive/30 bg-destructive/10 px-4 py-3 text-caption text-destructive">
                    {error}
                </div>
            ) : null}

            {/* Annual stats */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Card hover={false}>
                    <CardContent className="p-4 md:p-5">
                        <div className="flex items-center gap-2 text-micro text-muted-foreground">
                            <Wallet className="h-4 w-4 text-primary" />
                            <span>{t('bills:stats.paidYear')}</span>
                        </div>
                        <p className="mt-2 text-h2 font-semibold text-foreground">
                            {formatCurrency(summary?.paidTotal ?? 0, currency)}
                        </p>
                    </CardContent>
                </Card>

                <Card hover={false}>
                    <CardContent className="p-4 md:p-5">
                        <div className="flex items-center gap-2 text-micro text-muted-foreground">
                            <CheckCircle2 className="h-4 w-4 text-success" />
                            <span>{t('bills:stats.paidMonths')}</span>
                        </div>
                        <p className="mt-2 text-h2 font-semibold text-foreground">
                            {summary?.paidMonths ?? 0} / 12
                        </p>
                    </CardContent>
                </Card>

                <Card hover={false}>
                    <CardContent className="p-4 md:p-5">
                        <div className="flex items-center gap-2 text-micro text-muted-foreground">
                            <Clock className="h-4 w-4 text-warning" />
                            <span>{t('bills:stats.pendingMonths')}</span>
                        </div>
                        <p className="mt-2 text-h2 font-semibold text-foreground">
                            {pendingOrPartialMonths}
                        </p>
                    </CardContent>
                </Card>

                <Card hover={false}>
                    <CardContent className="p-4 md:p-5">
                        <div className="flex items-center gap-2 text-micro text-muted-foreground">
                            <Receipt className="h-4 w-4 text-primary" />
                            <span>{t('bills:stats.billsPaid')}</span>
                        </div>
                        <p className="mt-2 text-h2 font-semibold text-foreground">
                            {summary?.paidBillsCount ?? 0} / {summary?.totalBillsCount ?? 0}
                        </p>
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                            <div
                                className="h-full rounded-full bg-primary transition-all"
                                style={{ width: `${billsRatio}%` }}
                            />
                        </div>
                    </CardContent>
                </Card>
            </div>

            {!loading && services.length === 0 && payments.length === 0 ? (
                <EmptyState
                    icon={<Receipt className="h-10 w-10" />}
                    title={t('bills:empty.title')}
                    description={t('bills:empty.subtitle')}
                    actionLabel={isParent ? t('bills:empty.cta') : undefined}
                    onAction={isParent ? () => setServicesOpen(true) : undefined}
                />
            ) : null}

            {/* 12 Monthly Cards */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {months.map((m) => {
                    const isCurrent = year === currentYear && m.month === currentMonth;
                    const isPastOrCurrent = year < currentYear || (year === currentYear && m.month <= currentMonth);
                    const badgeVariant =
                        m.status === 'paid'
                            ? 'success'
                            : m.status === 'partial'
                              ? 'warning'
                              : m.status === 'pending' && isPastOrCurrent
                                ? 'danger'
                                : 'secondary';
                    const progress = m.totalCount > 0 ? Math.round((m.paidCount / m.totalCount) * 100) : 0;

                    return (
                        <button
                            key={m.month}
                            type="button"
                            onClick={() => setSelectedMonth(m.month)}
                            className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-card"
                        >
                            <Card
                                className={`h-full transition-colors ${
                                    isCurrent ? 'border-primary/50 ring-1 ring-primary/20' : ''
                                }`}
                            >
                                <CardContent className="flex h-full flex-col justify-between gap-3 p-5">
                                    <div className="flex items-start justify-between gap-2">
                                        <div>
                                            <h2 className="text-h2 font-semibold text-foreground">
                                                {monthName(m.month)}
                                            </h2>
                                            {isCurrent ? (
                                                <span className="text-micro font-medium text-primary">
                                                    {t('bills:monthCard.current')}
                                                </span>
                                            ) : null}
                                        </div>
                                        <Badge variant={badgeVariant}>{t(`bills:monthStatus.${m.status}`)}</Badge>
                                    </div>

                                    <div className="space-y-2">
                                        <p className="text-h2 font-semibold text-foreground">
                                            {formatCurrency(m.paidTotal, currency)}
                                        </p>

                                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                                            <div
                                                className={`h-full rounded-full transition-all ${
                                                    m.status === 'paid'
                                                        ? 'bg-success'
                                                        : m.status === 'partial'
                                                          ? 'bg-warning'
                                                          : 'bg-muted-foreground/30'
                                                }`}
                                                style={{ width: `${progress}%` }}
                                            />
                                        </div>

                                        <div className="flex items-center justify-between text-micro text-muted-foreground">
                                            <span>
                                                {t('bills:monthCard.progress', {
                                                    paid: m.paidCount,
                                                    total: m.totalCount,
                                                })}
                                            </span>
                                            {m.receiptCount > 0 ? (
                                                <span className="inline-flex items-center gap-1">
                                                    <Paperclip className="h-3.5 w-3.5" />
                                                    {m.receiptCount}
                                                </span>
                                            ) : null}
                                        </div>
                                    </div>
                                </CardContent>
                            </Card>
                        </button>
                    );
                })}
            </div>

            <ServicesDialog
                open={servicesOpen}
                onOpenChange={setServicesOpen}
                services={services}
                selectedYear={year}
                currency={currency}
                onChanged={() => loadYear(year)}
            />

            <MonthDetailDialog
                month={selectedMonth}
                year={year}
                currency={currency}
                isParent={isParent}
                services={services}
                payments={payments}
                monthSummary={months.find((m) => m.month === selectedMonth)}
                onOpenChange={(open) => {
                    if (!open) setSelectedMonth(null);
                }}
                onSelectMonth={(nextMonth) => setSelectedMonth(nextMonth)}
                onOpenPayment={(target) => setPaymentTarget(target)}
                onViewReceipt={(payment) => setViewingReceipt(payment)}
                onChanged={() => loadYear(year)}
            />

            <PaymentDialog
                target={paymentTarget}
                onOpenChange={(open) => {
                    if (!open) setPaymentTarget(null);
                }}
                onSaved={() => loadYear(year)}
                onViewReceipt={(payment) => setViewingReceipt(payment)}
            />

            <ReceiptViewerDialog
                payment={viewingReceipt}
                onOpenChange={(open) => {
                    if (!open) setViewingReceipt(null);
                }}
            />
        </div>
    );
};

export default Bills;
