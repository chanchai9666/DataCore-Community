import React from 'react';
import { AlertTriangle } from 'lucide-react';

interface ReadOnlyWarningProps {
  testId: string;
  message: string;
  className?: string;
}

export const ReadOnlyWarning: React.FC<ReadOnlyWarningProps> = ({
  testId,
  message,
  className = '',
}) => (
  <div
    data-testid={testId}
    className={`p-2.5 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded flex items-start space-x-2 ${className}`.trim()}
  >
    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
    <span>{message}</span>
  </div>
);
