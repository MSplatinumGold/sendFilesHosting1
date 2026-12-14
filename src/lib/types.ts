export type ServerWakeState = 'waking' | 'ready' | 'unreachable';
export type WsStatus = 'disconnected' | 'connecting' | 'online';
export type RtcStatus = 'idle' | 'negotiating' | 'connected' | 'reconnecting' | 'failed';
export type TransportRoute = 'unknown' | 'p2p' | 'relay';
export type TransferDirection = 'incoming' | 'outgoing';
export type TransferFilter = 'all' | 'incoming' | 'outgoing' | 'resumable';

export type TransferStatus =
  | 'awaiting_accept'
  | 'waiting_peer'
  | 'hashing_prefix'
  | 'transferring'
  | 'verifying'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'error';

export interface TransferItem {
  transferId: string;
  direction: TransferDirection;
  fileName: string;
  relativePath: string;
  fileSize: number;
  bytesTransferred: number;
  resumeOffset: number;
  speedBps: number;
  etaSeconds: number | null;
  status: TransferStatus;
  sha256Expected?: string;
  sha256Actual?: string;
  sha256Ok?: boolean;
  resumableBytes?: number;
  storageMode: 'fs_disk' | 'blob_memory';
  errorMessage?: string;
  stallWarning?: string;
  createdAt: number;
}
