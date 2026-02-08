---
name: Agent Trace System
overview: 在 server 端的 SSE 流循环中植入 TraceCollector 中间件，采用 JSONL 实时写入 + SQLite 离线索引的双层存储架构，完整记录 Agent 与用户的交互轨迹，为后续评测优化提供数据基础。
todos:
  - id: round1-deps
    content: 'Round 1.0: 安装 better-sqlite3 依赖到 server/package.json（cd server && npm install better-sqlite3）'
    status: pending
  - id: round1-utils
    content: 'Round 1.1: 实现 server/trace/utils.js - generateTraceId（4位后缀）、truncateResult（10KB阈值截断保留5KB）、sanitizeMessage（正则替换base64）、getTracesDir。不需要 generateEventId'
    status: pending
  - id: round1-jsonl
    content: 'Round 1.2: 实现 server/trace/store-jsonl.js - 按日期分文件写入 ~/.occ/traces/YYYY-MM-DD.jsonl、append()、readTrace()、cleanup() 保留30天'
    status: pending
  - id: round1-sqlite
    content: 'Round 1.3: 实现 server/trace/store-sqlite.js - 注意 better-sqlite3 是同步 API（不要用 await）、惰性初始化、indexTrace()、query() 分页'
    status: pending
  - id: round1-collector
    content: 'Round 1.4: 实现 server/trace/collector.js - TraceCollector 类（start 返回 TraceSession）、TraceSession（record 同步内存操作、finalize 异步落盘）、toolTimings Map 计算耗时'
    status: pending
  - id: round1-index
    content: 'Round 1.5: 实现 server/trace/index.js - 统一导出 TraceCollector 实例（单例）'
    status: pending
  - id: round1-verify
    content: 'Round 1 验证: 运行 npm run verify:quick 确保新模块不破坏现有代码'
    status: pending
  - id: round2-integration
    content: 'Round 2.1: 在 server.js SSE 流循环（第300-368行）中植入 TraceCollector - 详见 plan 中的「植入点精确代码」章节'
    status: pending
  - id: round2-api
    content: 'Round 2.2: 添加 GET /api/traces、GET /api/traces/:id、GET /api/traces/stats 三个查询端点'
    status: pending
  - id: round2-verify
    content: 'Round 2 验证: 运行 npm run verify 确保所有测试通过'
    status: pending
isProject: false
---

# Agent 交互轨迹追踪与评测系统设计

## 实现策略：分两轮执行

- **Round 1**（独立模块）：实现 server/trace/ 目录下的 5 个独立文件 + 安装依赖，不修改任何现有文件
- **Round 2**（集成植入）：修改 server.js 植入 TraceCollector + 添加 query API

这样 Round 1 的产出可以先 review 确认，再做 Round 2 的植入。

## 实现警告（务必遵守）

1. **ES Module**：server/ 使用 `"type": "module"`，所有新文件必须用 `import/export`，禁止 `require/module.exports`
2. **better-sqlite3 是同步 API**：`db.prepare().run()` 返回值不是 Promise，不要用 `await`
3. **server.js 植入点**：只在 `for await` 循环内加 `trace.record(chunk)` 调用，不要改动任何 `res.write()` 和 `continue` 的逻辑
4. **存储路径**：使用 `~/.occ/traces/` 目录（与现有 skills 系统的 `~/.occ/skills/` 一致）
5. **错误容忍**：TraceCollector 的任何错误不能中断主流程，所有操作包裹在 try-catch 中静默失败

## 核心设计思路

**一句话总结**：在 SSE 流循环（server.js:300-362）植入一个无侵入的 TraceCollector，把每次 Agent 任务的完整交互轨迹以 JSONL 实时落盘 + SQLite 做索引查询。

## 系统架构

