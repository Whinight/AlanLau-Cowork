import fs from 'fs/promises';
import path from 'path';
import { getTracesDir } from './utils.js';

export class JSONLStore {
  constructor(baseDir = getTracesDir()) {
    this.baseDir = baseDir;
  }

  async append(traceObj) {
    const date = new Date().toISOString().slice(0, 10);
    const filePath = path.join(this.baseDir, `${date}.jsonl`);

    await fs.mkdir(this.baseDir, { recursive: true });

    let lineOffset = 0;
    try {
      const content = await fs.readFile(filePath, 'utf8');
      lineOffset = content.split('\n').filter(line => line.trim()).length;
    } catch {
      // 文件不存在时 lineOffset 保持为 0
    }

    const jsonLine = JSON.stringify(traceObj) + '\n';
    await fs.appendFile(filePath, jsonLine);

    return { filePath, lineOffset };
  }

  async readTrace(filePath, lineOffset) {
    const content = await fs.readFile(filePath, 'utf8');
    const lines = content.split('\n').filter(line => line.trim());
    return JSON.parse(lines[lineOffset]);
  }

  async cleanup(retainDays = 30) {
    const files = await fs.readdir(this.baseDir);
    const now = Date.now();
    const cutoff = now - retainDays * 24 * 60 * 60 * 1000;

    for (const file of files) {
      if (!file.endsWith('.jsonl')) {
        continue;
      }
      const filePath = path.join(this.baseDir, file);
      const stats = await fs.stat(filePath);
      if (stats.mtime.getTime() < cutoff) {
        await fs.unlink(filePath);
      }
    }
  }
}
