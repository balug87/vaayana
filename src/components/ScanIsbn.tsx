import { useEffect, useRef, useState } from 'react';
import { ScanBarcode, X } from 'lucide-react';
import { canScanBarcodes, isbnDetector, isbnFromBarcode } from '../services/barcode';
import { ErrorMessage } from './ui';

/** How long the camera looks for a barcode before it gives up. */
const SCAN_LIMIT_MS = 60_000;

/**
 * "Scan barcode": reads a book's ISBN barcode with the camera and passes the ISBN on.
 * label names the camera view, and the button in compact (icon-only) mode, for example "Scan the barcode of <title>".
 * stopLabel names the compact button while the camera is on. Scanning stops when the button becomes disabled.
 * Shown only where the browser can scan: BarcodeDetector, or Vaayana's WebAssembly reader (Safari on iPhone),
 * which is downloaded on the first tap. Elsewhere it renders nothing, and the reader types the ISBN instead. The camera stops as soon as an ISBN is read or the panel closes.
 */
export function ScanIsbn({ label, stopLabel = 'Stop scanning', onIsbn, disabled, compact }: {
  label: string; stopLabel?: string; onIsbn(isbn: string): void; disabled?: boolean; compact?: boolean;
}) {
  const [supported, setSupported] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  // Always call the latest onIsbn: the scan can finish many renders after it started.
  const latest = useRef(onIsbn);
  latest.current = onIsbn;
  // Another action made scanning unavailable (for example a search started): turn the camera off.
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => { let live = true; void canScanBarcodes().then(value => { if (live) setSupported(value); }); return () => { live = false; }; }, []);
  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | undefined, timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
    const stop = () => { stopped = true; if (timer) clearTimeout(timer); clearTimeout(limit); stream?.getTracks().forEach(track => track.stop()); };
    const limit = setTimeout(() => { stop(); setOpen(false); setError('No barcode found. Try again, or type the ISBN.'); }, SCAN_LIMIT_MS);
    // The reader loads while the camera starts. Where it is Vaayana's own reader, this is its first download.
    const reader = isbnDetector().then(detector => ({ detector }), () => ({ detector: undefined }));
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stopped) { stop(); return; }
        const { detector } = await reader;
        if (stopped) return;
        if (!detector) { stop(); setOpen(false); setError('The barcode reader could not load. Check the connection, or type the ISBN.'); return; }
        const element = video.current;
        if (!element) return;
        element.srcObject = stream;
        await element.play().catch(() => undefined);
        // Look a few times a second until a valid ISBN shows up.
        const look = async () => {
          if (stopped) return;
          try {
            for (const code of await detector.detect(element)) {
              const isbn = isbnFromBarcode(code.rawValue);
              if (isbn) { stop(); setOpen(false); latest.current(isbn); return; }
            }
          } catch { /* A frame that is not ready yet: try the next one. */ }
          timer = setTimeout(() => void look(), 250);
        };
        void look();
      } catch {
        if (!stopped) setError('The camera could not start. Allow camera access for Vaayana, or type the ISBN.');
      }
    })();
    return stop;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!supported) return null;
  return <>
    {/* compact: icon only, for rows with little room; the name stays the same for screen readers. */}
    <button type="button" className="secondary-button" disabled={disabled} aria-expanded={open} onClick={() => { setError(''); setOpen(value => !value); }}
      {...(compact ? { 'aria-label': open ? stopLabel : label, title: open ? stopLabel : label } : {})}>
      {open ? <X size={15} /> : <ScanBarcode size={15} />}{compact ? null : open ? ' Stop scanning' : ' Scan barcode'}
    </button>
    {open && <div className="barcode-scan" role="group" aria-label={label}>
      <video ref={video} muted playsInline aria-label="Camera view" />
      <p className="small-print">Point the camera at the barcode on the back of the book. Nothing is recorded or sent.</p>
    </div>}
    <ErrorMessage message={error} />
  </>;
}