```mermaid
flowchart TB
    subgraph electron [Electron App]
        User[User Input]
        UI[Renderer UI]
    end

    subgraph server [Backend Server]
        API["POST /api/chat"]
        SDK["Claude Agent SDK<br>query()"]
        SSE["SSE Stream Loop"]
        TC["TraceCollector<br>Middleware"]
    end

    subgraph storage [Dual Storage]
        JSONL["JSONL Files<br>Real-time Write"]
        SQLite["SQLite Index<br>Offline Query"]
    end

    subgraph future [Future - Phase 2]
        Analyzer["TraceAnalyzer"]
        Evaluator["EvalFramework"]
        Dashboard["Trace Dashboard"]
    end

    User -->|message| API
    API --> SDK
    SDK -->|async chunks| SSE
    SSE -->|intercept| TC
    SSE -->|SSE events| UI
    TC -->|append| JSONL
    TC -->|"batch index"| SQLite
    JSONL -->|read| Analyzer
    SQLite -->|query| Analyzer
    Analyzer --> Evaluator
    Analyzer --> Dashboard
```

## 数据模型设计

### Trace（一次完整的用户请求）

```mermaid
erDiagram
    Trace ||--o{ Event : contains
    Trace ||--o{ ToolCallSummary : aggregates
    Trace ||--o{ Artifact : produces
    Trace {
        string trace_id PK "UUID"
        string session_id "Claude SDK session"
        string chat_id "Frontend chat ID"
        string user_id
        string task "User original message"
        string status "success|error|aborted"
        datetime started_at
        datetime ended_at
        int duration_ms
        json metadata "skills, config, etc"
        json metrics "computed summaries"
    }
    Event {
        int seq PK "ordered index within trace"
        string type "user_msg|text|tool_use|tool_result|error|done"
        datetime timestamp
        json data "type-specific payload"
        int duration_ms "for tool_result only"
    }
    ToolCallSummary {
        string tool_use_id PK
        string tool_name
        json input "truncated if large"
        json output "truncated if large"
        datetime started_at
        datetime ended_at
        int duration_ms
        string status "success|error"
    }
    Artifact {
        string path
        string operation "created|modified|deleted"
        int size_bytes
    }
```

### JSONL 文件格式（每行一个完整 Trace）

```json
{
  "trace_id": "t_20260208_143052_a7f3",
  "session_id": "sdk-session-xxx",
  "chat_id": "chat_1707384652_abc",
  "task": "帮我把这个 Excel 数据做成柱状图报表",
  "status": "success",
  "started_at": "2026-02-08T14:30:52.000Z",
  "ended_at": "2026-02-08T14:31:28.000Z",
  "duration_ms": 36000,
  "events": [
    { "seq": 0, "type": "user_message", "ts": "...", "data": { "message": "..." } },
    { "seq": 1, "type": "text", "ts": "...", "data": { "content": "我来帮你..." } },
    {
      "seq": 2,
      "type": "tool_use",
      "ts": "...",
      "data": { "name": "Read", "input": { "path": "data.xlsx" }, "id": "tu_1" }
    },
    {
      "seq": 3,
      "type": "tool_result",
      "ts": "...",
      "data": { "tool_use_id": "tu_1", "result": "..." },
      "duration_ms": 120
    },
    {
      "seq": 4,
      "type": "tool_use",
      "ts": "...",
      "data": { "name": "Bash", "input": { "command": "python chart.py" }, "id": "tu_2" }
    },
    {
      "seq": 5,
      "type": "tool_result",
      "ts": "...",
      "data": { "tool_use_id": "tu_2", "result": "..." },
      "duration_ms": 3500
    },
    { "seq": 6, "type": "text", "ts": "...", "data": { "content": "报表已生成..." } },
    { "seq": 7, "type": "done", "ts": "..." }
  ],
  "tool_calls": [
    { "name": "Read", "id": "tu_1", "duration_ms": 120, "status": "success" },
    { "name": "Bash", "id": "tu_2", "duration_ms": 3500, "status": "success" }
  ],
  "artifacts": [{ "path": "report.xlsx", "operation": "created" }],
  "metrics": {
    "total_turns": 1,
    "total_tool_calls": 2,
    "tool_breakdown": { "Read": 1, "Bash": 1 },
    "total_duration_ms": 36000,
    "avg_tool_latency_ms": 1810,
    "error_count": 0
  }
}
```

### SQLite 索引表结构

