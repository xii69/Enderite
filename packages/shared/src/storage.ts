/** Shapes of the storage analysis (daemon protocol 22), as the API returns them to the panel. */

export interface StorageFilesystemDto {
  mount: string; device: string; type: string;
  totalBytes: number; usedBytes: number; freeBytes: number;
  inodesTotal: number; inodesUsed: number;
  /** Enderite's data directory lives on this filesystem. */
  holdsData: boolean;
}

export interface StorageNodeEntryDto {
  name: string; path: string; type: 'dir' | 'file' | 'mount';
  bytes: number; files: number;
  /** Folders the daemon's user may not open inside this one: the size is then a lower bound. */
  unreadable?: number; partial?: boolean;
  children?: StorageNodeEntryDto[];
  restItems?: number; restBytes?: number;
}

export interface StorageItemDto {
  id: string;
  /** The server's name when the panel knows it; null for a folder no server of this panel owns. */
  name: string | null;
  /** The panel has no server with this id on this node: leftover data. */
  orphan: boolean;
  bytes: number; files: number;
  count?: number;
  /** A server folder that is its own size-limited filesystem. */
  mounted?: boolean;
  /** For a mounted folder: what its image file occupies on the real disk. */
  imageBytes?: number;
  unreadable?: number;
}

export interface StorageDataRootDto {
  path: string;
  servers: StorageItemDto[];
  backups: StorageItemDto[];
  services: StorageItemDto[];
  java: StorageItemDto[];
  console: { bytes: number; files: number };
  import: StorageNodeEntryDto | null;
  quota: { bytes: number; files: number };
  other: { bytes: number; files: number; count: number };
  /** What the whole data directory occupies on the real disk, nothing counted twice. */
  physical: number;
}

export interface StorageImageDto { id: string; tags: string[]; bytes: number; sharedBytes: number; containers: number; created: number }

export interface StorageDockerDto {
  layersBytes: number; images: StorageImageDto[]; imageCount: number;
  unusedImageBytes: number; danglingImageBytes: number;
  containerCount: number; containerWritableBytes: number;
  volumeCount: number; volumeBytes: number;
  buildCacheBytes: number; buildCacheReclaimable: number;
}

export interface StorageScanResultDto {
  startedAt: string; finishedAt: string; partial: boolean;
  dataRoot: StorageDataRootDto | null;
  host: StorageNodeEntryDto | null;
}

export interface StorageScanDto {
  status: 'idle' | 'running' | 'done' | 'failed';
  phase?: string; seen: number;
  startedAt?: string; finishedAt?: string; error?: string;
  /** The last finished scan (kept in the daemon's memory until it restarts); present while a new one runs. */
  result: StorageScanResultDto | null;
}

export interface StorageDto {
  nodeId: string; nodeName: string;
  dataRoot: string;
  filesystems: StorageFilesystemDto[];
  docker: StorageDockerDto | null;
  dockerError?: string;
  scan: StorageScanDto;
  /** The panel's own PostgreSQL database, only for the node the panel runs on. */
  panelDatabase: { name: string; bytes: number } | null;
}

/** What deleting a leftover answers. */
export interface StorageLeftoverResultDto { removed: true; freedBackupBytes: number }
