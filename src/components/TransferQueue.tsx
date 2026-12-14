import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Download,
  FileUp,
  HardDriveDownload,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import { FALLBACK_BLOB_MAX_BYTES } from '../shared/protocol';
import { formatBytes, formatEta, formatShortSha, formatSpeed } from '../lib/format';
import { supportsSaveFilePicker } from '../lib/fsAccess';
import type { IncompleteTransferRecord } from '../lib/resumeStore';
import type { RtcStatus, TransferFilter, TransferItem } from '../lib/types';

interface TransferQueueProps {
  rtcStatus: RtcStatus;
  activeFilter: TransferFilter;
  transfers: TransferItem[];
  incompleteRecords: IncompleteTransferRecord[];
  lastError: string | null;
  onEnqueueFiles: (files: FileList | File[]) => void;
  onAcceptIncoming: (transferId: string, mode: 'save_as' | 'resume' | 'blob') => Promise<void>;
  onRejectIncoming: (transferId: string) => void;
  onCancelTransfer: (transferId: string) => void;
  onRemoveTransfer: (transferId: string) => void;
  onClearFinished: () => void;
  onRemoveIncompleteRecord: (fileName: string, fileSize: number) => Promise<void>;
}

export const TransferQueue: React.FC<TransferQueueProps> = ({
  rtcStatus,
  activeFilter,
  transfers,
  incompleteRecords,
  lastError,
  onEnqueueFiles,
  onAcceptIncoming,
  onRejectIncoming,
  onCancelTransfer,
  onRemoveTransfer,
  onClearFinished,
  onRemoveIncompleteRecord,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeCount = transfers.filter(
    (t) =>
      t.status === 'transferring' ||
      t.status === 'hashing_prefix' ||
      t.status === 'verifying' ||
      t.status === 'awaiting_accept' ||
      t.status === 'waiting_peer'
  ).length;

  const sessionBytes = transfers.reduce((acc, t) => acc + t.bytesTransferred, 0);
  const totalSpeedBps = transfers
    .filter((t) => t.status === 'transferring')
    .reduce((acc, t) => acc + t.speedBps, 0);

  const filteredTransfers = transfers.filter((t) => {
    if (activeFilter === 'incoming') return t.direction === 'incoming';
    if (activeFilter === 'outgoing') return t.direction === 'outgoing';
    return true;
  });

  const hasFinished = transfers.some(
    (t) =>
      t.status === 'completed' ||
      t.status === 'rejected' ||
      t.status === 'cancelled' ||
      t.status === 'error'
  );

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onEnqueueFiles(e.dataTransfer.files);
    }
  };

  const fsSupported = supportsSaveFilePicker();

  return (
    <main className="flex-1 min-w-0 p-6 space-y-6">
      {lastError && (
        <div
          className={`p-3.5 rounded-lg border flex items-center gap-2.5 text-sm ${
            rtcStatus === 'reconnecting'
              ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
              : 'border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 text-red-700 dark:text-red-300'
          }`}
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{lastError}</span>
        </div>
      )}

      {/* KPI Summary Strip */}
      <section className="grid grid-cols-2 md:grid-cols-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Активных передач</div>
          <div className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {activeCount}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Передано за сессию</div>
          <div className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {formatBytes(sessionBytes)}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Текущая скорость</div>
          <div className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {formatSpeed(totalSpeedBps)}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Доступно к докачке</div>
          <div className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {incompleteRecords.length}
          </div>
        </div>
      </section>

      {/* Drag & Drop Send Zone */}
      <section
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`rounded-xl border border-dashed transition-colors p-6 bg-white dark:bg-slate-900 ${
          isDragging
            ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-950/20'
            : 'border-slate-300 dark:border-slate-700'
        }`}
      >
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 shrink-0">
              <FileUp className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Отправить файлы на Android-телефон
              </h2>
              <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
                {rtcStatus === 'connected'
                  ? 'Перетащите файлы до 15 ГБ сюда или выберите с диска — передача начнётся сразу.'
                  : 'Перетащите файлы сюда. Они поставятся в очередь и отправятся сразу после подключения телефона.'}
              </p>
            </div>
          </div>

          <div className="shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onEnqueueFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap"
            >
              Выбрать файлы
            </button>
          </div>
        </div>
      </section>

      {/* Queue or Resumable List */}
      {activeFilter === 'resumable' ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Незавершённые приёмы (докачка)
            </h3>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Сопоставление по имени и размеру
            </span>
          </div>

          {incompleteRecords.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              Незавершённых передач на диске нет. Если передача прервётся, прогресс сохранится здесь для докачки.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {incompleteRecords.map((rec) => (
                <div
                  key={rec.key}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {rec.fileName}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      Записано {formatBytes(rec.bytesReceived)} из {formatBytes(rec.fileSize)} ·{' '}
                      {new Date(rec.updatedAt).toLocaleString('ru-RU')}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      Повторно отправьте файл с телефона для докачки
                    </span>
                    <button
                      type="button"
                      onClick={() => void onRemoveIncompleteRecord(rec.fileName, rec.fileSize)}
                      className="p-1.5 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      title="Удалить запись о докачке"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Очередь передач
            </h3>
            {hasFinished && (
              <button
                type="button"
                onClick={onClearFinished}
                className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                Очистить завершённые
              </button>
            )}
          </div>

          {filteredTransfers.length === 0 ? (
            <div className="p-12 text-center">
              <HardDriveDownload className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-700 mb-3" />
              <div className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Список передач пуст
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Выберите файлы выше для отправки на телефон или начните отправку из Android-приложения на этот ПК.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredTransfers.map((item) => {
                const percent =
                  item.fileSize > 0
                    ? Math.min(100, Math.round((item.bytesTransferred / item.fileSize) * 100))
                    : item.status === 'completed'
                      ? 100
                      : 0;

                const isActive =
                  item.status === 'transferring' ||
                  item.status === 'hashing_prefix' ||
                  item.status === 'waiting_peer' ||
                  item.status === 'verifying';

                return (
                  <div
                    key={item.transferId}
                    className="px-5 py-4 space-y-2.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      {/* File Info */}
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className={`p-2 rounded-lg shrink-0 mt-0.5 ${
                            item.direction === 'incoming'
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400'
                              : 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-400'
                          }`}
                        >
                          {item.direction === 'incoming' ? (
                            <ArrowDownLeft className="w-4 h-4" />
                          ) : (
                            <ArrowUpRight className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {item.fileName}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                            <span>
                              {item.direction === 'incoming' ? 'Входящий' : 'Исходящий'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatBytes(item.fileSize)}</span>
                            {item.relativePath && item.relativePath !== item.fileName && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate max-w-[240px]">{item.relativePath}</span>
                              </>
                            )}
                            {item.resumeOffset > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-blue-600 dark:text-blue-400">
                                  Докачка с {formatBytes(item.resumeOffset)}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Status & Controls */}
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {item.status === 'awaiting_accept' && (
                          <>
                            {item.resumableBytes && item.resumableBytes > 0 && fsSupported && (
                              <button
                                type="button"
                                onClick={() => void onAcceptIncoming(item.transferId, 'resume')}
                                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap tabular-nums"
                              >
                                Докачать с {formatBytes(item.resumableBytes)}
                              </button>
                            )}
                            {fsSupported ? (
                              <button
                                type="button"
                                onClick={() => void onAcceptIncoming(item.transferId, 'save_as')}
                                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                                  item.resumableBytes
                                    ? 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                                }`}
                              >
                                {item.resumableBytes ? 'Сохранить заново' : 'Принять и сохранить'}
                              </button>
                            ) : (
                              item.fileSize < FALLBACK_BLOB_MAX_BYTES && (
                                <button
                                  type="button"
                                  onClick={() => void onAcceptIncoming(item.transferId, 'blob')}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  <span>Скачать (&lt; 200 МБ)</span>
                                </button>
                              )
                            )}
                            <button
                              type="button"
                              onClick={() => onRejectIncoming(item.transferId)}
                              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                            >
                              Отклонить
                            </button>
                          </>
                        )}

                        {item.status === 'waiting_peer' && (
                          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            Ожидание канала / ответа…
                          </span>
                        )}

                        {item.status === 'hashing_prefix' && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Дохеширование префикса…
                          </span>
                        )}

                        {item.status === 'verifying' && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Проверка SHA-256…
                          </span>
                        )}

                        {item.status === 'completed' && (
                          <div className="flex items-center gap-2">
                            <span
                              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400"
                              title={item.sha256Actual ? `SHA-256: ${item.sha256Actual}` : undefined}
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              SHA-256 OK
                            </span>
                            {item.sha256Actual && (
                              <span
                                className="hidden sm:inline text-xs font-mono text-slate-400"
                                title={item.sha256Actual}
                              >
                                {formatShortSha(item.sha256Actual)}
                              </span>
                            )}
                          </div>
                        )}

                        {(item.status === 'error' ||
                          item.status === 'rejected' ||
                          item.status === 'cancelled') && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            {item.errorMessage || 'Прервано'}
                          </span>
                        )}

                        {isActive && item.status !== 'verifying' && (
                          <button
                            type="button"
                            onClick={() => onCancelTransfer(item.transferId)}
                            className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                          >
                            Отменить
                          </button>
                        )}

                        {!isActive && item.status !== 'awaiting_accept' && (
                          <button
                            type="button"
                            onClick={() => onRemoveTransfer(item.transferId)}
                            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            title="Убрать из списка"
                            aria-label="Убрать из списка"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Progress Bar & Speed Telemetry */}
                    {(item.status === 'transferring' ||
                      item.status === 'hashing_prefix' ||
                      item.status === 'verifying' ||
                      item.status === 'completed' ||
                      item.status === 'error' ||
                      item.status === 'cancelled') && (
                      <div className="space-y-1.5">
                        <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full transition-all duration-150 ${
                              item.status === 'completed'
                                ? 'bg-emerald-600'
                                : item.status === 'error' || item.status === 'cancelled'
                                  ? 'bg-red-500'
                                  : item.status === 'hashing_prefix' || item.stallWarning
                                    ? 'bg-amber-500'
                                    : 'bg-blue-600'
                            }`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          <span>
                            {formatBytes(item.bytesTransferred)} / {formatBytes(item.fileSize)} ({percent}%)
                          </span>
                          <span>
                            {item.status === 'transferring'
                              ? `${formatSpeed(item.speedBps)} · ETA ${formatEta(item.etaSeconds)}`
                              : item.status === 'completed'
                                ? 'Завершено'
                                : item.status === 'error'
                                  ? 'Ошибка'
                                  : item.status === 'cancelled'
                                    ? 'Отменено'
                                    : ''}
                          </span>
                        </div>
                        {item.status === 'transferring' && item.stallWarning && (
                          <div className="mt-2 p-2.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                            <span>{item.stallWarning}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </main>
  );
};
