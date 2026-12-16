import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
// The WASM file is copied into this build (under its base path), so nothing is fetched from a CDN.
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import type { BarcodeDetectorLike } from './barcode';

/**
 * The barcode reader for browsers without BarcodeDetector (Safari on iPhone): ZXing-C++ compiled to WebAssembly.
 * Loaded only when the reader taps Scan (barcode.ts imports this file dynamically), and kept out of the offline cache.
 */
prepareZXingModule({ overrides: { locateFile: (path, prefix) => path.endsWith('.wasm') ? new URL(wasmUrl, location.href).href : prefix + path } });

/** Reads EAN-13 codes from the current video frame, like BarcodeDetector.detect. */
export function createIsbnReader(): BarcodeDetectorLike {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return {
    async detect(source) {
      const video = source as HTMLVideoElement;
      if (!context || !video.videoWidth || !video.videoHeight) return [];
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      context.drawImage(video, 0, 0);
      const results = await readBarcodes(context.getImageData(0, 0, canvas.width, canvas.height), { formats: ['EAN13', 'ISBN'], tryHarder: true, maxNumberOfSymbols: 1 });
      return results.filter(result => result.isValid).map(result => ({ rawValue: result.text, format: 'ean_13' }));
    },
  };
}
