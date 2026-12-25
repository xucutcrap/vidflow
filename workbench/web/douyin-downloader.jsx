import {UsageLink, duration} from './usage';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Modal, Select} from 'antd';
import {Icon, ReferenceSkeleton, SkeletonLines, selectClassNames, useMinSkeleton} from './ui';
import {poll} from './api';
import {NarrationRewrite, rewriteKey} from './narration-rewrite';
import {ReferenceEvidence} from './reference-evidence';
import {drawingLabels} from './reference-evidence.mjs';

const DOUYIN_URL_RE = /https?:\/\/(?:v\.douyin\.com|(?:www\.|m\.)?douyin\.com|(?:www\.)?iesdouyin\.com)\/[^\s<>'"`（）()【】[\]，。！？、；：]+/i;
const ACTIVE_DOWNLOAD_STATUSES = new Set(['queued', 'resolving', 'extracting', 'downloading']);
const ACTIVE_ANALYSIS_STATUSES = new Set(['queued', 'running']);

function ReferenceMetrics({telemetry}) {
  if (!telemetry) return null;
  const {avgShotSeconds, cutsPerMinute, hookCuts5s, audio} = telemetry;
  const metrics = [
    ['候选段平均时长', avgShotSeconds, '秒'],
    ['候选切点频率', cutsPerMinute, '次/分'],
    ['前 5 秒候选切点', hookCuts5s, '次'],
  ].filter(([, value]) => Number.isFinite(value));
  const nonSilent = audio?.nonSilentRatio ?? audio?.speechRatio;
  const audioMetrics = [
    Number.isFinite(nonSilent) && `${Math.round(nonSilent * 100)}%`,
    Number.isFinite(audio?.integratedLufs) && `${audio.integratedLufs} LUFS`,
  ].filter(Boolean);
  if (audioMetrics.length) metrics.push([[Number.isFinite(nonSilent) && '非静音占比',
    Number.isFinite(audio?.integratedLufs) && '响度'].filter(Boolean).join(' / '), audioMetrics.join(' · '), '']);
  if (!metrics.length) return null;
  return <div className="wb-ref-kpi-grid">
    {metrics.map(([label, value, unit]) => <div className="wb-ref-kpi" key={label}>
      <span>{label}</span>
      <strong className="wb-mono">{value} {unit}</strong>
    </div>)}
  </div>;
}

const motionFields = [
  ['composition', '构图与空间'], ['drawing', '造型与用色'], ['texture', '线条与材质'], ['parts', '部件与支点'],
  ['animation', '动作与缓动'], ['captions', '字幕与留白'], ['continuity', '叙事与衔接'], ['avoid', '应避免的做法'],
];

const FINISH_LABELS = {
  studio: '暗室高对比',
  paper: '柔和纸本',
  ink: '硬边高对比',
  pixel: '极客像素',
  glass: '通透科技',
};

const FONT_LABELS = {
  sans: '现代无衬线',
  serif: '社论衬线',
  mono: '极客等宽',
};

const CAPTION_LABELS = {
  pill: '圆角胶囊',
  bar: '实体底条',
  outline: '无底描边',
  minimal: '极简半透',
};

const MODE_LABELS = {
  dark: '深色背景',
  light: '浅色背景',
};

const MOTION_LABELS = {
  cut: '干脆硬切替换',
  reveal: '逐项递进浮现',
  highlight: '聚焦高亮强调',
};

const TAB_DEFS = [
  {id: 'overview', label: '视觉风格'},
  {id: 'evidence', label: '逐段证据'},
  {id: 'editing', label: '剪辑节奏与关键帧'},
  {id: 'narration', label: '口播表达'},
  {id: 'contracts', label: '生成提示词'},
];

const REFINE_PLACEHOLDERS = {
  overview: '输入视觉风格微调要求，例如：主底色改深海墨绿、标题改衬线体…',
  editing: '输入剪辑节奏微调要求，例如：前 3 秒加快切镜、增加并列对比镜头…',
  narration: '输入口播表达微调要求，例如：开场直接抛反常识数据、句子更短促…',
  contracts: '输入提示词微调要求，例如：强化口播去套话约束与画面留白规则…',
};

function makeEditableDraft(bp) {
  const identity = bp?.identity || {};
  const vis = bp?.visualSystem || {};
  const edit = bp?.editingGrammar || {};
  const nar = bp?.narrationSystem || {};
  const contracts = bp?.contracts || {};
  return {
    identity: {
      name: identity.name || '',
      tagline: identity.tagline || '',
      creatorPersona: identity.creatorPersona || '',
      checklistText: (identity.replicaChecklist || []).join('\n'),
    },
    visualSystem: {
      mode: vis.mode || 'dark',
      finish: vis.finish || 'studio',
      family: vis.rendering?.family || 'editorial',
      motion: vis.rendering?.motion || 'cut',
      titleFont: vis.typography?.titleFont || 'sans',
      captionVariant: vis.captionStyle?.variant || 'pill',
      motifStyle: vis.motifStyle || '',
      visualNotes: vis.visualNotes || '',
      motionGuide: vis.motionGuide || {},
      paperGrain: vis.paperGrain,
      palette: {
        bg: vis.palette?.bg || '#181b1f',
        body: vis.palette?.body || '#252b32',
        metal: vis.palette?.metal || '#6b7785',
        paper: vis.palette?.paper || '#f2f4f7',
        accent: vis.palette?.accent || '#5ce1e6',
        ink: vis.palette?.ink || '#16191d',
      },
    },
    editingGrammar: {
      hookStructure: edit.hookStructure || '',
      pacingSummary: edit.pacingSummary || '',
      motionLanguage: edit.motionLanguage || '',
      transitionStyle: edit.transitionStyle || '',
      minScenes: edit.targetSceneCount?.[0] ?? 6,
      maxScenes: edit.targetSceneCount?.[1] ?? 10,
      shotTypes: (edit.shotTypes || []).map(s => ({
        name: s.name || '',
        share: s.share || '',
        usage: s.usage || '',
      })),
    },
    narrationSystem: {
      hookFormula: nar.hookFormula || '',
      arcText: (nar.narrativeArc || []).join('\n'),
      sentenceStyle: nar.sentenceStyle || '',
      phrasesText: (nar.signaturePhrases || []).join('\n'),
      avoidText: (nar.avoidPatterns || []).join('\n'),
    },
    contracts: {
      scriptPromptBlock: contracts.scriptPromptBlock || '',
      storyboardPromptBlock: contracts.storyboardPromptBlock || '',
      cinemaPromptBlock: contracts.cinemaPromptBlock || '',
    },
  };
}

const splitLines = text =>
  String(text || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

function serializeEditableDraft(draft, original) {
  const minS = Math.max(4, Math.min(10, Number(draft.editingGrammar.minScenes) || 6));
  const maxS = Math.max(minS, Math.min(10, Number(draft.editingGrammar.maxScenes) || minS));
  const origVis = original?.visualSystem || {};
  return {
    identity: {
      name: draft.identity.name.trim(),
      tagline: draft.identity.tagline.trim(),
      creatorPersona: draft.identity.creatorPersona.trim(),
      replicaChecklist: splitLines(draft.identity.checklistText),
    },
    visualSystem: {
      mode: draft.visualSystem.mode,
      finish: draft.visualSystem.finish,
      motifStyle: draft.visualSystem.motifStyle.trim(),
      visualNotes: draft.visualSystem.visualNotes.trim(),
      motionGuide: draft.visualSystem.motionGuide,
      paperGrain: draft.visualSystem.paperGrain,
      palette: {...draft.visualSystem.palette},
      rendering: {
        ...(origVis.rendering || {}),
        ...(original?.analysisVersion >= 3 ? {} : {family: draft.visualSystem.family}),
        motion: draft.visualSystem.motion,
      },
      typography: {
        ...(origVis.typography || {}),
        titleFont: draft.visualSystem.titleFont,
      },
      captionStyle: {
        ...(origVis.captionStyle || {}),
        variant: draft.visualSystem.captionVariant,
      },
    },
    editingGrammar: {
      hookStructure: draft.editingGrammar.hookStructure.trim(),
      pacingSummary: draft.editingGrammar.pacingSummary.trim(),
      motionLanguage: draft.editingGrammar.motionLanguage.trim(),
      transitionStyle: draft.editingGrammar.transitionStyle.trim(),
      ...(original?.analysisVersion >= 3 ? {} : {targetSceneCount: [minS, maxS]}),
      shotTypes: draft.editingGrammar.shotTypes
        .filter(s => s.name.trim())
        .map(s => ({name: s.name.trim(), share: s.share.trim(), usage: s.usage.trim()})),
    },
    narrationSystem: {
      hookFormula: draft.narrationSystem.hookFormula.trim(),
      narrativeArc: splitLines(draft.narrationSystem.arcText),
      sentenceStyle: draft.narrationSystem.sentenceStyle.trim(),
      signaturePhrases: splitLines(draft.narrationSystem.phrasesText),
      avoidPatterns: splitLines(draft.narrationSystem.avoidText),
    },
    contracts: {
      scriptPromptBlock: draft.contracts.scriptPromptBlock.trim(),
      storyboardPromptBlock: draft.contracts.storyboardPromptBlock.trim(),
      cinemaPromptBlock: draft.contracts.cinemaPromptBlock.trim(),
    },
  };
}

const PALETTE_SLOTS = [
  {key: 'bg', label: '主底色'},
  {key: 'body', label: '卡片/主体'},
  {key: 'metal', label: '边框/次层'},
  {key: 'paper', label: '亮面/反白'},
  {key: 'accent', label: '强调色'},
  {key: 'ink', label: '深文字'},
];

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '—';
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function statusMeta(item) {
  switch (item.status) {
    case 'queued':
      return {label: '排队中', tone: 'queued'};
    case 'resolving':
      return {label: '解析短链', tone: 'running'};
    case 'extracting':
      return {label: '提取直链', tone: 'running'};
    case 'downloading':
      return {label: `下载中 ${Math.round(item.progress || 0)}%`, tone: 'running'};
    case 'completed':
      if (ACTIVE_ANALYSIS_STATUSES.has(item.analysisStatus)) {
        return {label: `拆解中 ${Math.round(item.analysisProgress || 0)}%`, tone: 'running'};
      }
      if (item.analysisStatus === 'failed') return {label: '拆解失败', tone: 'failed'};
      return item.hasAnalysis
        ? item.styleSummary?.usable ? {label: '可使用', tone: 'done'} : {label: '需重新拆解', tone: 'review'}
        : {label: '已下载', tone: 'paused'};
    case 'cancelled':
      return {label: '已取消', tone: 'paused'};
    case 'failed':
      return {label: item.blocked ? '触发验证' : '失败', tone: item.blocked ? 'review' : 'failed'};
    default:
      return {label: item.status || '未知', tone: 'paused'};
  }
}

export function DouyinDownloader({
  request,
  onActiveCountChange,
  onUseReference,
  onCreated,
  onProfilesChanged,
  modelProvider,
  onOpenSettings,
}) {
  const [engineInfo, setEngineInfo] = useState(null);
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [inputText, setInputText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [copiedPathId, setCopiedPathId] = useState(null);

  const [analysisMap, setAnalysisMap] = useState({});
  const [analyzingTrigger, setAnalyzingTrigger] = useState(false);
  const [activeTab, setActiveTab] = useState('overview');
  const [activeKfIndex, setActiveKfIndex] = useState(null);
  const [editingDraft, setEditingDraft] = useState(null);
  const [corrections, setCorrections] = useState({});
  const [savingEdit, setSavingEdit] = useState(false);
  const [refineOpen, setRefineOpen] = useState(false);
  const [refinePrompt, setRefinePrompt] = useState('');
  const [refining, setRefining] = useState(false);
  const [polishError, setPolishError] = useState('');
  const [polishNotice, setPolishNotice] = useState('');
  const showLibrarySkeleton = useMinSkeleton(!engineInfo && !formError);
  const visibleModels = modelProvider?.visibleModels || [];
  const [analysisModel, setAnalysisModel] = useState(() => modelProvider?.defaultModel || '');
  const selectedModel = visibleModels.includes(analysisModel) ? analysisModel
    : visibleModels.includes(modelProvider?.defaultModel) ? modelProvider.defaultModel : visibleModels[0] || '';

  const inputRef = useRef(null);
  const videoRef = useRef(null);

  const detectedUrl = useMemo(() => {
    const match = inputText.match(DOUYIN_URL_RE);
    return match ? match[0].replace(/[.,;:!?，。；：！？】）)]+$/, '') : '';
  }, [inputText]);

  const loadAll = useCallback(async signal => {
    const [cfg, list] = await Promise.all([
      request('/api/douyin/config', null, signal),
      request('/api/douyin/downloads', null, signal),
    ]);
    if (signal?.aborted) return;
    setEngineInfo(cfg);
    const nextItems = list.items || [];
    setItems(nextItems);
    setSelectedId(prev => (prev && nextItems.some(i => i.id === prev) ? prev : (nextItems[0]?.id || null)));
  }, [request]);

  useEffect(() => {
    const controller = new AbortController();
    loadAll(controller.signal).catch(err => {
      if (!controller.signal.aborted) setFormError(err.message);
    });
    return () => controller.abort();
  }, [loadAll]);

  const activeCount = useMemo(
    () => items.filter(item =>
      ACTIVE_DOWNLOAD_STATUSES.has(item.status) || ACTIVE_ANALYSIS_STATUSES.has(item.analysisStatus),
    ).length,
    [items],
  );

  useEffect(() => {
    onActiveCountChange?.(activeCount);
  }, [activeCount, onActiveCountChange]);

  const selectedItem = useMemo(
    () => items.find(item => item.id === selectedId) || items[0] || null,
    [items, selectedId],
  );

  // Poll while any download or analysis is active
  useEffect(() => {
    if (activeCount === 0) return undefined;
    return poll(async signal => {
      const result = await request('/api/douyin/downloads', null, signal);
      if (signal.aborted) return;
      const next = result.items || [];
      setItems(next);
      if (!next.some(item => ACTIVE_DOWNLOAD_STATUSES.has(item.status) || ACTIVE_ANALYSIS_STATUSES.has(item.analysisStatus))) {
        onProfilesChanged?.();
      }
    }, 900, err => setFormError(err.message));
  }, [activeCount, request, onProfilesChanged]);

  // Fetch full analysis JSON whenever a completed-analysis item is selected or finishes analyzing
  const selectedAnalysisStamp = selectedItem?.styleSummary?.analyzedAt || 0;
  useEffect(() => {
    if (!selectedItem?.id || !selectedItem.hasAnalysis || ACTIVE_ANALYSIS_STATUSES.has(selectedItem.analysisStatus)) return undefined;
    const cached = analysisMap[selectedItem.id];
    if (cached && (cached.analyzedAt || 0) === selectedAnalysisStamp) return undefined;
    const controller = new AbortController();
    request(`/api/douyin/downloads/${selectedItem.id}/analysis`, null, controller.signal)
      .then(res => {
        if (!controller.signal.aborted && res?.analysis) {
          setAnalysisMap(prev => ({...prev, [selectedItem.id]: res.analysis}));
          onProfilesChanged?.();
        }
      })
      .catch(err => { if (!controller.signal.aborted) setFormError(err.message); });
    return () => controller.abort();
  }, [selectedItem?.id, selectedItem?.hasAnalysis, selectedItem?.analysisStatus, selectedAnalysisStamp, analysisMap, request, onProfilesChanged]);

  // Reset keyframe highlight and polish editors when switching selected video
  useEffect(() => {
    setActiveKfIndex(null);
    setEditingDraft(null);
    setRefineOpen(false);
    setRefinePrompt('');
    setPolishError('');
    setPolishNotice('');
  }, [selectedItem?.id]);

  // Focus composer on mount when opened as a standalone workspace view.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleStartDownload(event) {
    event?.preventDefault();
    if (!inputText.trim() || submitting) return;
    setSubmitting(true);
    setFormError('');
    try {
      const created = await request('/api/douyin/downloads', {input: inputText.trim()});
      setItems(prev => [created, ...prev.filter(i => i.id !== created.id)]);
      setSelectedId(created.id);
      setInputText('');
    } catch (err) {
      setFormError(err.message || '启动下载失败。');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAnalyze(itemId, measureOnly = false) {
    if (!itemId || analyzingTrigger || (!measureOnly && !selectedModel)) return;
    setAnalyzingTrigger(true);
    setFormError('');
    try {
      const updated = measureOnly
        ? (await request(`/api/douyin/downloads/${itemId}/evidence`, {})).item
        : await request(`/api/douyin/downloads/${itemId}/analyze`, {modelId: selectedModel});
      setItems(prev => prev.map(i => (i.id === updated.id ? updated : i)));
      setAnalysisMap(prev => {
        const copy = {...prev};
        delete copy[itemId];
        return copy;
      });
    } catch (err) {
      setFormError(err.message || '启动深度拆解失败。');
    } finally {
      setAnalyzingTrigger(false);
    }
  }

  async function handleRetry(itemId) {
    setFormError('');
    try {
      const updated = await request(`/api/douyin/downloads/${itemId}/retry`, {});
      setItems(prev => prev.map(i => (i.id === updated.id ? updated : i)));
      setSelectedId(updated.id);
    } catch (err) {
      setFormError(err.message || '重试失败。');
    }
  }

  async function handleCancel(itemId) {
    setFormError('');
    try {
      const updated = await request(`/api/douyin/downloads/${itemId}/cancel`, {});
      setItems(prev => prev.map(i => (i.id === updated.id ? updated : i)));
    } catch (err) {
      setFormError(err.message || '取消失败。');
    }
  }

  async function handleDelete() {
    if (!deleteTarget || deleting) return;
    const itemId = deleteTarget.id;
    setDeleting(true);
    setDeleteError('');
    try {
      await request(`/api/douyin/downloads/${itemId}`, null, undefined, 'DELETE');
      try { localStorage.removeItem(rewriteKey(itemId)); } catch {}
      setDeleteTarget(null);
      setItems(prev => prev.filter(i => i.id !== itemId));
      setSelectedId(prev => prev === itemId ? null : prev);
      setAnalysisMap(prev => {
        const copy = {...prev};
        delete copy[itemId];
        return copy;
      });
      onProfilesChanged?.();
    } catch (err) {
      setDeleteError(err.message || '删除失败，请重试。');
    } finally {
      setDeleting(false);
    }
  }

  async function handleCopyPath(item) {
    if (!item?.filePath) return;
    try {
      await navigator.clipboard.writeText(item.filePath);
    } catch {
      const input = document.createElement('input');
      input.value = item.filePath;
      document.body.appendChild(input);
      input.select();
      try {
        if (!document.execCommand('copy')) throw new Error();
      } catch {
        setFormError('无法复制路径，请检查浏览器的剪贴板权限。');
        return;
      } finally {
        input.remove();
      }
    }
    setCopiedPathId(item.id);
    setTimeout(() => setCopiedPathId(prev => (prev === item.id ? null : prev)), 2000);
  }

  function handleSeekToKeyframe(kf) {
    setActiveKfIndex(kf.index);
    const el = videoRef.current;
    if (!el) return;
    try {
      el.currentTime = kf.time;
      el.play().catch(() => {});
    } catch {}
  }

  function setCorrection(draft) {
    setCorrections(prev => ({...prev, [selectedItem.id]: draft}));
  }

  async function handleSaveManualEdit(correction) {
    if (!selectedItem || (!editingDraft && !correction) || savingEdit) return;
    const currentBp = analysisMap[selectedItem.id];
    setSavingEdit(true);
    setPolishError('');
    setPolishNotice('');
    try {
      const payload = correction || serializeEditableDraft(editingDraft, currentBp);
      const res = await request(`/api/douyin/downloads/${selectedItem.id}/analysis`, payload);
      if (res?.item) {
        setItems(prev => prev.map(i => (i.id === res.item.id ? res.item : i)));
      }
      if (res?.analysis) {
        setAnalysisMap(prev => ({...prev, [selectedItem.id]: res.analysis}));
      }
      if (correction) setCorrection(null);
      else setEditingDraft(null);
      setPolishNotice('修改已保存');
      onProfilesChanged?.();
    } catch (err) {
      setPolishError(err.message || '保存失败，请重试。');
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleRefineSection(event) {
    event?.preventDefault();
    if (!selectedItem || !refinePrompt.trim() || refining || !selectedModel) return;
    setRefining(true);
    setPolishError('');
    setPolishNotice('');
    try {
      const res = await request(`/api/douyin/downloads/${selectedItem.id}/analysis/refine`, {
        section: activeTab,
        instruction: refinePrompt.trim(),
        modelId: selectedModel,
      });
      if (res?.item) {
        setItems(prev => prev.map(i => (i.id === res.item.id ? res.item : i)));
      }
      if (res?.analysis) {
        setAnalysisMap(prev => ({...prev, [selectedItem.id]: res.analysis}));
      }
      setRefinePrompt('');
      setRefineOpen(false);
      setPolishNotice(`已按要求微调「${TAB_DEFS.find(t => t.id === activeTab)?.label || '当前模块'}」`);
      onProfilesChanged?.();
    } catch (err) {
      setPolishError(err.message || 'AI 微调未完成，请重试。');
    } finally {
      setRefining(false);
    }
  }

  const analysis = selectedItem ? analysisMap[selectedItem.id] : null;
  const correction = corrections[selectedItem?.id];
  const perSegment = analysis?.analysisVersion >= 3;
  const isDownloading = selectedItem && ACTIVE_DOWNLOAD_STATUSES.has(selectedItem.status);
  const isAnalyzing = selectedItem && ACTIVE_ANALYSIS_STATUSES.has(selectedItem.analysisStatus);
  const showBlueprintSkeleton = useMinSkeleton(
    Boolean(selectedItem?.hasAnalysis && !isAnalyzing && !analysis && !formError)
  );
  const activeTabLabel = TAB_DEFS.find(t => t.id === activeTab)?.label || '当前模块';

  return <section className="wb-workspace wb-page wb-ref-workspace" aria-labelledby="douyin-tool-title">
      <h2 id="douyin-tool-title" className="sr-only">参考片库</h2>
      {showLibrarySkeleton && !formError ? (
        <ReferenceSkeleton/>
      ) : <>
      <form className="wb-dy-composer" onSubmit={handleStartDownload}>
        <label className="sr-only" htmlFor="douyin-link-input">抖音分享文案或链接</label>
        <div className="wb-dy-input-row">
          <div className="wb-dy-input-box">
            <input
              id="douyin-link-input"
              ref={inputRef}
              type="text"
              autoComplete="off"
              spellCheck={false}
              className="wb-dy-input"
              placeholder="粘贴抖音分享文案或视频链接"
              value={inputText}
              onChange={event => {
                setInputText(event.target.value.replace(/[\r\n]+/g, ' '));
                if (formError) setFormError('');
              }}
              onPaste={event => {
                const pasted = event.clipboardData?.getData('text');
                if (pasted && /[\r\n]/.test(pasted)) {
                  event.preventDefault();
                  const el = event.currentTarget;
                  const normalized = pasted.replace(/\s+/g, ' ');
                  const start = el.selectionStart ?? inputText.length;
                  const end = el.selectionEnd ?? inputText.length;
                  setInputText(inputText.slice(0, start) + normalized + inputText.slice(end));
                  if (formError) setFormError('');
                }
              }}
              onKeyDown={event => {
                if (event.key === 'Escape' && inputText) {
                  setInputText('');
                  setFormError('');
                }
              }}
            />
            {inputText && (
              <button
                type="button"
                className="wb-dy-clear"
                aria-label="清空输入"
                onClick={() => {
                  setInputText('');
                  setFormError('');
                  inputRef.current?.focus();
                }}
              >
                <Icon name="close" size={14}/>
              </button>
            )}
          </div>
          <button
            type="submit"
            className="primary wb-dy-submit"
            disabled={submitting || !inputText.trim()}
          >
            {submitting ? '正在提交…' : '导入参考片'}
          </button>
        </div>
        {engineInfo && !engineInfo.ready && <div className="wb-inline-alert" role="alert">
          {engineInfo.chromeAvailable ? '缺少 Node.js' : '缺少本机 Chrome'}
        </div>}
        {detectedUrl && detectedUrl !== inputText.trim() && <div className="wb-dy-input-meta">
          <span className="wb-dy-detected">已识别 <code className="wb-mono">{detectedUrl}</code></span>
        </div>}
        {formError && <div className="wb-inline-alert" role="alert"><span>{formError}</span></div>}
      </form>

      {!items.length ? (
        <div className="wb-dy-empty-detail">
          <Icon name="library" size={38}/>
          <strong>{engineInfo ? '还没有参考片' : '片库暂不可用'}</strong>
        </div>
      ) : <div className="wb-dy-body">
        <section className="wb-dy-list-pane" aria-label="参考片列表">
          <div className="wb-dy-pane-head">
            <span>参考片（{items.length}）</span>
            {activeCount > 0 && <span className="wb-dy-active-pill">{activeCount} 个处理中</span>}
          </div>
          <div className="wb-dy-list">
            {items.map(item => {
              const meta = statusMeta(item);
              const isSelected = selectedItem?.id === item.id;
              const isBusy = ACTIVE_DOWNLOAD_STATUSES.has(item.status) || ACTIVE_ANALYSIS_STATUSES.has(item.analysisStatus);
              const pal = item.styleSummary?.palette;
              const swatchColors = pal ? [pal.bg, pal.body, pal.paper, pal.accent].filter(Boolean) : [];
              return <div
                key={item.id}
                className={`wb-dy-row${isSelected ? ' is-selected' : ''}`}
                onClick={() => setSelectedId(item.id)}
                role="button"
                tabIndex={0}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(item.id); } }}
              >
                <div className="wb-dy-row-copy">
                  <div className="wb-dy-row-top">
                    <span className={`wb-dy-badge tone-${meta.tone}`}>{meta.label}</span>
                    <span className="wb-mono wb-muted">
                      {item.duration ? formatDuration(item.duration) : ''}
                      {item.width && item.height ? ` · ${item.width}×${item.height}` : ''}
                    </span>
                  </div>
                  <strong className="wb-dy-row-title">
                    {item.styleSummary?.name || item.title || `抖音视频 ${item.videoId || ''}`}
                  </strong>
                  <div className="wb-dy-row-sub">
                    {(item.author || item.videoId) && <span>{item.author || `ID ${item.videoId}`}</span>}
                    {swatchColors.length > 0 ? <span className="wb-dy-mini-swatches" aria-label="已提取色板">
                      {swatchColors.map((hex, i) => <i key={i} style={{background: hex}} title={hex}/>)}
                    </span> : item.sizeBytes ? <span className="wb-mono">{formatBytes(item.sizeBytes)}</span> : null}
                  </div>
                  {item.usage?.latest && <div className="vf-ref-cost">本次拆解 {duration(item.usage.latest.elapsed)}</div>}
                  {isBusy && <div className="wb-dy-progress-track">
                    <div
                      className="wb-dy-progress-fill"
                      style={{width: `${Math.max(8, Math.min(100, ACTIVE_ANALYSIS_STATUSES.has(item.analysisStatus) ? (item.analysisProgress || 10) : (item.progress || 8)))}%`}}
                    />
                  </div>}
                </div>
              </div>;
            })}
          </div>
        </section>

        {/* Right Workspace: Direct Video Player Window + Deep Deconstruction Studio */}
        <section className="wb-dy-detail-pane" aria-label="视频播放与深度拆解">
          {selectedItem ? <>
            <div className="wb-dy-stage">
            {/* Direct video playback window (no cover poster obscuring frame) */}
            {selectedItem.status === 'completed' && selectedItem.videoUrl ? <div className="wb-dy-monitor wb-dy-monitor-player"
              style={selectedItem.width && selectedItem.height ? {
                aspectRatio: `${selectedItem.width} / ${selectedItem.height}`,
                width: `min(100%, calc((100dvh - 245px) * ${selectedItem.width / selectedItem.height}))`,
              } : undefined}>
              <video
                key={selectedItem.id}
                ref={videoRef}
                src={selectedItem.videoUrl}
                controls
                playsInline
                preload="auto"
              />
            </div> : isDownloading ? <div className="wb-dy-monitor is-status">
              <div className="wb-dy-monitor-status">
                <strong>{selectedItem.stageText || '正在下载…'}</strong>
                <div className="wb-dy-progress-track is-large">
                  <div className="wb-dy-progress-fill" style={{width: `${Math.max(8, Math.min(100, selectedItem.progress || 0))}%`}}/>
                </div>
                <span className="wb-mono">
                  {Math.round(selectedItem.progress || 0)}%
                  {selectedItem.downloadedBytes ? ` · ${formatBytes(selectedItem.downloadedBytes)}` : ''}
                  {selectedItem.totalBytes ? ` / ${formatBytes(selectedItem.totalBytes)}` : ''}
                </span>
                <button type="button" className="secondary" onClick={() => handleCancel(selectedItem.id)}>取消下载</button>
              </div>
            </div> : <div className="wb-dy-monitor is-error">
              <div className="wb-dy-monitor-status">
                <strong>{selectedItem.blocked ? '抖音公开页触发了人机验证' : (selectedItem.status === 'cancelled' ? '下载已取消' : '下载未完成')}</strong>
                <p>{selectedItem.error || '请检查链接是否公开可访问后重试。'}</p>
                <div className="wb-dy-error-actions">
                  <button type="button" className="primary" onClick={() => handleRetry(selectedItem.id)}>重新下载</button>
                  {(selectedItem.canonicalUrl || selectedItem.sourceUrl) && <a
                    className="secondary wb-dy-action-link"
                    href={selectedItem.canonicalUrl || selectedItem.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    在浏览器查看
                  </a>}
                </div>
              </div>
            </div>}

            </div>
            <div className="wb-dy-detail-scroll">
            {/* Compact Info & Primary Action Bar */}
            <div className="wb-dy-summary-bar">
              <div className="wb-dy-summary-copy">
                <h3>{selectedItem.title || '抖音参考视频'}</h3>
                <UsageLink item={selectedItem} reference>参考片用量 · {duration(selectedItem.usage?.elapsed)}</UsageLink>
                <div className="wb-dy-specs-line wb-mono">
                  {selectedItem.author && <span>{selectedItem.author}</span>}
                  {selectedItem.width && selectedItem.height ? <span>{selectedItem.width}×{selectedItem.height}</span> : null}
                  {selectedItem.codec ? <span>{selectedItem.codec.toUpperCase()}</span> : null}
                  {selectedItem.duration > 0 && <span>{formatDuration(selectedItem.duration)}</span>}
                  {selectedItem.sizeBytes > 0 && <span>{formatBytes(selectedItem.sizeBytes)}</span>}
                </div>
              </div>
              <div className="wb-dy-detail-actions">
                {selectedItem.status === 'completed' && <label className="wb-dy-model-select">
                  <span>拆解模型</span>
                  <Select className="workbench-select" classNames={selectClassNames}
                    aria-label="拆解模型" value={selectedModel || undefined}
                    disabled={isAnalyzing || analyzingTrigger || !visibleModels.length}
                    placeholder="请选择模型" onChange={setAnalysisModel}
                    options={visibleModels.map(model => ({value: model, label: model}))}/>
                </label>}
                {selectedItem.status === 'completed' &&
                  <button type="button" className="text-button" onClick={onOpenSettings}>配置拆解模型</button>}
                {selectedItem.status === 'completed' && selectedItem.styleSummary?.usable && <button
                  type="button"
                  className="primary"
                  onClick={() => onUseReference?.(selectedItem.id, selectedItem.styleSummary)}
                >
                  使用此风格
                </button>}
                {selectedItem.hasAnalysis && !selectedItem.styleSummary?.usable &&
                  <p className="wb-muted-copy">缺少画面拆解。请选用支持图片输入的模型重新拆解。</p>}
                {selectedItem.status === 'completed' && <button
                  type="button"
                  className={selectedItem.hasAnalysis ? 'secondary' : 'primary'}
                  disabled={isAnalyzing || analyzingTrigger || !selectedModel || !!correction || savingEdit}
                  onClick={() => handleAnalyze(selectedItem.id)}
                >
                  {isAnalyzing ? `拆解中 ${Math.round(selectedItem.analysisProgress || 0)}%…`
                    : selectedItem.hasAnalysis ? '重新拆解' : '拆解参考片'}
                </button>}
                {selectedItem.videoUrl && <a
                  className="secondary wb-dy-action-link"
                  href={`${selectedItem.videoUrl}?download=1`}
                  download={selectedItem.downloadFilename}
                >
                  保存 MP4
                </a>}
                {selectedItem.filePath && <button type="button" className="secondary" onClick={() => handleCopyPath(selectedItem)}>
                  {copiedPathId === selectedItem.id ? '已复制' : '复制路径'}
                </button>}
                <button type="button" className="secondary wb-dy-delete-btn" disabled={isDownloading || isAnalyzing} onClick={() => {setDeleteError(''); setDeleteTarget(selectedItem);}}>
                  删除
                </button>
              </div>
            </div>

            {/* Deep Deconstruction & Style Replication Blueprint Panel */}
            {selectedItem.status === 'completed' && <div className="wb-ref-studio">
              {isAnalyzing ? <div className="wb-ref-progress-card">
                <div className="wb-ref-progress-head">
                  <strong>正在分析画面和口播…</strong>
                  <span className="wb-mono">{Math.round(selectedItem.analysisProgress || 10)}%</span>
                </div>
                <div className="wb-dy-progress-track">
                  <div className="wb-dy-progress-fill is-leaf" style={{width: `${Math.max(10, Math.min(100, selectedItem.analysisProgress || 10))}%`}}/>
                </div>
                <p className="wb-muted-copy">{selectedItem.analysisStageText || '正在抽取关键帧、采样色板并解析剪辑节奏…'}</p>
              </div> : selectedItem.analysisStatus === 'failed' && !selectedItem.hasAnalysis ? <div className="wb-inline-alert" role="alert">
                <span>拆解未完成：{selectedItem.analysisError || '请检查模型设置后重试。'}</span>
              </div> : showBlueprintSkeleton ? <div className="wb-skel-stage wb-skel-card" style={{padding: 18}}>
                <SkeletonLines rows={6} label="正在读取拆解结果…"/>
              </div> : analysis ? <div className="wb-ref-blueprint">
                {selectedItem.analysisStatus === 'failed' && <p className="inline-error" role="alert">
                  本次分析未完成，仍显示原有拆解。{selectedItem.analysisError}
                </p>}
                {/* Identity banner + Tabs + Polish Controls */}
                <div className="wb-ref-bp-head">
                  <div className="wb-ref-bp-head-copy">
                    <span className="wb-ref-kicker">
                      {['参考片风格', analysis.analysisMode === 'multimodal' ? '关键帧分析' : '节奏与配色分析', analysis.modelUsed].filter(Boolean).join(' · ')}
                    </span>
                    <h4>{analysis.identity?.name}</h4>
                    <p className="wb-ref-tagline">{analysis.identity?.tagline}</p>
                  </div>
                  {polishNotice && !editingDraft && !refineOpen && (
                    <span className="wb-save-ok wb-ref-polish-ok" role="status">{polishNotice}</span>
                  )}
                </div>

                <div className="wb-ref-tabs-bar">
                  <div className="wb-ref-tabs" role="tablist" aria-label="拆解维度">
                    {TAB_DEFS.map(tab => <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === tab.id}
                      disabled={refining || savingEdit || (tab.id === 'evidence' && !!editingDraft) || (tab.id !== 'evidence' && !!correction)}
                      className={`wb-ref-tab${activeTab === tab.id ? ' is-active' : ''}`}
                      onClick={() => { setActiveTab(tab.id); setRefineOpen(false); setPolishError(''); setPolishNotice(''); }}
                    >
                      {tab.label}
                    </button>)}
                  </div>

                  {activeTab !== 'evidence' && <div className="wb-ref-polish-actions">
                    {editingDraft ? <>
                      <button
                        type="button"
                        className="secondary wb-btn-sm"
                        disabled={savingEdit}
                        onClick={() => { setEditingDraft(null); setPolishError(''); }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="primary wb-btn-sm"
                        disabled={savingEdit}
                        onClick={() => handleSaveManualEdit()}
                      >
                        {savingEdit ? '保存中…' : '保存修改'}
                      </button>
                    </> : <>
                      <button
                        type="button"
                        className="secondary wb-btn-sm"
                        disabled={refining}
                        onClick={() => {
                          setRefineOpen(false);
                          setPolishError('');
                          setPolishNotice('');
                          setEditingDraft(makeEditableDraft(analysis));
                        }}
                      >
                        手动编辑
                      </button>
                      <button
                        type="button"
                        className={`secondary wb-btn-sm${refineOpen ? ' is-toggled' : ''}`}
                        aria-pressed={refineOpen}
                        disabled={refining}
                        onClick={() => {
                          setRefineOpen(prev => !prev);
                          setPolishError('');
                          setPolishNotice('');
                        }}
                      >
                        AI 微调
                      </button>
                    </>}
                  </div>}
                </div>

                {refineOpen && !editingDraft && (
                  <form className="wb-ref-refine-box" onSubmit={handleRefineSection}>
                    <div className="wb-ref-refine-row">
                      <input
                        type="text"
                        className="wb-ref-refine-input"
                        aria-label={`微调${activeTabLabel}`}
                        autoFocus
                        disabled={refining}
                        value={refinePrompt}
                        onChange={e => { setRefinePrompt(e.target.value); if (polishError) setPolishError(''); }}
                        placeholder={REFINE_PLACEHOLDERS[activeTab]}
                      />
                      <button
                        type="button"
                        className="secondary wb-btn-sm"
                        disabled={refining}
                        onClick={() => { setRefineOpen(false); setPolishError(''); }}
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        className="primary wb-btn-sm"
                        disabled={refining || !refinePrompt.trim() || !selectedModel}
                      >
                        {refining ? '微调中…' : '执行微调'}
                      </button>
                    </div>
                  </form>
                )}

                {polishError && <div className="wb-inline-alert" role="alert"><span>{polishError}</span></div>}

                {activeTab === 'evidence' && <ReferenceEvidence key={selectedItem.id} evidence={analysis.evidence}
                  videoRef={videoRef} busy={savingEdit || analyzingTrigger} draft={correction} onDraft={setCorrection}
                  onMeasure={() => handleAnalyze(selectedItem.id, true)} onSave={handleSaveManualEdit}/>}

                {activeTab === 'overview' && (editingDraft ? <div className="wb-ref-tab-body wb-ref-edit-form">
                  <div className="wb-ref-two-col">
                    <label className="wb-field">
                      <span>风格名称</span>
                      <input
                        type="text"
                        maxLength={36}
                        value={editingDraft.identity.name}
                        onChange={e => setEditingDraft(d => ({...d, identity: {...d.identity, name: e.target.value}}))}
                      />
                    </label>
                    <label className="wb-field">
                      <span>表达人设</span>
                      <input
                        type="text"
                        maxLength={160}
                        value={editingDraft.identity.creatorPersona}
                        onChange={e => setEditingDraft(d => ({...d, identity: {...d.identity, creatorPersona: e.target.value}}))}
                      />
                    </label>
                  </div>

                  <label className="wb-field">
                    <span>核心气质定位</span>
                    <input
                      type="text"
                      maxLength={120}
                      value={editingDraft.identity.tagline}
                      onChange={e => setEditingDraft(d => ({...d, identity: {...d.identity, tagline: e.target.value}}))}
                    />
                  </label>

                  <div className="wb-ref-edit-selects">
                    <label className="wb-field">
                      <span>背景基调</span>
                      <Select
                        className="workbench-select"
                        classNames={selectClassNames}
                        aria-label="背景基调"
                        value={editingDraft.visualSystem.mode}
                        onChange={val => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, mode: val}}))}
                        options={Object.entries(MODE_LABELS).map(([value, label]) => ({value, label}))}
                      />
                    </label>
                    <label className="wb-field">
                      <span>画面材质</span>
                      <Select
                        className="workbench-select"
                        classNames={selectClassNames}
                        aria-label="画面材质"
                        value={editingDraft.visualSystem.finish}
                        onChange={val => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, finish: val}}))}
                        options={Object.entries(FINISH_LABELS).map(([value, label]) => ({value, label}))}
                      />
                    </label>
                    {!perSegment && <label className="wb-field">
                      <span>视觉载体架构</span>
                      <Select
                        className="workbench-select"
                        classNames={selectClassNames}
                        aria-label="视觉载体架构"
                        value={editingDraft.visualSystem.family}
                        onChange={val => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, family: val}}))}
                        options={Object.entries(drawingLabels).filter(([value]) => value !== 'original').map(([value, label]) => ({value, label}))}
                      />
                    </label>}
                    <label className="wb-field">
                      <span>镜内动效方式</span>
                      <Select
                        className="workbench-select"
                        classNames={selectClassNames}
                        aria-label="镜内动效方式"
                        value={editingDraft.visualSystem.motion}
                        onChange={val => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, motion: val}}))}
                        options={Object.entries(MOTION_LABELS).map(([value, label]) => ({value, label}))}
                      />
                    </label>
                    <label className="wb-field">
                      <span>标题字体</span>
                      <Select
                        className="workbench-select"
                        classNames={selectClassNames}
                        aria-label="标题字体"
                        value={editingDraft.visualSystem.titleFont}
                        onChange={val => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, titleFont: val}}))}
                        options={Object.entries(FONT_LABELS).map(([value, label]) => ({value, label}))}
                      />
                    </label>
                    <label className="wb-field">
                      <span>字幕样式</span>
                      <Select
                        className="workbench-select"
                        classNames={selectClassNames}
                        aria-label="字幕样式"
                        value={editingDraft.visualSystem.captionVariant}
                        onChange={val => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, captionVariant: val}}))}
                        options={Object.entries(CAPTION_LABELS).map(([value, label]) => ({value, label}))}
                      />
                    </label>
                  </div>

                  <div className="wb-ref-section">
                    <div className="wb-ref-section-head"><span>画面配色</span></div>
                    <div className="wb-ref-palette-grid">
                      {PALETTE_SLOTS.map(slot => {
                        const rawHex = editingDraft.visualSystem.palette[slot.key] || '#222222';
                        const validPickerHex = /^#[0-9a-fA-F]{6}$/.test(rawHex) ? rawHex : '#222222';
                        return <div key={slot.key} className="wb-ref-swatch is-editable">
                          <input
                            type="color"
                            aria-label={`${slot.label}取色`}
                            className="wb-ref-color-picker"
                            value={validPickerHex}
                            onChange={e => setEditingDraft(d => ({
                              ...d,
                              visualSystem: {
                                ...d.visualSystem,
                                palette: {...d.visualSystem.palette, [slot.key]: e.target.value},
                              },
                            }))}
                          />
                          <div className="wb-ref-swatch-edit-meta">
                            <strong>{slot.label}</strong>
                            <input
                              type="text"
                              maxLength={7}
                              aria-label={`${slot.label}色值`}
                              className="wb-ref-hex-input wb-mono"
                              value={rawHex}
                              onChange={e => setEditingDraft(d => ({
                                ...d,
                                visualSystem: {
                                  ...d.visualSystem,
                                  palette: {...d.visualSystem.palette, [slot.key]: e.target.value},
                                },
                              }))}
                            />
                          </div>
                        </div>;
                      })}
                    </div>
                  </div>

                  <label className="wb-field">
                    <span>核心视觉载体描述</span>
                    <input
                      type="text"
                      maxLength={48}
                      value={editingDraft.visualSystem.motifStyle}
                      onChange={e => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, motifStyle: e.target.value}}))}
                    />
                  </label>

                  <label className="wb-field">
                    <span>构图重心与动效质感</span>
                    <textarea
                      rows={3}
                      maxLength={260}
                      value={editingDraft.visualSystem.visualNotes}
                      onChange={e => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, visualNotes: e.target.value}}))}
                    />
                  </label>

                  <label className="wb-field">
                    <span>静止纸纹强度 · {editingDraft.visualSystem.paperGrain == null ? '沿用画风' : Math.round(editingDraft.visualSystem.paperGrain * 100) + '%'}</span>
                    <input type="range" min="0" max="1" step="0.01" value={editingDraft.visualSystem.paperGrain ?? 0}
                      onChange={e => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem, paperGrain: Number(e.target.value)}}))}/>
                  </label>
                  {motionFields.map(([key, label]) => <label key={key} className="wb-field">
                    <span>{label}</span>
                    <textarea rows={3} maxLength={640} value={editingDraft.visualSystem.motionGuide[key] || ''}
                      onChange={e => setEditingDraft(d => ({...d, visualSystem: {...d.visualSystem,
                        motionGuide: {...d.visualSystem.motionGuide, [key]: e.target.value}}}))}/>
                  </label>)}
                  <label className="wb-field">
                    <span>画面设计要点（每行一条）</span>
                    <textarea
                      rows={4}
                      value={editingDraft.identity.checklistText}
                      onChange={e => setEditingDraft(d => ({...d, identity: {...d.identity, checklistText: e.target.value}}))}
                    />
                  </label>
                </div> : <div className="wb-ref-tab-body">
                  <div className="wb-ref-section-head">
                    <span>{analysis.evidence?.segments?.length
                      ? `${analysis.evidence.segments.length} 个片段 · ${analysis.evidence.rules?.length || 0} 条表现规则 · ${analysis.evidence.conflicts?.length || 0} 处冲突`
                      : '尚无逐段证据，可在本机补充'}</span>
                    <button className="text-button" type="button" disabled={refining || savingEdit}
                      onClick={() => {setRefineOpen(false); setActiveTab('evidence');}}>查看逐段证据</button>
                  </div>
                  <ReferenceMetrics telemetry={analysis.telemetry}/>

                  {/* 6-Color Palette Strip */}
                  <div className="wb-ref-section">
                    <div className="wb-ref-section-head">
                      <span>画面配色</span>
                      <span className="wb-mono wb-muted">
                        {[analysis.visualSystem?.mode && (analysis.visualSystem.mode === 'dark' ? '深色背景' : '浅色背景'),
                          FINISH_LABELS[analysis.visualSystem?.finish], FONT_LABELS[analysis.visualSystem?.typography?.titleFont],
                          CAPTION_LABELS[analysis.visualSystem?.captionStyle?.variant]].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                    <div className="wb-ref-palette-grid">
                      {PALETTE_SLOTS.map(slot => {
                        const hex = analysis.visualSystem?.palette?.[slot.key] || '#222222';
                        return <div key={slot.key} className="wb-ref-swatch">
                          <span className="wb-ref-swatch-chip" style={{background: hex}}/>
                          <div>
                            <strong>{slot.label}</strong>
                            <code className="wb-mono">{hex}</code>
                          </div>
                        </div>;
                      })}
                    </div>
                    {analysis.visualSystem?.visualNotes && <p className="wb-ref-note">{analysis.visualSystem.visualNotes}</p>}
                  </div>

                  {perSegment && <section className="wb-ref-section">
                    <div className="wb-ref-section-head"><span>Vibe Motion · 全片风格手册</span></div>
                    <div className="wb-ref-kf-strip">
                      {(analysis.telemetry?.keyframes || []).filter(kf => analysis.visualSystem?.sampleIndices?.includes(kf.index)).map(kf =>
                        <button key={kf.index} type="button" className="wb-ref-kf-btn" onClick={() => handleSeekToKeyframe(kf)}>
                          <img src={kf.url} alt="全片风格样帧" loading="lazy"/>
                          <span className="wb-mono">{formatDuration(kf.time)}</span>
                        </button>)}
                    </div>
                    <dl className="wb-evidence-notes">
                      {motionFields.map(([key, label]) => {
                        const value = analysis.visualSystem?.motionGuide?.[key];
                        return value && <div key={key}><dt>{label}</dt><dd>{value}</dd></div>;
                      })}
                    </dl>
                    {!analysis.visualSystem?.motionGuide?.parts && <p className="wb-ref-note">尚无部件拆解。可重新拆解参考片，或在编辑中补充。</p>}
                  </section>}

                  {(analysis.identity?.replicaChecklist?.length > 0 || analysis.identity?.creatorPersona) && <div className="wb-ref-section">
                    <div className="wb-ref-section-head">
                      <span>画面设计要点</span>
                      <span className="wb-muted">{analysis.identity?.creatorPersona}</span>
                    </div>
                    <ul className="wb-ref-checklist">
                      {(analysis.identity?.replicaChecklist || []).map((rule, idx) => <li key={idx}>
                        <span className="wb-mono">{String(idx + 1).padStart(2, '0')}</span>
                        <span>{rule}</span>
                      </li>)}
                    </ul>
                  </div>}
                </div>)}

                {activeTab === 'editing' && <div className="wb-ref-tab-body">
                  {/* Interactive Keyframe Scrubber */}
                  {(analysis.telemetry?.keyframes || []).length > 0 && <div className="wb-ref-section">
                    <div className="wb-ref-section-head">
                      <span>关键帧时间轴</span>
                      <span className="wb-mono wb-muted">共检测 {analysis.telemetry?.detectedCuts ?? 0} 个切镜点</span>
                    </div>
                    <div className="wb-ref-kf-strip">
                      {analysis.telemetry.keyframes.map(kf => <button
                        key={kf.index}
                        type="button"
                        className={`wb-ref-kf-btn${activeKfIndex === kf.index ? ' is-active' : ''}`}
                        onClick={() => handleSeekToKeyframe(kf)}
                        title={`跳转到 ${formatDuration(kf.time)}`}
                      >
                        <img src={kf.url} alt={`关键帧 ${formatDuration(kf.time)}`} loading="lazy"/>
                        <span className="wb-mono">{formatDuration(kf.time)}</span>
                      </button>)}
                    </div>
                  </div>}

                  {editingDraft ? <div className="wb-ref-edit-form">
                    <div className="wb-ref-two-col">
                      <label className="wb-field">
                        <span>0–5 秒开场钩子结构</span>
                        <textarea
                          rows={3}
                          maxLength={160}
                          value={editingDraft.editingGrammar.hookStructure}
                          onChange={e => setEditingDraft(d => ({...d, editingGrammar: {...d.editingGrammar, hookStructure: e.target.value}}))}
                        />
                      </label>
                      <label className="wb-field">
                        <span>节奏呼吸与切镜密度</span>
                        <textarea
                          rows={3}
                          maxLength={160}
                          value={editingDraft.editingGrammar.pacingSummary}
                          onChange={e => setEditingDraft(d => ({...d, editingGrammar: {...d.editingGrammar, pacingSummary: e.target.value}}))}
                        />
                      </label>
                      <label className="wb-field">
                        <span>动效曲线与入场质感</span>
                        <textarea
                          rows={3}
                          maxLength={140}
                          value={editingDraft.editingGrammar.motionLanguage}
                          onChange={e => setEditingDraft(d => ({...d, editingGrammar: {...d.editingGrammar, motionLanguage: e.target.value}}))}
                        />
                      </label>
                      <label className="wb-field">
                        <span>转场手法</span>
                        <textarea
                          rows={3}
                          maxLength={140}
                          value={editingDraft.editingGrammar.transitionStyle}
                          onChange={e => setEditingDraft(d => ({...d, editingGrammar: {...d.editingGrammar, transitionStyle: e.target.value}}))}
                        />
                      </label>
                    </div>

                    {!perSegment && <div className="wb-ref-two-col">
                      <label className="wb-field">
                        <span>建议最少镜数（4–10）</span>
                        <input
                          type="number"
                          min={4}
                          max={10}
                          value={editingDraft.editingGrammar.minScenes}
                          onChange={e => setEditingDraft(d => ({...d, editingGrammar: {...d.editingGrammar, minScenes: e.target.value}}))}
                        />
                      </label>
                      <label className="wb-field">
                        <span>建议最多镜数（4–10）</span>
                        <input
                          type="number"
                          min={4}
                          max={10}
                          value={editingDraft.editingGrammar.maxScenes}
                          onChange={e => setEditingDraft(d => ({...d, editingGrammar: {...d.editingGrammar, maxScenes: e.target.value}}))}
                        />
                      </label>
                    </div>}

                    <div className="wb-ref-section">
                      <div className="wb-ref-section-head">
                        <span>镜头原型分布</span>
                        {editingDraft.editingGrammar.shotTypes.length < 6 && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => setEditingDraft(d => ({
                              ...d,
                              editingGrammar: {
                                ...d.editingGrammar,
                                shotTypes: [...d.editingGrammar.shotTypes, {name: '', share: '', usage: ''}],
                              },
                            }))}
                          >
                            添加镜头原型
                          </button>
                        )}
                      </div>
                      <div className="wb-ref-shot-list">
                        {editingDraft.editingGrammar.shotTypes.map((shot, idx) => (
                          <div key={idx} className="wb-ref-shot-edit-row">
                            <div className="wb-ref-shot-edit-top">
                              <input
                                type="text"
                                placeholder="镜头名称"
                                maxLength={24}
                                value={shot.name}
                                onChange={e => setEditingDraft(d => {
                                  const next = [...d.editingGrammar.shotTypes];
                                  next[idx] = {...next[idx], name: e.target.value};
                                  return {...d, editingGrammar: {...d.editingGrammar, shotTypes: next}};
                                })}
                              />
                              <input
                                type="text"
                                placeholder="占比（如 30%）"
                                maxLength={16}
                                className="wb-mono"
                                value={shot.share}
                                onChange={e => setEditingDraft(d => {
                                  const next = [...d.editingGrammar.shotTypes];
                                  next[idx] = {...next[idx], share: e.target.value};
                                  return {...d, editingGrammar: {...d.editingGrammar, shotTypes: next}};
                                })}
                              />
                              <button
                                type="button"
                                className="text-button"
                                onClick={() => setEditingDraft(d => ({
                                  ...d,
                                  editingGrammar: {
                                    ...d.editingGrammar,
                                    shotTypes: d.editingGrammar.shotTypes.filter((_, i) => i !== idx),
                                  },
                                }))}
                              >
                                删除
                              </button>
                            </div>
                            <input
                              type="text"
                              placeholder="适用场景与视觉特征"
                              maxLength={100}
                              value={shot.usage}
                              onChange={e => setEditingDraft(d => {
                                const next = [...d.editingGrammar.shotTypes];
                                next[idx] = {...next[idx], usage: e.target.value};
                                return {...d, editingGrammar: {...d.editingGrammar, shotTypes: next}};
                              })}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  </div> : <>
                    <div className="wb-ref-two-col">
                      <div className="wb-ref-card">
                        <span>0–5 秒开场钩子结构</span>
                        <p>{analysis.editingGrammar?.hookStructure}</p>
                      </div>
                      <div className="wb-ref-card">
                        <span>节奏呼吸与切镜密度</span>
                        <p>{analysis.editingGrammar?.pacingSummary}</p>
                      </div>
                      <div className="wb-ref-card">
                        <span>动效曲线与入场质感</span>
                        <p>{analysis.editingGrammar?.motionLanguage}</p>
                      </div>
                      <div className="wb-ref-card">
                        <span>转场手法</span>
                        <p>{analysis.editingGrammar?.transitionStyle}</p>
                      </div>
                    </div>

                    {(analysis.editingGrammar?.shotTypes || []).length > 0 && <div className="wb-ref-section">
                      <div className="wb-ref-section-head">
                        <span>镜头原型分布</span>
                        <span className="wb-mono wb-muted">
                          {perSegment ? '按口播与片段节奏安排镜数' : `建议新片拆 ${(analysis.editingGrammar?.targetSceneCount || [6, 10]).join('–')} 镜`}
                        </span>
                      </div>
                      <div className="wb-ref-shot-list">
                        {analysis.editingGrammar.shotTypes.map((shot, idx) => <div key={idx} className="wb-ref-shot-row">
                          <div className="wb-ref-shot-title">
                            <strong>{shot.name}</strong>
                            {shot.share && <span className="wb-mono wb-dy-badge tone-done">{shot.share}</span>}
                          </div>
                          <p>{shot.usage}</p>
                        </div>)}
                      </div>
                    </div>}
                  </>}
                </div>}

                {activeTab === 'narration' && <div className="wb-ref-tab-body">
                  <NarrationRewrite key={selectedItem.id + analysis.transcriptId}
                    analysis={analysis} request={request} modelId={selectedModel}
                    disabled={refining || !!editingDraft || savingEdit} onOpenSettings={onOpenSettings}
                    onCreated={onCreated} usable={selectedItem.styleSummary?.usable}
                    onRefresh={() => loadAll().catch(err => setFormError(err.message))}
                    formatDuration={formatDuration} videoRef={videoRef} onSeek={time => handleSeekToKeyframe({time, index: null})}/>

                  {editingDraft ? <div className="wb-ref-edit-form">
                    <label className="wb-field">
                      <span>开场第一句 Hook 公式</span>
                      <textarea
                        rows={2}
                        maxLength={140}
                        value={editingDraft.narrationSystem.hookFormula}
                        onChange={e => setEditingDraft(d => ({...d, narrationSystem: {...d.narrationSystem, hookFormula: e.target.value}}))}
                      />
                    </label>
                    <div className="wb-ref-two-col">
                      <label className="wb-field">
                        <span>叙事结构（每行一阶段）</span>
                        <textarea
                          rows={4}
                          value={editingDraft.narrationSystem.arcText}
                          onChange={e => setEditingDraft(d => ({...d, narrationSystem: {...d.narrationSystem, arcText: e.target.value}}))}
                        />
                      </label>
                      <label className="wb-field">
                        <span>句式节奏与口语比例</span>
                        <textarea
                          rows={4}
                          maxLength={160}
                          value={editingDraft.narrationSystem.sentenceStyle}
                          onChange={e => setEditingDraft(d => ({...d, narrationSystem: {...d.narrationSystem, sentenceStyle: e.target.value}}))}
                        />
                      </label>
                    </div>
                    <div className="wb-ref-two-col">
                      <label className="wb-field">
                        <span>标志性表达习惯（每行一条）</span>
                        <textarea
                          rows={4}
                          value={editingDraft.narrationSystem.phrasesText}
                          onChange={e => setEditingDraft(d => ({...d, narrationSystem: {...d.narrationSystem, phrasesText: e.target.value}}))}
                        />
                      </label>
                      <label className="wb-field">
                        <span>避免使用的表达（每行一条）</span>
                        <textarea
                          rows={4}
                          value={editingDraft.narrationSystem.avoidText}
                          onChange={e => setEditingDraft(d => ({...d, narrationSystem: {...d.narrationSystem, avoidText: e.target.value}}))}
                        />
                      </label>
                    </div>
                  </div> : <>
                    <div className="wb-ref-card is-highlight">
                      <span>开场第一句 Hook 公式</span>
                      <p>{analysis.narrationSystem?.hookFormula}</p>
                    </div>

                    <div className="wb-ref-section">
                      <div className="wb-ref-section-head"><span>叙事结构</span></div>
                      <div className="wb-ref-arc">
                        {(analysis.narrationSystem?.narrativeArc || []).map((step, idx) => <span key={idx} className="wb-ref-arc-pill">
                          <em className="wb-mono">{idx + 1}</em> {step}
                        </span>)}
                      </div>
                    </div>

                    <div className="wb-ref-card">
                      <span>句式节奏与口语比例</span>
                      <p>{analysis.narrationSystem?.sentenceStyle}</p>
                    </div>

                    <div className="wb-ref-two-col">
                      <div className="wb-ref-card">
                        <span>标志性表达习惯</span>
                        <ul className="wb-ref-bullet">
                          {(analysis.narrationSystem?.signaturePhrases || []).map((p, i) => <li key={i}>{p}</li>)}
                        </ul>
                      </div>
                      <div className="wb-ref-card">
                        <span>避免使用的表达</span>
                        <ul className="wb-ref-bullet is-warn">
                          {(analysis.narrationSystem?.avoidPatterns || []).map((p, i) => <li key={i}>{p}</li>)}
                        </ul>
                      </div>
                    </div>
                  </>}
                </div>}

                {activeTab === 'contracts' && (editingDraft ? <div className="wb-ref-tab-body wb-ref-edit-form">
                  <label className="wb-field">
                    <span>口播提示词</span>
                    <textarea
                      rows={5}
                      maxLength={700}
                      value={editingDraft.contracts.scriptPromptBlock}
                      onChange={e => setEditingDraft(d => ({...d, contracts: {...d.contracts, scriptPromptBlock: e.target.value}}))}
                    />
                  </label>
                  <label className="wb-field">
                    <span>分镜提示词</span>
                    <textarea
                      rows={5}
                      maxLength={700}
                      value={editingDraft.contracts.storyboardPromptBlock}
                      onChange={e => setEditingDraft(d => ({...d, contracts: {...d.contracts, storyboardPromptBlock: e.target.value}}))}
                    />
                  </label>
                  <label className="wb-field">
                    <span>构图与动效</span>
                    <textarea
                      rows={5}
                      maxLength={600}
                      value={editingDraft.contracts.cinemaPromptBlock}
                      onChange={e => setEditingDraft(d => ({...d, contracts: {...d.contracts, cinemaPromptBlock: e.target.value}}))}
                    />
                  </label>
                </div> : <div className="wb-ref-tab-body">
                  <div className="wb-ref-card">
                    <span>口播提示词</span>
                    <p>{analysis.contracts?.scriptPromptBlock}</p>
                  </div>
                  <div className="wb-ref-card">
                    <span>分镜提示词</span>
                    <p>{analysis.contracts?.storyboardPromptBlock}</p>
                  </div>
                  <div className="wb-ref-card">
                    <span>构图与动效</span>
                    <p>{analysis.contracts?.cinemaPromptBlock}</p>
                  </div>
                </div>)}
              </div> : <div className="wb-ref-cta-box">
                <div>
                  <strong>拆解参考片风格</strong>
                  <p className="wb-muted-copy">
                    关键帧和音频将发送至配置的分析及转写服务，可能产生费用。
                  </p>
                </div>

              </div>}
            </div>}
            </div>
          </> : <div className="wb-dy-empty-detail">
            <Icon name="library" size={34}/>
            <strong>选择参考片</strong>
          </div>}
        </section>
      </div>}
      </>}
      <Modal title="删除参考片？" open={!!deleteTarget} okText="删除参考片" cancelText="取消"
        okButtonProps={{danger: true}} confirmLoading={deleting} onOk={handleDelete}
        cancelButtonProps={{disabled: deleting}} closable={!deleting} keyboard={!deleting}
        onCancel={() => { if (!deleting) setDeleteTarget(null); }}>
        <p>确定删除「{deleteTarget?.title || '这条参考片'}」吗？本机视频、拆解结果、改写草稿与账单记录将一并彻底清除，此操作无法撤销。</p>
        {deleteError && <p role="alert" className="inline-error">{deleteError}</p>}
      </Modal>
  </section>;
}
