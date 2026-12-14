import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Moon,
  RefreshCw,
  Sun,
} from 'lucide-react';
import type { AuthResponse } from '../shared/protocol';
import type { ServerWakeState } from '../lib/types';

interface LoginViewProps {
  isDark: boolean;
  onToggleTheme: () => void;
  onAuthenticated: (auth: AuthResponse) => void;
  initialNotice?: string | null;
}

export const LoginView: React.FC<LoginViewProps> = ({
  isDark,
  onToggleTheme,
  onAuthenticated,
  initialNotice,
}) => {
  const [wakeState, setWakeState] = useState<ServerWakeState>('waking');
  const [attempt, setAttempt] = useState(1);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialNotice ?? null);

  const cancelledRef = useRef(false);
  const startTimeRef = useRef(Date.now());

  const probeServerHealth = useCallback(async () => {
    cancelledRef.current = false;
    startTimeRef.current = Date.now();
    setWakeState('waking');
    setAttempt(1);
    setElapsedSec(0);

    const maxWaitMs = 95_000;
    let currentAttempt = 1;

    while (!cancelledRef.current) {
      setAttempt(currentAttempt);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4500);

      try {
        const res = await fetch('/api/health', {
          cache: 'no-store',
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean };
          if (data.ok) {
            if (!cancelledRef.current) {
              setWakeState('ready');
            }
            return;
          }
        }
      } catch {
        clearTimeout(timeoutId);
      }

      const elapsed = Date.now() - startTimeRef.current;
      if (elapsed >= maxWaitMs) {
        if (!cancelledRef.current) {
          setWakeState('unreachable');
        }
        return;
      }

      currentAttempt++;
      await new Promise((r) => setTimeout(r, 2500));
    }
  }, []);

  useEffect(() => {
    void probeServerHealth();
    const tick = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startTimeRef.current) / 1000));
    }, 1000);
    return () => {
      cancelledRef.current = true;
      clearInterval(tick);
    };
  }, [probeServerHealth]);

  useEffect(() => {
    if (initialNotice) {
      setErrorMsg(initialNotice);
    }
  }, [initialNotice]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim() || submitting) return;

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });

      if (res.status === 401) {
        setErrorMsg('Неверный пароль доступа');
        return;
      }
      if (!res.ok) {
        setWakeState('waking');
        setErrorMsg('Сервер перезапускается. Попробуйте снова через несколько секунд.');
        void probeServerHealth();
        return;
      }

      const data = (await res.json()) as AuthResponse;
      onAuthenticated(data);
    } catch {
      setErrorMsg('Не удалось связаться с сервером. Проверьте сеть или повторите попытку.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap">
          P2P Мост
        </span>
        <button
          type="button"
          onClick={onToggleTheme}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          aria-label="Переключить тему"
        >
          {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          <span>{isDark ? 'Светлая тема' : 'Тёмная тема'}</span>
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8">
          <div className="mb-6">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Вход в рабочий узел ПК
            </h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Прямая двусторонняя передача файлов до 15 ГБ между Android и браузером. Файлы не проходят через сервер.
            </p>
          </div>

          {wakeState === 'waking' && (
            <div className="mb-6 p-4 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30">
              <div className="flex items-start gap-3">
                <Loader2 className="w-5 h-5 text-amber-600 dark:text-amber-400 animate-spin shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                    Пробуждение сервера...
                  </div>
                  <p className="mt-1 text-xs text-amber-800 dark:text-amber-300 tabular-nums">
                    Холодный старт Render Free Tier занимает до 60 сек. Попытка {attempt} · {elapsedSec} с
                  </p>
                  <button
                    type="button"
                    onClick={() => void probeServerHealth()}
                    className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-amber-900 dark:text-amber-200 underline hover:no-underline"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Проверить сейчас
                  </button>
                </div>
              </div>
            </div>
          )}

          {wakeState === 'unreachable' && (
            <div className="mb-6 p-4 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <div className="text-sm font-semibold text-red-900 dark:text-red-200">
                    Сервер не отвечает
                  </div>
                  <p className="mt-1 text-xs text-red-800 dark:text-red-300">
                    Истекло время ожидания ответа. Проверьте состояние сервиса или повторите попытку.
                  </p>
                  <button
                    type="button"
                    onClick={() => void probeServerHealth()}
                    className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-red-600 text-white hover:bg-red-700 transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Повторить подключение
                  </button>
                </div>
              </div>
            </div>
          )}

          {wakeState === 'ready' && (
            <div className="mb-5 flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Сервер сигналинга активен и готов к входу</span>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div>
              <label
                htmlFor="bridge-password"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Пароль доступа
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="bridge-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Введите пароль"
                  autoComplete="current-password"
                  disabled={wakeState !== 'ready' || submitting}
                  className="w-full pl-10 pr-10 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
                  aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="flex items-center gap-2 text-xs font-medium text-red-600 dark:text-red-400">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={wakeState !== 'ready' || submitting || !password.trim()}
              className="w-full py-2.5 px-4 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{submitting ? 'Проверка...' : 'Войти и зарегистрировать ПК'}</span>
            </button>
          </form>

          <p className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
            Токен сессии хранится только в текущей вкладке браузера (sessionStorage) и автоматически удаляется при её закрытии.
          </p>
        </div>
      </main>
    </div>
  );
};
