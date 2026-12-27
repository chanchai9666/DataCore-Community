import React from 'react';
import { ChevronRight } from 'lucide-react';
import * as ContextMenu from '@radix-ui/react-context-menu';

export interface GridCellContextMenuContentProps {
  onCopy: (includeHeaders: boolean) => void;
  onCopyAs: (format: 'insert' | 'json' | 'markdown' | 'in' | 'csv') => void;
  onSelectAll: () => void;
  onOpenSearch: () => void;
}

export const GridCellContextMenuContent: React.FC<GridCellContextMenuContentProps> = React.memo(
  function GridCellContextMenuContent({
    onCopy,
    onCopyAs,
    onSelectAll,
    onOpenSearch,
  }) {
    return (
      <ContextMenu.Portal>
        <ContextMenu.Content
          data-testid="grid-context-menu"
          className="z-50 min-w-[180px] bg-white dark:bg-[#252526] text-gray-800 dark:text-white border border-gray-200 dark:border-[#3e3e42] rounded-md shadow-xl py-1 px-1 text-xs select-none"
        >
          <ContextMenu.Item
            data-testid="ctx-menu-copy"
            className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
            onSelect={() => onCopy(false)}
          >
            <span>Copy</span>
            <span className="text-gray-400 text-[10px]">⌘C</span>
          </ContextMenu.Item>
          <ContextMenu.Item
            data-testid="ctx-menu-copy-headers"
            className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
            onSelect={() => onCopy(true)}
          >
            <span>Copy with Headers</span>
            <span className="text-gray-400 text-[10px]">⇧⌘K</span>
          </ContextMenu.Item>
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger
              data-testid="ctx-menu-copy-as"
              className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
            >
              <span>Copy As</span>
              <ChevronRight size={12} className="text-gray-400" />
            </ContextMenu.SubTrigger>
            <ContextMenu.Portal>
              <ContextMenu.SubContent
                data-testid="ctx-menu-copy-as-content"
                className="z-50 min-w-[160px] bg-white dark:bg-[#252526] text-gray-800 dark:text-white border border-gray-200 dark:border-[#3e3e42] rounded-md shadow-xl py-1 px-1 text-xs select-none"
              >
                <ContextMenu.Item
                  data-testid="ctx-menu-copy-insert"
                  className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
                  onSelect={() => onCopyAs('insert')}
                >
                  <span>SQL INSERT</span>
                </ContextMenu.Item>
                <ContextMenu.Item
                  data-testid="ctx-menu-copy-json"
                  className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
                  onSelect={() => onCopyAs('json')}
                >
                  <span>JSON</span>
                </ContextMenu.Item>
                <ContextMenu.Item
                  data-testid="ctx-menu-copy-markdown"
                  className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
                  onSelect={() => onCopyAs('markdown')}
                >
                  <span>Markdown Table</span>
                </ContextMenu.Item>
                <ContextMenu.Item
                  data-testid="ctx-menu-copy-in"
                  className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
                  onSelect={() => onCopyAs('in')}
                >
                  <span>SQL IN (...)</span>
                </ContextMenu.Item>
                <ContextMenu.Item
                  data-testid="ctx-menu-copy-csv"
                  className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
                  onSelect={() => onCopyAs('csv')}
                >
                  <span>CSV</span>
                </ContextMenu.Item>
              </ContextMenu.SubContent>
            </ContextMenu.Portal>
          </ContextMenu.Sub>
          <ContextMenu.Separator className="h-px bg-gray-200 dark:bg-[#3e3e42] my-1" />
          <ContextMenu.Item
            data-testid="ctx-menu-select-all"
            className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
            onSelect={onSelectAll}
          >
            <span>Select All</span>
            <span className="text-gray-400 text-[10px]">⌘A</span>
          </ContextMenu.Item>
          <ContextMenu.Item
            data-testid="ctx-menu-find"
            className="px-2 py-1.5 flex items-center justify-between rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white cursor-pointer outline-none"
            onSelect={onOpenSearch}
          >
            <span>Find in Table</span>
            <span className="text-gray-400 text-[10px]">⌘F</span>
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    );
  }
);
