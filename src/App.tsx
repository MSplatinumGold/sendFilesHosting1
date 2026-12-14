import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthResponse } from './shared/protocol';
import { LoginView } from './components/LoginView';
import { TopBar } from './components/TopBar';
import { TransferQueue } from './components/TransferQueue';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import {
  P2PBridgeEngine,
  clearAuthSession,
  getStoredIceServers,
  getStoredToken,
  saveAuthSession,
  type EngineSnapshot,
} from './lib/p2pEngine';
import type { TransferFilter } from './lib/types';

const THEME_STORAGE_KEY = 'p2p_bridge_theme';

function getInitialDarkTheme(): boolean {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  return saved === 'dark';
}

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(getInitialDarkTheme);
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<TransferFilter>('all');

  const engineRef = useRef<P2PBridgeEngine | null>(null);
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
  }, [isDark]);

  useEffect(() => {
    const engine = new P2PBridgeEngine(
      (nextSnapshot) => {
        setSnapshot(nextSnapshot);
      },
      (reason) => {
        clearAuthSession();
        setToken(null);
        setAuthNotice(reason);
      }
    );
    engineRef.current = engine;
    setSnapshot(engine.getSnapshot());

    const existingToken = getStoredToken();
    if (existingToken) {
      engine.start(existingToken, getStoredIceServers());
    }

    return () => {
      engine.stop();
      engineRef.current = null;
    };
  }, []);

  const handleAuthenticated = useCallback((auth: AuthResponse) => {
    saveAuthSession(auth.token, auth.iceServers);
    setAuthNotice(null);
    setToken(auth.token);
    engineRef.current?.start(auth.token, auth.iceServers);
  }, []);

  const handleLogout = useCallback(() => {
    engineRef.current?.stop();
    clearAuthSession();
    setToken(null);
    setAuthNotice(null);
  }, []);

  const handleSelectAutoSaveDir = useCallback(async () => {
    if (typeof window.showDirectoryPicker !== 'function') {
      throw new Error('Браузер не поддерживает выбор папки автосохранения');
    }
    const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    engineRef.current?.setAutoSaveDirectory(dirHandle);
  }, []);

  if (!token) {
    return (
      <LoginView
        isDark={isDark}
        onToggleTheme={() => setIsDark((prev) => !prev)}
        onAuthenticated={handleAuthenticated}
        initialNotice={authNotice}
      />
    );
  }

  const currentSnapshot = snapshot ?? engineRef.current?.getSnapshot();
  if (!currentSnapshot) {
    return null;
  }

  const counts = {
    all: currentSnapshot.transfers.length,
    incoming: currentSnapshot.transfers.filter((t) => t.direction === 'incoming').length,
    outgoing: currentSnapshot.transfers.filter((t) => t.direction === 'outgoing').length,
    resumable: currentSnapshot.incompleteRecords.length,
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <TopBar
        activeFilter={activeFilter}
        onChangeFilter={setActiveFilter}
        counts={counts}
        onLogout={handleLogout}
      />

      <div className="flex-1 flex flex-col lg:flex-row">
        <WorkspaceSidebar
          pcId={currentSnapshot.pcId}
          pcName={currentSnapshot.pcName}
          onChangePcName={(name) => engineRef.current?.setPcName(name)}
          wsStatus={currentSnapshot.wsStatus}
          rtcStatus={currentSnapshot.rtcStatus}
          transportRoute={currentSnapshot.transportRoute}
          connectedPhoneId={currentSnapshot.connectedPhoneId}
          autoSaveDirName={currentSnapshot.autoSaveDirName}
          onSelectAutoSaveDir={handleSelectAutoSaveDir}
          onClearAutoSaveDir={() => engineRef.current?.setAutoSaveDirectory(null)}
          isDark={isDark}
          onSetTheme={setIsDark}
        />

        <TransferQueue
          rtcStatus={currentSnapshot.rtcStatus}
          activeFilter={activeFilter}
          transfers={currentSnapshot.transfers}
          incompleteRecords={currentSnapshot.incompleteRecords}
          lastError={currentSnapshot.lastError}
          onEnqueueFiles={(files) => engineRef.current?.enqueueFiles(files)}
          onAcceptIncoming={(id, mode) =>
            engineRef.current
              ? engineRef.current.acceptIncomingTransfer(id, mode)
              : Promise.resolve()
          }
          onRejectIncoming={(id) => engineRef.current?.rejectIncomingTransfer(id)}
          onCancelTransfer={(id) => engineRef.current?.cancelTransfer(id)}
          onRemoveTransfer={(id) => engineRef.current?.removeTransferItem(id)}
          onClearFinished={() => engineRef.current?.clearFinishedTransfers()}
          onRemoveIncompleteRecord={(name, size) =>
            engineRef.current
              ? engineRef.current.removeIncompleteRecord(name, size)
              : Promise.resolve()
          }
        />
      </div>
    </div>
  );
}
