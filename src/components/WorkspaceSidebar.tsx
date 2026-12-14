import React, { useState } from 'react';
import {
  Check,
  FolderOpen,
  Monitor,
  Moon,
  Radio,
  ShieldCheck,
  Sun,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { supportsDirectoryPicker, supportsSaveFilePicker } from '../lib/fsAccess';
import type { RtcStatus, TransportRoute, WsStatus } from '../lib/types';

interface WorkspaceSidebarProps {
  pcId: string;
  pcName: string;
  onChangePcName: (name: string) => void;
  wsStatus: WsStatus;
  rtcStatus: RtcStatus;
  transportRoute: TransportRoute;
  connectedPhoneId: string | null;
  autoSaveDirName: string | null;
  onSelectAutoSaveDir: () => Promise<void>;
  onClearAutoSaveDir: () => void;
  isDark: boolean;
  onSetTheme: (dark: boolean) => void;
}

export const WorkspaceSidebar: React.FC<WorkspaceSidebarProps> = ({
  pcId,
  pcName,
  onChangePcName,
  wsStatus,
  rtcStatus,
  transportRoute,
  connectedPhoneId,
  autoSaveDirName,
  onSelectAutoSaveDir,
  onClearAutoSaveDir,
  isDark,
  onSetTheme,
}) => {
  const [draftName, setDraftName] = useState(pcName);
  const [fsError, setFsError] = useState<string | null>(null);

  const handleNameChange = (value: string) => {
    setDraftName(value);
    onChangePcName(value);
  };

  const handlePickFolder = async () => {
    setFsError(null);
    try {
      await onSelectAutoSaveDir();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setFsError(
        err instanceof Error
          ? err.message
          : 'Не удалось получить доступ к папке (используйте Chrome/Edge)'
      );
    }
  };

  const fsSupported = supportsSaveFilePicker();
  const dirSupported = supportsDirectoryPicker();

  return (
    <aside className="w-full lg:w-[272px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-6">
      {/* Имя этого ПК */}
      <section>
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
          <Monitor className="w-3.5 h-3.5" />
          <span>Имя этого ПК</span>
        </div>
        <input
          type="text"
          value={draftName}
          onChange={(e) => handleNameChange(e.target.value)}
          maxLength={64}
          placeholder="Office-PC-1"
          className="w-full px-3 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent"
        />
        <div className="mt-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span className="font-mono truncate max-w-[160px]" title={pcId}>
            ID: {pcId.slice(0, 8)}…
          </span>
          {wsStatus === 'online' && (
            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
              <Check className="w-3 h-3" />
              Виден телефону
            </span>
          )}
        </div>
      </section>

      <div className="h-px bg-slate-200 dark:bg-slate-800" />

      {/* Состояние каналов */}
      <section className="space-y-3">
        <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
          Состояние каналов
        </div>

        <div className="space-y-2.5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-400">Сигналинг WS</span>
            {wsStatus === 'online' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                <Wifi className="w-3.5 h-3.5" />
                Online
              </span>
            )}
            {wsStatus === 'connecting' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400">
                <Radio className="w-3.5 h-3.5" />
                Подключение
              </span>
            )}
            {wsStatus === 'disconnected' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-red-600 dark:text-red-400">
                <WifiOff className="w-3.5 h-3.5" />
                Offline
              </span>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-400">WebRTC</span>
            <span
              className={`font-medium text-right ${
                rtcStatus === 'connected'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : rtcStatus === 'negotiating' || rtcStatus === 'reconnecting'
                    ? 'text-amber-600 dark:text-amber-400'
                    : rtcStatus === 'failed'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {rtcStatus === 'connected' && 'Канал открыт'}
              {rtcStatus === 'negotiating' && 'Согласование…'}
              {rtcStatus === 'reconnecting' && 'Восстановление связи…'}
              {rtcStatus === 'failed' && 'Ошибка ICE'}
              {rtcStatus === 'idle' && 'Ожидание телефона'}
            </span>
          </div>

          <div className="pt-1">
            <div className="text-xs text-slate-500 dark:text-slate-400 mb-1">Маршрут трафика</div>
            {rtcStatus === 'connected' || rtcStatus === 'reconnecting' ? (
              rtcStatus === 'reconnecting' ? (
                <div className="text-xs font-medium text-amber-700 dark:text-amber-300">
                  Временный обрыв связи, ожидание восстановления…
                </div>
              ) : transportRoute === 'relay' ? (
                <div className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                  🟡 Через TURN-релей
                </div>
              ) : transportRoute === 'p2p' ? (
                <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                  🟢 Прямой P2P (безлимит)
                </div>
              ) : (
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Анализ маршрута getStats()…
                </div>
              )
            ) : (
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Определится после подключения телефона
              </div>
            )}
          </div>

          {connectedPhoneId && (
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
              Телефон: {connectedPhoneId.slice(0, 8)}…
            </div>
          )}
        </div>
      </section>

      <div className="h-px bg-slate-200 dark:bg-slate-800" />

      {/* Папка приёма файлов */}
      <section className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
          <FolderOpen className="w-3.5 h-3.5" />
          <span>Приём файлов на диск</span>
        </div>

        {autoSaveDirName ? (
          <div className="space-y-2">
            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs">
              <div className="text-slate-500 dark:text-slate-400">Автосохранение в папку:</div>
              <div className="mt-0.5 font-semibold text-slate-900 dark:text-white truncate">
                {autoSaveDirName}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePickFolder()}
                className="flex-1 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                Сменить
              </button>
              <button
                type="button"
                onClick={onClearAutoSaveDir}
                className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                title="Перейти в режим подтверждения каждого файла"
                aria-label="Сбросить папку автосохранения"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {fsSupported
                ? 'Сейчас: диалог «Сохранить как» для каждого файла (с поддержкой докачки).'
                : 'Браузер не поддерживает File System Access API — резервный приём через память до 200 МБ.'}
            </p>
            {dirSupported && (
              <button
                type="button"
                onClick={() => void handlePickFolder()}
                className="w-full px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>Выбрать папку автосохранения</span>
              </button>
            )}
          </div>
        )}

        {fsError && (
          <p className="text-xs text-red-600 dark:text-red-400">{fsError}</p>
        )}

        <div className="flex items-start gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-400" />
          <span>Целостность каждого файла проверяется потоковым SHA-256.</span>
        </div>
      </section>

      <div className="h-px bg-slate-200 dark:bg-slate-800" />

      {/* Тема */}
      <section>
        <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
          Тема оформления
        </div>
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => onSetTheme(false)}
            className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors ${
              !isDark
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-500 hover:text-slate-200'
            }`}
          >
            <Sun className="w-3.5 h-3.5" />
            <span>Светлая</span>
          </button>
          <button
            type="button"
            onClick={() => onSetTheme(true)}
            className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors ${
              isDark
                ? 'bg-slate-800 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Moon className="w-3.5 h-3.5" />
            <span>Тёмная</span>
          </button>
        </div>
      </section>
    </aside>
  );
};
