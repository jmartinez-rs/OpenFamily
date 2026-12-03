export type BillMonthStatus = 'empty' | 'pending' | 'partial' | 'paid';

export interface BillService {
    id: string;
    name: string;
    default_amount: number | null;
    due_day: number | null;
    start_year: number;
    start_month: number;
    is_active: boolean;
    sort_order: number;
}

export interface BillPayment {
    id: string;
    service_id: string | null;
    service_name: string;
    year: number;
    month: number;
    status: 'pending' | 'paid';
    amount: number | null;
    paid_on: string | null;
    notes: string | null;
    has_receipt: boolean;
    receipt_id: string | null;
    receipt_file_name: string | null;
    receipt_mime_type: string | null;
    receipt_size_bytes: number | null;
}

export interface BillMonthSummary {
    month: number;
    status: BillMonthStatus;
    paidCount: number;
    totalCount: number;
    paidTotal: number;
    receiptCount: number;
}

export interface BillYearSummary {
    year: number;
    paidTotal: number;
    paidMonths: number;
    partialMonths: number;
    pendingMonths: number;
    emptyMonths: number;
    paidBillsCount: number;
    totalBillsCount: number;
    receiptsCount: number;
}

export interface BillYearResponse {
    year: number;
    services: BillService[];
    payments: BillPayment[];
    months: BillMonthSummary[];
    summary: BillYearSummary;
}

export interface PaymentDialogTarget {
    mode: 'pay-service' | 'edit' | 'one-off';
    year: number;
    month: number;
    service?: BillService;
    payment?: BillPayment;
}
