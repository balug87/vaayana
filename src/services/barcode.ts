import { parseCoverQuery } from './covers';

/** The parts of the browser BarcodeDetector API Vaayana uses (not in TypeScript's DOM types yet). */
interface DetectedBarcode { rawValue: string; format: string }
export interface BarcodeDetectorLike { detect(source: CanvasImageSource): Promise<DetectedBarcode[]> }
interface BarcodeDetectorClass {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?(): Promise<string[]>;
}
const detectorClass = (): BarcodeDetectorClass | undefined =>
  typeof window === 'undefined' ? undefined : (window as unknown as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;

/** True when the browser's own BarcodeDetector reads EAN-13 (the ISBN barcode). */
async function nativeReadsEan13(): Promise<boolean> {
  const Detector = detectorClass();
  if (!Detector) return false;
  try { return !Detector.getSupportedFormats || (await Detector.getSupportedFormats()).includes('ean_13'); }
  catch { return false; }
}

/**
 * True when this browser can scan a book barcode with the camera: it has camera access, and either
 * BarcodeDetector or WebAssembly for Vaayana's own reader. Safari on iPhone uses the WebAssembly reader.
 */
export async function canScanBarcodes(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return false;
  return typeof WebAssembly === 'object' || await nativeReadsEan13();
}

/**
 * The ISBN-13 in a scanned barcode, or undefined. Book barcodes are EAN-13 starting 978 or 979.
 * 9790 is an ISMN (printed music), not a book.
 */
export function isbnFromBarcode(raw: string): string | undefined {
  const value = raw.replace(/\s+/g, '');
  if (!/^97[89]\d{10}$/.test(value) || value.startsWith('9790')) return undefined;
  const query = parseCoverQuery(value);
  return query?.kind === 'isbn' ? query.isbn : undefined;
}

/**
 * A reader for ISBN barcodes: the browser's BarcodeDetector where it reads EAN-13, otherwise Vaayana's
 * WebAssembly reader. That one is downloaded only now, when the reader taps Scan, and is not kept offline.
 */
export async function isbnDetector(): Promise<BarcodeDetectorLike> {
  const Detector = detectorClass();
  if (Detector && await nativeReadsEan13()) return new Detector({ formats: ['ean_13'] });
  return (await import('./barcode-reader')).createIsbnReader();
}
