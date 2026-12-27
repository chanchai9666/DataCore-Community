import React, { useEffect, useState } from 'react';
import { Timer, X, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { setIdleDisconnectMinutes } from '../../api/db';
import { toast } from 'sonner';
import { useModalA11y } from '../common/AppModal';

export interface IdleDisconnectModalProps {
  isOpen: boolean;
  currentMinutes: number;
  onClose: () => void;
  onUpdated: (minutes: number) => void;
}

const PRESET_MINUTES = [0, 5, 15, 30, 60] as const;
const MAX_MINUTES = 1440;

export const IdleDisconnectModal: React.FC<IdleDisconnectModalProps> = ({
  isOpen,
  currentMinutes,
  onClose,
  onUpdated,
}) => {
  const { t } = useTranslation();
  const [minutesInput, setMinutesInput] = useState<string>(String(currentMinutes));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { containerRef, dialogProps } = useModalA11y({
    isOpen,
    onClose,
    disabled: saving,
  });

  useEffect(() => {
    if (isOpen) {
      setMinutesInput(String(currentMinutes));
      setError(null);
    }
  }, [isOpen, currentMinutes]);

  if (!isOpen) return null;

  const parsedMinutes = Number(minutesInput.trim());
  const isValid =
    minutesInput.trim() !== '' &&
    Number.isInteger(parsedMinutes) &&
    parsedMinutes >= 0 &&
    parsedMinutes <= MAX_MINUTES;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid || saving) {
      setError(
        t('idleDisconnect.invalidRange', {
          max: MAX_MINUTES,
          defaultValue: `Please enter a whole number between 0 and ${MAX_MINUTES} minutes.`,
        })
      );
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const updated = await setIdleDisconnectMinutes(parsedMinutes);
      onUpdated(updated);
      toast.success(
        updated > 0
          ? t('idleDisconnect.savedEnabled', {
              minutes: updated,
              defaultValue: `Auto-disconnect set to ${updated} minutes of inactivity`,
            })
          : t('idleDisconnect.savedDisabled', 'Idle auto-disconnect disabled')
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-in fade-in"
      data-testid="idle-disconnect-modal"
    >
      <div
        ref={containerRef}
        {...dialogProps}
        aria-labelledby="idle-disconnect-modal-title"
        className="w-full max-w-md rounded-xl border border-line bg-panel shadow-lg overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-line bg-surface">
          <div className="flex items-center gap-2">
            <Timer size={16} className="text-accent" />
            <h2
              id="idle-disconnect-modal-title"
              className="text-sm font-semibold text-text"
            >
              {t('idleDisconnect.title', 'Idle Auto-Disconnect')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close', 'Close')}
            className="p-1 rounded-md text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="p-4 space-y-4">
          <p className="text-xs text-muted leading-relaxed">
            {t(
              'idleDisconnect.description',
              'Automatically disconnect all open database connections when the app is inactive for the configured duration. Open tabs and unsaved SQL remain intact.'
            )}
          </p>

          <div>
            <label className="block text-xs font-medium text-text mb-1.5">
              {t('idleDisconnect.presetsLabel', 'Quick Presets')}
            </label>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_MINUTES.map((preset) => {
                const isSelected = isValid && parsedMinutes === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    data-testid={`idle-preset-${preset}`}
                    onClick={() => {
                      setMinutesInput(String(preset));
                      setError(null);
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                      isSelected
                        ? 'border-accent bg-accent/15 text-accent'
                        : 'border-line bg-surface text-text hover:border-accent/60'
                    }`}
                  >
                    {preset === 0
                      ? t('idleDisconnect.disabledOption', 'Disabled (0)')
                      : t('idleDisconnect.presetMinutes', {
                          minutes: preset,
                          defaultValue: `${preset} min`,
                        })}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label
              htmlFor="idle-disconnect-minutes-input"
              className="block text-xs font-medium text-text mb-1"
            >
              {t('idleDisconnect.customLabel', 'Inactivity timeout (minutes, 0 = disabled)')}
            </label>
            <input
              id="idle-disconnect-minutes-input"
              data-testid="idle-disconnect-minutes-input"
              type="number"
              min={0}
              max={MAX_MINUTES}
              step={1}
              value={minutesInput}
              onChange={(e) => {
                setMinutesInput(e.target.value);
                setError(null);
              }}
              className="w-full px-3 py-1.5 rounded-md bg-[var(--bg-input)] border border-line focus:border-accent text-text text-xs focus:outline-none transition-colors"
            />
          </div>

          <div className="flex items-start gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-[11px] text-muted">
            <ShieldCheck size={14} className="text-emerald-500 shrink-0 mt-0.5" />
            <span>
              {t(
                'idleDisconnect.inFlightNote',
                'Running queries, streaming reads, imports/exports, and backups are never interrupted; the idle timer restarts after they finish.'
              )}
            </span>
          </div>

          {error && (
            <div className="text-xs text-rose-500 bg-rose-500/10 border border-rose-500/20 rounded-md px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-md border border-line bg-surface text-text text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={saving || !isValid}
              data-testid="idle-disconnect-save-btn"
              className="px-3.5 py-1.5 rounded-md bg-accent text-accent-fg text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              {saving ? t('common.saving', 'Saving...') : t('common.save', 'Save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
