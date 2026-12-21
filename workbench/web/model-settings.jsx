import React, {useEffect, useRef, useState} from 'react';
import {Modal, Select} from 'antd';
import {request} from './api';
import {selectClassNames} from './ui';

const SETTINGS_TABS = [
  {id: 'script', label: '口播模型'},
  {id: 'storyboard', label: '分镜模型'},
  {id: 'reference', label: '参考片拆解'},
  {id: 'cover', label: '封面模型'},
  {id: 'voice', label: '配音服务'},
];
const TEXT_MODULES = ['script', 'storyboard', 'reference'];

function makeModuleDraft(provider) {
  return {
    baseUrl: provider?.baseUrl || '',
    api: provider?.api || 'openai-responses',
    apiKey: '',
    hasApiKey: Boolean(provider?.hasApiKey),
    models: Array.isArray(provider?.models) ? provider.models : [],
    visibleModels: Array.isArray(provider?.visibleModels) ? provider.visibleModels : [],
    dirty: false,
    modelsChanged: false,
  };
}

export function ModelSettings({initialModule = 'script', providers = {}, fallbackProvider = null, onSaved, onClose}) {
  const [activeTab, setActiveTab] = useState(() =>
    SETTINGS_TABS.some(t => t.id === initialModule) ? initialModule : 'script'
  );
  const [drafts, setDrafts] = useState(() => ({
    script: makeModuleDraft(providers.script || fallbackProvider),
    storyboard: makeModuleDraft(providers.storyboard || fallbackProvider),
    reference: makeModuleDraft(providers.reference || fallbackProvider),
    cover: {
      baseUrl: providers.cover?.baseUrl || 'https://api.openai.com/v1',
      model: providers.cover?.model || 'gpt-image-2',
      hasApiKey: Boolean(providers.cover?.ready),
      apiKey: '',
      dirty: false,
    },
  }));
  const [voiceKey, setVoiceKey] = useState('');
  const savedConcurrency = providers.storyboard?.shotConcurrency ?? 6;
  const [draftConcurrency, setDraftConcurrency] = useState(null);
  const shotConcurrency = draftConcurrency ?? savedConcurrency;
  const [voiceProvider, setVoiceProvider] = useState(null);
  const [discovering, setDiscovering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const allModelsCheckbox = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    request('/api/voice-provider', null, controller.signal)
      .then(data => { if (!controller.signal.aborted) setVoiceProvider(data); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const currentDraft = activeTab === 'voice' ? null : drafts[activeTab];
  const models = currentDraft?.models || [];
  const visibleModels = currentDraft?.visibleModels || [];
  const allModelsSelected = models.length > 0 && models.every(model => visibleModels.includes(model));
  const someModelsSelected = visibleModels.some(model => models.includes(model)) && !allModelsSelected;

  useEffect(() => {
    if (allModelsCheckbox.current) allModelsCheckbox.current.indeterminate = someModelsSelected;
  }, [someModelsSelected, activeTab]);

  function updateDraft(moduleId, patch) {
    setError('');
    setNotice('');
    setDrafts(prev => ({
      ...prev,
      [moduleId]: {...prev[moduleId], ...patch, dirty: true},
    }));
  }

  function toggleModel(model) {
    if (!currentDraft) return;
    const next = visibleModels.includes(model)
      ? visibleModels.filter(item => item !== model)
      : [...visibleModels, model];
    updateDraft(activeTab, {visibleModels: next});
  }

  async function handleDiscoverModels() {
    if (!currentDraft || discovering || saving) return;
    setDiscovering(true);
    setError('');
    setNotice('');
    try {
      const result = await request(`/api/model-modules/${activeTab}/models`, {
        preview: true,
        baseUrl: currentDraft.baseUrl,
        ...(currentDraft.apiKey.trim() ? {apiKey: currentDraft.apiKey.trim()} : {}),
        visibleModels: currentDraft.visibleModels,
      });
      const fetchedModels = result.models || [];
      const fetchedVisible = result.visibleModels || fetchedModels;
      setDrafts(prev => ({
        ...prev,
        [activeTab]: {
          ...prev[activeTab],
          models: fetchedModels,
          visibleModels: fetchedVisible,
          dirty: true,
          modelsChanged: true,
        },
      }));
      setNotice(`已获取 ${fetchedModels.length} 个模型`);
    } catch (err) {
      setError(err.message);
    } finally {
      setDiscovering(false);
    }
  }

  async function handleSaveAll() {
    if (saving || discovering) return;
    const dirtyModules = TEXT_MODULES.filter(id => drafts[id].dirty);
    const hasVoiceInput = voiceKey.trim().length > 0;

    if (!dirtyModules.length && !drafts.cover.dirty && !hasVoiceInput && shotConcurrency === savedConcurrency) {
      if (activeTab === 'voice' && voiceKey.length > 0 && !hasVoiceInput) {
        setError('请输入有效的百炼 API Key。');
        return;
      }
      onClose();
      return;
    }

    setSaving(true);
    setError('');
    setNotice('');
    try {
      for (const moduleId of dirtyModules) {
        const d = drafts[moduleId];
        try {
          await request(`/api/model-modules/${moduleId}`, {
            baseUrl: d.baseUrl,
            api: d.api,
            ...(d.apiKey.trim() ? {apiKey: d.apiKey.trim()} : {}),
            ...(d.modelsChanged ? {models: d.models} : {}),
            visibleModels: d.visibleModels,
          });
        } catch (err) {
          setActiveTab(moduleId);
          throw err;
        }
      }
      if (shotConcurrency !== savedConcurrency) {
        try {
          await request('/api/model-modules/storyboard/concurrency', {shotConcurrency});
        } catch (err) {
          setActiveTab('storyboard');
          throw err;
        }
      }
      if (hasVoiceInput) {
        try {
          const updatedVoice = await request('/api/voice-provider', {apiKey: voiceKey.trim()});
          setVoiceProvider(updatedVoice);
        } catch (err) {
          setActiveTab('voice');
          throw err;
        }
      }
      if (drafts.cover.dirty) {
        try {
          const {baseUrl, model, apiKey} = drafts.cover;
          await request('/api/cover-provider', {baseUrl, model: model.trim(), apiKey});
        } catch (err) {
          setActiveTab('cover');
          throw err;
        }
      }
      await onSaved?.();
      onClose();
    } catch (err) {
      setError(err.message || '保存配置失败，请检查填写内容。');
    } finally {
      setSaving(false);
    }
  }

  const busy = saving || discovering;

  return <Modal
    open
    title="模型与服务设置"
    width={560}
    zIndex={1100}
    destroyOnHidden
    maskClosable={!saving}
    closable={!saving}
    keyboard={!saving}
    onCancel={() => { if (!saving) onClose(); }}
    footer={<div className="wb-settings-footer">
      <button type="button" className="secondary" disabled={saving} onClick={onClose}>取消</button>
      <button type="button" className="primary" disabled={busy} onClick={handleSaveAll}>
        {saving ? '保存中…' : '保存'}
      </button>
    </div>}
  >
    <div className="wb-settings-tabs" role="tablist" aria-label="设置模块">
      {SETTINGS_TABS.map(tab => {
        const isDirty = tab.id === 'voice' ? voiceKey.trim().length > 0 : drafts[tab.id]?.dirty;
        return <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={activeTab === tab.id}
          className={`wb-settings-tab${activeTab === tab.id ? ' is-active' : ''}`}
          disabled={saving}
          onClick={() => { setActiveTab(tab.id); setError(''); setNotice(''); }}>
          <span>{tab.label}</span>
          {(isDirty || (tab.id === 'storyboard' && shotConcurrency !== savedConcurrency)) &&
            <span className="wb-settings-dirty-dot" aria-label="有未保存修改"/>}
        </button>;
      })}
    </div>

    <div className="model-settings-body">
      {activeTab === 'voice' ? <section className="model-voice-settings">
        <div className="wb-voice-status-row">
          <span className="wb-field-label">阿里云百炼配音</span>
          <span className={`wb-config-pill${voiceProvider?.hasApiKey ? ' is-ready' : ''}`}>
            {voiceProvider?.hasApiKey ? '已配置密钥' : '未配置'}
          </span>
        </div>
        <label className="wb-field">
          <span>百炼 API Key</span>
          <input type="password" autoComplete="new-password" value={voiceKey} disabled={busy}
            onChange={event => { setVoiceKey(event.target.value); setError(''); setNotice(''); }}
            placeholder={voiceProvider?.hasApiKey ? '已保存在本机，输入新密钥可替换' : '粘贴百炼 API Key'}/>
        </label>
      </section> : activeTab === 'cover' ? <div className="wb-form-stack">
        <p className="model-settings-intro">需支持 /images/edits 和多图输入。</p>
        <label className="wb-field">
          <span>API 基础地址</span>
          <input type="url" value={currentDraft.baseUrl} disabled={busy}
            onChange={event => updateDraft('cover', {baseUrl: event.target.value})}/>
        </label>
        <div className="wb-settings-row-2">
          <label className="wb-field">
            <span>图像模型</span>
            <input value={currentDraft.model} disabled={busy}
              onChange={event => updateDraft('cover', {model: event.target.value})}/>
          </label>
          <label className="wb-field">
            <span>API 密钥</span>
            <input type="password" autoComplete="new-password" value={currentDraft.apiKey} disabled={busy}
              onChange={event => updateDraft('cover', {apiKey: event.target.value})}
              placeholder={currentDraft.hasApiKey ? '地址不变时可沿用现有密钥' : '粘贴 API 密钥'}/>
          </label>
        </div>
      </div> : <section className="model-text-settings">
        <div className="wb-form-stack">
          {activeTab === 'storyboard' && <label className="wb-field">
            <span>画面生成并发数</span>
            <Select className="workbench-select" classNames={selectClassNames} aria-label="画面生成并发数"
              value={shotConcurrency} disabled={busy} onChange={setDraftConcurrency}
              options={Array.from({length: 12}, (_, i) => ({value: i + 1, label: `最多 ${i + 1} 个并发绘制请求`}))}/>
          </label>}
          <label className="wb-field">
            <span>API 基础地址</span>
            <input type="url" value={currentDraft.baseUrl} disabled={busy}
              onChange={event => updateDraft(activeTab, {baseUrl: event.target.value})}
              placeholder="https://api.example.com/v1"/>
          </label>
          <div className="wb-settings-row-2">
            <label className="wb-field">
              <span>接口协议</span>
              <Select className="workbench-select" classNames={selectClassNames} aria-label="接口协议"
                value={currentDraft.api} disabled={busy}
                onChange={value => updateDraft(activeTab, {api: value})}
                options={[
                  {value: 'openai-responses', label: 'Responses API'},
                  {value: 'openai-completions', label: 'Chat Completions API'},
                ]}/>
            </label>
            <label className="wb-field">
              <span>API 密钥</span>
              <input type="password" autoComplete="new-password" value={currentDraft.apiKey} disabled={busy}
                onChange={event => updateDraft(activeTab, {apiKey: event.target.value})}
                placeholder={currentDraft.hasApiKey ? '已保存，留空继续使用' : '粘贴 API 密钥'}/>
            </label>
          </div>
        </div>

        <div className="model-list-settings" aria-labelledby="visible-models-title">
          <div className="model-list-heading">
            <div className="model-list-title-group">
              <h3 id="visible-models-title">工作台可选模型</h3>
              {models.length > 0 && <span className="wb-mono wb-muted">
                已选 {visibleModels.filter(m => models.includes(m)).length} / {models.length}
              </span>}
            </div>
            <div className="model-list-head-actions">
              {models.length > 0 && <label className="model-select-all">
                <input ref={allModelsCheckbox} type="checkbox" checked={allModelsSelected} disabled={busy}
                  onChange={event => updateDraft(activeTab, {visibleModels: event.target.checked ? models : []})}/>
                <span>全选</span>
              </label>}
              <button type="button" className="secondary wb-btn-sm" disabled={busy} onClick={handleDiscoverModels}>
                {discovering ? '获取中…' : (models.length > 0 ? '刷新列表' : '获取模型列表')}
              </button>
            </div>
          </div>

          {models.length > 0 && <div className="model-list-options">
            {models.map(model => <label className="model-option" key={model}>
              <input type="checkbox" checked={visibleModels.includes(model)} disabled={busy}
                onChange={() => toggleModel(model)}/>
              <span className="wb-mono">{model}</span>
            </label>)}
          </div>}
        </div>
      </section>}

      {notice && <p className="model-settings-notice" role="status">{notice}</p>}
      {error && <p className="model-settings-error" role="alert">{error}</p>}
    </div>
  </Modal>;
}
