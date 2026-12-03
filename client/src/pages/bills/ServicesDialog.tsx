import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, Edit2, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Button, Dialog, Input, Select, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';
import { intlLocale } from '../../i18n/format';
import type { BillService } from './types';

interface ServicesDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    services: BillService[];
    selectedYear: number;
    currency: string;
    onChanged: () => Promise<void>;
}

interface ServiceFormState {
    name: string;
    default_amount: string;
    due_day: string;
    start_year: number;
    start_month: number;
}

const monthLabel = (month: number): string => {
    const raw = new Intl.DateTimeFormat(intlLocale(), { month: 'long' }).format(new Date(2026, month - 1, 1));
    return raw.charAt(0).toUpperCase() + raw.slice(1);
};

export const ServicesDialog: React.FC<ServicesDialogProps> = ({
    open,
    onOpenChange,
    services,
    selectedYear,
    currency,
    onChanged,
}) => {
    const { t } = useTranslation(['bills', 'common']);
    const { showToast } = useToast();
    const now = new Date();
    const defaultMonth = selectedYear === now.getFullYear() ? now.getMonth() + 1 : 1;

    const emptyForm = (): ServiceFormState => ({
        name: '',
        default_amount: '',
        due_day: '',
        start_year: selectedYear,
        start_month: defaultMonth,
    });

    const [editing, setEditing] = useState<BillService | null>(null);
    const [form, setForm] = useState<ServiceFormState>(emptyForm);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const resetForm = () => {
        setEditing(null);
        setForm(emptyForm());
        setError('');
    };

    const startEdit = (service: BillService) => {
        setEditing(service);
        setForm({
            name: service.name,
            default_amount: service.default_amount === null ? '' : String(service.default_amount),
            due_day: service.due_day === null ? '' : String(service.due_day),
            start_year: service.start_year,
            start_month: service.start_month,
        });
        setError('');
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const name = form.name.trim();
        if (!name) {
            setError(t('bills:services.errors.nameRequired'));
            return;
        }
        setSaving(true);
        setError('');
        try {
            const payload = {
                name,
                default_amount: form.default_amount.trim() === '' ? null : form.default_amount.trim(),
                due_day: form.due_day.trim() === '' ? null : Number(form.due_day),
                start_year: form.start_year,
                start_month: form.start_month,
            };
            if (editing) {
                await api.put(`/api/bills/services/${editing.id}`, payload);
                showToast({ title: t('bills:services.updated') });
            } else {
                await api.post('/api/bills/services', payload);
                showToast({ title: t('bills:services.created') });
            }
            resetForm();
            await onChanged();
        } catch (err) {
            setError(err instanceof Error ? err.message : t('bills:errors.save'));
        } finally {
            setSaving(false);
        }
    };

    const toggleActive = async (service: BillService) => {
        try {
            await api.put(`/api/bills/services/${service.id}`, { is_active: !service.is_active });
            await onChanged();
        } catch (err) {
            showToast({ title: err instanceof Error ? err.message : t('bills:errors.save') });
        }
    };

    const handleDelete = async (service: BillService) => {
        if (!window.confirm(t('bills:services.confirmDelete', { name: service.name }))) return;
        try {
            await api.delete(`/api/bills/services/${service.id}`);
            if (editing?.id === service.id) resetForm();
            showToast({ title: t('bills:services.deleted') });
            await onChanged();
        } catch (err) {
            showToast({ title: err instanceof Error ? err.message : t('bills:errors.delete') });
        }
    };

    const activeServices = services.filter((s) => s.is_active);
    const archivedServices = services.filter((s) => !s.is_active);

    const monthOptions = Array.from({ length: 12 }, (_, idx) => ({
        value: String(idx + 1),
        label: monthLabel(idx + 1),
    }));

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next) resetForm();
                onOpenChange(next);
            }}
            title={t('bills:services.title')}
            description={t('bills:services.subtitle')}
            className="sm:max-w-2xl"
        >
            <div className="space-y-6">
                <form onSubmit={handleSubmit} className="space-y-4 rounded-card border border-border bg-surface-2/60 p-4">
                    <div className="flex items-center justify-between gap-2">
                        <h3 className="text-caption font-semibold text-foreground">
                            {editing ? t('bills:services.editTitle') : t('bills:services.addTitle')}
                        </h3>
                        {editing ? (
                            <Button type="button" variant="ghost" size="sm" onClick={resetForm}>
                                {t('common:actions.cancel')}
                            </Button>
                        ) : null}
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Input
                            label={t('bills:services.name')}
                            placeholder={t('bills:services.namePlaceholder')}
                            value={form.name}
                            onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                            maxLength={120}
                            required
                        />
                        <Input
                            label={t('bills:services.defaultAmount')}
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder="0.00"
                            value={form.default_amount}
                            onChange={(e) => setForm((prev) => ({ ...prev, default_amount: e.target.value }))}
                        />
                        <Input
                            label={t('bills:services.dueDay')}
                            type="number"
                            min={1}
                            max={31}
                            placeholder={t('bills:services.dueDayPlaceholder')}
                            value={form.due_day}
                            onChange={(e) => setForm((prev) => ({ ...prev, due_day: e.target.value }))}
                        />
                        <div>
                            <label className="mb-1.5 block text-caption font-medium text-foreground">
                                {t('bills:services.startFrom')}
                            </label>
                            <div className="grid grid-cols-2 gap-2">
                                <Select
                                    value={String(form.start_month)}
                                    onValueChange={(value) => setForm((prev) => ({ ...prev, start_month: Number(value) }))}
                                    options={monthOptions}
                                />
                                <Input
                                    type="number"
                                    min={2000}
                                    max={2100}
                                    value={form.start_year}
                                    onChange={(e) => setForm((prev) => ({ ...prev, start_year: Number(e.target.value) || selectedYear }))}
                                />
                            </div>
                        </div>
                    </div>

                    {error ? <p className="text-micro text-destructive">{error}</p> : null}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                            type="button"
                            onClick={() => setForm((prev) => ({ ...prev, start_year: selectedYear, start_month: 1 }))}
                            className="text-micro font-medium text-primary hover:underline"
                        >
                            {t('bills:services.applyFullYear', { year: selectedYear })}
                        </button>
                        <Button type="submit" disabled={saving}>
                            <Plus className="mr-1.5 h-4 w-4" />
                            {editing ? t('common:actions.save') : t('bills:services.add')}
                        </Button>
                    </div>
                </form>

                <div className="space-y-3">
                    <h3 className="text-caption font-semibold text-foreground">
                        {t('bills:services.activeList')} ({activeServices.length})
                    </h3>
                    {activeServices.length === 0 ? (
                        <p className="text-caption text-muted-foreground">{t('bills:services.none')}</p>
                    ) : (
                        <ul className="divide-y divide-border rounded-card border border-border bg-card">
                            {activeServices.map((service) => (
                                <li key={service.id} className="flex items-center justify-between gap-3 px-4 py-3">
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-body font-medium text-foreground">{service.name}</p>
                                        <p className="text-micro text-muted-foreground">
                                            {service.default_amount !== null
                                                ? `${formatCurrency(service.default_amount, currency)} · `
                                                : ''}
                                            {service.due_day !== null
                                                ? `${t('bills:services.dueDayShort', { day: service.due_day })} · `
                                                : ''}
                                            {t('bills:services.since', {
                                                month: monthLabel(service.start_month),
                                                year: service.start_year,
                                            })}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-1">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => startEdit(service)}
                                            aria-label={t('common:actions.edit')}
                                            title={t('common:actions.edit')}
                                        >
                                            <Edit2 className="h-4 w-4" />
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => void toggleActive(service)}
                                            aria-label={t('bills:services.archive')}
                                            title={t('bills:services.archive')}
                                        >
                                            <Archive className="h-4 w-4" />
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                            onClick={() => void handleDelete(service)}
                                            aria-label={t('common:actions.delete')}
                                            title={t('common:actions.delete')}
                                        >
                                            <Trash2 className="h-4 w-4" />
                                        </Button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                {archivedServices.length > 0 ? (
                    <div className="space-y-2">
                        <h3 className="text-caption font-semibold text-muted-foreground">
                            {t('bills:services.archivedList')} ({archivedServices.length})
                        </h3>
                        <ul className="divide-y divide-border rounded-card border border-border bg-muted/30">
                            {archivedServices.map((service) => (
                                <li key={service.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                                    <span className="truncate text-caption text-muted-foreground">{service.name}</span>
                                    <div className="flex items-center gap-1">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => void toggleActive(service)}
                                        >
                                            <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                                            {t('bills:services.restore')}
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                            onClick={() => void handleDelete(service)}
                                            aria-label={t('common:actions.delete')}
                                        >
                                            <Trash2 className="h-4 w-4" />
                                        </Button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
            </div>
        </Dialog>
    );
};