```sql
-- 主索引表：快速检索 Trace
CREATE TABLE traces (
  trace_id     TEXT PRIMARY KEY,
  session_id   TEXT,
  chat_id      TEXT,
  user_id      TEXT,
  task         TEXT,           -- 用户原始请求
  status       TEXT,           -- success/error/aborted
  started_at   TEXT,           -- ISO timestamp
  duration_ms  INTEGER,
  tool_count   INTEGER,
  error_count  INTEGER,
  file_path    TEXT,           -- 对应的 JSONL 文件路径
  line_offset  INTEGER         -- 在 JSONL 中的行偏移量
);

CREATE INDEX idx_traces_session ON traces(session_id);
CREATE INDEX idx_traces_status ON traces(status);
CREATE INDEX idx_traces_started ON traces(started_at);

-- 工具调用索引：按工具名/状态查询
CREATE TABLE tool_calls (
  tool_use_id  TEXT PRIMARY KEY,
  trace_id     TEXT REFERENCES traces(trace_id),
  tool_name    TEXT,
  duration_ms  INTEGER,
  status       TEXT
);

CREATE INDEX idx_tools_name ON tool_calls(tool_name);
CREATE INDEX idx_tools_trace ON tool_calls(trace_id);
```

## 植入点精确代码（Round 2 核心参考）

### 修改 1: 添加 import（server.js 第 11 行后）

现有代码：

```javascript
import skillsRouter from './skills-api.js';
```

在其后新增一行：

```javascript
import { traceCollector } from './trace/index.js';
```

### 修改 2: 在 SSE 流循环前创建 trace（server.js 第 299 行后，`for await` 之前）

在 `// Stream responses from Claude Agent SDK` 注释前插入：

```javascript
// Trace: 开始记录
const trace = traceCollector.start({
  chatId,
  userId,
  message,
  sessionId: existingSessionId,
  skills: [], // 可选：从 skillsContext 提取
  config: { maxTurns: serverConfig.maxTurns, sandboxEnabled: serverConfig.sandboxEnabled }
});
```

### 修改 3: 在 for await 循环体末尾添加 record（每个分支的 continue 之前）

**关键**：不要移动任何现有的 `res.write()` 和 `continue`。在 `for await` 循环体的**最底部**（第 357 行 `}` 之前）添加：

```javascript
// Trace: 记录每个 chunk（放在所有分支之后，循环体末尾）
try {
  trace.record(chunk);
} catch (_) {
  /* 静默 */
}
```

注意：因为每个分支都有 `continue`，所以这行只会在 `chunk.type !== 'system'` 的 pass-through 分支执行到。要完整记录所有事件，需要在**每个 `continue` 之前**也加一行 `trace.record(chunk)`。具体位置：

- 第 318 行 `continue` 前（system init 分支）
- 第 340 行 `continue` 前（assistant 分支）
- 第 351 行 `continue` 前（tool_result 分支）
- 第 357 行（pass-through 分支，无 continue）

### 修改 4: 在流结束后 finalize（server.js 第 362-363 行之间）

```javascript
// Send completion signal
res.write('data: {"type": "done"}\n\n');
res.end();
console.log('[CHAT] Stream completed');

// Trace: 异步落盘（不阻塞响应）
trace.finalize('success').catch(err => console.warn('[TRACE] Finalize error:', err));
```

### 修改 5: 在 catch 块中也 finalize（server.js 第 364-368 行）

```javascript
  } catch (error) {
    console.error('[CHAT] Error:', error);
    res.write(`data: ${JSON.stringify({ type: 'error', message: error.message })}\n\n`);
    res.end();

    // Trace: 记录错误状态
    if (typeof trace !== 'undefined') {
      trace.finalize('error').catch(() => {});
    }
  }
```

### 修改总结

server.js 总共新增约 15 行代码，不修改任何现有行。所有 trace 操作包裹在 try-catch 中，确保不影响主流程。

## 模块设计

### 新增文件结构

