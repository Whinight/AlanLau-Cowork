import { TraceCollector } from './collector.js';
import { JSONLStore } from './store-jsonl.js';
import { SQLiteStore } from './store-sqlite.js';
import { getTracesDir } from './utils.js';
import path from 'path';

// 导出单例（惰性初始化，首次 import 时不做 I/O）
export const traceCollector = new TraceCollector(
  new JSONLStore(getTracesDir()),
  new SQLiteStore(path.join(getTracesDir(), 'index.db'))
);
