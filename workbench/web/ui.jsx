import React, {useEffect, useRef, useState} from 'react';

export const selectClassNames = {popup: {root: 'workbench-select-popup'}};
export const effortOptions = [
  {value: 'low', label: '低'},
  {value: 'medium', label: '中'},
  {value: 'high', label: '高'},
  {value: 'xhigh', label: '超高'},
  {value: 'max', label: '最高'},
];

export function ModelSettingsLink({label, model, onClick}) {
  return <button type="button" className="text-button wb-model-link" aria-haspopup="dialog" onClick={onClick}>
    {model ? `${label} · ${model}` : `设置${label}`}
  </button>;
}

const paths = {
  image: <><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 5-6 4 5"/></>,
  volume: <path d="M3 9h4l5-4v14l-5-4H3ZM16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/>,
  muted: <path d="M3 9h4l5-4v14l-5-4H3Zm13 1 5 5m0-5-5 5"/>,
  maximize: <path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>,
  minimize: <path d="M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5"/>,
  plus: <path d="M12 5v14M5 12h14"/>,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3.4"/>,
  upload: <path d="M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5"/>,
  download: <path d="M12 4v11m-5-5 5 5 5-5M4 16v4h16v-4"/>,
  chevron: <path d="m6 9 6 6 6-6"/>,
  layers: <path d="m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5"/>,
  undo: <path d="m9 6-5 5 5 5m-5-5h10a6 6 0 0 1 0 12" transform="translate(0 -3)"/>,
  redo: <path d="m9 6-5 5 5 5m-5-5h10a6 6 0 0 1 0 12" transform="translate(24 -3) scale(-1 1)"/>,
  arrowDown: <path d="M12 4v15m-6-6 6 6 6-6"/>,
  external: <path d="M13 5h6v6m0-6-9 9M19 13v6H5V5h6"/>,
  rewrite: <><path d="m14.5 5.5 4 4M4 20l4.5-1L20 7.5a2.83 2.83 0 0 0-4-4L4.5 15 4 20ZM13 20h7"/></>,
  play: <path d="m7 4 12 8-12 8V4Z" fill="currentColor"/>,
  pause: <path d="M8 5v14M16 5v14" strokeWidth="3"/>,
  usage: <path d="M4 3v17h17M9 15v-4m5 4V5m5 10V8"/>,
  waveform: <path d="M3 10v4m3.6-8v12m3.6-15v18m3.6-14v10m3.6-12v14m3.6-9v4"/>,
  camera: <><rect x="2" y="5.5" width="13.5" height="13" rx="2.5"/><path d="m15.5 10 6-3.5v11l-6-3.5"/></>,
  history: <><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5m4-1v5l3 2"/></>,
  close: <path d="m18 6-12 12M6 6l12 12"/>,
  trash: <path d="M3 6h18M9 6V3h6v3m-10 0 1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7"/>,
  search: <><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/></>,
  sliders: <><path d="M4 21v-7m0-4V3m8 18v-9m0-4V3m8 18v-5m0-4V3M1 14h6m2-6h6m2 8h6"/></>,
  workspace: <><rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M9 3v18M3 10h6"/></>,
  library: <><rect x="3" y="4" width="18" height="14" rx="2"/><path d="m10 9 5 2-5 2V9Z"/><path d="M7 21h10"/></>,
  palette: <><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.45-3.38c-.6-.64-.2-1.62.55-1.62h2a4 4 0 0 0 4-4c0-5-4-9-9-9Z"/><path d="M7.5 11h.01M10 7.6h.01M14 7.45h.01M17 10.25h.01" strokeWidth="2.6"/></>,
  sidebarCollapse: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="m15 10-2 2 2 2"/></>,
  sidebarExpand: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="m13 10 2 2-2 2"/></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16"/>,
};

