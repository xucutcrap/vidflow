import React, {useEffect, useState} from 'react';
import {Modal, Select} from 'antd';
import {request} from './api';
import {selectClassNames} from './ui';

const tabs = {global: '全局配置', modules: '模块配置', cover: '图像模型', voice: '语音模型'};
const labels = {script: '口播生成', storyboard: '分镜生成', transcription: '口播听写', agent: '执行 Agent', auditor: '质量审核', reference: '参考视频拆解'};
const ids = Object.keys(labels);
const modes = {global: '跟随全局', model: '仅指定模型', independent: '独立配置', storyboard: '跟随分镜'};

function connection(source) {
  const models = [...new Set([...(source.models || []), source.defaultModel].filter(Boolean))];
  return {...source, models, apiKey: '', originalUrl: source.baseUrl};
}

function initialDraft(saved) {
  const global = connection(saved.global);
  const modules = {};
  for (const id of ids) {
    const route = saved.modules[id];
    const current = route.mode === 'storyboard' ? effective(modules, global, 'storyboard')
      : route.mode === 'model' ? {...global, defaultModel: route.model} : global;
    modules[id] = {...route, independent: connection(route.independent || current)};
  }
  return {global, modules, shotConcurrency: saved.shotConcurrency,
    voice: {...saved.voice, apiKey: ''},
    cover: {baseUrl: saved.cover.baseUrl || 'https://api.openai.com/v1', model: saved.cover.model || 'gpt-image-2',
      hasApiKey: saved.cover.ready, apiKey: '', originalUrl: saved.cover.baseUrl}};
}

function effective(modules, global, id) {
  const route = modules[id];
  if (route.mode === 'storyboard') return effective(modules, global, 'storyboard');
  if (route.mode === 'independent') return route.independent;
  return route.mode === 'model' ? {...global, defaultModel: route.model} : global;
}

function connectionData({baseUrl, api, apiKey, models, defaultModel}) {
  return {baseUrl, api, models, defaultModel, ...(apiKey.trim() ? {apiKey: apiKey.trim()} : {})};
}

function changes(draft, saved) {
  const data = {};
  if (draft.global.dirty) data.global = connectionData(draft.global);
  const modules = {};
  for (const id of ids) {
    const {mode, model, independent} = draft.modules[id];
    const prior = saved.modules[id];
    if (mode !== prior.mode || (mode === 'model' && model !== prior.model) ||
        (mode === 'independent' && independent.dirty)) {
      modules[id] = {mode};
      if (mode === 'model') modules[id].model = model;
      if (mode === 'independent') modules[id].connection = connectionData(independent);
    }
  }
  if (Object.keys(modules).length) data.modules = modules;
  if (draft.shotConcurrency !== saved.shotConcurrency) data.shotConcurrency = draft.shotConcurrency;
  if (draft.cover.dirty) {
    const {baseUrl, model, apiKey} = draft.cover;
    data.cover = {baseUrl, model: model.trim(), apiKey: apiKey.trim()};
  }
  if (draft.voice.apiKey || draft.voice.model !== saved.voice.model) {
    data.voice = {model: draft.voice.model, ...(draft.voice.apiKey ? {apiKey: draft.voice.apiKey.trim()} : {})};
  }
  return data;
}

function ModelSelect({models, value, onChange, disabled, label, placeholder}) {
  return <Select showSearch classNames={selectClassNames} aria-label={label}
    placeholder={placeholder || '请选择模型'} value={value || undefined} onChange={onChange}
    disabled={disabled} options={models.map(value => ({value, label: value}))}
    notFoundContent="请先获取模型列表"/>;
}

