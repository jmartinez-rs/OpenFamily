import express, { Router } from 'express';
import { query } from '../db';
import { authMiddleware, AuthRequest, requireParent } from '../middleware/auth';
import { broadcast } from '../lib/broadcaster';
import { MAX_RECEIPT_BYTES, ReceiptValidationError, validateReceiptBuffer } from '../lib/billReceipt';

const router = Router();
router.use(authMiddleware);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NAME = 120;
const MAX_NOTES = 1000;
const MAX_AMOUNT = 999_999_999.99;

class Refused extends Error {}

const isDay = (value: string): boolean => {
    if (!DAY.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const todayIso = (): string => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
};

const parseIntInRange = (value: unknown, min: number, max: number): number | null => {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) return null;
    return n;
};

const parseAmount = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null;
    const raw = typeof value === 'string' ? Number(value.trim().replace(',', '.')) : value;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > MAX_AMOUNT) {
        throw new Refused('amount must be a number, zero or more');
    }
    return Math.round(raw * 100) / 100;
};

const toNumberOrNull = (value: unknown): number | null => {
    if (value === null || value === undefined) return null;
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : null;
};

const mapService = (row: Record<string, any>) => ({
    id: String(row.id),
    user_id: String(row.user_id),
    name: String(row.name),
    default_amount: toNumberOrNull(row.default_amount),
    due_day: row.due_day === null || row.due_day === undefined ? null : Number(row.due_day),
    start_year: Number(row.start_year),
    start_month: Number(row.start_month),
    sort_order: Number(row.sort_order ?? 0),
    is_active: Boolean(row.is_active),
    created_at: row.created_at,
    updated_at: row.updated_at,
});

const mapPayment = (row: Record<string, any>) => ({
    id: String(row.id),
    user_id: String(row.user_id),
    service_id: row.service_id ? String(row.service_id) : null,
    service_name: String(row.service_name),
    year: Number(row.year),
    month: Number(row.month),
    status: row.status as 'pending' | 'paid',
    amount: toNumberOrNull(row.amount),
    paid_on: row.paid_on ? String(row.paid_on).slice(0, 10) : null,
    notes: row.notes ?? null,
    has_receipt: Boolean(row.receipt_id),
    receipt_id: row.receipt_id ?? null,
    receipt_file_name: row.receipt_file_name ?? null,
    receipt_mime_type: row.receipt_mime_type ?? null,
    receipt_size_bytes: row.receipt_size_bytes === null || row.receipt_size_bytes === undefined ? null : Number(row.receipt_size_bytes),
    created_at: row.created_at,
    updated_at: row.updated_at,
});

const PAYMENT_SELECT = `
    SELECT
        p.id,
        p.user_id,
        p.service_id,
        p.service_name,
        p.year,
        p.month,
        p.status,
        p.amount,
        p.paid_on,
        p.notes,
        p.created_at,
        p.updated_at,
        r.id AS receipt_id,
        r.file_name AS receipt_file_name,
        r.mime_type AS receipt_mime_type,
        r.size_bytes AS receipt_size_bytes
    FROM bill_payments p
    LEFT JOIN bill_receipts r ON r.payment_id = p.id
`;

const loadPaymentById = async (id: string, userId: string) => {
    const result = await query(`${PAYMENT_SELECT} WHERE p.id = $1 AND p.user_id = $2`, [id, userId]);
    return result.rows[0] ? mapPayment(result.rows[0]) : null;
};

type MonthStatus = 'empty' | 'pending' | 'partial' | 'paid';

// ── Services catalog ──────────────────────────────────────────────────────────