```
server/
├── trace/
│   ├── index.js          # 导出统一 API
│   ├── collector.js      # TraceCollector 类（核心）
│   ├── store-jsonl.js    # JSONL 写入层
│   ├── store-sqlite.js   # SQLite 索引层
│   └── utils.js          # ID 生成、截断、序列化工具
├── server.js             # 修改：植入 TraceCollector
```

### 关键类 API 签名（实现时严格遵循）

**server/trace/utils.js**

```javascript
import crypto from 'crypto';
import os from 'os';
import path from 'path';

// generateTraceId: 格式 "t_YYYYMMDD_HHmmss_XXXX"
// 后缀 4 位随机 hex（时间戳已保证基本唯一性，4 位足够防碰撞）
export function generateTraceId() {
  const now = new Date();
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  const time = now.toTimeString().slice(0, 8).replace(/:/g, '');
  const rand = crypto.randomBytes(2).toString('hex'); // 4 位 hex
  return `t_${date}_${time}_${rand}`;
}

// truncateResult: maxBytes=10240 是触发阈值，超过 10KB 时只保留前 5KB + 标记
export function truncateResult(data, maxBytes = 10240) {
  const str = typeof data === 'string' ? data : JSON.stringify(data);
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return data;
  return str.slice(0, 5120) + '\n...[truncated]';
}

// sanitizeMessage: 替换 base64 data URI 和超长连续字符串
export function sanitizeMessage(message) {
  if (typeof message !== 'string') return message;
  let result = message.replace(
    /data:([a-zA-Z]+\/[a-zA-Z0-9.+-]+);base64,[A-Za-z0-9+/=]{100,}/g,
    (match, mimeType) => `[base64 ${mimeType}, ~${Math.round((match.length * 0.75) / 1024)}KB]`
  );
  result = result.replace(
    /[A-Za-z0-9+/=]{10000,}/g,
    match => `[binary data, ~${Math.round(match.length / 1024)}KB]`
  );
  return result;
}

// getTracesDir: 返回 ~/.occ/traces/
export function getTracesDir() {
  return path.join(os.homedir(), '.occ', 'traces');
}

// 注意：不需要 generateEventId，event 用 seq 序号标识即可
```

**server/trace/store-jsonl.js**

```javascript
export class JSONLStore {
  constructor(baseDir);                         // baseDir = getTracesDir()
  async append(traceObj);                       // 追加到 YYYY-MM-DD.jsonl，返回 { filePath, lineOffset }
  async readTrace(filePath, lineOffset);        // 读取指定行，JSON.parse 返回
  async cleanup(retainDays = 30);               // 删除超期文件
}
```

**server/trace/store-sqlite.js**

```javascript
// 注意：better-sqlite3 所有操作都是同步的！不要用 await！
export class SQLiteStore {
  constructor(dbPath);                          // dbPath = path.join(getTracesDir(), 'index.db')
  _ensureSchema();                              // 惰性创建表和索引（首次调用时）
  indexTrace(trace, filePath, lineOffset);      // 同步！INSERT traces + tool_calls
  // query() 返回数组，每个元素包含 traces 表全部字段：
  // { trace_id, session_id, chat_id, user_id, task, status, started_at, duration_ms, tool_count, error_count, file_path, line_offset }
  query({ status, toolName, startDate, endDate, limit = 50, offset = 0 }); // 同步！
  getStats();                                   // 同步！返回聚合统计
}
```

**server/trace/collector.js**

```javascript
export class TraceCollector {
  constructor(jsonlStore, sqliteStore);
  start(metadata);                              // 返回 TraceSession 实例
}

// TraceSession 内部状态：
// - this.events = []          事件数组
// - this.toolTimings = new Map()  key=tool_use_id, value={ name, input, startTime, started_at, ended_at, duration_ms, status }
// - this.artifacts = []       文件变更记录
// - this.seq = 0              事件序号计数器
class TraceSession {
  constructor(metadata, jsonlStore, sqliteStore);

  // record(chunk): 同步！只做内存操作
  // - 解析 chunk.type，构造 event 对象 push 到 this.events
  // - 如果是 tool_use: 在 toolTimings.set(id, { name, input, startTime: Date.now(), started_at, status: 'running' })
  // - 如果是 tool_result: 从 toolTimings.get(tool_use_id) 取出，计算 duration_ms，标记 status='success'
  //   注意：保留第一次 result，忽略后续（防御性编程，正常不会重复）
  //   判断方式：if (timing && !timing.ended_at) { ... }
  // - 如果是 tool_use 且 name 是 Write/Edit/Delete: 记录到 this.artifacts
  record(chunk);

  // finalize(status): 异步！计算 metrics -> JSONL append -> SQLite index
  async finalize(status = 'success');
}
```

