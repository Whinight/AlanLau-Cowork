import Database from 'better-sqlite3';
import path from 'path';
import { getTracesDir } from './utils.js';

export class SQLiteStore {
  constructor(dbPath = path.join(getTracesDir(), 'index.db')) {
    this.dbPath = dbPath;
    this.db = null;
  }

  _ensureSchema() {
    if (this.db) {
      return;
    }

    this.db = new Database(this.dbPath);

    // 主索引表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS traces (
        trace_id TEXT PRIMARY KEY,
        session_id TEXT,
        chat_id TEXT,
        user_id TEXT,
        task TEXT,
        status TEXT,
        started_at TEXT,
        duration_ms INTEGER,
        tool_count INTEGER,
        error_count INTEGER,
        file_path TEXT,
        line_offset INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_traces_session ON traces(session_id);
      CREATE INDEX IF NOT EXISTS idx_traces_status ON traces(status);
      CREATE INDEX IF NOT EXISTS idx_traces_started ON traces(started_at);

      CREATE TABLE IF NOT EXISTS tool_calls (
        tool_use_id TEXT PRIMARY KEY,
        trace_id TEXT,
        tool_name TEXT,
        duration_ms INTEGER,
        status TEXT,
        FOREIGN KEY (trace_id) REFERENCES traces(trace_id)
      );

      CREATE INDEX IF NOT EXISTS idx_tools_name ON tool_calls(tool_name);
      CREATE INDEX IF NOT EXISTS idx_tools_trace ON tool_calls(trace_id);
    `);
  }

  indexTrace(trace, filePath, lineOffset) {
    this._ensureSchema();

    const stmt = this.db.prepare(`
      INSERT INTO traces (
        trace_id, session_id, chat_id, user_id, task, status,
        started_at, duration_ms, tool_count, error_count, file_path, line_offset
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      trace.trace_id,
      trace.session_id,
      trace.chat_id,
      trace.user_id || '',
      trace.task,
      trace.status,
      trace.started_at,
      trace.duration_ms,
      trace.metrics?.total_tool_calls || 0,
      trace.metrics?.error_count || 0,
      filePath,
      lineOffset
    );

    // 索引 tool_calls
    const toolStmt = this.db.prepare(`
      INSERT INTO tool_calls (tool_use_id, trace_id, tool_name, duration_ms, status)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const tc of trace.tool_calls || []) {
      toolStmt.run(tc.id, trace.trace_id, tc.name, tc.duration_ms, tc.status);
    }
  }

  query({ status, _toolName, startDate, endDate, limit = 50, offset = 0 }) {
    this._ensureSchema();

    let sql = 'SELECT * FROM traces WHERE 1=1';
    const params = [];

    if (status) {
      sql += ' AND status = ?';
      params.push(status);
    }
    if (startDate) {
      sql += ' AND started_at >= ?';
      params.push(startDate);
    }
    if (endDate) {
      sql += ' AND started_at <= ?';
      params.push(endDate);
    }

    sql += ' ORDER BY started_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const stmt = this.db.prepare(sql);
    return stmt.all(...params);
  }

  getStats() {
    this._ensureSchema();

    const total = this.db.prepare('SELECT COUNT(*) as count FROM traces').get();
    const byStatus = this.db
      .prepare(
        `
      SELECT status, COUNT(*) as count FROM traces GROUP BY status
    `
      )
      .all();
    const avgDuration = this.db
      .prepare(
        `
      SELECT AVG(duration_ms) as avg FROM traces WHERE status = 'success'
    `
      )
      .get();

    return {
      total: total.count,
      byStatus,
      avgDurationMs: avgDuration?.avg || 0
    };
  }
}