router.get('/services', async (req: AuthRequest, res) => {
    try {
        const result = await query(
            `SELECT * FROM bill_services
             WHERE user_id = $1
             ORDER BY is_active DESC, sort_order ASC, LOWER(name) ASC, created_at ASC`,
            [req.userId],
        );
        res.json({ success: true, data: result.rows.map(mapService) });
    } catch (error) {
        console.error('Get bill services error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.post('/services', requireParent, async (req: AuthRequest, res) => {
    try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > MAX_NAME) {
            return res.status(400).json({ success: false, error: 'name is required, up to 120 characters' });
        }

        const now = new Date();
        const defaultAmount = parseAmount(body.default_amount);
        let dueDay: number | null = null;
        if (body.due_day !== undefined && body.due_day !== null && body.due_day !== '') {
            dueDay = parseIntInRange(body.due_day, 1, 31);
            if (dueDay === null) throw new Refused('due_day must be an integer between 1 and 31');
        }

        const startYear = body.start_year === undefined || body.start_year === null || body.start_year === ''
            ? now.getFullYear()
            : parseIntInRange(body.start_year, 2000, 2100);
        if (startYear === null) throw new Refused('start_year must be an integer between 2000 and 2100');

        const startMonth = body.start_month === undefined || body.start_month === null || body.start_month === ''
            ? now.getMonth() + 1
            : parseIntInRange(body.start_month, 1, 12);
        if (startMonth === null) throw new Refused('start_month must be an integer between 1 and 12');

        let sortOrder = 0;
        if (body.sort_order !== undefined && body.sort_order !== null && body.sort_order !== '') {
            const parsedOrder = parseIntInRange(body.sort_order, -10000, 10000);
            if (parsedOrder === null) throw new Refused('sort_order must be an integer');
            sortOrder = parsedOrder;
        }

        const result = await query(
            `INSERT INTO bill_services (user_id, name, default_amount, due_day, start_year, start_month, sort_order)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING *`,
            [req.userId, name, defaultAmount, dueDay, startYear, startMonth, sortOrder],
        );

        broadcast(req.userId!, { type: 'update', entity: 'bills', action: 'created' });
        res.json({ success: true, data: mapService(result.rows[0]) });
    } catch (error) {
        if (error instanceof Refused) {
            return res.status(400).json({ success: false, error: error.message });
        }
        console.error('Create bill service error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.put('/services/:id', requireParent, async (req: AuthRequest, res) => {
    try {
        const { id } = req.params;
        if (!UUID.test(id)) return res.status(404).json({ success: false, error: 'Service not found' });

        const body = (req.body ?? {}) as Record<string, unknown>;
        const fields: Record<string, unknown> = {};

        if ('name' in body) {
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            if (!name || name.length > MAX_NAME) throw new Refused('name is required, up to 120 characters');
            fields.name = name;
        }
        if ('default_amount' in body) {
            fields.default_amount = parseAmount(body.default_amount);
        }
        if ('due_day' in body) {
            if (body.due_day === null || body.due_day === '') fields.due_day = null;
            else {
                const dueDay = parseIntInRange(body.due_day, 1, 31);
                if (dueDay === null) throw new Refused('due_day must be an integer between 1 and 31');
                fields.due_day = dueDay;
            }
        }
        if ('start_year' in body) {
            const startYear = parseIntInRange(body.start_year, 2000, 2100);
            if (startYear === null) throw new Refused('start_year must be an integer between 2000 and 2100');
            fields.start_year = startYear;
        }
        if ('start_month' in body) {
            const startMonth = parseIntInRange(body.start_month, 1, 12);
            if (startMonth === null) throw new Refused('start_month must be an integer between 1 and 12');
            fields.start_month = startMonth;
        }
        if ('is_active' in body) {
            if (typeof body.is_active !== 'boolean') throw new Refused('is_active must be a boolean');
            fields.is_active = body.is_active;
        }
        if ('sort_order' in body) {
            const sortOrder = parseIntInRange(body.sort_order, -10000, 10000);
            if (sortOrder === null) throw new Refused('sort_order must be an integer');
            fields.sort_order = sortOrder;
        }

        const columns = Object.keys(fields);
        if (columns.length === 0) {
            return res.status(400).json({ success: false, error: 'Nothing to update' });
        }

        const result = await query(
            `UPDATE bill_services
             SET ${columns.map((column, index) => `${column} = $${index + 3}`).join(', ')}, updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND user_id = $2
             RETURNING *`,
            [id, req.userId, ...columns.map((column) => fields[column])],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Service not found' });
        }

        // Keep historical paid bill names intact; only pending entries follow a rename.
        if (typeof fields.name === 'string') {
            await query(
                `UPDATE bill_payments
                 SET service_name = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE service_id = $2 AND user_id = $3 AND status = 'pending'`,
                [fields.name, id, req.userId],
            );
        }

        broadcast(req.userId!, { type: 'update', entity: 'bills', action: 'updated' });
        res.json({ success: true, data: mapService(result.rows[0]) });
    } catch (error) {
        if (error instanceof Refused) {
            return res.status(400).json({ success: false, error: error.message });
        }
        console.error('Update bill service error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.delete('/services/:id', requireParent, async (req: AuthRequest, res) => {
    try {
        const { id } = req.params;
        if (!UUID.test(id)) return res.status(404).json({ success: false, error: 'Service not found' });

        const result = await query(
            'DELETE FROM bill_services WHERE id = $1 AND user_id = $2 RETURNING id',
            [id, req.userId],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Service not found' });
        }

        broadcast(req.userId!, { type: 'update', entity: 'bills', action: 'deleted' });
        res.json({ success: true, data: {} });
    } catch (error) {
        console.error('Delete bill service error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ── Annual overview & monthly summaries ───────────────────────────────────────

router.get('/year/:year', async (req: AuthRequest, res) => {
    try {
        const year = parseIntInRange(req.params.year, 2000, 2100);
        if (year === null) {
            return res.status(400).json({ success: false, error: 'Invalid year' });
        }

        const [servicesResult, paymentsResult] = await Promise.all([
            query(
                `SELECT * FROM bill_services
                 WHERE user_id = $1
                 ORDER BY is_active DESC, sort_order ASC, LOWER(name) ASC, created_at ASC`,
                [req.userId],
            ),
            query(
                `${PAYMENT_SELECT}
                 WHERE p.user_id = $1 AND p.year = $2
                 ORDER BY p.month ASC, LOWER(p.service_name) ASC, p.created_at ASC`,
                [req.userId, year],
            ),
        ]);

        const services = servicesResult.rows.map(mapService);
        const payments = paymentsResult.rows.map(mapPayment);

        const months = Array.from({ length: 12 }, (_, idx) => {
            const month = idx + 1;
            const monthPayments = payments.filter((p) => p.month === month);
            const recordedServiceIds = new Set(
                monthPayments.map((p) => p.service_id).filter((sid): sid is string => Boolean(sid)),
            );
            const applicableMissing = services.filter((s) => {
                if (!s.is_active || recordedServiceIds.has(s.id)) return false;
                return s.start_year < year || (s.start_year === year && s.start_month <= month);
            });

            const paidCount = monthPayments.filter((p) => p.status === 'paid').length;
            const totalCount = monthPayments.length + applicableMissing.length;
            const paidTotal = Math.round(
                monthPayments
                    .filter((p) => p.status === 'paid')
                    .reduce((sum, p) => sum + (p.amount ?? 0), 0) * 100,
            ) / 100;
            const receiptCount = monthPayments.filter((p) => p.has_receipt).length;

            let status: MonthStatus = 'pending';
            if (totalCount === 0) status = 'empty';
            else if (paidCount === totalCount) status = 'paid';
            else if (paidCount > 0) status = 'partial';

            return {
                month,
                status,
                paidCount,
                totalCount,
                paidTotal,
                receiptCount,
            };
        });

        const summary = {
            year,
            paidTotal: Math.round(months.reduce((sum, m) => sum + m.paidTotal, 0) * 100) / 100,
            paidMonths: months.filter((m) => m.status === 'paid').length,
            partialMonths: months.filter((m) => m.status === 'partial').length,
            pendingMonths: months.filter((m) => m.status === 'pending').length,
            emptyMonths: months.filter((m) => m.status === 'empty').length,
            paidBillsCount: months.reduce((sum, m) => sum + m.paidCount, 0),
            totalBillsCount: months.reduce((sum, m) => sum + m.totalCount, 0),
            receiptsCount: months.reduce((sum, m) => sum + m.receiptCount, 0),
        };

        res.json({
            success: true,
            data: { year, services, payments, months, summary },
        });
    } catch (error) {
        console.error('Get bills year error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ── Monthly bill payments ─────────────────────────────────────────────────────

router.post('/payments', requireParent, async (req: AuthRequest, res) => {
    try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const year = parseIntInRange(body.year, 2000, 2100);
        if (year === null) throw new Refused('year must be an integer between 2000 and 2100');

        const month = parseIntInRange(body.month, 1, 12);
        if (month === null) throw new Refused('month must be an integer between 1 and 12');

        let serviceId: string | null = null;
        let serviceName = typeof body.service_name === 'string' ? body.service_name.trim() : '';

        if (body.service_id !== undefined && body.service_id !== null && body.service_id !== '') {
            if (typeof body.service_id !== 'string' || !UUID.test(body.service_id)) {
                return res.status(400).json({ success: false, error: 'Invalid service_id' });
            }
            const serviceCheck = await query(
                'SELECT id, name FROM bill_services WHERE id = $1 AND user_id = $2',
                [body.service_id, req.userId],
            );
            if (serviceCheck.rows.length === 0) {
                return res.status(404).json({ success: false, error: 'Service not found' });
            }
            serviceId = serviceCheck.rows[0].id as string;
            if (!serviceName) serviceName = String(serviceCheck.rows[0].name);
        }

        if (!serviceName || serviceName.length > MAX_NAME) {
            throw new Refused('service_name is required, up to 120 characters');
        }

        const status = body.status === undefined ? 'paid' : body.status;
        if (status !== 'paid' && status !== 'pending') {
            throw new Refused('status must be paid or pending');
        }

        const amount = parseAmount(body.amount);
        if (status === 'paid' && amount === null) {
            throw new Refused('amount is required when status is paid');
        }

        let paidOn: string | null = null;
        if (body.paid_on !== undefined && body.paid_on !== null && body.paid_on !== '') {
            if (typeof body.paid_on !== 'string' || !isDay(body.paid_on)) {
                throw new Refused('paid_on must be YYYY-MM-DD');
            }
            paidOn = body.paid_on;
        } else if (status === 'paid') {
            paidOn = todayIso();
        }

        let notes: string | null = null;
        if (body.notes !== undefined && body.notes !== null && body.notes !== '') {
            if (typeof body.notes !== 'string' || body.notes.length > MAX_NOTES) {
                throw new Refused('notes must be up to 1000 characters');
            }
            notes = body.notes.trim() || null;
        }

        let paymentId: string;
        if (serviceId) {
            const result = await query(
                `INSERT INTO bill_payments (user_id, service_id, service_name, year, month, status, amount, paid_on, notes)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                 ON CONFLICT (user_id, service_id, year, month) WHERE service_id IS NOT NULL
                 DO UPDATE SET
                    service_name = EXCLUDED.service_name,
                    status = EXCLUDED.status,
                    amount = EXCLUDED.amount,
                    paid_on = EXCLUDED.paid_on,
                    notes = EXCLUDED.notes,
                    updated_at = CURRENT_TIMESTAMP
                 RETURNING id`,
                [req.userId, serviceId, serviceName, year, month, status, amount, paidOn, notes],
            );
            paymentId = result.rows[0].id as string;
        } else {
            const result = await query(
                `INSERT INTO bill_payments (user_id, service_id, service_name, year, month, status, amount, paid_on, notes)
                 VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8)
                 RETURNING id`,
                [req.userId, serviceName, year, month, status, amount, paidOn, notes],
            );
            paymentId = result.rows[0].id as string;
        }

        const payment = await loadPaymentById(paymentId, req.userId!);
        broadcast(req.userId!, { type: 'update', entity: 'bills', action: 'created' });
        res.json({ success: true, data: payment });
    } catch (error) {
        if (error instanceof Refused) {
            return res.status(400).json({ success: false, error: error.message });
        }
        console.error('Create bill payment error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.put('/payments/:id', requireParent, async (req: AuthRequest, res) => {
    try {
        const { id } = req.params;
        if (!UUID.test(id)) return res.status(404).json({ success: false, error: 'Payment not found' });

        const existingResult = await query(
            'SELECT * FROM bill_payments WHERE id = $1 AND user_id = $2',
            [id, req.userId],
        );
        if (existingResult.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Payment not found' });
        }
        const existing = existingResult.rows[0];
        const body = (req.body ?? {}) as Record<string, unknown>;
        const fields: Record<string, unknown> = {};

        if ('service_name' in body) {
            const serviceName = typeof body.service_name === 'string' ? body.service_name.trim() : '';
            if (!serviceName || serviceName.length > MAX_NAME) {
                throw new Refused('service_name is required, up to 120 characters');
            }
            fields.service_name = serviceName;
        }
        if ('status' in body) {
            if (body.status !== 'paid' && body.status !== 'pending') {
                throw new Refused('status must be paid or pending');
            }
            fields.status = body.status;
        }
        if ('amount' in body) {
            fields.amount = parseAmount(body.amount);
        }
        if ('paid_on' in body) {
            if (body.paid_on === null || body.paid_on === '') {
                fields.paid_on = null;
            } else if (typeof body.paid_on !== 'string' || !isDay(body.paid_on)) {
                throw new Refused('paid_on must be YYYY-MM-DD');
            } else {
                fields.paid_on = body.paid_on;
            }
        }
        if ('notes' in body) {
            if (body.notes === null || body.notes === '') {
                fields.notes = null;
            } else if (typeof body.notes !== 'string' || body.notes.length > MAX_NOTES) {
                throw new Refused('notes must be up to 1000 characters');
            } else {
                fields.notes = body.notes.trim() || null;
            }
        }

        const nextStatus = (fields.status ?? existing.status) as 'paid' | 'pending';
        const nextAmount = 'amount' in fields ? fields.amount : toNumberOrNull(existing.amount);
        if (nextStatus === 'paid' && nextAmount === null) {
            throw new Refused('amount is required when status is paid');
        }
        if (nextStatus === 'paid' && !('paid_on' in fields) && !existing.paid_on) {
            fields.paid_on = todayIso();
        }
        if (nextStatus === 'pending' && !('paid_on' in fields) && fields.status === 'pending') {
            fields.paid_on = null;
        }

        const columns = Object.keys(fields);
        if (columns.length === 0) {
            return res.status(400).json({ success: false, error: 'Nothing to update' });
        }

        await query(
            `UPDATE bill_payments
             SET ${columns.map((column, index) => `${column} = $${index + 3}`).join(', ')}, updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND user_id = $2`,
            [id, req.userId, ...columns.map((column) => fields[column])],
        );

        const updated = await loadPaymentById(id, req.userId!);
        broadcast(req.userId!, { type: 'update', entity: 'bills', action: 'updated' });
        res.json({ success: true, data: updated });
    } catch (error) {
        if (error instanceof Refused) {
            return res.status(400).json({ success: false, error: error.message });
        }
        console.error('Update bill payment error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.delete('/payments/:id', requireParent, async (req: AuthRequest, res) => {
    try {
        const { id } = req.params;
        if (!UUID.test(id)) return res.status(404).json({ success: false, error: 'Payment not found' });

        const result = await query(
            'DELETE FROM bill_payments WHERE id = $1 AND user_id = $2 RETURNING id',
            [id, req.userId],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Payment not found' });
        }

        broadcast(req.userId!, { type: 'update', entity: 'bills', action: 'deleted' });
        res.json({ success: true, data: {} });
    } catch (error) {
        console.error('Delete bill payment error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ── Receipt attachments (1 per payment, PDF or image, up to 5 MB) ────────────

// Checked before express.raw so a non-existent or unauthorized target never buffers a body.
const ensureOwnedPayment = async (req: AuthRequest, res: express.Response, next: express.NextFunction) => {
    try {
        const { id } = req.params;
        if (!UUID.test(id)) return res.status(404).json({ success: false, error: 'Payment not found' });
        const check = await query('SELECT id FROM bill_payments WHERE id = $1 AND user_id = $2', [id, req.userId]);
        if (check.rows.length === 0) return res.status(404).json({ success: false, error: 'Payment not found' });
        next();
    } catch (error) {
        console.error('Check bill payment ownership error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
};

router.put(
    '/payments/:id/receipt',
    requireParent,
    ensureOwnedPayment,
    express.raw({ type: () => true, limit: MAX_RECEIPT_BYTES }),
    async (req: AuthRequest, res) => {
        try {
            const validated = validateReceiptBuffer(req.body, req.headers['x-file-name']);
            const result = await query(
                `INSERT INTO bill_receipts (payment_id, user_id, file_name, mime_type, size_bytes, data)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (payment_id) DO UPDATE SET
                    file_name = EXCLUDED.file_name,
                    mime_type = EXCLUDED.mime_type,
                    size_bytes = EXCLUDED.size_bytes,
                    data = EXCLUDED.data,
                    created_at = CURRENT_TIMESTAMP
                 RETURNING id, payment_id, file_name, mime_type, size_bytes, created_at`,
                [req.params.id, req.userId, validated.fileName, validated.mimeType, validated.sizeBytes, validated.data],
            );

            broadcast(req.userId!, { type: 'update', entity: 'bills', action: 'updated' });
            res.json({ success: true, data: result.rows[0] });
        } catch (error) {
            if (error instanceof ReceiptValidationError) {
                return res.status(error.status).json({ success: false, error: error.code });
            }
            console.error('Upload bill receipt error:', error);
            res.status(500).json({ success: false, error: 'Internal server error' });
        }
    },
);

router.get('/payments/:id/receipt', async (req: AuthRequest, res) => {
    try {
        const { id } = req.params;
        if (!UUID.test(id)) return res.status(404).json({ success: false, error: 'Receipt not found' });

        const result = await query(
            `SELECT file_name, mime_type, size_bytes, data
             FROM bill_receipts
             WHERE payment_id = $1 AND user_id = $2`,
            [id, req.userId],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Receipt not found' });
        }

        const receipt = result.rows[0] as { file_name: string; mime_type: string; size_bytes: number; data: Buffer };
        res.setHeader('Content-Type', receipt.mime_type);
        res.setHeader('Content-Length', String(receipt.size_bytes));
        res.setHeader('Content-Disposition', `inline; filename="${receipt.file_name}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', 'sandbox');
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.send(receipt.data);
    } catch (error) {
        console.error('Get bill receipt error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.delete('/payments/:id/receipt', requireParent, async (req: AuthRequest, res) => {
    try {
        const { id } = req.params;
        if (!UUID.test(id)) return res.status(404).json({ success: false, error: 'Receipt not found' });

        const result = await query(
            'DELETE FROM bill_receipts WHERE payment_id = $1 AND user_id = $2 RETURNING id',
            [id, req.userId],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Receipt not found' });
        }

        broadcast(req.userId!, { type: 'update', entity: 'bills', action: 'updated' });
        res.json({ success: true, data: {} });
    } catch (error) {
        console.error('Delete bill receipt error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Translate body-parser's 413 on the raw receipt upload into the same error code.
router.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
        return res.status(413).json({ success: false, error: 'receipt_too_large' });
    }
    return next(err);
});

export default router;
