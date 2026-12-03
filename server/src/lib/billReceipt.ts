/**
 * Receipt attachment validation and sanitization for Bills Control.
 * Validates magic bytes on the raw uploaded buffer rather than trusting
 * client-supplied MIME headers or file extensions.
 */

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_RECEIPT_MIMES = [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
] as const;

export type AllowedReceiptMime = (typeof ALLOWED_RECEIPT_MIMES)[number];

const MIME_TO_EXTENSION: Record<AllowedReceiptMime, string> = {
    'application/pdf': '.pdf',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
};

export class ReceiptValidationError extends Error {
    constructor(
        public readonly code: 'receipt_empty' | 'receipt_too_large' | 'receipt_invalid_type',
        public readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

export const detectReceiptMime = (buf: Buffer): AllowedReceiptMime | null => {
    if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
        return 'application/pdf';
    }
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return 'image/jpeg';
    }
    if (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
    ) {
        return 'image/png';
    }
    if (
        buf.length >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return 'image/webp';
    }
    return null;
};

export const sanitizeReceiptFileName = (raw: unknown, mime: AllowedReceiptMime): string => {
    const ext = MIME_TO_EXTENSION[mime];
    let candidate = typeof raw === 'string' ? raw : '';
    try {
        candidate = decodeURIComponent(candidate);
    } catch {
        // Keep raw value if it is not valid percent-encoding.
    }

    const base = candidate
        .split(/[\\/]/)
        .pop()
        ?.replace(/[\u0000-\u001f\u007f"<>:|?*]/g, '')
        .trim() ?? '';

    const withoutExt = base.replace(/\.[a-z0-9]{1,8}$/i, '').trim();
    const safeStem = (withoutExt || 'receipt').slice(0, 180);
    return `${safeStem}${ext}`;
};

export interface ValidatedReceipt {
    data: Buffer;
    mimeType: AllowedReceiptMime;
    fileName: string;
    sizeBytes: number;
}

export const validateReceiptBuffer = (buf: unknown, rawFileName?: unknown): ValidatedReceipt => {
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
        throw new ReceiptValidationError('receipt_empty', 400, 'Receipt file is empty');
    }
    if (buf.length > MAX_RECEIPT_BYTES) {
        throw new ReceiptValidationError('receipt_too_large', 413, 'Receipt exceeds the 5 MB limit');
    }

    const mimeType = detectReceiptMime(buf);
    if (!mimeType) {
        throw new ReceiptValidationError(
            'receipt_invalid_type',
            400,
            'Only PDF, JPEG, PNG and WebP files are accepted',
        );
    }

    return {
        data: buf,
        mimeType,
        fileName: sanitizeReceiptFileName(rawFileName, mimeType),
        sizeBytes: buf.length,
    };
};
