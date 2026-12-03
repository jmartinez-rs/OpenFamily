import React from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import { CheckCircle2, ChevronLeft, ChevronRight, Clock, Edit2, FileText, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Dialog, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';
import { dateLocale, datePattern, intlLocale } from '../../i18n/format';
import type { BillMonthSummary, BillPayment, BillService, PaymentDialogTarget } from './types';

interface MonthDetailDialogProps {
    month: number | null;
    year: number;
    currency: string;
    isParent: boolean;
    services: BillService[];
    payments: BillPayment[];
    monthSummary: BillMonthSummary | undefined;
    onOpenChange: (open: boolean) => void;
    onSelectMonth: (month: number) => void;
    onOpenPayment: (target: PaymentDialogTarget) => void;
    onViewReceipt: (payment: BillPayment) => void;
    onChanged: () => Promise<void>;
}

const monthTitle = (year: number, month: number): string => {
    const raw = new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric' }).format(
        new Date(year, month - 1, 1),
    );
    return raw.charAt(0).toUpperCase() + raw.slice(1);
};

export const MonthDetailDialog: React.FC<MonthDetailDialogProps> = ({
    month,
    year,
    currency,
    isParent,
    services,
    payments,
    monthSummary,
    onOpenChange,
    onSelectMonth,
    onOpenPayment,
    onViewReceipt,
    onChanged,
}) => {
    const { t } = useTranslation(['bills', 'common']);
    const { showToast } = useToast();

    if (month === null) return null;

    const monthPayments = payments.filter((p) => p.month === month);
    const recordedServiceIds = new Set(
        monthPayments.map((p) => p.service_id).filter((id): id is string => Boolean(id)),
    );
    const pendingServices = services.filter(
        (s) =>
            s.is_active &&
            !recordedServiceIds.has(s.id) &&
            (s.start_year < year || (s.start_year === year && s.start_month <= month)),
    );

    const handleDeletePayment = async (payment: BillPayment) => {
        if (!window.confirm(t('bills:payment.confirmDelete', { name: payment.service_name }))) return;
        try {
            await api.delete(`/api/bills/payments/${payment.id}`);
            showToast({ title: t('bills:payment.deleted') });
            await onChanged();
        } catch (err) {
            showToast({ title: err instanceof Error ? err.message : t('bills:errors.delete') });
        }
    };

    const status = monthSummary?.status ?? 'empty';
    const badgeVariant =
        status === 'paid' ? 'success' : status === 'partial' ? 'warning' : status === 'pending' ? 'danger' : 'secondary';

    return (
        <Dialog
            open={month !== null}
            onOpenChange={onOpenChange}
            title={monthTitle(year, month)}
            className="sm:max-w-2xl"
        >
            <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface-2/60 p-3.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <Badge variant={badgeVariant}>{t(`bills:monthStatus.${status}`)}</Badge>
                        <span className="text-body font-semibold text-foreground">
                            {formatCurrency(monthSummary?.paidTotal ?? 0, currency)}
                        </span>
                        <span className="text-micro text-muted-foreground">
                            {t('bills:monthCard.progress', {
                                paid: monthSummary?.paidCount ?? 0,
                                total: monthSummary?.totalCount ?? 0,
                            })}
                        </span>
                    </div>

                    <div className="flex items-center gap-1">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            disabled={month <= 1}
                            onClick={() => onSelectMonth(month - 1)}
                            aria-label={t('bills:monthDetail.prevMonth')}
                        >
                            <ChevronLeft className="h-4 w-4" />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            disabled={month >= 12}
                            onClick={() => onSelectMonth(month + 1)}
                            aria-label={t('bills:monthDetail.nextMonth')}
                        >
                            <ChevronRight className="h-4 w-4" />
                        </Button>
                    </div>
                </div>

                {monthPayments.length === 0 && pendingServices.length === 0 ? (
                    <div className="rounded-card border border-dashed border-border p-6 text-center text-caption text-muted-foreground">
                        {t('bills:monthDetail.empty')}
                    </div>
                ) : (
                    <ul className="divide-y divide-border rounded-card border border-border bg-card">
                        {monthPayments.map((payment) => {
                            const isPaid = payment.status === 'paid';
                            return (
                                <li
                                    key={payment.id}
                                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                                >
                                    <div className="flex min-w-0 flex-1 items-start gap-3">
                                        {isPaid ? (
                                            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" />
                                        ) : (
                                            <Clock className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
                                        )}
                                        <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="truncate text-body font-medium text-foreground">
                                                    {payment.service_name}
                                                </span>
                                                {!payment.service_id ? (
                                                    <Badge variant="secondary">{t('bills:payment.oneOffBadge')}</Badge>
                                                ) : null}
                                            </div>
                                            <p className="mt-0.5 text-micro text-muted-foreground">
                                                {isPaid && payment.paid_on
                                                    ? t('bills:payment.paidOnDate', {
                                                          date: format(
                                                              new Date(`${payment.paid_on}T00:00:00`),
                                                              datePattern('dd MMM yyyy'),
                                                              { locale: dateLocale() },
                                                          ),
                                                      })
                                                    : t('bills:status.pending')}
                                                {payment.notes ? ` · ${payment.notes}` : ''}
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <span className="text-body font-semibold text-foreground">
                                            {payment.amount !== null ? formatCurrency(payment.amount, currency) : '—'}
                                        </span>

                                        {payment.has_receipt ? (
                                            <Button
                                                type="button"
                                                variant="secondary"
                                                size="sm"
                                                onClick={() => onViewReceipt(payment)}
                                            >
                                                <FileText className="mr-1 h-3.5 w-3.5" />
                                                {t('bills:receipt.short')}
                                            </Button>
                                        ) : null}

                                        {isParent ? (
                                            <>
                                                {!isPaid ? (
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        onClick={() =>
                                                            onOpenPayment({
                                                                mode: 'pay-service',
                                                                year,
                                                                month,
                                                                payment,
                                                            })
                                                        }
                                                    >
                                                        {t('bills:payment.markPaid')}
                                                    </Button>
                                                ) : null}
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    onClick={() =>
                                                        onOpenPayment({
                                                            mode: 'edit',
                                                            year,
                                                            month,
                                                            payment,
                                                        })
                                                    }
                                                    aria-label={t('common:actions.edit')}
                                                    title={t('common:actions.edit')}
                                                >
                                                    <Edit2 className="h-4 w-4" />
                                                </Button>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                                    onClick={() => void handleDeletePayment(payment)}
                                                    aria-label={t('common:actions.delete')}
                                                    title={t('common:actions.delete')}
                                                >
                                                    <Trash2 className="h-4 w-4" />
                                                </Button>
                                            </>
                                        ) : null}
                                    </div>
                                </li>
                            );
                        })}

                        {pendingServices.map((service) => (
                            <li
                                key={service.id}
                                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                            >
                                <div className="flex min-w-0 flex-1 items-start gap-3">
                                    <Clock className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-body font-medium text-foreground">{service.name}</p>
                                        <p className="mt-0.5 text-micro text-muted-foreground">
                                            {t('bills:status.pending')}
                                            {service.due_day !== null
                                                ? ` · ${t('bills:services.dueDayShort', { day: service.due_day })}`
                                                : ''}
                                            {service.default_amount !== null
                                                ? ` · ${t('bills:payment.estimated', {
                                                      amount: formatCurrency(service.default_amount, currency),
                                                  })}`
                                                : ''}
                                        </p>
                                    </div>
                                </div>

                                {isParent ? (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        onClick={() =>
                                            onOpenPayment({
                                                mode: 'pay-service',
                                                year,
                                                month,
                                                service,
                                            })
                                        }
                                    >
                                        {t('bills:payment.markPaid')}
                                    </Button>
                                ) : (
                                    <Badge variant="secondary">{t('bills:status.pending')}</Badge>
                                )}
                            </li>
                        ))}
                    </ul>
                )}

                {isParent ? (
                    <div className="flex justify-end">
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={() => onOpenPayment({ mode: 'one-off', year, month })}
                        >
                            <Plus className="mr-1.5 h-4 w-4" />
                            {t('bills:payment.addOneOff')}
                        </Button>
                    </div>
                ) : null}
            </div>
        </Dialog>
    );
};
