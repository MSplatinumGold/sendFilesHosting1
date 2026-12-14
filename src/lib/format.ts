export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 Б';
  }
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  const decimals = unitIdx === 0 ? 0 : unitIdx >= 3 ? 2 : 1;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return '0.0 МБ/с';
  }
  const mbPerSec = bytesPerSec / (1024 * 1024);
  if (mbPerSec < 0.1) {
    const kbPerSec = bytesPerSec / 1024;
    return `${kbPerSec.toFixed(0)} КБ/с`;
  }
  return `${mbPerSec.toFixed(1)} МБ/с`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const rounded = Math.ceil(seconds);
  if (rounded < 60) {
    return `${rounded} с`;
  }
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  if (mins < 60) {
    return `${mins} м ${secs} с`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours} ч ${remMins} м`;
}

export function formatShortSha(sha: string): string {
  if (!sha || sha.length < 16) {
    return sha;
  }
  return `${sha.slice(0, 8)}…${sha.slice(-8)}`;
}
