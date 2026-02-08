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
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) {
    return data;
  }
  return str.slice(0, 5120) + '\n...[truncated]';
}

// sanitizeMessage: 替换 base64 data URI 和超长连续字符串
export function sanitizeMessage(message) {
  if (typeof message !== 'string') {
    return message;
  }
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
