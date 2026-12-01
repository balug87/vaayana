import { useEffect, useRef } from 'react';
import { getNetworkPreferences, subscribeNetworkPreferences } from '../services/network';

/** Fetch only near the viewport, with cancellation owned by this mounted image. */
/** onUnavailable: called once when the provider has no picture at this address (not for offline or cancelled loads). */
export function CoverImage({ src, onUnavailable }: { src: string; onUnavailable?: () => void }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = ref.current!;
    let controller = new AbortController();
    let objectUrl: string | undefined;
    let started = false;
    let disposed = false;
    let nearViewport = false;
    const permitted = () => { const settings = getNetworkPreferences(); return settings.onlineLookup && settings.covers; };
    const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;
    const unsubscribe = subscribeNetworkPreferences(() => { if (!permitted()) { disposed = true; controller.abort(); image.removeAttribute('src'); if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = undefined; } } });
    async function load() {
      if (started || disposed || objectUrl || !nearViewport || !permitted() || !isOnline()) return;
      started = true;
      const requestController = controller;
      try {
        const response = await fetch(src, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: requestController.signal });
        // No picture at this address (for example a 404): tell the parent, keep the typographic cover.
        if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) { if (!disposed) onUnavailable?.(); return; }
        const blob = await response.blob();
        if (disposed || requestController.signal.aborted || !permitted() || !isOnline()) return;
        objectUrl = URL.createObjectURL(blob);
        image.src = objectUrl;
      } catch {
        // Network/CORS/cancellation failures leave the local typographic cover. Open Library answers a
        // missing picture with a 404 that has no CORS header, so a failure while online also means unavailable.
        if (!disposed && !requestController.signal.aborted && isOnline() && permitted()) onUnavailable?.();
      }
    }
    const offline = () => { controller.abort(); controller = new AbortController(); started = false; };
    const online = () => { void load(); };
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { nearViewport = true; observer?.disconnect(); void load(); }
    }, { rootMargin: '150px' });
    if (observer) observer.observe(image); else { nearViewport = true; void load(); }
    return () => {
      disposed = true;
      unsubscribe();
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      observer?.disconnect();
      controller.abort();
      image.removeAttribute('src');
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);
  return <img ref={ref} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.style.display = 'none'; }} />;
}
