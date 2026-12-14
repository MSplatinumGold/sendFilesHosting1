export function supportsSaveFilePicker(): boolean {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

export function supportsDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export async function verifyHandlePermission(
  handle: FileSystemHandle,
  mode: 'read' | 'readwrite' = 'readwrite',
  requestIfPrompt = true
): Promise<boolean> {
  const permissionTarget = handle as FileSystemHandle & {
    queryPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
    requestPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
  };

  if (typeof permissionTarget.queryPermission !== 'function') {
    return true;
  }

  const current = await permissionTarget.queryPermission({ mode });
  if (current === 'granted') {
    return true;
  }
  if (requestIfPrompt && typeof permissionTarget.requestPermission === 'function') {
    const requested = await permissionTarget.requestPermission({ mode });
    return requested === 'granted';
  }
  return false;
}

export function sanitizeFileName(rawName: string): string {
  const clean = rawName.split(/[\\/]/).pop()?.trim() || 'received-file.bin';
  return clean.replace(/[<>:"|?*\x00-\x1f]/g, '_');
}

export async function resolveFileHandleInDirectory(
  rootDir: FileSystemDirectoryHandle,
  relativePath: string,
  fileName: string
): Promise<FileSystemFileHandle> {
  const segments = (relativePath || fileName)
    .split(/[\\/]/)
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..');

  const safeSegments = segments.length > 0 ? segments : [sanitizeFileName(fileName)];
  let currentDir = rootDir;

  for (let i = 0; i < safeSegments.length - 1; i++) {
    const dirName = safeSegments[i].replace(/[<>:"|?*\x00-\x1f]/g, '_');
    currentDir = await currentDir.getDirectoryHandle(dirName, { create: true });
  }

  const targetFileName = sanitizeFileName(safeSegments[safeSegments.length - 1]);
  return currentDir.getFileHandle(targetFileName, { create: true });
}
