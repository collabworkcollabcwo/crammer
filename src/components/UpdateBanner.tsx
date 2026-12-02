import { useStore } from '../lib/store';
import { appUpdate, reloadNow } from '../lib/update';

/** "A new version is live" — one click reloads into it. Used by the desktop and the phone app. */
export function UpdateBanner() {
  const ready = useStore(appUpdate, (s) => s.ready);
  if (!ready) return null;
  return (
    <button className="update-banner" onClick={reloadNow} title="Load the newest version of Crammer (your layout stays)">
      <span className="update-dot" />
      New version of Crammer is ready
      <b>Reload now</b>
    </button>
  );
}
