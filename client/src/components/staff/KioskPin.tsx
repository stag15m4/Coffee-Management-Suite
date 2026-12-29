import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export function KioskPin({ pin }: { pin: string }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono tracking-widest">{revealed ? pin : '••••'}</span>
      <button
        type="button"
        className="inline-flex items-center justify-center rounded p-1 hover:opacity-80"
        onClick={() => setRevealed((previous) => !previous)}
        aria-label={revealed ? 'Hide kiosk PIN' : 'Show kiosk PIN'}
        aria-pressed={revealed}
        title={revealed ? 'Hide kiosk PIN' : 'Show kiosk PIN'}
      >
        {revealed ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </span>
  );
}
