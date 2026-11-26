import { bg } from '../i18n/bg.js';

export function ConfirmDialog({ message, onYes, onNo }: { message: string; onYes(): void; onNo(): void }) {
  return (
    <div className="modal-backdrop" role="presentation" onClick={onNo}>
      <div className="card modal" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <p>{message}</p>
        <div className="modal-actions">
          <button autoFocus onClick={onYes}>
            {bg.yes}
          </button>
          <button onClick={onNo}>{bg.cancel}</button>
        </div>
      </div>
    </div>
  );
}
