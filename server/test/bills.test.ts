import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { issueAccessToken } from '../src/lib/authTokens';
import { onBroadcast } from '../src/lib/broadcaster';
import { MAX_RECEIPT_BYTES } from '../src/lib/billReceipt';

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };
let childToken: string;
const told: string[] = [];

onBroadcast((_userId, data) => {
    if (data.entity === 'bills') told.push(data.action);
});

beforeEach(async () => {
    await resetState();
    told.length = 0;
    parent = await registerWithPassword('parent@example.org');
    const childRow = await query(
        `INSERT INTO users (email, name, role, family_owner_id)
         VALUES ('kid@example.org', 'Kid', 'enfant', $1)
         RETURNING id, family_owner_id, token_version`,
        [parent.user.id],
    );
    childToken = issueAccessToken(childRow.rows[0]);
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const createService = (body: unknown, token = parent.token) =>
    request(app).post('/api/bills/services').set(bearer(token)).send(body as object);

const createPayment = (body: unknown, token = parent.token) =>
    request(app).post('/api/bills/payments').set(bearer(token)).send(body as object);

const getYear = (year = 2026, token = parent.token) =>
    request(app).get(`/api/bills/year/${year}`).set(bearer(token));

const SAMPLE_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const SAMPLE_PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('bills services catalog', () => {
    it('creates, updates, archives and deletes services while preserving paid history', async () => {
        const luz = await createService({ name: '  Luz  ', default_amount: '12500,50', due_day: 5, start_year: 2026, start_month: 1 });
        expect(luz.status).toBe(200);
        expect(luz.body.data).toMatchObject({
            name: 'Luz',
            default_amount: 12500.5,
            due_day: 5,
            start_year: 2026,
            start_month: 1,
            is_active: true,
        });

        const paid = await createPayment({
            service_id: luz.body.data.id,
            year: 2026,
            month: 7,
            status: 'paid',
            amount: 12500,
            paid_on: '2026-07-05',
        });
        expect(paid.status).toBe(200);

        // Renaming a service does not overwrite already-paid historical rows.
        const renamed = await request(app)
            .put(`/api/bills/services/${luz.body.data.id}`)
            .set(bearer(parent.token))
            .send({ name: 'Electricidad' });
        expect(renamed.status).toBe(200);
        expect(renamed.body.data.name).toBe('Electricidad');

        // Archiving or deleting the service keeps the paid payment in July.
        const deleted = await request(app)
            .delete(`/api/bills/services/${luz.body.data.id}`)
            .set(bearer(parent.token));
        expect(deleted.status).toBe(200);

        const yearRes = await getYear(2026);
        expect(yearRes.status).toBe(200);
        expect(yearRes.body.data.services).toEqual([]);
        expect(yearRes.body.data.payments).toHaveLength(1);
        expect(yearRes.body.data.payments[0]).toMatchObject({
            service_id: null,
            service_name: 'Luz',
            amount: 12500,
            status: 'paid',
        });
        expect(told).toEqual(['created', 'created', 'updated', 'deleted']);
    });

    it.each([
        [{}],
        [{ name: '   ' }],
        [{ name: 'x'.repeat(121) }],
        [{ name: 'Luz', default_amount: -1 }],
        [{ name: 'Luz', due_day: 0 }],
        [{ name: 'Luz', due_day: 32 }],
        [{ name: 'Luz', start_month: 13 }],
        [{ name: 'Luz', start_year: 1999 }],
    ])('refuses invalid service %j', async (body) => {
        expect((await createService(body)).status).toBe(400);
    });
});

describe('multi-service monthly tracking and annual stats', () => {
    it('tracks independent services per month and computes empty, pending, partial and paid statuses', async () => {
        const services = await Promise.all([
            createService({ name: 'Luz', start_year: 2026, start_month: 7 }),
            createService({ name: 'Agua', start_year: 2026, start_month: 7 }),
            createService({ name: 'Gas', start_year: 2026, start_month: 7 }),
            createService({ name: 'Internet', start_year: 2026, start_month: 7 }),
            createService({ name: 'ARQUI', start_year: 2026, start_month: 7 }),
        ]);
        const [luz, agua, gas, internet, arqui] = services.map((r) => r.body.data.id as string);

        // Pay 3 of 5 in July -> July is partial, June is empty (services start in July), August is pending.
        await createPayment({ service_id: luz, year: 2026, month: 7, status: 'paid', amount: 12500, paid_on: '2026-07-05' });
        await createPayment({ service_id: agua, year: 2026, month: 7, status: 'paid', amount: 8200, paid_on: '2026-07-06' });
        await createPayment({ service_id: gas, year: 2026, month: 7, status: 'paid', amount: 10700, paid_on: '2026-07-08' });

        let res = await getYear(2026);
        expect(res.status).toBe(200);
        const june = res.body.data.months.find((m: any) => m.month === 6);
        const july = res.body.data.months.find((m: any) => m.month === 7);
        const aug = res.body.data.months.find((m: any) => m.month === 8);
        expect(june).toMatchObject({ status: 'empty', paidCount: 0, totalCount: 0, paidTotal: 0 });
        expect(july).toMatchObject({ status: 'partial', paidCount: 3, totalCount: 5, paidTotal: 31400 });
        expect(aug).toMatchObject({ status: 'pending', paidCount: 0, totalCount: 5, paidTotal: 0 });

        // Pay the remaining 2 services in July -> July becomes paid with total 53.210.
        await createPayment({ service_id: internet, year: 2026, month: 7, status: 'paid', amount: 15000, paid_on: '2026-07-10' });
        await createPayment({ service_id: arqui, year: 2026, month: 7, status: 'paid', amount: 6810, paid_on: '2026-07-11' });

        res = await getYear(2026);
        expect(res.body.data.months.find((m: any) => m.month === 7)).toMatchObject({
            status: 'paid',
            paidCount: 5,
            totalCount: 5,
            paidTotal: 53210,
        });
        expect(res.body.data.summary).toMatchObject({
            year: 2026,
            paidTotal: 53210,
            paidMonths: 1,
            partialMonths: 0,
            pendingMonths: 5,
            emptyMonths: 6,
            paidBillsCount: 5,
        });
    });

    it('supports one-off bills without a catalog service', async () => {
        const res = await createPayment({
            service_name: 'Reparación',
            year: 2026,
            month: 4,
            status: 'paid',
            amount: 9500,
            paid_on: '2026-04-14',
            notes: 'Plomero',
        });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({
            service_id: null,
            service_name: 'Reparación',
            amount: 9500,
            notes: 'Plomero',
        });
    });
});

describe('receipt attachments', () => {
    it('uploads, replaces, serves and deletes PDF and image receipts safely', async () => {
        const paymentRes = await createPayment({
            service_name: 'Luz',
            year: 2026,
            month: 7,
            status: 'paid',
            amount: 12500,
            paid_on: '2026-07-05',
        });
        const paymentId = paymentRes.body.data.id as string;

        const uploadPdf = await request(app)
            .put(`/api/bills/payments/${paymentId}/receipt`)
            .set(bearer(parent.token))
            .set('Content-Type', 'application/pdf')
            .set('X-File-Name', encodeURIComponent('../factura-julio.pdf'))
            .send(SAMPLE_PDF);
        expect(uploadPdf.status).toBe(200);
        expect(uploadPdf.body.data).toMatchObject({
            payment_id: paymentId,
            file_name: 'factura-julio.pdf',
            mime_type: 'application/pdf',
            size_bytes: SAMPLE_PDF.length,
        });

        const fetchedPdf = await request(app)
            .get(`/api/bills/payments/${paymentId}/receipt`)
            .set(bearer(childToken));
        expect(fetchedPdf.status).toBe(200);
        expect(fetchedPdf.headers['content-type']).toMatch(/^application\/pdf/);
        expect(fetchedPdf.headers['x-content-type-options']).toBe('nosniff');
        expect(fetchedPdf.headers['content-security-policy']).toBe('sandbox');
        expect(Buffer.compare(fetchedPdf.body, SAMPLE_PDF)).toBe(0);

        // Replace with PNG.
        const uploadPng = await request(app)
            .put(`/api/bills/payments/${paymentId}/receipt`)
            .set(bearer(parent.token))
            .set('Content-Type', 'image/png')
            .set('X-File-Name', 'comprobante.png')
            .send(SAMPLE_PNG);
        expect(uploadPng.status).toBe(200);
        expect(uploadPng.body.data.mime_type).toBe('image/png');

        // Reject spoofed/non-receipt content even when Content-Type lies.
        const badUpload = await request(app)
            .put(`/api/bills/payments/${paymentId}/receipt`)
            .set(bearer(parent.token))
            .set('Content-Type', 'application/pdf')
            .send(Buffer.from('<script>alert(1)</script>', 'utf8'));
        expect(badUpload.status).toBe(400);
        expect(badUpload.body.error).toBe('receipt_invalid_type');

        // Reject files larger than 5 MB.
        const huge = Buffer.alloc(MAX_RECEIPT_BYTES + 10, 0x25);
        const hugeUpload = await request(app)
            .put(`/api/bills/payments/${paymentId}/receipt`)
            .set(bearer(parent.token))
            .set('Content-Type', 'application/pdf')
            .send(huge);
        expect(hugeUpload.status).toBe(413);
        expect(hugeUpload.body.error).toBe('receipt_too_large');

        // Delete receipt.
        const del = await request(app)
            .delete(`/api/bills/payments/${paymentId}/receipt`)
            .set(bearer(parent.token));
        expect(del.status).toBe(200);
        expect((await request(app).get(`/api/bills/payments/${paymentId}/receipt`).set(bearer(parent.token))).status).toBe(404);
    });
});

describe('permissions, family isolation and portable export/import', () => {
    it('allows children to read but denies mutations, and isolates families', async () => {
        const svc = await createService({ name: 'Gas', start_year: 2026, start_month: 1 });
        const serviceId = svc.body.data.id as string;
        const pay = await createPayment({ service_id: serviceId, year: 2026, month: 3, status: 'paid', amount: 5000 });
        const paymentId = pay.body.data.id as string;

        expect((await getYear(2026, childToken)).status).toBe(200);
        expect((await request(app).get('/api/bills/services').set(bearer(childToken))).status).toBe(200);
        expect((await createService({ name: 'Agua' }, childToken)).status).toBe(403);
        expect((await createPayment({ service_name: 'Agua', year: 2026, month: 3, amount: 100 }, childToken)).status).toBe(403);
        expect((await request(app).delete(`/api/bills/payments/${paymentId}`).set(bearer(childToken))).status).toBe(403);

        const other = await registerWithPassword('other@example.org');
        expect((await getYear(2026, other.token)).body.data.payments).toEqual([]);
        expect((await request(app).delete(`/api/bills/services/${serviceId}`).set(bearer(other.token))).status).toBe(404);
        expect((await request(app).put(`/api/bills/payments/${paymentId}`).set(bearer(other.token)).send({ amount: 1 })).status).toBe(404);
        expect((await request(app).get('/api/bills/year/2026')).status).toBe(401);
    });

    it('exports and imports services and payments while excluding receipt binaries', async () => {
        const svc = await createService({ name: 'Internet', default_amount: 15000, start_year: 2026, start_month: 1 });
        const pay = await createPayment({ service_id: svc.body.data.id, year: 2026, month: 7, status: 'paid', amount: 15000, paid_on: '2026-07-10' });
        await request(app)
            .put(`/api/bills/payments/${pay.body.data.id}/receipt`)
            .set(bearer(parent.token))
            .set('Content-Type', 'application/pdf')
            .send(SAMPLE_PDF);

        const exported = await request(app).get('/api/data/export').set(bearer(parent.token));
        expect(exported.status).toBe(200);
        expect(exported.body.data.exclusions).toContain('bill_receipt_files');
        expect(exported.body.data.bill_services).toHaveLength(1);
        expect(exported.body.data.bill_payments).toHaveLength(1);
        expect(exported.body.data.bill_receipts).toBeUndefined();

        // Simulate importing on another server where those UUIDs do not exist yet.
        await request(app).delete(`/api/bills/payments/${pay.body.data.id}`).set(bearer(parent.token));
        await request(app).delete(`/api/bills/services/${svc.body.data.id}`).set(bearer(parent.token));

        const other = await registerWithPassword('import@example.org');
        const imported = await request(app).post('/api/data/import').set(bearer(other.token)).send(exported.body.data);
        expect(imported.status).toBe(200);

        const otherYear = await getYear(2026, other.token);
        expect(otherYear.body.data.services.map((s: any) => s.name)).toEqual(['Internet']);
        expect(otherYear.body.data.payments[0]).toMatchObject({
            service_name: 'Internet',
            year: 2026,
            month: 7,
            status: 'paid',
            amount: 15000,
            has_receipt: false,
        });
    });
});
