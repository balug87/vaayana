import { afterEach, describe, expect, it, vi } from 'vitest';
import { canScanBarcodes, isbnFromBarcode } from './barcode';

afterEach(() => vi.unstubAllGlobals());
describe('ISBN barcodes', () => {
  it('reads only valid book EAN-13 codes', () => {
    expect(isbnFromBarcode('9780306406157')).toBe('9780306406157');
    expect(isbnFromBarcode(' 9780306406157 ')).toBe('9780306406157');
    expect(isbnFromBarcode('9780306406158')).toBeUndefined(); // Bad check digit.
    expect(isbnFromBarcode('4006381333931')).toBeUndefined(); // A product barcode, not a book.
    expect(isbnFromBarcode('0306406152')).toBeUndefined();
    expect(isbnFromBarcode('9790060115615')).toBeUndefined(); // An ISMN (printed music) with a valid check digit.
  });
  it('can scan only with BarcodeDetector, EAN-13 support and a camera', async () => {
    const camera = { mediaDevices: { getUserMedia: vi.fn() } };
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', camera);
    expect(await canScanBarcodes()).toBe(false); // Safari on iPhone today.
    vi.stubGlobal('window', { BarcodeDetector: Object.assign(class {}, { getSupportedFormats: async () => ['qr_code'] }) });
    expect(await canScanBarcodes()).toBe(false);
    vi.stubGlobal('window', { BarcodeDetector: Object.assign(class {}, { getSupportedFormats: async () => ['qr_code', 'ean_13'] }) });
    expect(await canScanBarcodes()).toBe(true);
    vi.stubGlobal('navigator', {});
    expect(await canScanBarcodes()).toBe(false);
  });
});