export function Icon({name, size = 18}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

const appStyles = getComputedStyle(document.documentElement);
const themeValue = name => appStyles.getPropertyValue(name).trim();

export const selectTheme = {
  token: {
    colorPrimary: themeValue('--accent'),
    colorLink: themeValue('--accent'),
    colorLinkHover: themeValue('--accent-hover'),
    colorLinkActive: themeValue('--accent-hover'),
    colorTextPlaceholder: themeValue('--subtle'),
    colorBgContainer: themeValue('--surface'),
    colorBgElevated: themeValue('--surface'),
    colorBorder: themeValue('--edge'),
    colorText: themeValue('--ink'),
    colorTextSecondary: themeValue('--muted'),
    borderRadius: 8,
    controlHeight: 36,
    fontSize: 13,
    fontFamily: themeValue('--font-sans'),
  },
  components: {
    Select: {
      selectorBg: themeValue('--surface'),
      optionActiveBg: themeValue('--surface-tint'),
      optionSelectedBg: themeValue('--accent-soft'),
      optionSelectedColor: themeValue('--accent-hover'),
      optionSelectedFontWeight: 600,
      showArrowPaddingInlineEnd: 16,
    },
  },
};

/* ============================================================================
   Unified Light-Beam Skeleton System & Minimum Display Hold Hook
   Single coherent wavefront, single neutral palette, full-viewport layouts
   ============================================================================ */
export const MIN_SKELETON_MS = 200;

export function useMinSkeleton(loading, minMs = MIN_SKELETON_MS, {enter = false} = {}) {
  const shouldStart = Boolean(loading || enter);
  const [visible, setVisible] = useState(shouldStart);
  const startedAtRef = useRef(shouldStart ? Date.now() : 0);

  useEffect(() => {
    if (loading) {
      if (!visible) {
        startedAtRef.current = Date.now();
        setVisible(true);
      } else if (!startedAtRef.current) {
        startedAtRef.current = Date.now();
      }
      return undefined;
    }
    if (!visible) return undefined;
    const elapsed = Date.now() - (startedAtRef.current || Date.now());
    const remaining = minMs - elapsed;
    if (remaining <= 0) {
      startedAtRef.current = 0;
      setVisible(false);
      return undefined;
    }
    const timer = setTimeout(() => {
      startedAtRef.current = 0;
      setVisible(false);
    }, remaining);
    return () => clearTimeout(timer);
  }, [loading, minMs, visible]);

  return Boolean(loading || visible);
}

const LINE_WIDTHS = ['92%', '100%', '84%', '96%', '74%', '88%'];

export function SkeletonBlock({width = '100%', height = 14, radius, pill = false, subtle = false, dark = false, className = '', style}) {
  return <span
    aria-hidden="true"
    className={`wb-skel${pill ? ' is-pill' : ''}${subtle ? ' is-subtle' : ''}${dark ? ' is-dark' : ''}${className ? ' ' + className : ''}`}
    style={{width, height, borderRadius: radius, ...style}}
  />;
}

export function SkeletonLines({rows = 4, dark = false, label = '正在加载内容…'}) {
  return <div className={`wb-skel-stage wb-skel-lines${dark ? ' is-dark-stage' : ''}`} role="status" aria-busy="true">
    <span className="sr-only">{label}</span>
    {Array.from({length: rows}, (_, i) => (
      <SkeletonBlock
        key={i}
        width={LINE_WIDTHS[i % LINE_WIDTHS.length]}
        height={i === 0 ? 16 : 13}
        dark={dark}
      />
    ))}
  </div>;
}

export function SkeletonField({rows = 1, swatches = false, label = '正在读取配置…'}) {
  return <div className="wb-skel-stage wb-skel-field-stack" role="status" aria-busy="true">
    <span className="sr-only">{label}</span>
    {Array.from({length: rows}, (_, i) => (
      <div key={i} className="wb-skel-field-item">
        {rows > 1 && <SkeletonBlock width={76} height={12}/>}
        <SkeletonBlock width="100%" height={36} radius={8} subtle/>
      </div>
    ))}
    {swatches && (
      <div style={{display: 'flex', gap: 7}}>
        {[0, 1, 2, 3, 4].map(i => (
          <SkeletonBlock key={i} height={28} radius={7} style={{flex: 1}}/>
        ))}
      </div>
    )}
  </div>;
}

export function SkeletonMedia({aspect = '16 / 9', label = '正在加载画面…'}) {
  return <div className="wb-skel-stage" role="status" aria-busy="true" style={{width: '100%', borderRadius: 9}}>
    <span className="sr-only">{label}</span>
    <SkeletonBlock width="100%" height="auto" radius={9} style={{aspectRatio: aspect}}/>
  </div>;
}

export function DeliverySkeleton() {
  return <div className="wb-skel-stage wb-skel-field-stack" role="status" aria-busy="true">
    <span className="sr-only">正在读取成片信息…</span>
    <div style={{display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10}}>
      {[0, 1, 2].map(i => (
        <SkeletonBlock key={i} height={60} radius={8} subtle/>
      ))}
    </div>
    <div style={{display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8}}>
      {[0, 1, 2, 3].map(i => (
        <SkeletonBlock key={i} height={38} radius={7}/>
      ))}
    </div>
    <SkeletonBlock width="100%" height={210} radius={10} subtle/>
  </div>;
}

export function WorkspaceSkeleton({label = '正在加载工作区…'}) {
  return <section className="wb-skel-stage wb-skel-workspace" role="status" aria-busy="true">
    <span className="sr-only">{label}</span>
    <div className="wb-skel-card wb-skel-pane">
      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
        <SkeletonBlock width="46%" height={15}/>
        <SkeletonBlock width={48} height={18} pill subtle/>
      </div>
      {[0, 1, 2, 3, 4, 5].map(i => (
        <div key={i} className="wb-skel-rail-item">
          <SkeletonBlock width={68} height={42} radius={6}/>
          <div style={{display: 'flex', flexDirection: 'column', gap: 7}}>
            <SkeletonBlock width={i % 2 === 0 ? '84%' : '68%'} height={13}/>
            <SkeletonBlock width="52%" height={11} subtle/>
          </div>
        </div>
      ))}
    </div>

    <div className="wb-skel-card wb-skel-pane">
      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
        <SkeletonBlock width={136} height={16}/>
        <SkeletonBlock width={84} height={24} pill subtle/>
      </div>
      <SkeletonBlock className="wb-skel-stage-frame" width="100%" height="auto" radius={10} subtle/>
      <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12}}>
        <SkeletonBlock width={96} height={30} radius={7}/>
        <SkeletonBlock width="52%" height={10} pill subtle/>
        <SkeletonBlock width={72} height={14} subtle/>
      </div>
      <div className="wb-skel-timeline-tracks">
        <SkeletonBlock width="100%" height={34} radius={7} subtle/>
        <SkeletonBlock width="100%" height={28} radius={7} subtle/>
      </div>
    </div>

    <div className="wb-skel-card wb-skel-pane">
      <SkeletonBlock width="44%" height={16}/>
      {[0, 1, 2].map(i => (
        <div key={i} className="wb-skel-field-item">
          <SkeletonBlock width={84} height={12}/>
          <SkeletonBlock width="100%" height={38} radius={8} subtle/>
        </div>
      ))}
      <div className="wb-skel-field-item" style={{flex: 1}}>
        <SkeletonBlock width={96} height={12}/>
        <SkeletonBlock width="100%" height="100%" radius={8} subtle style={{minHeight: 110}}/>
      </div>
      <div style={{marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 8}}>
        <SkeletonBlock width="100%" height={40} radius={8}/>
      </div>
    </div>
  </section>;
}

