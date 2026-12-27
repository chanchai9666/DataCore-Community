import React from 'react';

export interface CommunityBadgeProps {
  size?: 'xs' | 'sm';
  responsive?: boolean;
  label?: string;
  showDot?: boolean;
  className?: string;
  testId?: string;
}

export const CommunityBadge: React.FC<CommunityBadgeProps> = ({
  size = 'xs',
  responsive = false,
  label,
  showDot = false,
  className = '',
  testId,
}) => {
  const sizeClasses = size === 'sm' ? 'px-2 py-0.5 text-[10px]' : 'px-1.5 py-0.5 text-[9px]';

  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1 rounded-full border font-semibold uppercase tracking-wider leading-none select-none shrink-0 bg-[var(--edition-bg)] text-[var(--edition-text)] border-[var(--edition-border)] ${sizeClasses} ${className}`.trim()}
    >
      {showDot && (
        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-current opacity-85 shrink-0" />
      )}
      {responsive && !label ? (
        <>
          <span className="xl:hidden">CE</span>
          <span className="hidden xl:inline">Community</span>
        </>
      ) : (
        label ?? 'Community'
      )}
    </span>
  );
};
