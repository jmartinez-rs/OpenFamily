import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import { Eye, FileText, Paperclip, Trash2, Upload } from 'lucide-react';
import { Button, DatePicker, Dialog, Input, Textarea, useToast } from '../../components/ui';
import { api, ApiError } from '../../lib/api';
import type { BillPayment, PaymentDialogTarget } from './types';

const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

interface PaymentDialogProps {
    target: PaymentDialogTarget | null;
    onOpenChange: (open: boolean) => void;
    onSaved: () => Promise<void>;
    onViewReceipt: (payment: BillPayment) => void;
}

const formatBytes = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const PaymentDialog: React.FC<PaymentDialogProps> = ({
    target,
    onOpenChange,
    onSaved,
    onViewReceipt,
}) => {
    const { t } = useTranslation(['bills', 'common']);
    const { showToast } = useToast();
    const fileRef = useRef<HTMLInputElement>(null);

    const [serviceName, setServiceName] = useState('');
    const [status, setStatus] = useState<'paid' | 'pending'>('paid');
    const [amount, setAmount] = useState('');
    const [paidOn, setPaidOn] = useState('');
    const [notes, setNotes] = useState('');
    const [stagedFile, setStagedFile] = useState<File | null>(null);
    const [removeExistingReceipt, setRemoveExistingReceipt] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!target) return;
        const today = format(new Date(), 'yyyy-MM-dd');
        if (target.payment) {
            setServiceName(target.payment.service_name);
            setStatus(target.mode === 'pay-service' ? 'paid' : target.payment.status);
            setAmount(target.payment.amount === null ? '' : String(target.payment.amount));
            setPaidOn(target.payment.paid_on ?? today);
            setNotes(target.payment.notes ?? '');
        } else if (target.service) {
            setServiceName(target.service.name);
            setStatus('paid');
            setAmount(target.service.default_amount === null ? '' : String(target.service.default_amount));
            setPaidOn(today);
            setNotes('');
        } else {
            setServiceName('');
            setStatus('paid');
            setAmount('');
            setPaidOn(today);
            setNotes('');
        }
        setStagedFile(null);
        setRemoveExistingReceipt(false);
        setError('');
    }, [target]);

    if (!target) return null;

    const existingPayment = target.payment;
    const isOneOff = target.mode === 'one-off' || (existingPayment && !existingPayment.service_id);

    const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.type && !ACCEPTED_TYPES.has(file.type)) {
            setError(t('bills:receipt.invalidType'));
            e.target.value = '';
            return;
        }
        if (file.size > MAX_RECEIPT_BYTES) {
            setError(t('bills:receipt.tooLarge'));
            e.target.value = '';
            return;
        }
        setError('');
        setStagedFile(file);
        setRemoveExistingReceipt(false);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmedName = serviceName.trim();
        if (!trimmedName) {
            setError(t('bills:services.errors.nameRequired'));
            return;
        }

        const trimmedAmount = amount.trim().replace(',', '.');
        const numericAmount = trimmedAmount === '' ? null : Number(trimmedAmount);
        if (numericAmount !== null && (!Number.isFinite(numericAmount) || numericAmount < 0)) {
            setError(t('bills:errors.invalidAmount'));
            return;
        }
        if (status === 'paid' && numericAmount === null) {
            setError(t('bills:errors.amountRequired'));
            return;
        }

        setSaving(true);
        setError('');
        try {
            let saved: BillPayment;
            if (existingPayment) {
                const res = await api.put<{ success: boolean; data: BillPayment }>(
                    `/api/bills/payments/${existingPayment.id}`,
                    {
                        ...(isOneOff ? { service_name: trimmedName } : {}),
                        status,
                        amount: numericAmount,
                        paid_on: status === 'paid' ? (paidOn || format(new Date(), 'yyyy-MM-dd')) : null,
                        notes: notes.trim() || null,
                    },
                );
                saved = res.data;
            } else {
                const res = await api.post<{ success: boolean; data: BillPayment }>(
                    '/api/bills/payments',
                    {
                        service_id: target.service?.id ?? null,
                        service_name: trimmedName,
                        year: target.year,
                        month: target.month,
                        status,
                        amount: numericAmount,
                        paid_on: status === 'paid' ? (paidOn || format(new Date(), 'yyyy-MM-dd')) : null,
                        notes: notes.trim() || null,
                    },
                );
                saved = res.data;
            }

            if (stagedFile) {
                try {
                    await api.putBinary(`/api/bills/payments/${saved.id}/receipt`, stagedFile, stagedFile.name);
                } catch (uploadErr) {
                    if (uploadErr instanceof ApiError && uploadErr.message === 'DEMO_UNAVAILABLE') {
                        showToast({ title: t('bills:receipt.demoUnavailable') });
                    } else {
                        throw uploadErr;
                    }
                }
            } else if (removeExistingReceipt && existingPayment?.has_receipt) {
                await api.delete(`/api/bills/payments/${saved.id}/receipt`);
            }

            showToast({ title: status === 'paid' ? t('bills:payment.savedPaid') : t('bills:payment.savedPending') });
            await onSaved();
            onOpenChange(false);
        } catch (err) {
            if (err instanceof ApiError && err.message === 'receipt_too_large') {
                setError(t('bills:receipt.tooLarge'));
            } else if (err instanceof ApiError && err.message === 'receipt_invalid_type') {
                setError(t('bills:receipt.invalidType'));
            } else {
                setError(err instanceof Error ? err.message : t('bills:errors.save'));
            }
        } finally {
            setSaving(false);
        }
    };

    const title = target.mode === 'one-off'
        ? t('bills:payment.addOneOffTitle')
        : target.mode === 'edit'
            ? t('bills:payment.editTitle')
            : t('bills:payment.markPaidTitle');

    return (
        <Dialog open={Boolean(target)} onOpenChange={onOpenChange} title={title} className="sm:max-w-lg">
            <form onSubmit={handleSubmit} className="space-y-4">
                <Input
                    label={t('bills:payment.serviceName')}
                    placeholder={t('bills:services.namePlaceholder')}
                    value={serviceName}
                    onChange={(e) => setServiceName(e.target.value)}
                    disabled={!isOneOff}
                    maxLength={120}
                    required
                />

                <div className="flex gap-2">
                    {(['paid', 'pending'] as const).map((option) => (
                        <button
                            key={option}
                            type="button"
                            onClick={() => setStatus(option)}
                            className={`flex-1 rounded-input border px-3 py-2 text-caption font-medium transition-colors ${
                                status === option
                                    ? 'border-primary bg-primary text-primary-foreground'
                                    : 'border-border bg-card text-foreground hover:bg-surface-2'
                            }`}
                        >
                            {t(`bills:status.${option}`)}
                        </button>
                    ))}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Input
                        label={t('bills:payment.amount')}
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="0.00"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        required={status === 'paid'}
                    />
                    {status === 'paid' ? (
                        <DatePicker
                            label={t('bills:payment.paidOn')}
                            value={paidOn}
                            onChange={setPaidOn}
                        />
                    ) : null}
                </div>

                <Textarea
                    label={t('bills:payment.notes')}
                    placeholder={t('bills:payment.notesPlaceholder')}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    maxLength={1000}
                    className="min-h-[72px]"
                />

                <div className="space-y-2 rounded-card border border-border bg-surface-2/50 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-caption font-medium text-foreground">
                            <Paperclip className="h-4 w-4 text-muted-foreground" />
                            {t('bills:receipt.label')}
                        </span>
                        <span className="text-micro text-muted-foreground">{t('bills:receipt.hint')}</span>
                    </div>

                    <input
                        ref={fileRef}
                        type="file"
                        accept="application/pdf,image/jpeg,image/png,image/webp"
                        className="sr-only"
                        onChange={handleFilePicked}
                    />

                    {stagedFile ? (
                        <div className="flex items-center justify-between gap-2 rounded-input border border-border bg-card px-3 py-2">
                            <div className="flex min-w-0 items-center gap-2">
                                <FileText className="h-4 w-4 shrink-0 text-primary" />
                                <div className="min-w-0">
                                    <p className="truncate text-caption font-medium text-foreground">{stagedFile.name}</p>
                                    <p className="text-micro text-muted-foreground">{formatBytes(stagedFile.size)}</p>
                                </div>
                            </div>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => {
                                    setStagedFile(null);
                                    if (fileRef.current) fileRef.current.value = '';
                                }}
                                aria-label={t('bills:receipt.remove')}
                            >
                                <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                        </div>
                    ) : existingPayment?.has_receipt && !removeExistingReceipt ? (
                        <div className="flex items-center justify-between gap-2 rounded-input border border-border bg-card px-3 py-2">
                            <div className="flex min-w-0 items-center gap-2">
                                <FileText className="h-4 w-4 shrink-0 text-primary" />
                                <div className="min-w-0">
                                    <p className="truncate text-caption font-medium text-foreground">
                                        {existingPayment.receipt_file_name}
                                    </p>
                                    {existingPayment.receipt_size_bytes ? (
                                        <p className="text-micro text-muted-foreground">
                                            {formatBytes(existingPayment.receipt_size_bytes)}
                                        </p>
                                    ) : null}
                                </div>
                            </div>
                            <div className="flex items-center gap-1">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => onViewReceipt(existingPayment)}
                                    aria-label={t('bills:receipt.view')}
                                    title={t('bills:receipt.view')}
                                >
                                    <Eye className="h-4 w-4" />
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => fileRef.current?.click()}
                                    aria-label={t('bills:receipt.replace')}
                                    title={t('bills:receipt.replace')}
                                >
                                    <Upload className="h-4 w-4" />
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => setRemoveExistingReceipt(true)}
                                    aria-label={t('bills:receipt.remove')}
                                    title={t('bills:receipt.remove')}
                                >
                                    <Trash2 className="h-4 w-4 text-destructive" />
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="w-full"
                            onClick={() => fileRef.current?.click()}
                        >
                            <Upload className="mr-1.5 h-4 w-4" />
                            {t('bills:receipt.choose')}
                        </Button>
                    )}
                </div>

                {error ? <p className="text-micro text-destructive">{error}</p> : null}

                <div className="flex justify-end gap-2 pt-2">
                    <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                        {t('common:actions.cancel')}
                    </Button>
                    <Button type="submit" disabled={saving}>
                        {saving ? t('common:states.saving') : t('common:actions.save')}
                    </Button>
                </div>
            </form>
        </Dialog>
    );
};
