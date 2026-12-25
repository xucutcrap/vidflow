import {appendFileSync} from 'node:fs';

// A worker owns one isolated model session. Observe SDK transport retries as
// well as Pi retries. Do not log request bodies, headers or model content.
export function observeUsage(session, model, file) {
  if (!file) return () => {};
  const original = globalThis.fetch;
  let pending = false;
  let observed = false;
  let lastProgress = 0;
  const emit = event => {
    try { appendFileSync(file, JSON.stringify({...event, time: Date.now()}) + '\n'); }
    catch { console.error('usage stream unavailable'); }
  };
  const begin = () => {
    pending = true;
    emit({type: 'start', provider: model.provider, model: model.id});
  };
  const end = event => {
    if (!pending) return;
    pending = false;
    emit({type: 'end', ...event});
  };
  globalThis.fetch = async (url, options) => {
    const method = options?.method || url?.method;
    if (method?.toUpperCase() !== 'POST') return original(url, options);
    observed = true;
    if (!pending) begin();
    try {
      const result = await original(url, options);
      if (!result.ok) end({ok: false, error: 'HTTP ' + result.status, request_id: result.headers.get('x-request-id')});
      return result;
    } catch (error) {
      end({ok: false, error: '网络请求失败'});
      throw error;
    }
  };
  const unsubscribe = session.subscribe(event => {
    // Only actual model output extends the idle deadline. Never persist token content.
    if (event.type === 'message_update' && pending &&
        ['text_delta', 'thinking_delta'].includes(event.assistantMessageEvent?.type) &&
        event.assistantMessageEvent.delta && Date.now() - lastProgress >= 5000) {
      lastProgress = Date.now();
      emit({type: 'progress'});
    }
    if (event.type === 'message_start' && event.message.role === 'assistant') {
      if (!observed && !pending) begin();
    }
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const msg = event.message;
      const ok = !['error', 'aborted', 'length'].includes(msg.stopReason);
      if (!observed && !pending) begin();
      end({ok, model: msg.model, request_id: msg.responseId, usage: msg.usage,
        error: ok ? undefined : msg.stopReason});
      observed = false;
    }
  });
  return () => {
    unsubscribe();
    globalThis.fetch = original;
    end({ok: false, error: '请求中断'});
  };
}
