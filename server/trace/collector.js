import { generateTraceId } from './utils.js';

export class TraceCollector {
  constructor(jsonlStore, sqliteStore) {
    this.jsonlStore = jsonlStore;
    this.sqliteStore = sqliteStore;
  }

  start(metadata) {
    return new TraceSession(metadata, this.jsonlStore, this.sqliteStore);
  }
}

class TraceSession {
  constructor(metadata, jsonlStore, sqliteStore) {
    this.traceId = generateTraceId();
    this.metadata = metadata;
    this.jsonlStore = jsonlStore;
    this.sqliteStore = sqliteStore;

    this.events = [];
    this.toolTimings = new Map();
    this.artifacts = [];
    this.seq = 0;
    this.startedAt = new Date().toISOString();

    // 记录用户消息作为第一个事件
    this.events.push({
      seq: this.seq++,
      type: 'user_message',
      ts: this.startedAt,
      data: {
        message: metadata.message,
        sanitized: metadata.message
      }
    });
  }

  record(chunk) {
    const timestamp = new Date().toISOString();

    switch (chunk.type) {
      case 'text':
        this.events.push({
          seq: this.seq++,
          type: 'text',
          ts: timestamp,
          data: { content: chunk.content || '' }
        });
        break;

      case 'tool_use': {
        const toolUse = chunk.content || chunk;
        this.events.push({
          seq: this.seq++,
          type: 'tool_use',
          ts: timestamp,
          data: {
            name: toolUse.name,
            input: toolUse.input,
            id: toolUse.id
          }
        });

        // 记录工具调用开始时间
        this.toolTimings.set(toolUse.id, {
          name: toolUse.name,
          input: toolUse.input,
          startTime: Date.now(),
          started_at: timestamp,
          status: 'running'
        });

        // 记录文件操作
        if (['Write', 'Edit', 'Delete'].includes(toolUse.name)) {
          const filePath = toolUse.input?.path;
          if (filePath) {
            this.artifacts.push({
              path: filePath,
              operation: toolUse.name.toLowerCase()
            });
          }
        }
        break;
      }

      case 'tool_result': {
        this.events.push({
          seq: this.seq++,
          type: 'tool_result',
          ts: timestamp,
          data: {
            tool_use_id: chunk.tool_use_id,
            result: chunk.result || ''
          }
        });

        // 计算工具调用耗时（保留第一次）
        const timing = this.toolTimings.get(chunk.tool_use_id);
        if (timing && !timing.ended_at) {
          timing.ended_at = timestamp;
          timing.duration_ms = Date.now() - timing.startTime;
          timing.status = 'success';
        }
        break;
      }

      case 'error':
        this.events.push({
          seq: this.seq++,
          type: 'error',
          ts: timestamp,
          data: { message: chunk.message || chunk.error }
        });
        break;

      case 'done':
        this.events.push({
          seq: this.seq++,
          type: 'done',
          ts: timestamp
        });
        break;

      case 'system':
        if (chunk.subtype === 'init' && chunk.session_id) {
          this.metadata.sessionId = chunk.session_id;
        }
        break;
    }
  }

  async finalize(status = 'success') {
    const endedAt = new Date().toISOString();
    const durationMs = Date.now() - new Date(this.startedAt).getTime();

    // 构建 tool_calls 数组
    const toolCalls = [];
    for (const [id, timing] of this.toolTimings) {
      toolCalls.push({
        id,
        name: timing.name,
        duration_ms: timing.duration_ms || 0,
        status: timing.status
      });
    }

    // 计算指标
    const metrics = {
      total_turns: 1,
      total_tool_calls: toolCalls.length,
      tool_breakdown: {},
      total_duration_ms: durationMs,
      avg_tool_latency_ms: 0,
      error_count: 0
    };

    for (const tc of toolCalls) {
      metrics.tool_breakdown[tc.name] = (metrics.tool_breakdown[tc.name] || 0) + 1;
      if (tc.status === 'error') {
        metrics.error_count++;
      }
    }

    const totalDuration = toolCalls.reduce((sum, tc) => sum + tc.duration_ms, 0);
    metrics.avg_tool_latency_ms = toolCalls.length > 0 ? totalDuration / toolCalls.length : 0;

    // 构建 trace 对象
    const trace = {
      trace_id: this.traceId,
      session_id: this.metadata.sessionId || '',
      chat_id: this.metadata.chatId || '',
      user_id: this.metadata.userId || '',
      task: this.metadata.message || '',
      status,
      started_at: this.startedAt,
      ended_at: endedAt,
      duration_ms: durationMs,
      events: this.events,
      tool_calls: toolCalls,
      artifacts: this.artifacts,
      metrics
    };

    // 先写入 JSONL
    const { filePath, lineOffset } = await this.jsonlStore.append(trace);

    // 再索引到 SQLite
    this.sqliteStore.indexTrace(trace, filePath, lineOffset);

    return { traceId: this.traceId, filePath, lineOffset };
  }
}