export function HistorySkeleton({rows = 8}) {
  return <div className="wb-skel-stage wb-skel-history-wrap" role="status" aria-busy="true">
    <span className="sr-only">正在读取项目列表…</span>
    <div className="wb-skel-card wb-skel-history-card">
      <div className="wb-skel-history-bar">
        <div style={{display: 'flex', gap: 8}}>
          {[68, 76, 76, 76].map((w, i) => (
            <SkeletonBlock key={i} width={w} height={30} radius={6} subtle={i > 0}/>
          ))}
        </div>
        <div style={{display: 'flex', gap: 10}}>
          <SkeletonBlock width={240} height={34} radius={7} subtle/>
          <SkeletonBlock width={92} height={34} radius={7}/>
        </div>
      </div>
      <div className="wb-skel-col-strip">
        <SkeletonBlock width={64} height={11}/>
        <SkeletonBlock width={44} height={11}/>
        <SkeletonBlock width={64} height={11} style={{marginLeft: 'auto'}}/>
        <SkeletonBlock width={56} height={11} style={{marginLeft: 'auto'}}/>
        <SkeletonBlock width={36} height={11} style={{marginLeft: 'auto'}}/>
      </div>
      {Array.from({length: rows}, (_, row) => (
        <div key={row} className="wb-skel-history-row">
          <SkeletonBlock width={92} height={52} radius={6} subtle/>
          <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
            <SkeletonBlock width={row % 3 === 0 ? '68%' : row % 3 === 1 ? '54%' : '62%'} height={15}/>
            <div style={{display: 'flex', gap: 6}}>
              <SkeletonBlock width={58} height={18} radius={4} subtle/>
              <SkeletonBlock width={98} height={18} radius={4} subtle/>
            </div>
          </div>
          <div style={{display: 'flex', flexDirection: 'column', gap: 6}}>
            <SkeletonBlock width={68} height={22} pill subtle/>
            <SkeletonBlock width={92} height={11} subtle/>
          </div>
          <div style={{display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6}}>
            <SkeletonBlock width={72} height={14}/>
            <SkeletonBlock width={52} height={11} subtle/>
          </div>
          <SkeletonBlock width={96} height={13} subtle style={{marginLeft: 'auto'}}/>
          <div style={{display: 'flex', justifyContent: 'flex-end', gap: 6}}>
            <SkeletonBlock width={64} height={30} radius={6} subtle/>
            <SkeletonBlock width={48} height={30} radius={6} subtle/>
            <SkeletonBlock width={30} height={30} radius={6} subtle/>
          </div>
        </div>
      ))}
    </div>
  </div>;
}

