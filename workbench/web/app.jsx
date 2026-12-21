import React, {Suspense, useCallback, useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ConfigProvider, Modal} from 'antd';
import {request, uploadFile} from './api';
const CompositionEditor = React.lazy(() => import('./composition-editor'));
import {Icon, SkeletonLines, WorkspaceSkeleton, selectTheme, useMinSkeleton} from './ui';
import {NewProjectWorkspace} from './new-project';
import {missingReference, referenceSelection} from './reference-evidence.mjs';
import {HistoryView} from './history';
import {ModelSettings} from './model-settings';
import {Review, PastStep} from './stage-router';
import {draftKey} from './script-review';
import {useJobs} from './use-jobs';
import {StageNav} from './workflow';
import {Delivery} from './delivery';
import {DouyinDownloader} from './douyin-downloader';
import {VideoStyleLibrary} from './video-styles';
import {BillContext, BillPage, UsageLink, UsagePage} from './usage';
import {TutorialRecorder} from './tutorial-recorder';
import './style.css';

const storageKey = 'video-factory.job.v1';
const sidebarStorageKey = 'video-factory.sidebar-collapsed.v1';
const jobStoragePrefixes = [
  'video-factory.draft.',
  'video-factory.prompt.',
  'video-factory.explainer.',
];

function purgeJobLocalStorage(id) {
  try {
    for (const prefix of jobStoragePrefixes) {
      localStorage.removeItem(prefix + id);
    }
  } catch {}
}

function parsePathname(pathname) {
  const clean = (pathname || '/').replace(/\/+$/, '') || '/';
  if (clean === '/references') return {view: 'reference'};
  if (clean === '/styles') return {view: 'styles'};
  if (clean === '/history') return {view: 'history'};
  if (clean === '/usage') return {view: 'usage', bill: null};
  const billMatch = clean.match(/^\/usage\/(job|reference)\/([a-zA-Z0-9_-]{1,64})$/);
  if (billMatch) {
    return {
      view: 'usage',
      bill: {category: billMatch[1], owner: billMatch[2], title: billMatch[2].slice(0, 8)},
    };
  }
  if (clean === '/create' || clean === '/studio') {
    return {view: 'project', jobId: null};
  }
  const studioMatch = clean.match(/^\/studio\/([a-zA-Z0-9_-]{1,64})$/);
  if (studioMatch) {
    return {view: 'project', jobId: studioMatch[1]};
  }
  return {view: 'project'};
}

function buildRoutePath(view, currentJobId, currentBill) {
  if (currentBill) return `/usage/${currentBill.category}/${currentBill.owner}`;
  if (view === 'reference') return '/references';
  if (view === 'styles') return '/styles';
  if (view === 'history') return '/history';
  if (view === 'usage') return '/usage';
  return currentJobId ? `/studio/${currentJobId}` : '/studio';
}

class WorkspaceBoundary extends React.Component {
  state = {failed: false};

  static getDerivedStateFromError() {
    return {failed: true};
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="wb-loading-workspace" role="alert">
      <div className="wb-working-card">
        <h2>工作区加载失败</h2>
        <p>请检查本机服务后刷新页面。已保存的项目仍可从任务历史打开。</p>
        <button type="button" className="secondary" onClick={() => location.reload()}>刷新页面</button>
      </div>
    </section>;
  }
}

