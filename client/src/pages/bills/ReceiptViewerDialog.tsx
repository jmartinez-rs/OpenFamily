import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, ExternalLink, FileText, Loader2 } from 'lucide-react';
import { Button, Dialog } from '../../components/ui';
import { api } from '../../lib/api';
import type { BillPayment } from './types';

interface ReceiptViewerDialogProps {
    payment: BillPayment | null;
    onOpenChange: (open: boolean) => void;
}

export const ReceiptViewerDialog: React.FC<ReceiptViewerDialogProps> = ({ payment, onOpenChange }) => {
    const { t } = useTranslation(['bills', 'common']);
    const [blobUrl, setBlobUrl] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!payment || !payment.has_receipt) {
            setBlobUrl(null);
            setError('');
            return;
        }

        let cancelled = false;
        let createdUrl: string | null = null;
        setLoading(true);
        setError('');

        api.getBlob(`/api/bills/payments/${payment.id}/receipt`)
            .then((blob) => {
                if (cancelled) return;
                createdUrl = URL.createObjectURL(blob);
                setBlobUrl(createdUrl);
            })
            .catch(() => {
                if (!cancelled) setError(t('bills:receipt.loadError'));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
            if (createdUrl) URL.revokeObjectURL(createdUrl);
        };
    }, [payment, t]);

    const handleDownload = () => {
        if (!blobUrl || !payment) return;
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = payment.receipt_file_name || 'receipt';
        a.click();
    };

    const isPdf = payment?.receipt_mime_type === 'application/pdf';

    return (
        <Dialog
            open={Boolean(payment)}
            onOpenChange={onOpenChange}
            title={payment?.receipt_file_name || t('bills:receipt.label')}
            description={payment?.service_name}
            className="sm:max-w-2xl"
        >
            <div className="space-y-4">
                {loading ? (
                    <div className="flex items-center justify-center py-12 text-muted-foreground">
                        <Loader2 className="h-6 w-6 animate-spin" />
                    </div>
                ) : error ? (
                    <p className="py-6 text-center text-caption text-destructive">{error}</p>
                ) : blobUrl ? (
                    isPdf ? (
                        <div className="flex flex-col items-center gap-4 rounded-card border border-border bg-surface-2/60 p-8 text-center">
                            <FileText className="h-12 w-12 text-primary" />
                            <div>
                                <p className="text-body font-medium text-foreground">{payment?.receipt_file_name}</p>
                                <p className="mt-1 text-micro text-muted-foreground">{t('bills:receipt.pdfReady')}</p>
                            </div>
                            <div className="flex flex-wrap justify-center gap-2">
                                <Button
                                    type="button"
                                    variant="secondary"
                                    onClick={() => window.open(blobUrl, '_blank', 'noopener')}
                                >
                                    <ExternalLink className="mr-1.5 h-4 w-4" />
                                    {t('bills:receipt.openTab')}
                                </Button>
                                <Button type="button" onClick={handleDownload}>
                                    <Download className="mr-1.5 h-4 w-4" />
                                    {t('bills:receipt.download')}
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <div className="overflow-hidden rounded-card border border-border bg-surface-2/40">
                                <img
                                    src={blobUrl}
                                    alt={payment?.receipt_file_name || ''}
                                    className="mx-auto max-h-[60vh] w-auto object-contain"
                                />
                            </div>
                            <div className="flex justify-end">
                                <Button type="button" variant="secondary" onClick={handleDownload}>
                                    <Download className="mr-1.5 h-4 w-4" />
                                    {t('bills:receipt.download')}
                                </Button>
                            </div>
                        </div>
                    )
                ) : null}
            </div>
        </Dialog>
    );
};
