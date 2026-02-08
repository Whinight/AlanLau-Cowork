/**
 * Traces API - Agent 交互轨迹查询 REST API 端点
 *
 * 端点：
 * - GET /api/traces - 查询 traces 列表（支持分页和筛选）
 * - GET /api/traces/stats - 获取统计信息
 * - GET /api/traces/:trace_id - 获取单个 trace 详情
 */

import express from 'express';
import { traceCollector } from './trace/index.js';

const router = express.Router();

/**
 * GET /api/traces
 * 查询 traces 列表
 * Query 参数：
 * - status: success/error/aborted
 * - tool: 工具名称
 * - startDate: 开始日期 (ISO timestamp)
 * - endDate: 结束日期 (ISO timestamp)
 * - limit: 返回数量 (默认 50)
 * - offset: 偏移量 (默认 0)
 */
router.get('/', (req, res) => {
  try {
    const { status, tool: toolName, startDate, endDate, limit = 50, offset = 0 } = req.query;

    const traces = traceCollector.sqliteStore.query({
      status,
      toolName,
      startDate,
      endDate,
      limit: parseInt(limit, 10),
      offset: parseInt(offset, 10)
    });

    res.json({
      success: true,
      traces,
      count: traces.length,
      limit: parseInt(limit, 10),
      offset: parseInt(offset, 10)
    });
  } catch (error) {
    console.error('[TRACES API] Failed to query traces:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/traces/stats
 * 获取 trace 统计信息
 */
router.get('/stats', (req, res) => {
  try {
    const stats = traceCollector.sqliteStore.getStats();

    res.json({
      success: true,
      stats
    });
  } catch (error) {
    console.error('[TRACES API] Failed to get stats:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/traces/:trace_id
 * 获取单个 trace 的完整详情（从 JSONL 读取）
 */
router.get('/:trace_id', async (req, res) => {
  try {
    const { trace_id } = req.params;

    // 先从 SQLite 获取文件路径和行偏移
    const traceResult = traceCollector.sqliteStore.db
      ?.prepare('SELECT file_path, line_offset FROM traces WHERE trace_id = ?')
      .get(trace_id);

    if (!traceResult) {
      return res.status(404).json({
        success: false,
        error: `Trace ${trace_id} not found`
      });
    }

    // 从 JSONL 读取完整 trace
    const trace = await traceCollector.jsonlStore.readTrace(
      traceResult.file_path,
      traceResult.line_offset
    );

    res.json({
      success: true,
      trace
    });
  } catch (error) {
    console.error('[TRACES API] Failed to get trace:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