function ConnectionFields({config, change, busy, discover, image = false}) {
  const hasKey = config.hasApiKey && config.originalUrl === config.baseUrl;
  return <div className="wb-form-stack">
    <label className="wb-field">
      <span>API 基础地址</span>
      <input type="url" disabled={busy} value={config.baseUrl} placeholder="https://api.example.com/v1"
        onChange={event => change({baseUrl: event.target.value, apiKey: '', ...(!image && {models: [], defaultModel: ''})})}/>
    </label>
    <div className="wb-settings-row-2">
      {image ? <label className="wb-field">
        <span>图像模型</span>
        <input value={config.model} disabled={busy} onChange={event => change({model: event.target.value})}/>
      </label> : <label className="wb-field">
        <span>接口协议</span>
        <Select classNames={selectClassNames} aria-label="接口协议" value={config.api} disabled={busy}
          onChange={api => change({api})} options={[
            {value: 'openai-responses', label: 'Responses API'},
            {value: 'openai-completions', label: 'Chat Completions API'},
          ]}/>
      </label>}
      <label className="wb-field">
        <span>API 密钥</span>
        <input type="password" autoComplete="new-password" value={config.apiKey} disabled={busy}
          onChange={event => change({apiKey: event.target.value})}
          placeholder={hasKey ? '已保存，留空继续使用' : '请输入 API 密钥'}/>
      </label>
    </div>
    {!image && <div className="wb-field">
      <span>默认模型</span>
      <div className="wb-model-select-row">
        <ModelSelect models={config.models} value={config.defaultModel} label="默认模型"
          disabled={busy} onChange={defaultModel => change({defaultModel})}/>
        <button type="button" className="secondary" disabled={busy} onClick={discover}>测试连接并获取模型</button>
      </div>
    </div>}
  </div>;
}

export function ModelSettings({initialModule = 'global', onSaved, onClose}) {
  const [saved, setSaved] = useState(null);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    request('/api/model-settings', null, controller.signal).then(setSaved).catch(error => {
      if (!controller.signal.aborted) setLoadError(error.message);
    });
    return () => controller.abort();
  }, []);
  if (!saved) return <Modal open title="模型设置" zIndex={1100} footer={null} onCancel={onClose}>
    <p role="status">{loadError || '正在读取模型设置…'}</p>
  </Modal>;
  return <SettingsForm {...{initialModule, saved, onSaved, onClose}}/>;
}

