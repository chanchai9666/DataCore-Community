import React, { useRef, useState, useCallback, useLayoutEffect } from 'react';
import { ChevronRight } from 'lucide-react';

export interface ContextSubmenuProps {
  icon: React.ReactNode;
  label: string;
  testId?: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  triggerClassName?: string;
  panelClassName?: string;
  children: React.ReactNode;
}

export const ContextSubmenu: React.FC<ContextSubmenuProps> = ({
  icon,
  label,
  testId,
  isOpen,
  onOpenChange,
  triggerClassName = 'hover:bg-sel/50 text-text',
  panelClassName = 'bg-panel border-line text-text',
  children,
}) => {
  const triggerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [flipLeft, setFlipLeft] = useState(false);
  const [flipUp, setFlipUp] = useState(false);

  const updatePlacement = useCallback(() => {
    if (!triggerRef.current || typeof window === 'undefined') return;
    const rect = triggerRef.current.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const panelRect = panelRef.current?.getBoundingClientRect();
    const subW = panelRect && panelRect.width > 0 ? panelRect.width : 260;
    const subH = panelRect && panelRect.height > 0 ? panelRect.height : 180;
    const padding = 8;

    const shouldFlipLeft =
      rect.right + subW > window.innerWidth - padding &&
      rect.left - subW >= padding;
    const shouldFlipUp =
      rect.top + subH > window.innerHeight - padding &&
      rect.bottom - subH >= padding;

    setFlipLeft(shouldFlipLeft);
    setFlipUp(shouldFlipUp);
  }, []);

  useLayoutEffect(() => {
    if (isOpen) {
      updatePlacement();
    }
  }, [isOpen, updatePlacement]);

  return (
    <div
      ref={triggerRef}
      className="relative group/sub"
      onMouseEnter={() => {
        updatePlacement();
        onOpenChange(true);
      }}
      onMouseLeave={() => {
        onOpenChange(false);
      }}
    >
      <button
        type="button"
        data-testid={testId}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className={`w-full text-left px-3 py-1.5 flex items-center justify-between gap-3 whitespace-nowrap transition-colors ${triggerClassName}`}
        onClick={(e) => {
          e.stopPropagation();
          updatePlacement();
          onOpenChange(!isOpen);
        }}
      >
        <span className="flex items-center space-x-2">
          {icon}
          <span>{label}</span>
        </span>
        <ChevronRight className="w-3.5 h-3.5 opacity-60 shrink-0" />
      </button>

      <div
        ref={panelRef}
        role="menu"
        data-flip-left={flipLeft ? 'true' : 'false'}
        data-flip-up={flipUp ? 'true' : 'false'}
        className={`${
          isOpen ? 'block' : 'hidden group-hover/sub:block'
        } absolute z-50 w-max min-w-[215px] whitespace-nowrap rounded-md border shadow-[var(--shadow-popover)] py-1 ${panelClassName} ${
          flipLeft ? 'right-full mr-0.5' : 'left-full ml-0.5'
        } ${flipUp ? 'bottom-0' : 'top-0'}`}
      >
        {children}
      </div>
    </div>
  );
};
