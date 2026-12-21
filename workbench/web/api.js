export async function request(path, data, signal, method) {
  const res = await fetch(path, data ? {
    method: method || 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(data),
    signal,
  } : {method: method || 'GET', signal});
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) {
    throw Object.assign(new Error('工作台响应异常，请检查本机服务。'), {status: res.status});
  }
  const payload = await res.json();
  if (!res.ok) throw Object.assign(new Error(payload?.error || '工作台请求失败。'), {status: res.status});
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('工作台返回的数据无效，请重试。');
  }
  return payload;
}

// Never overlap polls. Hidden tabs back off and refresh immediately when reopened.
export function poll(load, interval, onError) {
  const controller = new AbortController();
  const {signal} = controller;
  let timer;
  let pending = false;
  async function tick() {
    if (pending || signal.aborted) return;
    clearTimeout(timer);
    pending = true;
    let delay = interval;
    try {
      delay = await load(signal) || interval;
    } catch (error) {
      if (!signal.aborted) onError(error);
    } finally {
      pending = false;
      if (!signal.aborted) timer = setTimeout(tick, document.hidden ? 15000 : delay);
    }
  }
  const wake = () => { if (!document.hidden) tick(); };
  document.addEventListener('visibilitychange', wake);
  tick();
  return () => {
    controller.abort();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wake);
  };
}

export async function uploadFile(path, file) {
  const res = await fetch(path, {method: 'POST', body: file, headers: {
    'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name),
  }});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '导入失败，请重试。');
  return data;
}