function LogViewer({jobId}) {
  const [text, setText] = useState(null);
  const [error, setError] = useState('');
  const showSkeleton = useMinSkeleton(text === null && !error);
  useEffect(() => {
    setText(null);
    setError('');
    const controller = new AbortController();
    request(`/api/jobs/${jobId}/log`, null, controller.signal)
      .then(result => { if (!controller.signal.aborted) setText(result.text || ''); })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [jobId]);
  if (showSkeleton && !error) {
    return <div style={{padding: '10px 16px'}}><SkeletonLines rows={3} dark label="正在读取日志…"/></div>;
  }
  return <pre className="wb-log-pre">{error || text || '暂无日志。'}</pre>;
}

/* ============================================================================
   Main Application Shell
   ============================================================================ */
function App() {
  const [initialRoute] = useState(() => parsePathname(window.location.pathname));
  const {jobId, setJobId, setJob, jobs, setJobs, stageAverages, listState, offline, activeJob} = useJobs(
    storageKey,
    initialRoute.jobId,
  );
  const creating = !jobId;
  const [selectedShot, selectShot] = useState(null);
  const [url, setUrl] = useState('');
  const [sourceType, setSourceType] = useState('text');
  const [entry, setEntry] = useState('idea');
  const [idea, setIdea] = useState(() => sessionStorage.getItem('vidflow.idea') || '');
  const [movie, setMovie] = useState(null);
  const [audio, setAudio] = useState(null);
  const [ratio, setRatio] = useState('9:16');
  const [seconds, setSeconds] = useState(30);
  const [music, setMusic] = useState(false);
  const [sourceText, setSourceText] = useState('');
  const [scriptText, setScriptText] = useState('');
  const [scriptBrief, setScriptBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [profileError, setProfileError] = useState('');
  const [profilesLoading, setProfilesLoading] = useState(true);
  const profileRequest = useRef(null);
  const [pendingSource, setPendingSource] = useState(null);
  const [viewingStep, setViewingStep] = useState(null);
  const [chooseStyle, setChooseStyle] = useState(false);
  const [rewindTarget, setRewindTarget] = useState(null);
  const [activeView, setActiveView] = useState(() => initialRoute.view || 'project');
  const [bills, setBills] = useState(() => (initialRoute.bill ? [initialRoute.bill] : []));
  const routeInitRef = useRef(false);
  const popNavigationRef = useRef(false);
  const bill = bills.at(-1);
  const openBill = target => setBills(stack => [...stack, target]);
  const navView = bill ? 'usage' : activeView;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem(sidebarStorageKey) === '1'; } catch { return false; }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [tutorialCapturing, setTutorialCapturing] = useState(false);
  const [douyinActiveCount, setDouyinActiveCount] = useState(0);
  const [referenceProfiles, setReferenceProfiles] = useState([]);
  const [visual, setVisual] = useState({});
  const [sourceVisual, setSourceVisual] = useState({});

  const [moduleProviders, setModuleProviders] = useState({});
  const modelProvider = moduleProviders.script;
  const [modelId, setModelId] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState('high');

  useEffect(() => {
    if (!mobileNavOpen) return;
    const desktop = window.matchMedia('(min-width: 1081px)');
    const close = () => setMobileNavOpen(false);
    const escape = event => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', escape);
    desktop.addEventListener('change', close);
    return () => {
      window.removeEventListener('keydown', escape);
      desktop.removeEventListener('change', close);
    };
  }, [mobileNavOpen]);

  function toggleSidebar() {
    setSidebarCollapsed(prev => {
      const next = !prev;
      try { localStorage.setItem(sidebarStorageKey, next ? '1' : '0'); } catch {}
      return next;
    });
  }

  const loadReferenceProfiles = useCallback(() => {
    profileRequest.current?.abort();
    const controller = new AbortController();
    profileRequest.current = controller;
    setProfileError('');
    setProfilesLoading(true);
    request('/api/douyin/profiles', null, controller.signal).then(result => {
      if (!controller.signal.aborted) setReferenceProfiles(result.profiles || []);
    }).catch(err => {
      if (!controller.signal.aborted) setProfileError(err.message);
    }).finally(() => {
      if (!controller.signal.aborted) setProfilesLoading(false);
    });
  }, []);

  useEffect(() => {
    loadReferenceProfiles();
    return () => profileRequest.current?.abort();
  }, [loadReferenceProfiles]);

  useEffect(() => {
    if (activeJob?.modelId) {
      setModelId(activeJob.modelId);
      setReasoningEffort(activeJob.reasoningEffort || 'high');
    }
  }, [activeJob?.id]);

  useEffect(() => {
    if (listState !== 'ready') return;
    const known = new Set(jobs.map(item => item.id));
    if (activeJob?.id) known.add(activeJob.id);
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key) keys.push(key);
      }
      for (const key of keys) {
        const prefix = jobStoragePrefixes.find(p => key.startsWith(p));
        if (prefix && !known.has(key.slice(prefix.length))) {
          localStorage.removeItem(key);
        }
      }
      const savedActive = localStorage.getItem(storageKey);
      if (savedActive && !known.has(savedActive) && !activeJob) {
        localStorage.removeItem(storageKey);
      }
    } catch {}
  }, [listState, jobs, activeJob]);

  const providerVersion = useRef(0);
  const loadModuleProviders = useCallback(async () => {
    const generation = ++providerVersion.current;
    const entries = await Promise.all(['script', 'storyboard', 'reference', 'cover'].map(async module => {
      const config = await request(module === 'cover' ? '/api/cover-provider' : `/api/model-modules/${module}`);
      return [module, config];
    }));
    if (generation !== providerVersion.current) return;
    const providers = Object.fromEntries(entries);
    setModuleProviders(providers);
    if (providers.script.hasApiKey && !providers.script.models?.length) {
      const script = await request('/api/model-provider/models', {}).catch(() => null);
      if (!script || generation !== providerVersion.current) return;
      const [storyboard, reference] = await Promise.all(['storyboard', 'reference'].map(name =>
        request(`/api/model-modules/${name}`)));
      if (generation === providerVersion.current) setModuleProviders({...providers, script, storyboard, reference});
    }
  }, []);

  useEffect(() => {
    loadModuleProviders().catch(err => setError(err.message));
    return () => { providerVersion.current++; };
  }, [loadModuleProviders]);

  useEffect(() => {
    const visible = modelProvider?.visibleModels || [];
    if (visible.includes(modelId)) return;
    setModelId(modelProvider?.defaultModel && visible.includes(modelProvider.defaultModel)
      ? modelProvider.defaultModel : visible[0] || '');
  }, [modelProvider]);

  useEffect(() => {
    const onPopState = event => {
      popNavigationRef.current = true;
      const saved = event.state;
      if (saved && typeof saved === 'object' && saved.view) {
        setActiveView(saved.view);
        setBills(Array.isArray(saved.bills) ? saved.bills : []);
        const nextJobId = saved.jobId ?? null;
        setViewingStep(null);
        setChooseStyle(false);
        setLogOpen(false);
        setJobId(prev => {
          if (prev !== nextJobId) setJob(null);
          return nextJobId;
        });
        if (nextJobId) localStorage.setItem(storageKey, nextJobId);
        else localStorage.removeItem(storageKey);
        return;
      }
      const parsed = parsePathname(window.location.pathname);
      setActiveView(parsed.view || 'project');
      setBills(parsed.bill ? [parsed.bill] : []);
      if (parsed.jobId !== undefined) {
        setViewingStep(null);
        setChooseStyle(false);
        setLogOpen(false);
        setJobId(prev => {
          if (prev !== parsed.jobId) setJob(null);
          return parsed.jobId;
        });
        if (parsed.jobId) localStorage.setItem(storageKey, parsed.jobId);
        else localStorage.removeItem(storageKey);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [setJob, setJobId]);

  useEffect(() => {
    const targetPath = buildRoutePath(activeView, creating ? null : jobId, bill);
    const historyState = {view: activeView, jobId: creating ? null : jobId, bills};
    if (!routeInitRef.current) {
      routeInitRef.current = true;
      window.history.replaceState(historyState, '', targetPath);
      return;
    }
    if (popNavigationRef.current) {
      popNavigationRef.current = false;
      if (window.location.pathname !== targetPath) {
        window.history.replaceState(historyState, '', targetPath);
      }
      return;
    }
    if (window.location.pathname !== targetPath) {
      window.history.pushState(historyState, '', targetPath);
    } else {
      window.history.replaceState(historyState, '', targetPath);
    }
  }, [activeView, creating, jobId, bill, bills]);

  useEffect(() => {
    if (!bills.length) return;
    setBills(prev => {
      let changed = false;
      const next = prev.map(entry => {
        if (entry.title && entry.title !== entry.owner.slice(0, 8)) return entry;
        if (entry.category === 'job') {
          const match = jobs.find(j => j.id === entry.owner);
          const resolved = match?.draft?.title || match?.sourceTitle;
          if (resolved && resolved !== entry.title) {
            changed = true;
            return {...entry, title: resolved};
          }
        } else if (entry.category === 'reference') {
          const match = referenceProfiles.find(r => r.id === entry.owner);
          const resolved = match?.sourceTitle || match?.name;
          if (resolved && resolved !== entry.title) {
            changed = true;
            return {...entry, title: resolved};
          }
        }
        return entry;
      });
      return changed ? next : prev;
    });
  }, [bills.length, jobs, referenceProfiles]);

  useEffect(() => {
    const pending = activeJob?.status === 'review' && activeJob.productionMode !== 'composition';
    const title = activeJob?.draft?.title || activeJob?.sourceTitle;
    const pageTitle = bill ? '用量详情 · ' + bill.title : activeView === 'usage' ? '用量与耗时' : activeView === 'reference' ? '参考片库' : activeView === 'history' ? '任务历史'
      : activeView === 'styles' ? '风格库'
      : title ? (pending ? `待审核 · ${title}` : title) : creating ? '新建项目' : '加载项目';
    document.title = `${pageTitle} · VidFlow`;
  }, [activeJob, activeView, creating, bill]);

  const styleOptions = {profiles:referenceProfiles, profilesLoading, profileError, retryProfiles:loadReferenceProfiles};
  async function createProject(input = {}) {
    if (busy) return;
    if (!input.jobId && missingReference(input.prompt ? input : sourceVisual, referenceProfiles)) {
      setError('已选参考片暂不可用，请重试加载或重新选择风格。');
      return;
    }
    setBusy(true); setError('');
    let next;
    try {
      if (input.prompt || input.jobId) {
        next = await request('/api/projects', input);
      } else {
        const recording = entry === 'video';
        const voice = entry === 'audio';
        const mode = recording ? 'live_host' : voice ? 'uploaded_voice' : 'ai_voice';
        const text = entry === 'script' || sourceType === 'text';
        next = await request('/api/jobs', {
          sourceType: recording ? 'recording' : voice ? 'audio' : text ? 'text' : 'url', productionMode: mode,
          useScript: entry === 'script', deferStyle: true, autoRecognize: true,
          ...sourceVisual,
          scriptBrief: entry === 'article' ? scriptBrief : '',
          ...(recording || voice ? {} : text ? {text: entry === 'script' ? scriptText : sourceText} : {url}),
        });
        if (recording && movie) {
          next = await uploadFile(`/api/jobs/${next.id}/recording?version=${next.version}`, movie);
        } else if (voice && audio) {
          next = await uploadFile(`/api/jobs/${next.id}/voice-upload?version=${next.version}`, audio);
        }
      }
      selectJob(next.id);
      setJob(next);
      if (input.prompt) {
        setVisual({});
        setSeconds(30); setMusic(false); setRatio('9:16');
        setIdea(''); sessionStorage.removeItem('vidflow.idea');
      }
      if (!input.jobId && !input.prompt) {
        setSourceVisual({});
        if (entry === 'script') setScriptText('');
        if (entry === 'article') {setScriptBrief(''); setUrl(''); setSourceText('');}
        if (entry === 'video') setMovie(null);
        if (entry === 'audio') setAudio(null);
      }
    } catch (err) {
      if (next) { selectJob(next.id); setJob(next); }
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function onAction(action, details = {}, openStyle = false) {
    const targetJob = activeJob || (!creating && jobs.find(item => item.id === jobId));
    if (!targetJob) return;
    setBusy(true); setError('');
    try {
      const next = await request(`/api/jobs/${targetJob.id}/actions`, {action, version: targetJob.version, ...details});
      if (action === 'redo_visual_shot') selectShot({jobId: targetJob.id, index: details.sceneIndex});
      if (next.scenario) {
        const current = await request(`/api/jobs/${targetJob.id}`).catch(() => next);
        setJob(previous => previous?.id === current.id && previous.version > current.version ? previous : current);
      } else {
        setJob(previous => previous?.id === next.id && ['storyboard', 'preview', 'final'].includes(next.stage)
          ? {
            ...next,
            ...(next.timeline || !previous.timeline ? {} : {timeline: previous.timeline}),
            ...(next.storyboardText || !previous.storyboardText ? {} : {storyboardText: previous.storyboardText}),
            ...(next.styleSample || !previous.styleSample ? {} : {styleSample: previous.styleSample}),
            ...(next.visualStyleSelection || !previous.visualStyleSelection ? {} : {visualStyleSelection: previous.visualStyleSelection}),
          }
          : next);
      }
      setViewingStep(null);
      setChooseStyle(openStyle);
      if (next.status !== 'review' || next.stage !== 'script') localStorage.removeItem(draftKey(targetJob.id));
      return true;
    } catch (requestError) {
      setError(requestError.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function onHistoryAction(targetJob, action) {
    setBusy(true); setError('');
    try {
      const next = await request(`/api/jobs/${targetJob.id}/actions`, {action, version: targetJob.version});
      if (next.id === jobId) setJob(next);
      setJobs(previous => previous.map(item => item.id === next.id ? {...item, ...next} : item));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function onUploadVoice(file) {
    if (!activeJob) return false;
    setBusy(true); setError('');
    try {
      const next = await uploadFile(`/api/jobs/${activeJob.id}/voice-upload?version=${activeJob.version}`, file);
      setJob(previous => previous?.id === next.id && previous.version <= next.version ? next : previous);
      return true;
    } catch (requestError) {
      setError(requestError.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function deleteJob() {
    const targetJob = deleteTarget;
    if (!targetJob || busy) return;
    setBusy(true); setError(''); setDeleteError('');
    try {
      await request(`/api/jobs/${targetJob.id}`, null, undefined, 'DELETE');
      setJobs(previous => previous.filter(item => item.id !== targetJob.id));
      setBills(previous => previous.filter(b => !(b.category === 'job' && b.owner === targetJob.id)));
      setDeleteTarget(null);
      purgeJobLocalStorage(targetJob.id);
      if (targetJob.id === jobId) {
        localStorage.removeItem(storageKey);
        setJobId(null); setJob(null); setViewingStep(null); setChooseStyle(false); setUrl(''); setLogOpen(false);
      }
    } catch (requestError) {
      setDeleteError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function selectJob(id) {
    setViewingStep(null);
    setChooseStyle(false);
    setLogOpen(false);
    if (id !== jobId) setJob(null);
    setJobId(id || null);
    if (id) localStorage.setItem(storageKey, id);
    else localStorage.removeItem(storageKey);
    setActiveView('project');
    setMobileNavOpen(false);
    setError('');
  }

  function newVideo() {
    if (creating) { navigateView('project'); return; }
    selectJob(null);
  }

  function useLibraryStyle(choice) {
    if (entry === 'idea') setVisual(choice);
    else setSourceVisual(choice);
    newVideo();
  }

  function navigateView(view) {
    setBills([]);
    setActiveView(view);
    setMobileNavOpen(false);
    setError('');
  }

  const showWorkspaceSkeleton = useMinSkeleton(activeView === 'project' && !creating && !activeJob);
  const selectedJob = creating ? null : (activeJob || jobs.find(item => item.id === jobId));
  const composition = selectedJob?.productionMode === 'composition';
  const canScore = activeJob && !composition && (activeJob.status === 'completed' ||
    (activeJob.stage === 'preview' && activeJob.status === 'review'));
  const reviewCount = jobs.filter(item => item.status === 'review' && item.productionMode !== 'composition').length;
  const compactSidebar = sidebarCollapsed && !mobileNavOpen;
  const modelProps = {
    styleOptions,
    modelProvider: selectedJob?.stage === 'storyboard' ? (moduleProviders.storyboard || modelProvider) : modelProvider,
    modelId,
    setModelId,
    reasoningEffort,
    setReasoningEffort,
    openSettings: () => setModelSettingsOpen(selectedJob?.stage === 'storyboard' ? 'storyboard' : 'script'),
    openImageSettings: () => setModelSettingsOpen('cover'),
    openVoiceSettings: () => setModelSettingsOpen('voice'),
  };
  const selectCurrentShot = useCallback(index => {
    selectShot({jobId: selectedJob?.id, index});
  }, [selectedJob?.id]);
  const shotSelection = [
    selectedShot?.jobId === selectedJob?.id ? selectedShot?.index ?? 0 : 0,
    selectCurrentShot,
  ];

  return <div className={`wb-app-shell${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`}>
    {mobileNavOpen && <div className="wb-sidebar-scrim" onClick={() => setMobileNavOpen(false)} aria-hidden="true"/>}

    <aside className={`wb-sidebar${compactSidebar ? ' is-collapsed' : ''}${mobileNavOpen ? ' is-mobile-open' : ''}`} aria-label="工作台导航">
      <div className="wb-sidebar-head">
        {!compactSidebar && <div className="wb-brand">
          <span className="wb-brand-mark"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 4h4l6 16H8zM9 4h13l-2 4h-9.5zM12 11h6l-2 4h-2.5z"/></svg></span>
          <span className="wb-brand-name">VidFlow</span>
        </div>}
        <button
          type="button"
          className="wb-sidebar-toggle"
          onClick={mobileNavOpen ? () => setMobileNavOpen(false) : toggleSidebar}
          title={mobileNavOpen ? '关闭菜单栏' : compactSidebar ? '展开菜单栏' : '收起菜单栏'}
          aria-label={mobileNavOpen ? '关闭菜单栏' : compactSidebar ? '展开菜单栏' : '收起菜单栏'}
          aria-expanded={!compactSidebar}>
          <Icon name={mobileNavOpen ? 'close' : compactSidebar ? 'sidebarExpand' : 'sidebarCollapse'} size={17}/>
        </button>
      </div>

      <nav className="wb-sidebar-nav" aria-label="主菜单">
        <button
          type="button"
          className={`wb-nav-item${navView === 'project' ? ' is-active' : ''}`}
          aria-current={navView === 'project' ? 'page' : undefined}
          title="视频创作"
          onClick={() => navigateView('project')}>
          <Icon name="workspace" size={17}/>
          {!compactSidebar && <span className="wb-nav-label">视频创作</span>}
        </button>
        <button
          type="button"
          className={`wb-nav-item${navView === 'styles' ? ' is-active' : ''}`}
          aria-current={navView === 'styles' ? 'page' : undefined}
          title="风格库"
          onClick={() => navigateView('styles')}>
          <Icon name="palette" size={17}/>
          {!compactSidebar && <span className="wb-nav-label">风格库</span>}
        </button>
        <button
          type="button"
          className={`wb-nav-item${navView === 'reference' ? ' is-active' : ''}`}
          aria-current={navView === 'reference' ? 'page' : undefined}
          title="参考片库"
          onClick={() => navigateView('reference')}>
          <Icon name="library" size={17}/>
          {!compactSidebar && <span className="wb-nav-label">参考片库</span>}
          {douyinActiveCount > 0 && <span className="wb-nav-badge wb-mono">{douyinActiveCount}</span>}
        </button>
        <button
          type="button"
          className={`wb-nav-item${navView === 'history' ? ' is-active' : ''}`}
          aria-current={navView === 'history' ? 'page' : undefined}
          title="任务历史"
          onClick={() => navigateView('history')}>
          <Icon name="history" size={17}/>
          {!compactSidebar && <span className="wb-nav-label">任务历史</span>}
          {reviewCount > 0 && <span className="wb-nav-badge is-review wb-mono">{reviewCount}</span>}
        </button>
        <button type="button" className={`wb-nav-item${navView === 'usage' ? ' is-active' : ''}`}
          aria-current={navView === 'usage' ? 'page' : undefined} title="用量与耗时" onClick={() => navigateView('usage')}>
          <Icon name="usage" size={17}/>{!compactSidebar && <span className="wb-nav-label">用量与耗时</span>}
        </button>
      </nav>

      <div className="wb-sidebar-footer">
        <TutorialRecorder job={activeJob} view={bill ? 'usage' : activeView} settingsOpen={!!modelSettingsOpen} onCaptureChange={setTutorialCapturing}/>
        <button
          type="button"
          className="wb-nav-item"
          title="模型与服务设置"
          onClick={() => {
            setMobileNavOpen(false);
            setModelSettingsOpen(
              activeView === 'reference' ? 'reference'
                : selectedJob?.stage === 'storyboard' ? 'storyboard'
                  : selectedJob?.stage === 'voice' ? 'voice' : 'script'
            );
          }}>
          <Icon name="sliders" size={17}/>
          {!compactSidebar && <span className="wb-nav-label">模型与服务设置</span>}
        </button>
      </div>
    </aside>

    <BillContext.Provider value={openBill}>
    {/* Keep the source workspace mounted so returning preserves edits and report filters. */}
    <div className="wb-content-shell" style={bill ? {display:'none'} : undefined} inert={mobileNavOpen}>
      <header className="wb-topbar">
        <div className="wb-topbar-left">
          <button type="button" className="wb-mobile-menu-btn" aria-label="打开菜单" onClick={() => setMobileNavOpen(v => !v)}>
            <Icon name="menu" size={18}/>
          </button>

          {activeView === 'project' && <>
            <span className="wb-topbar-title">
              {selectedJob ? (selectedJob.draft?.title || selectedJob.sourceTitle || '正在读取来源…') : '新建项目'}
            </span>
            {selectedJob?.referenceProfile && !selectedJob.matchStyle && ['storyboard','preview','final'].includes(selectedJob.stage) &&
              selectedJob.storyboardPhase !== 'text_setup' &&
              <span className="wb-ref-active-badge" title={selectedJob.referenceProfile.reason || selectedJob.referenceProfile.tagline || ''}>
              {selectedJob.referenceProfile.kind === 'original' ? 'AI 原创' : selectedJob.referenceProfile.automatic ? 'AI 自动搭配' : selectedJob.referenceProfile.kind === 'preset' ? '风格' : '参考片'} · {selectedJob.referenceProfile.name}
            </span>}
          </>}

          {activeView === 'reference' && <>
            <span className="wb-topbar-title">参考片库</span>
            {referenceProfiles.length > 0 && <span className="wb-top-count-pill wb-mono">
              {referenceProfiles.filter(p => p.usable).length} 个可用风格
            </span>}
          </>}

          {activeView === 'usage' && <span className="wb-topbar-title">用量与耗时</span>}
          {activeView === 'history' && <span className="wb-topbar-title">任务历史</span>}
          {activeView === 'styles' && <span className="wb-topbar-title">风格库</span>}
        </div>

        {activeView === 'project' && !creating && <div className="wb-topbar-right">
          {canScore && <button type="button" className="secondary" disabled={busy}
            onClick={() => createProject({jobId: activeJob.id, version: activeJob.version})}>
            {busy ? '准备中…' : '编辑配乐'}</button>}
          {selectedJob && <UsageLink item={selectedJob}>用量</UsageLink>}
          <button type="button" className="wb-nav-create" disabled={busy} onClick={newVideo}>新建项目</button>
        </div>}
      </header>

      {activeView === 'project' && !creating && !composition && <StageNav
        job={selectedJob}
        sourceType={sourceType}
        viewing={viewingStep}
        onView={(id, isCurrent) => setViewingStep(isCurrent ? null : id)}
        onRetry={() => onAction('retry')}
        onResume={() => onAction('resume')}
        onPause={() => onAction('pause')}
        onCancel={() => onAction('cancel')}
        onToggleLog={() => setLogOpen(v => !v)}
        logOpen={logOpen}
        busy={busy}
        averages={stageAverages}
        chooseStyle={chooseStyle}
      />}

      {activeView === 'project' && logOpen && selectedJob && <section className="wb-log-drawer" aria-label="任务日志">
        <div className="wb-log-drawer-head">
          <strong>任务执行日志 · {selectedJob.id.slice(0, 8)}</strong>
          <button type="button" className="text-button" onClick={() => setLogOpen(false)}>收起日志</button>
        </div>
        <LogViewer jobId={selectedJob.id}/>
      </section>}

      {offline && <div className="wb-global-banner is-warn" role="status">
        正在重新连接本机服务…
      </div>}
      {error && (activeView === 'history' || (activeView === 'project' && !creating && !(activeJob?.scenario && activeJob?.stage === 'storyboard'))) && <div className="wb-global-banner is-error" role="alert">
        <span>{error}</span>
        <button type="button" className="text-button" onClick={() => setError('')}>关闭</button>
      </div>}

      <main className="wb-main">
        <WorkspaceBoundary key={activeView + (jobId || '')}>
          <Suspense fallback={<WorkspaceSkeleton label="正在加载制作工具…"/>}>
            {activeView === 'project' && creating && <NewProjectWorkspace
              {...{scriptBrief,setScriptBrief,visual,setVisual,sourceVisual,setSourceVisual,styleOptions}} provider={moduleProviders.storyboard}
              sourceType={sourceType} setSourceType={setSourceType}
              entry={entry} setEntry={setEntry} idea={idea} setIdea={value => {
                setIdea(value); sessionStorage.setItem('vidflow.idea', value);
              }} {...{movie,setMovie,audio,setAudio,ratio,setRatio,seconds,setSeconds,music,setMusic}}
              sourceText={entry === 'script' ? scriptText : sourceText} setSourceText={entry === 'script' ? setScriptText : setSourceText}
              url={url} setUrl={setUrl}
              onOpenSettings={() => setModelSettingsOpen(entry === 'idea' ? 'storyboard' : 'script')}
              openImageSettings={() => setModelSettingsOpen('cover')}
              onSubmit={createProject} busy={busy} error={error} clearError={() => setError('')}
            />}

            {activeView === 'project' && !creating && showWorkspaceSkeleton && (
              <WorkspaceSkeleton label="正在载入项目工作区…"/>
            )}

            {activeView === 'project' && !showWorkspaceSkeleton && viewingStep && activeJob && <PastStep
              key={`${activeJob.id}:${viewingStep}`}
              job={activeJob} step={viewingStep} busy={busy}
              openSettings={modelProps.openSettings}
              modelProps={{...modelProps, openSettings: () => setModelSettingsOpen('storyboard')}}
              actionError={error} shotSelection={shotSelection}
              onAction={onAction}
              onRewind={setRewindTarget}
              onEdit={(target, payload) => {
                setPendingSource(payload || null);
                setRewindTarget(target);
              }}
            />}

            {activeView === 'project' && !showWorkspaceSkeleton && !viewingStep && activeJob && activeJob.stage === 'final' && activeJob.status === 'completed' && <Delivery
              key={activeJob.id} job={activeJob} request={request} onRewind={setRewindTarget} busy={busy}
              imageService={moduleProviders.cover} onOpenModelSettings={() => setModelSettingsOpen('cover')}
              {...{styleOptions, onAction}} actionError={error}
            />}

            {activeView === 'project' && !showWorkspaceSkeleton && composition && activeJob &&
              <CompositionEditor key={activeJob.id} job={activeJob} onChange={next => setJob(previous =>
                previous?.id === next.id && previous.version <= next.version ? next : previous)}
                onSettings={setModelSettingsOpen} styleOptions={styleOptions}/>}
            {activeView === 'project' && !showWorkspaceSkeleton && !viewingStep && !composition && activeJob && !(activeJob.stage === 'final' && activeJob.status === 'completed') && <Review
              job={activeJob} busy={busy} onAction={onAction} onUploadVoice={onUploadVoice} onRewind={setRewindTarget}
              modelProps={modelProps} actionError={error} clearActionError={() => setError('')}
              shotSelection={shotSelection}
              chooseStyle={chooseStyle} setChooseStyle={setChooseStyle}
            />}

            {activeView === 'usage' && <UsagePage paused={!!bill}/>}
            {activeView === 'styles' && <VideoStyleLibrary selectedId={(entry === 'idea' ? visual : sourceVisual).stylePresetId}
              busy={busy} onUse={id => useLibraryStyle({stylePresetId:id})}/>}
            {activeView === 'history' && <HistoryView
              jobs={jobs} listState={listState} hasInput={!!(idea.trim() || movie || audio || scriptText.trim() || sourceText.trim() || url.trim() || visual.referenceId || visual.stylePresetId)}
              selectedId={creating ? null : jobId}
              onSelect={selectJob}
              onNewVideo={newVideo}
              onTaskAction={onHistoryAction}
              onDelete={item => { setDeleteError(''); setDeleteTarget(item); }}
              busy={busy}
            />}

            {activeView === 'reference' && <DouyinDownloader
              request={request}
              modelProvider={moduleProviders.reference || modelProvider}
              onOpenSettings={() => setModelSettingsOpen('reference')}
              onActiveCountChange={setDouyinActiveCount}
              onProfilesChanged={loadReferenceProfiles}
              onCreated={next => { selectJob(next.id); setJob(next); }}
              onUseReference={(refId, profile) => {
                loadReferenceProfiles();
                useLibraryStyle(referenceSelection(refId, profile));
              }}
            />}
          </Suspense>
        </WorkspaceBoundary>
      </main>
    </div>

    {bill && <div className="wb-content-shell" inert={mobileNavOpen}>
      <header className="wb-topbar">
        <div className="wb-topbar-left wb-topbar-crumbs">
          <button type="button" className="wb-mobile-menu-btn" aria-label="打开菜单" onClick={() => setMobileNavOpen(true)}>
            <Icon name="menu" size={18}/>
          </button>
          <button type="button" className="vf-back-btn" autoFocus onClick={() => setBills(stack => stack.slice(0,-1))}>
            返回{bills.length > 1 ? '参考片用量' : ({project:'视频创作', reference:'参考片库', history:'任务历史', usage:'用量与耗时'}[activeView] || '上一页')}
          </button>
          <span className="wb-crumb-sep" aria-hidden="true">/</span>
          <span className="wb-topbar-title">用量详情</span>
        </div>
      </header>
      <BillPage
        key={bill.owner}
        target={bill}
        onOpenProject={bill.category === 'job' && jobs.some(item => item.id === bill.owner) ? () => {
          setBills([]);
          selectJob(bill.owner);
        } : undefined}
      />
    </div>}
    </BillContext.Provider>

    {modelSettingsOpen && tutorialCapturing && <Modal open title="正在暂停教程录制" footer={null} closable={false} maskClosable={false} keyboard={false}>
      <p>正在保存当前片段，完成后将打开设置。</p>
    </Modal>}
    {modelSettingsOpen && !tutorialCapturing && <ModelSettings
      key={modelSettingsOpen}
      initialModule={modelSettingsOpen}
      providers={moduleProviders}
      fallbackProvider={modelProvider}
      onSaved={loadModuleProviders}
      onClose={() => setModelSettingsOpen(false)}
    />}

    <Modal
      title={rewindTarget === 'recording' ? '返回校对实录？'
        : rewindTarget === 'replace_source' ? '修改来源并重新制作？'
        : rewindTarget === 'style' ? (activeJob?.scenario ? '返回编辑分镜？' : '返回重新选择画风？')
          : rewindTarget === 'voice'
            ? (activeJob?.productionMode === 'uploaded_voice' ? '返回口播录音？' : '返回重新配置配音？')
            : '退回编辑口播稿？'}
      open={!!rewindTarget}
      okText="确认返回"
      cancelText="取消"
      confirmLoading={busy}
      onCancel={() => { if (!busy) { setRewindTarget(null); setPendingSource(null); } }}
      onOk={() => {
        const target = rewindTarget;
        const sourcePayload = pendingSource;
        setRewindTarget(null);
        setPendingSource(null);
        if (target === 'replace_source') {
          onAction('replace_source', sourcePayload || {});
          return;
        }
        onAction(target === 'recording' ? 'return_recording'
          : target === 'prompt' ? 'return_prompt'
          : target === 'style' ? 'return_style'
            : target === 'voice' ? 'return_voice' : 'return_script');
      }}
    >
      <p>{rewindTarget === 'recording' ? '修改实录或替换视频后，需要重新检查分镜和成片。'
        : rewindTarget === 'replace_source'
        ? '修改来源后会在当前任务重新读取内容，并重新制作口播、配音、分镜和成片。'
        : activeJob?.scenario
          ? (rewindTarget === 'style'
            ? '返回后可继续编辑分镜并重新审核关键镜头，保留当前已确认的口播与配音。'
            : rewindTarget === 'voice'
              ? (activeJob.sourceType === 'audio' ? '再次确认口播后需要重新制作分镜、审核和导出。'
                : '确认新配音后会按新词戳重建分镜，并重新审核关键镜头与导出。')
              : '退回改稿并重新确认口播后，需要重新配音、制作分镜并导出。')
          : rewindTarget === 'style'
            ? '返回后可重新选择画风，并重新制作分镜和成片。'
            : '更新后需要重新确认画风、制作分镜和导出。'}</p>
    </Modal>

    <Modal
      title="确认删除任务？"
      open={!!deleteTarget}
      okText="删除任务"
      cancelText="取消"
      okButtonProps={{danger: true}}
      confirmLoading={busy}
      closable={!busy}
      maskClosable={!busy}
      keyboard={!busy}
      cancelButtonProps={{disabled: busy}}
      onOk={deleteJob}
      onCancel={() => { if (!busy) setDeleteTarget(null); }}
    >
      <p>确定删除「{deleteTarget?.draft?.title || deleteTarget?.sourceTitle || '这个任务'}」吗？关联的本机文件、渲染缓存与账单记录将一并彻底清除，此操作无法撤销。</p>
      {deleteError && <p className="inline-error" role="alert">{deleteError}</p>}
    </Modal>
  </div>;
}

createRoot(document.getElementById('root')).render(
  <ConfigProvider theme={selectTheme}><App/></ConfigProvider>,
);
