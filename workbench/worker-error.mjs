const NETWORK_ERROR_RE = /ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|Connection error|TLS|socket|fetch failed|network|timed?\s*out/i;
const AUTH_ERROR_RE = /\b(?:401|403)\b|unauthorized|invalid.*api.?key|incorrect.*api.?key|authentication/i;
const TRANSIENT_UPSTREAM_RE = /\b(?:429|500|502|503|504|520|524)\b|rate.?limit|overloaded|temporarily.?unavailable|service.?unavailable/i;

export function formatModelRequestError(model, errorMessage = '', apiKey = '') {
  const label = `${model?.provider || 'unknown'}/${model?.id || 'unknown'}`;
  const prefix = `Pi 模型请求失败（${label}）`;
  const redacted = typeof errorMessage === 'string'
    ? (apiKey ? errorMessage.replaceAll(apiKey, '[REDACTED]') : errorMessage)
    : '';
  const compact = redacted.replace(/\s+/g, ' ').trim();
  const detail = compact.length > 160 ? `${compact.slice(0, 157)}...` : compact;

  if (!detail) {
    return `${prefix}。请检查模型设置或本机 Pi 登录配置。`;
  }
  if (NETWORK_ERROR_RE.test(detail)) {
    return `${prefix}：网络连接中断（${detail}），请重试或检查本机网络/代理。`;
  }
  if (AUTH_ERROR_RE.test(detail)) {
    return `${prefix}：模型服务认证失败，请检查模型设置中的 API 密钥或本机 Pi 登录。`;
  }
  if (TRANSIENT_UPSTREAM_RE.test(detail)) {
    return `${prefix}：模型服务暂时不可用（${detail}），请稍后重试。`;
  }
  return `${prefix}：${detail}`;
}