**server/trace/index.js**

```javascript
// 导出单例（惰性初始化，首次 import 时不做 I/O）
export const traceCollector = new TraceCollector(
  new JSONLStore(getTracesDir()),
  new SQLiteStore(path.join(getTracesDir(), 'index.db'))
);
```

### API 端点（Round 2，独立路由文件 server/traces-api.js）

参考现有的 `server/skills-api.js` 的模式，创建独立的 Express Router：

```javascript
// server/traces-api.js
import { Router } from 'express';
import { traceCollector } from './trace/index.js';

const router = Router();

// GET /api/traces?status=success&tool=Read&limit=50&offset=0
router.get('/', (req, res) => {
  /* 调用 sqliteStore.query() */
});

// GET /api/traces/stats
router.get('/stats', (req, res) => {
  /* 调用 sqliteStore.getStats() */
});

// GET /api/traces/:trace_id  (从 JSONL 读完整 trace)
router.get('/:trace_id', (req, res) => {
  /* 先 SQLite 查 filePath+offset，再 JSONL 读取 */
});

export default router;
```

在 server.js 中挂载（和 skillsRouter 一样的模式）：

```javascript
app.use('/api/traces', tracesRouter);
```

## 关键设计决策

### 1. 数据截断策略

- `tool_result` 超过 10KB 时截断，保留前 5KB + `"...[truncated]"`
- `user_message` 中的 base64 附件替换为 `"[file: name, size: xxKB]"` 占位符
- 完整数据留在 JSONL，SQLite 只存索引字段

### 2. 性能影响控制

- `record()` 是同步内存操作，只做 push 到数组，零 I/O
- `finalize()` 是异步的，在 `res.end()` 之后执行，不影响用户感知延迟
- JSONL 使用 `fs.appendFile`（追加写入），SQLite 使用 `INSERT`（单行）
- 预估每次 Trace 额外开销 < 5ms

### 3. 存储空间估算

- 一次典型 Agent 交互（10 个 tool calls）的 Trace 约 20-50KB
- 每天 100 次交互 = 2-5MB/天
- 30 天保留 = 60-150MB，完全可控

### 4. 与现有架构的兼容

- 不修改 SSE 事件格式（前端无感知）
- 不修改 Claude SDK 调用方式
- 复用现有 `contracts/` 中的 schema 定义
- 使用 `~/.occ/` 目录（与现有 skills 系统一致）

## 未来扩展路径（Phase 2+）

```mermaid
flowchart LR
    subgraph phase1 [Phase 1 - MVP]
        Collect["Trace Collection"]
        Store["JSONL + SQLite"]
        QueryAPI["Query API"]
    end

    subgraph phase2 [Phase 2 - Auto Eval]
        Rules["Rule-based Scoring"]
        Patterns["Anti-pattern Detection"]
        Metrics["Dashboard Metrics"]
    end

    subgraph phase3 [Phase 3 - Deep Eval]
        LLMJudge["LLM-as-Judge"]
        ABTest["A/B Testing"]
        Replay["Trace Replay"]
    end

    subgraph phase4 [Phase 4 - Optimization]
        SkillTune["Skill Auto-tuning"]
        PromptOpt["Prompt Optimization"]
        Benchmark["Regression Benchmark"]
    end

    phase1 --> phase2 --> phase3 --> phase4
```

- **Phase 2**: 自动化规则评分（成功率、效率、反模式检测如重复读同一文件）
- **Phase 3**: LLM-as-Judge 质量评估 + Trace 回放 + A/B 测试
- **Phase 4**: 基于评测数据自动优化 Skills/Prompt，回归基准测试
