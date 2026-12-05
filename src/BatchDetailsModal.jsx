import { createPortal } from 'react-dom';
import BatchDetailsView from './BatchDetailsView';
import { ModalCloseButton } from './components/ui/Modal';

/**
 * BatchDetailsModal
 * Lightweight modal wrapper that delegates to BatchDetailsView.
 * Eliminates ~57KB of duplicated code while maintaining identical modal API.
 */
export default function BatchDetailsModal({
  isOpen,
  onClose,
  item,
  viewType = 'warehouse'
}) {
  if (!isOpen || !item) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-(--z-batch-details) flex items-center justify-center p-2 sm:p-4 animate-fade-in"
      style={{ backgroundColor: 'var(--overlay-bg)' }}
      role="dialog"
      aria-modal="true"
    >
      <div 
        className="relative w-full max-w-6xl h-[92vh] supports-[height:100dvh]:h-[92dvh] rounded-2xl overflow-hidden shadow-2xl border border-[var(--border-light)] flex flex-col p-4 sm:p-6"
        style={{ backgroundColor: 'var(--bg-secondary)' }}
      >
        <ModalCloseButton onClick={onClose} title="Close" className="absolute top-3 right-3 sm:top-4 sm:right-4 z-10" />
        <BatchDetailsView
          barcode={item.barcode}
          initialItem={item}
          onBack={onClose}
          viewType={viewType}
          inModal
        />
      </div>
    </div>,
    document.body
  );
}
