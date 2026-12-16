import { afterEach, describe, expect, it, vi } from 'vitest';
import { canScanBarcodes, isbnDetector, isbnFromBarcode } from './barcode';

const wasmReader = { detect: vi.fn() };
vi.mock('./barcode-reader', () => ({ createIsbnReader: () => wasmReader }));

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
  it('can scan with a camera and either BarcodeDetector or WebAssembly', async () => {
    const camera = { mediaDevices: { getUserMedia: vi.fn() } };
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', camera);
    expect(await canScanBarcodes()).toBe(true); // Safari on iPhone: the WebAssembly reader.
    vi.stubGlobal('WebAssembly', undefined);
    expect(await canScanBarcodes()).toBe(false);
    vi.stubGlobal('window', { BarcodeDetector: Object.assign(class {}, { getSupportedFormats: async () => ['qr_code'] }) });
    expect(await canScanBarcodes()).toBe(false);
    vi.stubGlobal('window', { BarcodeDetector: Object.assign(class {}, { getSupportedFormats: async () => ['qr_code', 'ean_13'] }) });
    expect(await canScanBarcodes()).toBe(true);
    vi.unstubAllGlobals();
    vi.stubGlobal('navigator', {});
    expect(await canScanBarcodes()).toBe(false); // No camera.
  });
  it('uses the browser reader where it reads EAN-13, and the WebAssembly reader elsewhere', async () => {
    const Native = Object.assign(class { native = true; }, { getSupportedFormats: async () => ['ean_13'] });
    vi.stubGlobal('window', { BarcodeDetector: Native });
    expect(await isbnDetector()).toBeInstanceOf(Native);
    vi.stubGlobal('window', { BarcodeDetector: Object.assign(class {}, { getSupportedFormats: async () => ['qr_code'] }) });
    expect(await isbnDetector()).toBe(wasmReader);
    vi.stubGlobal('window', {});
    expect(await isbnDetector()).toBe(wasmReader);
  });
});
