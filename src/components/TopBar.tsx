import React from 'react';
import type { TransferFilter } from '../lib/types';

interface TopBarProps {
  activeFilter: TransferFilter;
  onChangeFilter: (filter: TransferFilter) => void;
  counts: {
    all: number;
    incoming: number;
    outgoing: number;
    resumable: number;
  };
  onLogout: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeFilter,
  onChangeFilter,
  counts,
  onLogout,
}) => {
  const navItems: Array<{ id: TransferFilter; label: string; count: number }> = [
    { id: 'all', label: 'Все передачи', count: counts.all },
    { id: 'incoming', label: 'Входящие', count: counts.incoming },
    { id: 'outgoing', label: 'Исходящие', count: counts.outgoing },
    { id: 'resumable', label: 'Незавершённые', count: counts.resumable },
  ];

  return (
    <header className="flex items-center justify-between gap-8 px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
      <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
        P2P Мост
      </span>

      <nav className="flex items-center gap-5 overflow-x-auto" aria-label="Фильтр передач">
        {navItems.map((item) => {
          const isActive = activeFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeFilter(item.id)}
              className={`py-1 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors tabular-nums ${
                isActive
                  ? 'border-blue-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {item.label}
              {item.count > 0 ? ` · ${item.count}` : ''}
            </button>
          );
        })}
      </nav>

      <div className="shrink-0">
        <button
          type="button"
          onClick={onLogout}
          className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
        >
          Выйти
        </button>
      </div>
    </header>
  );
};
