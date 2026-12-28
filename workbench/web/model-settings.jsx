import React, {useEffect, useState} from 'react';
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
  const model = provider?.defaultModel || '';
  const models = provider?.models || [];
  return {
    baseUrl: provider?.baseUrl || '',
    api: provider?.api || 'openai-responses',
    apiKey: '',
    hasApiKey: Boolean(provider?.hasApiKey),
    models: model && !models.includes(model) ? [...models, model] : models,
    model,
    dirty: false,
    modelsChanged: false,
    connectionDirty: false,
  };
}

export function ModelSettings({initialModule = 'script', providers, onSaved, onClose}) {
  const [activeTab, setActiveTab] = useState(() =>
    SETTINGS_TABS.some(t => t.id === initialModule) ? initialModule : 'script'
  );
  const [drafts, setDrafts] = useState(() => ({
    script: makeModuleDraft(providers.script),
    storyboard: makeModuleDraft(providers.storyboard),
    reference: makeModuleDraft(providers.reference),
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
  const [discovering, setDiscovering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const voiceProvider = providers.voice;
  const currentDraft = activeTab === 'voice' ? null : drafts[activeTab];
  const models = currentDraft?.models || [];
  const hasChanges = Object.values(drafts).some(draft => draft.dirty) || voiceKey.length > 0 || shotConcurrency !== savedConcurrency;

  useEffect(() => {
    setDrafts(prev => {
      const next = {...prev};
      for (const id of TEXT_MODULES) {
        if (!prev[id].dirty) next[id] = makeModuleDraft(providers[id]);
      }
      return next;
    });
  }, [providers]);

  function updateDraft(moduleId, patch) {
    setError('');
    setNotice('');
    setDrafts(prev => ({
      ...prev,
      [moduleId]: {...prev[moduleId], ...patch, dirty: true},
    }));
  }

  async function saveTextModule(moduleId, draft) {
    const updated = await request(`/api/model-modules/${moduleId}`, {
      baseUrl: draft.baseUrl,
      api: draft.api,
      ...(draft.apiKey.trim() ? {apiKey: draft.apiKey.trim()} : {}),
      ...(draft.modelsChanged ? {models: draft.models} : {}),
      defaultModel: draft.model,
    });
    setDrafts(prev => ({...prev, [moduleId]: makeModuleDraft(updated)}));
  }

  async function selectModel(model) {
    if (saving || discovering) return;
    if (currentDraft && !currentDraft.hasApiKey && !currentDraft.apiKey.trim()) {
      setError('请先填写 API 密钥。');
      return;
    }
    setSaving(true);
    setNotice('');
    setError('');
    try {
      if (activeTab === 'voice') await request('/api/voice-provider', {model});
      else await saveTextModule(activeTab, {...currentDraft, model});
      await onSaved();
      setNotice('已切换模型');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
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
      });
      const fetchedModels = result.models || [];
      const model = fetchedModels.includes(currentDraft.model) ? currentDraft.model : '';
      setDrafts(prev => ({
        ...prev,
        [activeTab]: {
          ...prev[activeTab],
          models: fetchedModels,
          model,
          dirty: true,
          modelsChanged: true,
        },
      }));
      setNotice(currentDraft.model && !model ? '当前模型已不在列表中，请重新选择。' : '');
    } catch (err) {
      setError(err.message);
    } finally {
      setDiscovering(false);
    }
  }

  async function handleSaveAll() {
    if (saving || discovering) return;
    const dirtyModules = TEXT_MODULES.filter(id => drafts[id].dirty);
    if (!hasChanges) {
      onClose();
      return;
    }
    if (voiceKey.length && !voiceKey.trim()) {
      setActiveTab('voice');
      setError('请输入有效的百炼 API Key。');
      return;
    }

    setSaving(true);
    setError('');
    setNotice('');
    try {
      for (const moduleId of dirtyModules) {
        try {
          await saveTextModule(moduleId, drafts[moduleId]);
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
      if (voiceKey.trim()) {
        try {
          await request('/api/voice-provider', {apiKey: voiceKey.trim()});
          setVoiceKey('');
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
      await onSaved();
      onClose();
    } catch (err) {
      await onSaved().catch(() => {});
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
    mask={{closable: !saving}}
    closable={!saving}
    keyboard={!saving}
    onCancel={() => { if (!saving) onClose(); }}
    footer={<div className="wb-settings-footer">
      {hasChanges && <button type="button" className="secondary" disabled={saving} onClick={onClose}>取消</button>}
      <button type="button" className="primary" disabled={busy} onClick={handleSaveAll}>
        {saving ? '保存中…' : hasChanges ? '保存' : '完成'}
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
          disabled={busy}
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
        <div className="model-list-options" role="radiogroup" aria-label="配音模型">
          {voiceProvider?.models.map(model => <label className="model-option" key={model}>
            <input type="radio" name="voice-model" checked={voiceProvider.model === model}
              disabled={busy} onChange={() => selectModel(model)}/>
            <span className="wb-mono">{model}</span>
          </label>)}
        </div>
      </section> : activeTab === 'cover' ? <div className="wb-form-stack">
        <p className="model-settings-intro">需支持 /images/edits 和多图输入。</p>
        <label className="wb-field">
          <span>API 基础地址</span>
          <input type="url" value={currentDraft.baseUrl} disabled={busy}
            onChange={event => updateDraft('cover', {baseUrl: event.target.value})}/>
        </label>
        <label className="wb-field">
          <span>API 密钥</span>
          <input type="password" autoComplete="new-password" value={currentDraft.apiKey} disabled={busy}
            onChange={event => updateDraft('cover', {apiKey: event.target.value})}
            placeholder={currentDraft.hasApiKey ? '地址不变时可沿用现有密钥' : '粘贴 API 密钥'}/>
        </label>
        <label className="wb-field">
          <span>图像模型</span>
          <input value={currentDraft.model} disabled={busy}
            onChange={event => updateDraft('cover', {model: event.target.value})}/>
        </label>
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
              onChange={event => updateDraft(activeTab, {baseUrl: event.target.value, connectionDirty: true, models: [], model: '', modelsChanged: false})}
              placeholder="https://api.example.com/v1"/>
          </label>
          <div className="wb-settings-row-2">
            <label className="wb-field">
              <span>接口协议</span>
              <Select className="workbench-select" classNames={selectClassNames} aria-label="接口协议"
                value={currentDraft.api} disabled={busy}
                onChange={value => updateDraft(activeTab, {api: value, connectionDirty: true})}
                options={[
                  {value: 'openai-responses', label: 'Responses API'},
                  {value: 'openai-completions', label: 'Chat Completions API'},
                ]}/>
            </label>
            <label className="wb-field">
              <span>API 密钥</span>
              <input type="password" autoComplete="new-password" value={currentDraft.apiKey} disabled={busy}
                onChange={event => updateDraft(activeTab, {apiKey: event.target.value, connectionDirty: true})}
                placeholder={currentDraft.hasApiKey ? '已保存，留空继续使用' : '粘贴 API 密钥'}/>
            </label>
          </div>
        </div>

        <div className="model-list-settings" aria-labelledby="active-model-title">
          <div className="model-list-heading">
            <h3 id="active-model-title">当前使用的模型</h3>
            <button type="button" className="secondary wb-btn-sm" disabled={busy} onClick={handleDiscoverModels}>
              {discovering ? '获取中…' : (models.length > 0 ? '刷新列表' : '获取模型列表')}
            </button>
          </div>
          {currentDraft.connectionDirty && models.length > 0 &&
            <p className="wb-muted-copy">选择模型时会一并保存此处的 API 配置。</p>}
          {models.length > 0 && <div className="model-list-options" role="radiogroup" aria-labelledby="active-model-title">
            {models.map(model => <label className="model-option" key={model}>
              <input type="radio" name={`${activeTab}-model`} checked={currentDraft.model === model}
                disabled={busy} onChange={() => selectModel(model)}/>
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
