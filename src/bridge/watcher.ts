import { createHash } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

export const DEFAULT_DEBOUNCE_MS = 40;

export interface FileWatcherOptions {
  filePath: string;
  debounceMs?: number;
  onChange: (content: string) => Promise<void> | void;
  onReadError?: (error: Error) => void;
}

// 监听目标文件所在目录而非文件句柄本身，兼容编辑器原子重命名保存（Windows / macOS）
export class DebouncedFileWatcher {
  private readonly absPath: string;
  private readonly dirPath: string;
  private readonly baseName: string;
  private readonly debounceMs: number;
  private fsWatcher: FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private lastHash: string | null = null;
  private running = false;
  private pendingRerun = false;
  private closed = false;

  constructor(private readonly options: FileWatcherOptions) {
    this.absPath = path.resolve(options.filePath);
    this.dirPath = path.dirname(this.absPath);
    this.baseName = path.basename(this.absPath);
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  get targetPath(): string {
    return this.absPath;
  }

  start(triggerInitial = true): void {
    if (this.closed || this.fsWatcher) return;
    this.fsWatcher = watch(this.dirPath, (_event, filename) => {
      if (this.closed) return;
      if (filename && !this.matchesTarget(filename.toString())) return;
      this.schedule();
    });
    this.fsWatcher.on("error", (err) => {
      this.options.onReadError?.(err instanceof Error ? err : new Error(String(err)));
    });
    if (triggerInitial) {
      void this.flush(true);
    }
  }

  triggerNow(): void {
    if (this.closed) return;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    void this.flush(true);
  }

  close(): void {
    this.closed = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.fsWatcher) {
      this.fsWatcher.close();
      this.fsWatcher = null;
    }
  }

  private matchesTarget(candidate: string): boolean {
    if (process.platform === "win32") {
      return candidate.toLowerCase() === this.baseName.toLowerCase();
    }
    return candidate === this.baseName;
  }

  private schedule(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flush(false);
    }, this.debounceMs);
  }

  private async flush(force: boolean): Promise<void> {
    if (this.closed) return;
    if (this.running) {
      this.pendingRerun = true;
      return;
    }

    this.running = true;
    try {
      let content: string;
      try {
        content = await readFile(this.absPath, "utf8");
      } catch (err) {
        this.options.onReadError?.(
          err instanceof Error ? err : new Error(String(err)),
        );
        return;
      }

      const hash = createHash("sha256").update(content, "utf8").digest("hex");
      if (!force && hash === this.lastHash) {
        return;
      }
      this.lastHash = hash;
      await this.options.onChange(content);
    } finally {
      this.running = false;
      if (this.pendingRerun && !this.closed) {
        this.pendingRerun = false;
        void this.flush(false);
      }
    }
  }
}
