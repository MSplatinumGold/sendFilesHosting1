import { createSHA256, type IHasher } from 'hash-wasm';
import { DEFAULT_CHUNK_SIZE } from '../shared/protocol';

const DB_NAME = 'p2p-bridge-resume-db';
const DB_VERSION = 1;
const STORE_NAME = 'incomplete_transfers';

export interface IncompleteTransferRecord {
  key: string;
  transferId: string;
  fileName: string;
  relativePath: string;
  fileSize: number;
  bytesReceived: number;
  updatedAt: number;
  handle?: FileSystemFileHandle;
}

export function makeTransferKey(fileName: string, fileSize: number): string {
  return `${fileName}::${fileSize}`;
}

function openResumeDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB недоступен'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Не удалось открыть IndexedDB'));
  });
}

export async function saveIncompleteTransfer(record: IncompleteTransferRecord): Promise<void> {
  try {
    const db = await openResumeDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // IndexedDB может быть недоступен в приватном режиме
  }
}

export async function getIncompleteTransfer(
  fileName: string,
  fileSize: number
): Promise<IncompleteTransferRecord | null> {
  try {
    const db = await openResumeDb();
    const record = await new Promise<IncompleteTransferRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(makeTransferKey(fileName, fileSize));
      req.onsuccess = () => resolve((req.result as IncompleteTransferRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record;
  } catch {
    return null;
  }
}

export async function deleteIncompleteTransfer(fileName: string, fileSize: number): Promise<void> {
  try {
    const db = await openResumeDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(makeTransferKey(fileName, fileSize));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function listIncompleteTransfers(): Promise<IncompleteTransferRecord[]> {
  try {
    const db = await openResumeDb();
    const records = await new Promise<IncompleteTransferRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as IncompleteTransferRecord[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return records.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function createHasherFromPrefix(
  file: Blob,
  prefixBytes: number,
  onProgress?: (hashedBytes: number) => void,
  shouldCancel?: () => boolean
): Promise<IHasher> {
  const hasher = await createSHA256();
  hasher.init();

  const limit = Math.min(Math.max(0, prefixBytes), file.size);
  let offset = 0;

  while (offset < limit) {
    if (shouldCancel?.()) {
      throw new Error('Операция отменена пользователем');
    }
    const end = Math.min(offset + DEFAULT_CHUNK_SIZE * 16, limit); // Читаем по 1 МБ для быстрого пре-хеширования
    const buf = await file.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(buf));
    offset = end;
    onProgress?.(offset);
  }

  return hasher;
}