export function ReferenceSkeleton() {
  return <div className="wb-skel-stage wb-skel-ref-full" role="status" aria-busy="true">
    <span className="sr-only">正在读取参考片…</span>
    <div className="wb-skel-ref-top">
      <SkeletonBlock height={38} radius={8} subtle style={{flex: 1}}/>
      <SkeletonBlock width={104} height={38} radius={8}/>
    </div>

    <div className="wb-skel-ref-body">
      <div className="wb-skel-ref-list">
        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '2px 4px'}}>
          <SkeletonBlock width={88} height={13}/>
          <SkeletonBlock width={52} height={18} pill subtle/>
        </div>
        {[0, 1, 2, 3, 4].map(i => (
          <div key={i} className="wb-skel-ref-item">
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
              <SkeletonBlock width={56} height={18} pill subtle/>
              <SkeletonBlock width={76} height={11} subtle/>
            </div>
            <SkeletonBlock width={i % 2 === 0 ? '86%' : '72%'} height={14}/>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
              <SkeletonBlock width="48%" height={11} subtle/>
              <SkeletonBlock width={52} height={11} radius={4} subtle/>
            </div>
          </div>
        ))}
      </div>

      <div className="wb-skel-ref-detail">
        <div className="wb-skel-ref-stage">
          <div className="wb-skel-card wb-skel-ref-monitor">
            <SkeletonBlock width="100%" height="100%" radius={8} subtle/>
          </div>
        </div>

        <div className="wb-skel-ref-right">
          <div className="wb-skel-card wb-skel-ref-summary">
            <div style={{display: 'flex', gap: 8, alignItems: 'center'}}>
              <SkeletonBlock width={62} height={20} pill subtle/>
              <SkeletonBlock width={136} height={12} subtle/>
            </div>
            <SkeletonBlock width="58%" height={19}/>
            <div style={{display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 2}}>
              <SkeletonBlock width={156} height={32} radius={7} subtle/>
              <SkeletonBlock width={92} height={32} radius={7}/>
              <SkeletonBlock width={84} height={32} radius={7} subtle/>
              <SkeletonBlock width={80} height={32} radius={7} subtle/>
            </div>
          </div>

          <div className="wb-skel-card wb-skel-ref-blueprint">
            <div style={{display: 'flex', flexDirection: 'column', gap: 6}}>
              <SkeletonBlock width={140} height={11} subtle/>
              <SkeletonBlock width="34%" height={18}/>
              <SkeletonBlock width="54%" height={12} subtle/>
            </div>
            <div className="wb-skel-ref-tabs">
              {[72, 108, 72, 84].map((w, i) => (
                <SkeletonBlock key={i} width={w} height={28} radius={7} subtle={i > 0}/>
              ))}
              <div style={{marginLeft: 'auto', display: 'flex', gap: 8}}>
                <SkeletonBlock width={68} height={28} radius={7} subtle/>
                <SkeletonBlock width={68} height={28} radius={7} subtle/>
              </div>
            </div>
            <div className="wb-skel-ref-kpis-4">
              {[0, 1, 2, 3].map(i => (
                <SkeletonBlock key={i} height={52} radius={8} subtle/>
              ))}
            </div>
            <div className="wb-skel-ref-swatches-6">
              {[0, 1, 2, 3, 4, 5].map(i => (
                <SkeletonBlock key={i} height={42} radius={8} subtle/>
              ))}
            </div>
            <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
              {[0, 1].map(i => (
                <SkeletonBlock key={i} height={32} radius={7} subtle/>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>;
}

export function UsageSkeleton({rows = 8, onlyRows = false, compact = false, fullPage = false}) {
  if (compact) {
    return <div className="wb-skel-stage wb-skel-field-stack" style={{marginTop: 14}} role="status" aria-busy="true">
      <span className="sr-only">正在读取账单…</span>
      <div className="wb-skel-card" style={{padding: 16, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8}}>
        <SkeletonBlock width={64} height={12} subtle/>
        <SkeletonBlock width={132} height={30}/>
      </div>
      <div style={{display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10}}>
        <SkeletonBlock height={52} radius={8} subtle/>
        <SkeletonBlock height={52} radius={8} subtle/>
      </div>
      {[0, 1, 2].map(i => (
        <SkeletonBlock key={i} height={18} radius={5} subtle/>
      ))}
    </div>;
  }

  if (onlyRows) {
    return <div className="wb-skel-stage" role="status" aria-busy="true">
      <span className="sr-only">正在读取执行明细…</span>
      {Array.from({length: rows}, (_, i) => (
        <div key={i} className="wb-skel-table-row">
          <div style={{display: 'flex', flexDirection: 'column', gap: 6}}>
            <SkeletonBlock width={i % 2 === 0 ? '62%' : '48%'} height={14}/>
            <SkeletonBlock width="38%" height={11} subtle/>
          </div>
          <SkeletonBlock width="72%" height={13} subtle/>
          <SkeletonBlock width={48} height={13} subtle style={{marginLeft: 'auto'}}/>
          <SkeletonBlock width={64} height={13} subtle style={{marginLeft: 'auto'}}/>
          <SkeletonBlock width={76} height={15} style={{marginLeft: 'auto'}}/>
        </div>
      ))}
    </div>;
  }

  return <div className="wb-skel-stage wb-skel-usage-stack" role="status" aria-busy="true">
    <span className="sr-only">正在读取用量统计…</span>
    {fullPage && (
      <div className="wb-skel-card" style={{display: 'inline-flex', alignSelf: 'flex-start', gap: 6, padding: 4, borderRadius: 8}}>
        {[56, 68, 56, 76, 64].map((w, i) => (
          <SkeletonBlock key={i} width={w} height={30} radius={6} subtle={i !== 3}/>
        ))}
      </div>
    )}
    <div className="wb-skel-card wb-skel-kpi-strip">
      {[0, 1, 2, 3].map(i => (
        <div key={i} className="wb-skel-kpi-cell">
          <SkeletonBlock width={72} height={12} subtle/>
          <SkeletonBlock width={i === 0 ? 132 : 96} height={26}/>
          <SkeletonBlock width="68%" height={11} subtle/>
        </div>
      ))}
    </div>

    <div className="wb-skel-card wb-skel-usage-table-card">
      <div className="wb-skel-table-tabs">
        {[72, 76, 72, 88, 72, 72].map((w, i) => (
          <SkeletonBlock key={i} width={w} height={15} subtle={i > 0}/>
        ))}
      </div>
      <div className="wb-skel-col-strip">
        <SkeletonBlock width={84} height={11}/>
        <SkeletonBlock width={64} height={11}/>
        <SkeletonBlock width={36} height={11} style={{marginLeft: 'auto'}}/>
        <SkeletonBlock width={56} height={11} style={{marginLeft: 'auto'}}/>
        <SkeletonBlock width={44} height={11} style={{marginLeft: 'auto'}}/>
      </div>
      {Array.from({length: rows}, (_, i) => (
        <div key={i} className="wb-skel-table-row">
          <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
            <SkeletonBlock width={i % 3 === 0 ? '58%' : i % 3 === 1 ? '44%' : '52%'} height={15}/>
            <SkeletonBlock width={54} height={19} radius={4} subtle/>
          </div>
          <SkeletonBlock width={i % 2 === 0 ? '78%' : '64%'} height={13} subtle/>
          <SkeletonBlock width={44} height={13} subtle style={{marginLeft: 'auto'}}/>
          <SkeletonBlock width={62} height={13} subtle style={{marginLeft: 'auto'}}/>
          <SkeletonBlock width={82} height={15} style={{marginLeft: 'auto'}}/>
        </div>
      ))}
    </div>
  </div>;
}
