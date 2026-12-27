import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Minimize2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export interface TransferModalShellProps {
  isOpen: boolean;
  isHidden?: boolean;
  onCloseOrCancel: () => void;
  titleId: string;
  descriptionId: string;
  description: string;
  icon: React.ReactNode;
  iconColorClass?: string;
  title: React.ReactNode;
  maxWidthClass?: string;
  maxHeightClass?: string;
  canMinimize?: boolean;
  onMinimize?: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/** Shared Radix Dialog shell for data transfer modals (overlay, header, minimize-to-background, footer). */
export const TransferModalShell: React.FC<TransferModalShellProps> = ({
  isOpen,
  isHidden = false,
  onCloseOrCancel,
  titleId,
  descriptionId,
  description,
  icon,
  iconColorClass = 'text-blue-500',
  title,
  maxWidthClass = 'max-w-lg',
  maxHeightClass = '',
  canMinimize = false,
  onMinimize,
  footer,
  children,
}) => {
  const { t } = useTranslation();

  return (
    <Dialog.Root
      open={isOpen}
      modal={!isHidden}
      onOpenChange={(open) => {
        if (!open && !isHidden) onCloseOrCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className={`fixed inset-0 z-50 bg-black/50 animate-in fade-in duration-150 ${
            isHidden ? 'hidden pointer-events-none' : ''
          }`}
        />
        <Dialog.Content
          aria-describedby={descriptionId}
          className={`fixed z-50 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-panel border border-line rounded-lg shadow-lg ${maxWidthClass} w-full flex flex-col text-text ${maxHeightClass} focus:outline-none ${
            isHidden ? 'hidden pointer-events-none' : ''
          }`}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-panel">
            <div className={`flex items-center space-x-2 ${iconColorClass}`}>
              {icon}
              <Dialog.Title asChild>
                <h2 id={titleId} className="text-base font-semibold text-text">
                  {title}
                </h2>
              </Dialog.Title>
            </div>
            <div className="flex items-center gap-1">
              {canMinimize && onMinimize && (
                <button
                  type="button"
                  onClick={onMinimize}
                  title={t('transfer.runInBackground', 'Run in Background')}
                  aria-label={t('transfer.runInBackground', 'Run in Background')}
                  className="text-muted hover:text-text p-1 rounded transition-colors"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              )}
              <Dialog.Close asChild>
                <button
                  type="button"
                  onClick={onCloseOrCancel}
                  aria-label={t('common.close', 'Close')}
                  className="text-muted hover:text-text transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </Dialog.Close>
            </div>
          </div>
          <Dialog.Description id={descriptionId} className="sr-only">
            {description}
          </Dialog.Description>

          {children}

          {footer && (
            <div className="flex items-center justify-end space-x-2 px-5 py-3 border-t border-line bg-panel">
              {footer}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
