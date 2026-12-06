import { useState } from 'react';
import { googleCoverUrl } from '../domain/cover-options';

/**
 * A Google Books cover picture. Google's image server does not allow the app to download the
 * picture in code (no CORS), so it is shown with a plain image tag instead.
 * onUnavailable: called once when the picture fails or is only a 1-pixel placeholder.
 */
export function GoogleCoverImage({ volumeId, onUnavailable }: { volumeId: string; onUnavailable?: () => void }) {
  // Hide a failed picture so the typographic cover behind it shows.
  const [failed, setFailed] = useState(false);
  const fail = () => { setFailed(true); onUnavailable?.(); };
  if (failed) return null;
  return <img alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" src={googleCoverUrl(volumeId)}
    onError={fail} onLoad={(event) => { if (event.currentTarget.naturalWidth <= 1) fail(); }} />;
}
