import { useEffect, useRef, useState } from 'react';
import { ScanBarcode, X } from 'lucide-react';
import { canScanBarcodes, isbnDetector, isbnFromBarcode } from '../services/barcode';
import { ErrorMessage } from './ui';

/**
 * "Scan barcode": reads a book's ISBN barcode with the camera and passes the ISBN on.
 * Shown only where the browser can scan (BarcodeDetector). Elsewhere it renders nothing, and the
 * reader types the ISBN instead. The camera stops as soon as an ISBN is read or the panel closes.
 */
export function ScanIsbn({ label, onIsbn, disabled, compact }: { label: string; onIsbn(isbn: string): void; disabled?: boolean; compact?: boolean }) {
  const [supported, setSupported] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => { let live = true; void canScanBarcodes().then(value => { if (live) setSupported(value); }); return () => { live = false; }; }, []);
  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | undefined, timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
    const stop = () => { stopped = true; if (timer) clearTimeout(timer); stream?.getTracks().forEach(track => track.stop()); };
    const detector = isbnDetector();
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stopped) { stop(); return; }
        const element = video.current;
        if (!element || !detector) return;
        element.srcObject = stream;
        await element.play().catch(() => undefined);
        // Look a few times a second until a valid ISBN shows up.
        const look = async () => {
          if (stopped) return;
          try {
            for (const code of await detector.detect(element)) {
              const isbn = isbnFromBarcode(code.rawValue);
              if (isbn) { stop(); setOpen(false); onIsbn(isbn); return; }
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
      {...(compact ? { 'aria-label': open ? 'Stop scanning' : 'Scan barcode', title: open ? 'Stop scanning' : 'Scan barcode' } : {})}>
      {open ? <X size={15} /> : <ScanBarcode size={15} />}{compact ? null : open ? ' Stop scanning' : ' Scan barcode'}
    </button>
    {open && <div className="barcode-scan" role="group" aria-label={label}>
      <video ref={video} muted playsInline aria-label="Camera view" />
      <p className="small-print">Point the camera at the barcode on the back of the book. Nothing is recorded or sent.</p>
    </div>}
    <ErrorMessage message={error} />
  </>;
}
