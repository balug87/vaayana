import { parseCoverQuery } from './covers';

/** The parts of the browser BarcodeDetector API Vaayana uses (not in TypeScript's DOM types yet). */
interface DetectedBarcode { rawValue: string; format: string }
interface BarcodeDetectorLike { detect(source: CanvasImageSource): Promise<DetectedBarcode[]> }
interface BarcodeDetectorClass {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?(): Promise<string[]>;
}
const detectorClass = (): BarcodeDetectorClass | undefined =>
  typeof window === 'undefined' ? undefined : (window as unknown as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;

/**
 * True when this browser can scan a book barcode with the camera: it has BarcodeDetector with EAN-13
 * (the ISBN barcode) and camera access. Safari on iPhone does not have BarcodeDetector yet, so it says false.
 */
export async function canScanBarcodes(): Promise<boolean> {
  const Detector = detectorClass();
  if (!Detector || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return false;
  try { return !Detector.getSupportedFormats || (await Detector.getSupportedFormats()).includes('ean_13'); }
  catch { return false; }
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

/** A detector for ISBN barcodes, or undefined when the browser has none. */
export function isbnDetector(): BarcodeDetectorLike | undefined {
  const Detector = detectorClass();
  return Detector ? new Detector({ formats: ['ean_13'] }) : undefined;
}
