import { useState } from 'react';
import { ConfirmDialog } from './ConfirmDialog.js';
import { bg } from '../i18n/bg.js';

export function Menu({ onReset }: { onReset(): void }) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="menu">
      <button className="menu-btn" aria-label={bg.menu} onClick={() => setOpen((o) => !o)}>
        ☰
      </button>
      {open && (
        <div className="menu-pop">
          <button
            onClick={() => {
              setOpen(false);
              setConfirming(true);
            }}
          >
            {bg.resetTable}
          </button>
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          message={bg.resetConfirm}
          onYes={() => {
            setConfirming(false);
            onReset();
          }}
          onNo={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