function SettingsForm({initialModule, saved, onSaved, onClose}) {
  const [draft, setDraft] = useState(() => initialDraft(saved));
  const [tab, setTab] = useState(labels[initialModule] ? 'modules' : tabs[initialModule] ? initialModule : 'global');
  const [editing, setEditing] = useState(labels[initialModule] ? initialModule : null);
  const [checked, setChecked] = useState([]);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [results, setResults] = useState({});
  const {global, modules, voice, cover} = draft;
  const busy = testing || saving;
  const data = changes(draft, saved);
  const dirty = Object.keys(data).length > 0;
  const route = modules[editing];
  const modulePanel = React.useRef(null);
  useEffect(() => {
    if (tab !== 'modules' || !editing) return;
    const panel = modulePanel.current;
    if (!panel) return;
    const body = panel.parentElement;
    const observer = new ResizeObserver(() => {
      const bottom = panel.offsetTop - body.offsetTop + panel.offsetHeight;
      body.scrollTop = Math.max(0, bottom - body.clientHeight + 8);
    });
    observer.observe(body);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [tab, editing, route?.mode]);
  const resolved = id => effective(modules, global, id);
  const source = id => {
    const target = modules[id].mode === 'storyboard' ? 'storyboard' : id;
    return modules[target].mode === 'independent' ? target : 'global';
  };
  const followsDefault = id => source(id) === 'global' &&
    (modules[id].mode === 'storyboard' ? modules.storyboard.mode : modules[id].mode) === 'global';
  const affected = ids.filter(id => data.modules?.[id] ||
    (data.global && source(id) === 'global' && (followsDefault(id) ||
      ['baseUrl', 'api', 'apiKey'].some(key => global[key] !== (saved.global[key] || '')))) ||
    (modules[id].mode === 'storyboard' && data.modules?.storyboard) ||
    (id === 'storyboard' && data.shotConcurrency));
  const impact = [...affected.map(id => labels[id]), ...(data.cover ? ['图像模型'] : []), ...(data.voice ? ['语音模型'] : [])];
  const dirtyTabs = {global: !!data.global, modules: !!(data.modules || data.shotConcurrency), cover: !!data.cover, voice: !!data.voice};
  function change(patch) {
    setDraft({...draft, ...patch});
    setError(''); setNotice(''); setResults({});
  }
  function updateRoutes(targets, patch) {
    const next = {...modules};
    for (const id of targets) next[id] = {...modules[id], ...patch};
    change({modules: next});
  }
  function updateConnection(id, patch) {
    const prior = id === 'global' ? global : modules[id].independent;
    const next = {...prior, ...patch};
    const savedConnection = id === 'global' ? saved.global : saved.modules[id].independent;
    next.dirty = !savedConnection || JSON.stringify(connectionData(next)) !== JSON.stringify(connectionData(connection(savedConnection)));
    if (id === 'global') change({global: next});
    else updateRoutes([id], {independent: next});
  }
  function fetchModels(id) {
    const config = id === 'global' ? global : modules[id].independent;
    return request('/api/model-settings/models', {source: id, baseUrl: config.baseUrl, apiKey: config.apiKey.trim()});
  }
  async function discover(id) {
    setTesting(true); setError(''); setNotice('');
    try {
      const {models} = await fetchModels(id);
      const current = id === 'global' ? global : modules[id].independent;
      const keep = models.includes(current.defaultModel);
      updateConnection(id, {models, defaultModel: keep ? current.defaultModel : ''});
      setNotice(`连接成功，获取到 ${models.length} 个模型。${keep ? '' : '请选择默认模型。'}`);
    } catch (err) { setError(err.message); } finally { setTesting(false); }
  }
  async function testConnections() {
    const targets = checked.length ? checked : ids;
    setTesting(true); setResults({}); setError(''); setNotice('');
    const checks = new Map();
    for (const id of targets) {
      const key = source(id);
      if (!checks.has(key)) checks.set(key, fetchModels(key));
    }
    const rows = await Promise.all(targets.map(async id => {
      try {
        const {models} = await checks.get(source(id));
        const selected = resolved(id).defaultModel;
        return [id, selected && models.includes(selected) ? '连接正常' : '未找到所选模型'];
      } catch (err) { return [id, err.message]; }
    }));
    setResults(Object.fromEntries(rows)); setTesting(false);
  }
  async function probe() {
    setTesting(true); setNotice(''); setError('');
    try {
      const r = await request('/api/skills/probe', {module: editing});
      setNotice('工具调用、结构化输出、图片辨色通过 · ' + r.tokens + ' tokens');
    } catch (err) { setError(err.message); } finally { setTesting(false); }
  }
  async function save() {
    if (!dirty || busy) return;
    const invalid = ids.find(id => modules[id].mode === 'model' && !global.models.includes(modules[id].model));
    if (invalid && (data.global || data.modules)) {
      setTab('modules'); setEditing(invalid); setError(labels[invalid] + '需要重新选择全局连接下的模型。'); return;
    }
    setSaving(true); setError(''); setNotice('');
    try {
      await request('/api/model-settings', data);
      try {
        await onSaved();
      } catch {
        setError('配置已保存，但工作台未能刷新，请重新加载页面。');
        return;
      }
      onClose();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  return <Modal open centered title="模型设置" width={800} zIndex={1100} destroyOnHidden
    mask={{closable: !saving}} closable={!saving} keyboard={!saving} onCancel={() => { if (!saving) onClose(); }}
    footer={<div className="wb-settings-footer">
      {dirty && <span role="status">{impact.length ? '将影响 ' + impact.join('、') : '仅更新全局配置'}</span>}
      <button type="button" className="secondary" disabled={saving} onClick={onClose}>取消</button>
      <button type="button" className="primary" disabled={busy || !dirty} onClick={save}>{saving ? '保存中…' : '保存配置'}</button>
    </div>}>
    <div className="wb-settings-tabs" role="tablist" aria-label="设置模块">
      {Object.entries(tabs).map(([id, label]) => <button type="button" key={id} role="tab" disabled={busy}
        aria-selected={tab === id} className={`wb-settings-tab${tab === id ? ' is-active' : ''}`}
        onClick={() => { setTab(id); setError(''); setNotice(''); }}>
        {label}{dirtyTabs[id] && <span className="wb-settings-dirty-dot" aria-label="有未保存修改"/>}
      </button>)}
    </div>
    {error && <p className="model-settings-error" role="alert">{error}</p>}
    <div className="model-settings-body">
      {tab === 'global' && <>
        <ConnectionFields config={global} busy={busy} change={patch => updateConnection('global', patch)}
          discover={() => discover('global')}/>
        <section className="wb-settings-scope">
          <div className="wb-field-head">
            <strong>全局配置生效范围</strong>
            <button type="button" className="text-button" disabled={busy} onClick={() => setTab('modules')}>管理模块</button>
          </div>
          {Object.keys(modes).map(mode => {
            const names = ids.filter(id => modules[id].mode === mode);
            return names.length > 0 && <div className="wb-settings-scope-row" key={mode}>
              <span>{mode === 'model' ? '仅共用连接' : modes[mode]}</span>
              {names.map(id => labels[id]).join('、')}
            </div>;
          })}
          {ids.some(id => modules[id].mode !== 'global') && <button
            type="button" className="secondary wb-btn-sm" disabled={busy}
            onClick={() => updateRoutes(ids, {mode: 'global'})}>全部恢复跟随全局</button>}
        </section>
      </>}
      {tab === 'modules' && <>
        <div className="wb-model-batch">
          <button type="button" className="secondary wb-btn-sm" disabled={busy}
            onClick={() => updateRoutes(checked.length ? checked : ids, {mode: 'global'})}>
            {checked.length ? '选中项跟随全局' : '全部恢复跟随全局'}
          </button>
          <ModelSelect label="批量切换模型" models={global.models} value={null} disabled={busy || !checked.length}
            placeholder={checked.length ? `为 ${checked.length} 项指定模型` : '勾选后批量切换模型'}
            onChange={model => updateRoutes(checked, {mode: 'model', model})}/>
          <button type="button" className="secondary wb-btn-sm" disabled={busy} onClick={testConnections}>
            {checked.length ? '测试选中连接' : '测试全部连接'}
          </button>
        </div>
        <div className="wb-module-table">
          <div className="wb-module-row is-head">
            <input aria-label="全选模块" type="checkbox" disabled={busy} checked={checked.length === ids.length}
              onChange={event => setChecked(event.target.checked ? ids : [])}/>
            <span>功能模块</span><span>生效模型</span><span>配置方式</span><span>操作</span>
          </div>
          {ids.map(id => <div key={id} className={`wb-module-row${editing === id ? ' is-editing' : ''}`}>
            <input type="checkbox" aria-label={labels[id]} disabled={busy} checked={checked.includes(id)}
              onChange={event => setChecked(event.target.checked ? [...checked, id] : checked.filter(key => key !== id))}/>
            <strong>{labels[id]}{id === 'storyboard' && ` · ${draft.shotConcurrency} 并行`}</strong>
            <span className="wb-module-model" title={resolved(id).defaultModel}>{resolved(id).defaultModel || '未配置'}</span>
            <span>{modes[modules[id].mode]}</span>
            <button type="button" className="text-button" disabled={busy} aria-expanded={editing === id}
              onClick={() => { setEditing(editing === id ? null : id); setNotice(''); setError(''); }}>
              {editing === id ? '收起' : '配置'}
            </button>
            {results[id] && <small className={results[id] === '连接正常' ? 'is-ok' : ''}>{results[id]}</small>}
          </div>)}
        </div>
        {editing && <section ref={modulePanel} className="wb-settings-scope wb-form-stack">
          <div className="wb-field-head"><strong>{labels[editing]}</strong>
            <Select aria-label="配置方式" value={route.mode} disabled={busy} classNames={selectClassNames}
              options={Object.entries(modes).filter(([id]) => id !== 'storyboard' || editing === 'transcription' || saved.modules[editing].mode === 'storyboard')
                .map(([value, label]) => ({value, label}))}
              onChange={mode => updateRoutes([editing], {mode, model: route.model || global.defaultModel})}/>
          </div>
          {route.mode === 'model' && <div className="wb-field"><span>沿用全局地址、协议和密钥</span>
            <ModelSelect models={global.models} label="指定模型" value={route.model} disabled={busy}
              onChange={model => updateRoutes([editing], {model})}/>
          </div>}
          {route.mode === 'independent' && <ConnectionFields config={route.independent} busy={busy}
            change={patch => updateConnection(editing, patch)} discover={() => discover(editing)}/>}
          {route.mode === 'global' && <p className="model-settings-intro">连接和模型随全局配置同步更新。</p>}
          {route.mode === 'storyboard' && <p className="model-settings-intro">连接和模型随分镜生成同步更新。</p>}
          {editing === 'transcription' && <p className="model-settings-intro">
            用于口播录音和出镜视频。请选择支持 MP3 音频输入的模型。上传原速字幕时跳过听写。
          </p>}
          {editing === 'storyboard' && <label className="wb-field"><span>分镜并行数量</span>
            <Select classNames={selectClassNames} aria-label="分镜并行数量" value={draft.shotConcurrency}
              disabled={busy} onChange={shotConcurrency => change({shotConcurrency})}
              options={[1, 2, 3, 4, 5].map(value => ({value, label: value === 1 ? '1 个（依次生成）' : `同时生成 ${value} 个分镜`}))}/>
            <small>保存后，下次开始或继续绘制时生效。</small>
          </label>}
          {['agent', 'auditor'].includes(editing) && <div className="wb-voice-status-row">
            <small>能力验证会调用已保存的模型，可能产生费用。</small>
            <button type="button" className="secondary wb-btn-sm" disabled={busy || dirty} onClick={probe}>验证模型能力</button>
          </div>}
        </section>}
        <p className="model-settings-intro">批量指定模型会改用全局连接。连接测试仅检查模型列表，不生成内容。</p>
      </>}
      {tab === 'cover' && <>
        <p className="model-settings-intro">用于封面生成，需支持 /images/edits 和多图输入。</p>
        <ConnectionFields image config={cover} busy={busy} change={patch => change({cover: {...cover, ...patch, dirty: true}})}/>
      </>}
      {tab === 'voice' && <section className="model-voice-settings">
        <div className="wb-voice-status-row">
          <span className="wb-field-label">阿里云百炼配音</span>
          <span className="wb-config-pill">{voice.hasApiKey ? '已配置密钥' : '未配置'}</span>
        </div>
        <label className="wb-field"><span>百炼 API Key</span>
          <input type="password" autoComplete="new-password" value={voice.apiKey} disabled={busy}
            onChange={event => change({voice: {...voice, apiKey: event.target.value}})}
            placeholder={voice.hasApiKey ? '留空沿用已保存的密钥' : '粘贴百炼 API Key'}/>
        </label>
        <label className="wb-field">
          <span>配音模型</span>
          <ModelSelect label="配音模型" models={voice.models} value={voice.model} disabled={busy}
            onChange={model => change({voice: {...voice, model}})}/>
        </label>
      </section>}
      {testing && <p className="model-settings-notice" role="status">检测中…</p>}
      {notice && <p className="model-settings-notice" role="status">{notice}</p>}
    </div>
  </Modal>;
}
