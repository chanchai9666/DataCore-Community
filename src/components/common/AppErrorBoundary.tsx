import React from 'react';
import { AlertTriangle, RotateCcw, RefreshCw } from 'lucide-react';
import i18n from '../../i18n';

export interface AppErrorBoundaryProps {
  children: React.ReactNode;
  scopeLabel?: string;
  onReset?: () => void;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches uncaught React render errors at the app root or individual tab boundary
 * so a single component failure does not blank out the entire desktop window.
 */
export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[AppErrorBoundary]', this.props.scopeLabel || 'root', error, info);
  }

  private handleReset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined' && window.location?.reload) {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const title = i18n.t('common.errorBoundaryTitle', 'Something went wrong');
    const description = i18n.t(
      'common.errorBoundaryDescription',
      'An unexpected rendering error occurred. You can retry this view or reload the app.'
    );
    const retryLabel = i18n.t('common.errorBoundaryRetry', 'Try Again');
    const reloadLabel = i18n.t('common.errorBoundaryReload', 'Reload App');

    return (
      <div
        role="alert"
        data-testid="app-error-boundary"
        className="flex-1 flex items-center justify-center p-6 bg-panel text-text min-h-[200px]"
      >
        <div className="w-full max-w-md rounded-lg border border-line bg-sidebar p-5 shadow-md space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-md bg-red-500/15 text-red-500 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-text">
                {this.props.scopeLabel ? `${title} (${this.props.scopeLabel})` : title}
              </h2>
              <p className="text-xs text-muted mt-1">{description}</p>
            </div>
          </div>

          <pre className="text-[11px] font-mono bg-panel border border-line rounded p-2.5 text-text overflow-x-auto max-h-32 whitespace-pre-wrap break-words">
            {error.message || String(error)}
          </pre>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              data-testid="error-boundary-retry-btn"
              onClick={this.handleReset}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-line bg-panel text-xs font-medium text-text hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{retryLabel}</span>
            </button>
            <button
              type="button"
              data-testid="error-boundary-reload-btn"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{reloadLabel}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
