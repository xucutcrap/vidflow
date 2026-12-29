import React, {useEffect, useState} from 'react';
import {Dropdown, Input, InputNumber, Modal, Pagination, Select} from 'antd';
import {Icon, selectClassNames} from './ui';
import {request, uploadFile, poll} from './api';
import catalog from '../voice-catalog.json';
import ideaCover from './video-style-stills/follow-idea.webp';

export const upload = (file) => uploadFile('/api/skills/upload', file).then((r) => r.key);
export const fileURL = (id, file, folder = 'exports') => '/api/films/' + id + '/' + folder + '/' + file;
const adaptation = v => v.engine === 'layers'
  ? 'Agent 按需查阅资料，在 macOS 沙箱中运行 Python 绘图程序，逐镜看图修正'
  : v.adaptation;
const states = {draft: '草稿', ready: '待验证', failed: '验证失败', confirm: '待确认', published: '已上架'};
const modes = [
  ['auto', '全自动'],
  ['staged', '分阶段审核'],
];
const qualities = [
  ['quick', '快速'],
  ['standard', '标准'],
  ['fine', '精细 · 独立审核'],
];
export function voiceSpeeds(current) {
  const speeds = [0.5, 0.75, 0.9, 1, 1.08, 1.1, 1.2, 1.25, 1.5, 1.75, 2];
  if (current && !speeds.includes(current)) speeds.push(current);
  return speeds.sort((a, b) => a - b).map(speed => [speed, speed === 1 ? '1 倍（原速）' : speed + ' 倍']);
}
const kinds = [
  ['describe', '描述风格'],
  ['local', '本地导入'],
  ['github', 'GitHub'],
  ['reference', '从参考片创建'],
  ['project', '从项目提取'],
];
export function Pick({label, value, options, onChange, disabled}) {
  return (
    <div className="sk-field">
      <span>{label}</span>
      <Select
        aria-label={label}
        classNames={selectClassNames}
        disabled={disabled}
        value={value}
        onChange={onChange}
        options={options.map((row) => {
          const [value, label] = Array.isArray(row) ? row : [row, row];
          return {value, label};
        })}
      />
    </div>
  );
}
export function Num({label, value, onChange, min, max, step = 1}) {
  return (
    <div className="sk-field">
      <span>{label}</span>
      <InputNumber
        aria-label={label}
        value={value === '' ? null : value}
        min={min}
        max={max}
        step={step}
        onChange={(v) => onChange(v ?? '')}
      />
    </div>
  );
}

export function File({label, change, accept, multiple, directory, disabled, showName = true}) {
  const input = React.useRef();
  const [name, setName] = useState('');
  return (
    <div className="sk-file">
      <button
        className="secondary wb-btn-sm"
        type="button"
        disabled={disabled}
        onClick={() => input.current.click()}
      >
        <Icon name="upload" size={15} />
        {label}
      </button>
      <input
        hidden
        ref={input}
        type="file"
        aria-label={label}
        accept={accept}
        multiple={multiple}
        {...(directory ? {webkitdirectory: ''} : {})}
        onChange={(e) => {
          const files = Array.from(e.target.files);
          if (!files.length) return;
          setName(files.length > 1 ? files.length + ' 个文件' : files[0].name);
          change(multiple ? files : files[0]);
          e.target.value = '';
        }}
      />
      {showName && name && <small title={name}>{name}</small>}
    </div>
  );
}

export function validArticleSeconds(seconds) {
  return Number.isInteger(seconds) && seconds >= 2 && seconds <= 1800;
}

export function ArticleDurationHint({seconds}) {
  return validArticleSeconds(seconds)
    ? <span className="wb-muted">预计 {seconds * 3}–{seconds * 4} 字，实际时长取决于语速。</span>
    : <span className="inline-error" role="alert">请输入 2 到 1800 之间的整数。</span>;
}

function Options({settings, set, trial = false, defaults = {}, busy, article, synthesized, children}) {
  const patch = (x) => set({...settings, ...x});
  const [advanced, toggle] = useState(false);
  return (
    <>
      <Pick
        label="制作模式"
        disabled={busy}
        options={modes}
        value={settings.mode || (article ? 'staged' : 'auto')}
        onChange={(mode) => patch({mode})}
      />
      {children}
      {article && settings.mode === 'auto' && (
        <div className="sk-article-duration">
          <label className="sk-field">
            <span>目标时长</span>
            <Input type="number" inputMode="numeric" min={2} max={1800} step={1} suffix="秒"
              aria-label="目标时长（秒）" aria-describedby="article-duration-hint" disabled={busy}
              status={validArticleSeconds(article.seconds) ? undefined : 'error'}
              value={article.seconds} onChange={e => article.onChange(e.target.value === '' ? '' : Number(e.target.value))}/>
          </label>
          <div id="article-duration-hint"><ArticleDurationHint seconds={article.seconds}/></div>
        </div>
      )}
      <Pick
        label="画面质量"
        disabled={busy}
        options={qualities}
        value={settings.quality || 'standard'}
        onChange={(quality) => patch({quality})}
      />
      {trial && (
        <Num
          label="试片秒数"
          value={settings.seconds}
          min={10}
          max={15}
          onChange={(seconds) => patch({seconds})}
        />
      )}
      <button
        type="button"
        className="sk-advanced"
        aria-expanded={advanced}
        onClick={() => toggle(!advanced)}
      >
        <Icon name="sliders" size={15} />
        高级设置
        <small>
          {settings.fps || defaults.fps || 30} fps
          {!synthesized && <> · 旁白 {settings.speed || defaults.speed || 1} 倍</>}
        </small>
        <Icon name="chevron" size={14} />
      </button>
      {advanced && (
        <div className="sk-options">
          <Pick
            label="帧率"
            disabled={busy}
            options={[['', '跟随风格'], 24, 25, 30, 50, 60]}
            value={settings.fps || ''}
            onChange={(fps) => patch({fps})}
          />
          {!synthesized && <Pick
            label="旁白速度"
            disabled={busy}
            options={[['', '跟随风格'], ...voiceSpeeds(settings.speed)]}
            value={settings.speed || ''}
            onChange={(speed) => patch({speed})}
          />}
          <Num
            label="修复次数"
            value={settings.attempts ?? 3}
            min={0}
            max={10}
            onChange={(attempts) => patch({attempts})}
          />
        </div>
      )}
    </>
  );
}

function styleDescription(entry, version) {
  if (entry.id === 'free') return '根据你的内容自动设计画风、角色和配色。';
  if (entry.id === 'gouache') return '水粉分格插画，配合旁白叙事。仅支持竖屏 9:16。';
  const rules = version.rules || '';
  const description = rules.match(/^description:\s*(.+)$/m)?.[1] ||
    rules.replace(/^---[\s\S]*?---/, '').split('\n').find(line => /^[^#\s-]/.test(line));
  return description || (entry.referenceId ? '沿用参考片的画面风格和剪辑节奏。' : '按已发布的风格规则制作。');
}

const stylesPerPage = 8;

function StyleCard({entry, selected, disabled, onClick}) {
  const version = entry.versions[entry.active - 1];
  const description = styleDescription(entry, version);
  const trigger = selected === undefined;
  return (
    <button
      type="button"
      className="sk-style-option"
      aria-haspopup={trigger ? 'dialog' : undefined}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="sk-style-image" aria-hidden="true">
        <StylePreview key={entry.id} entry={entry} version={version} thumbnail />
      </span>
      <span className="sk-style-copy">
        <span><strong>{version.name}</strong><span className="sk-badge">v{entry.active}</span></span>
        <small title={description}>{description}</small>
      </span>
      {trigger ? <span className="sk-style-change">更换</span> : selected && <span className="sk-style-change">已选</span>}
    </button>
  );
}

function StylePicker({skills, active, busy, choose}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState(null);
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = skills.filter(entry => {
    const v = entry.versions[entry.active - 1];
    const text = [v.name, 'v' + entry.active, styleDescription(entry, v)].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const start = (page - 1) * stylesPerPage;
  function show() {
    setPending(active);
    setQuery('');
    setPage(active ? Math.floor(skills.indexOf(active) / stylesPerPage) + 1 : 1);
    setOpen(true);
  }
  return (
    <div className="sk-style-choice">
      <span>制作风格</span>
      {active ? (
        <StyleCard entry={active} disabled={busy} onClick={show} />
      ) : (
        <button type="button" className="secondary" disabled={busy || !skills.length} onClick={show}>
          {skills.length ? '选择制作风格' : '暂无可用风格'}
        </button>
      )}
      <Modal
        title="选择制作风格"
        open={open}
        onCancel={() => setOpen(false)}
        okText="确定"
        cancelText="取消"
        okButtonProps={{disabled: busy || !pending}}
        onOk={() => {
          if (pending && pending.id !== active?.id) choose(pending);
          setOpen(false);
        }}
        destroyOnHidden
        width={780}
        centered
      >
        <div className="sk sk-style-picker">
          <Input
            autoFocus
            allowClear
            prefix={<Icon name="search" size={16} />}
            aria-label="搜索制作风格"
            placeholder="搜索风格名称、版本或描述"
            value={query}
            onChange={e => { setQuery(e.target.value); setPage(1); }}
            onPressEnter={e => e.preventDefault()}
          />
          <div className="sk-style-list" key={page + ':' + query}>
            {matches.slice(start, start + stylesPerPage).map(entry => (
              <StyleCard
                key={entry.id}
                entry={entry}
                selected={pending?.id === entry.id}
                disabled={busy}
                onClick={() => setPending(entry)}
              />
            ))}
            {!matches.length && <p role="status">没有匹配的风格，试试其他关键词</p>}
          </div>
          {matches.length > stylesPerPage && (
            <Pagination
              size="small"
              current={page}
              pageSize={stylesPerPage}
              total={matches.length}
              showSizeChanger={false}
              showLessItems
              showTotal={total => '共 ' + total + ' 种'}
              onChange={setPage}
            />
          )}
        </div>
      </Modal>
    </div>
  );
}

export function VoicePicker({model, voice, onChange, disabled}) {
  const options = catalog.voices.filter(row => row.model === model).map(row => ({value: row.id, label: row.label}));
  return <div className="sk-field">
    <span>口播音色</span>
    <Select aria-label="口播音色" classNames={selectClassNames} disabled={disabled}
      showSearch={{optionFilterProp: 'label'}} options={options} popupMatchSelectWidth={false}
      value={voice || options[0]?.value} onChange={onChange}/>
  </div>;
}

export function VoiceChoice({enhanced, onChange, disabled}) {
  return <div className="sk-voice-choice">
    <div className="sk-field">
      <span>成片人声</span>
      <Tabs label="成片人声" value={!!enhanced} options={[[false, '原声'], [true, '人声增强']]}
        onChange={onChange} disabled={disabled}/>
    </div>
    <small>增强版在本机减弱底噪和刺耳齿音，平衡音量。</small>
  </div>;
}

export function RenderEnginePicker({value = 'default', available, rustAvailable, local, adapter, disabled, onChange}) {
  const rust = !local && !adapter;
  const ready = available && (!rust || rustAvailable !== false);
  return <>
    <Pick label="渲染引擎" value={value} disabled={disabled} onChange={onChange}
      options={ready || value === 'fframes'
        ? [['default', '跟随风格'], ['fframes', 'FFrames']]
        : [['default', '跟随风格']]}/>
    {!available && available !== undefined
      ? <small className="wb-muted-copy">本机 FFrames 未就绪，请运行 npm run build:fframes。</small>
      : rust && rustAvailable === false
        ? <small className="wb-muted-copy">Rust 绘图环境未就绪，请运行 rustup target add wasm32-unknown-unknown。</small>
        : value === 'fframes' && <small className="wb-muted-copy">{rust
          ? '沿用所选风格，大模型逐镜编写 Rust 动画，本机编译后由 FFrames 渲染。'
          : adapter ? '使用已授权的风格脚本，FFrames 在本机合成画面和字幕。'
            : '沿用所选风格，本机样例由 FFrames 合成，不生成 Rust 代码。'}</small>}
  </>;
}

export function SkillChoice({value, onChange, busy, voiceModel, onVoiceSettings, recorded, article, synthesized, deferVoice}) {
  const [skills, setSkills] = useState([]);
  const [fframes, setFframes] = useState();
  const [rustAvailable, setRustAvailable] = useState();
  const [error, setError] = useState('');
  useEffect(() => {
    request('/api/skills')
      .then((r) => {
        setSkills(r.skills.filter((s) => s.active && !s.disabled));
        setFframes(r.fframesAvailable);
        setRustAvailable(r.rustAvailable);
      })
      .catch((e) => setError(e.message));
  }, []);
  const active = skills.find((s) => s.id === (value.skill || 'free'));
  const v = active?.versions[active.active - 1];
  return (
    <div className="sk sk-choice">
      <StylePicker
        skills={skills}
        active={active}
        busy={busy}
        choose={entry => onChange({...value, skill: entry.id, number: entry.active, speed: '', fps: ''})}
      />
      {error && (
        <div role="alert" className="sk-warning">
          {error}
        </div>
      )}
      {v?.engine === 'gouache' && active.id !== 'gouache' && <small>水粉原生引擎仅支持竖屏 9:16</small>}
      {v && <RenderEnginePicker value={value.renderEngine}
        available={fframes} rustAvailable={rustAvailable} adapter={v.engine === 'javascript'}
        disabled={busy} onChange={renderEngine => onChange({...value, renderEngine})}/>}
      {v?.engine === 'layers' && <small>Agent 会按需查阅参考资料，在本机隔离绘制并发送预览帧复核，可能多次调用模型。</small>}
      {recorded && <VoiceChoice enhanced={value.voiceEnhanced} disabled={busy}
        onChange={voiceEnhanced => onChange({...value, voiceEnhanced})}/>}
      {v?.engine === 'gouache' && !recorded && !synthesized && (
        <div className="sk-line">
          <small>旁白将发送至百炼合成 · {voiceModel || '工作台语音模型'} · 龙安洋</small>
          <button type="button" className="text-button" disabled={busy} onClick={onVoiceSettings}>语音模型设置</button>
        </div>
      )}
      <Options settings={value} set={onChange} defaults={v?.defaults} busy={busy} article={article} synthesized={synthesized}>
        {synthesized && !deferVoice && <>
          <VoicePicker model={voiceModel} voice={value.voice} disabled={busy}
            onChange={voice => onChange({...value, voice})}/>
          <Pick label="口播速度" value={value.speed || v?.defaults?.speed || 1}
            options={voiceSpeeds(value.speed || v?.defaults?.speed)} disabled={busy}
            onChange={speed => onChange({...value, speed})}/>
          <div className="sk-line">
            <small>百炼配音 · {voiceModel}</small>
            <button type="button" className="text-button" disabled={busy} onClick={onVoiceSettings}>语音模型设置</button>
          </div>
        </>}
      </Options>
    </div>
  );
}

async function filesFor(files) {
  const result = [];
  for (const f of files || []) {
    const name = f.webkitRelativePath?.split('/').slice(1).join('/') || f.name;
    if (name.split('/').some((n) => n.startsWith('.') || n === '__pycache__')) continue;
    result.push({name, key: await upload(f)});
  }
  return result;
}

export function Tabs({options, label, value, onChange, disabled}) {
  return (
    <div className="sk-tabs" role="group" aria-label={label}>
      {options.map(([id, title]) => (
        <button type="button" key={id} disabled={disabled} aria-pressed={value === id} onClick={() => onChange(id)}>
          {title}
        </button>
      ))}
    </div>
  );
}

function Status({entry, version}) {
  return (
    <span className="sk-badge" data-state={entry.disabled ? 'disabled' : version.state}>
      {entry.disabled ? '已停用' : states[version.state]}
    </span>
  );
}

function ImportForm({run, profiles, projects, busy, close}) {
  const [data, set] = useState({kind: 'describe'});
  const patch = (x) => set({...data, ...x});
  const {kind} = data;
  const ai = ['describe', 'reference'].includes(kind);
  return (
    <form
      className="sk-import sk-stack"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const payload = {
            ...data,
            files: await filesFor(data.files),
            video: data.video ? await upload(data.video) : undefined,
            model: ai,
          };
          return request('/api/skills', payload);
        });
      }}
    >
      <div className="sk-line">
        <h2>{kind === 'reference' && data.reference ? '另建风格 Skill' : '新建风格'}</h2>
        <span className="sk-space" />
        <button type="button" className="text-button" onClick={close}>
          取消
        </button>
      </div>
      <Tabs
        options={kinds}
        label="创建方式"
        value={kind}
        onChange={(id) => {
          if (id !== kind) set({kind: id});
        }}
      />
      <div className="sk-stack" key={kind}>
        <Input
          aria-label="风格名称"
          value={data.name || ''}
          placeholder="风格名称，可从内容自动提取"
          onChange={(e) => patch({name: e.target.value})}
        />
        {kind === 'describe' && (
          <>
            <Input.TextArea
              rows={6}
              required
              placeholder="描述题材、构图、笔触、动作节奏与声音。例如，纸上剪影讲自然故事，每次翻页引出一种生物。"
              onChange={(e) => patch({description: e.target.value})}
            />
            <File label="参考图片（可选）" accept="image/*" multiple change={(files) => patch({files})} />
          </>
        )}
        {kind === 'local' && (
          <>
            <File
              showName={false}
              label="SKILL.md 或 ZIP"
              accept=".md,.zip"
              change={(file) => patch({files: [file]})}
            />
            <File
              showName={false}
              label="或选择完整目录"
              directory
              multiple
              change={(files) => patch({files})}
            />
            <small>
              {data.files?.length
                ? '已选 ' +
                  (data.files.length === 1 ? data.files[0].name : data.files.length + ' 个文件') +
                  '。'
                : ''}
              原件独立保存，不执行导入的脚本。
            </small>
          </>
        )}
        {kind === 'github' && (
          <Input
            type="url"
            required
            placeholder="https://github.com/作者/仓库/tree/main/目录"
            onChange={(e) => patch({github: e.target.value})}
          />
        )}
        {kind === 'reference' && (
          <>
            <Pick
              label="参考视频"
              options={[['', '上传视频'], ...profiles.map((p) => [p.id, p.name])]}
              value={data.reference || ''}
              onChange={(reference) => patch({reference, video: undefined})}
            />
            {!data.reference && (
              <File label="选择参考片" accept="video/*" change={(video) => patch({video})} />
            )}
          </>
        )}
        {kind === 'project' && (
          <>
            <Pick
              label="工程"
              options={[
                ['', '选择工程'],
                ...projects.filter((p) => p.revision).map((p) => [p.id, p.name + ' · r' + p.revision]),
              ]}
              value={data.project || ''}
              onChange={(project) => patch({project})}
            />
            <label>
              <input type="checkbox" onChange={(e) => patch({update: e.target.checked})} />
              写入原 Skill 新版
            </label>
          </>
        )}
        {ai && (
          <label>
            <input type="checkbox" checked={!!data.code} onChange={(e) => patch({code: e.target.checked})} />
            同时让 Agent 编写分层绘图脚本，试片前单独授权
          </label>
        )}
        {ai && (
          <small>
            {kind === 'reference' && data.reference
              ? '可用的参考片已自动生成 Skill。此处会另建一个风格，将拆解结果和参考帧发送至执行模型，可能产生费用。'
              : '将描述与参考帧发送至执行模型，生成完整可编辑规则，可能产生费用。'}
          </small>
        )}
        <button className="primary" disabled={busy}>
          {busy ? '正在适配…' : ai ? '授权生成并检查' : '导入并检查'}
        </button>
      </div>
    </form>
  );
}

function Trial({entry, v, run, onOpen, busy, fframesAvailable, rustAvailable}) {
  const [settings, set] = useState({seconds: 15, speed: 1});
  const [text, write] = useState('');
  const [media, record] = useState();
  const [srt, captions] = useState();
  const [asset, setAsset] = useState();
  const [redraw, setRedraw] = useState(false);
  const cat = entry.id === 'gouache' && v.number === 1 && !text.trim() && !asset && !media;
  const fframes = settings.renderEngine === 'fframes';
  const local =
    ((cat && !(fframes && redraw)) ||
      (v.engine === 'javascript' && text.trim())) &&
    !media &&
    settings.quality !== 'fine';
  return (
    <div className="sk-trial">
      <h3>制作 10–15 秒试片</h3>
      <div className="sk-stack">
        <Input.TextArea
          rows={3}
          placeholder={
            entry.id === 'gouache'
              ? '留空使用五镜橘猫样例，或输入新题材讲稿'
              : '留空由 Agent 准备试片，或填写讲稿'
          }
          value={text}
          onChange={(e) => write(e.target.value)}
        />
        <div className="sk-line">
          <File label="旁白" accept="audio/*" change={record} />
          <File label="原速字幕" accept=".srt" change={captions} />
          <File label={v.engine === 'layers' ? '参考图' : '素材'} accept="image/*" change={setAsset} />
        </div>
        {media && <VoiceChoice enhanced={settings.voiceEnhanced} disabled={busy}
          onChange={voiceEnhanced => set({...settings, voiceEnhanced})}/>}
        <div className="sk-options">
          <RenderEnginePicker value={settings.renderEngine} available={fframesAvailable} disabled={busy}
            local={local} adapter={v.engine === 'javascript'} rustAvailable={rustAvailable}
            onChange={renderEngine => {setRedraw(false); set({...settings, renderEngine});}}/>
          <Options trial settings={settings} set={set} defaults={v.defaults} busy={busy} />
        </div>
        {cat && fframes && settings.quality !== 'fine' && <label>
          <input type="checkbox" checked={redraw} disabled={busy || rustAvailable === false}
            onChange={e => setRedraw(e.target.checked)}/>
          用大模型编写 Rust，重绘橘猫样例
        </label>}
        {media && !srt && <small>原声音轨将发送至口播听写模型，可能产生费用。</small>}
        <small>
          {local
            ? '本机渲染 · 中文合成旁白 · 不调用远程模型'
            : v.engine === 'gouache' && !media
              ? '试片内容、规则和审核帧将发送至执行模型，旁白由工作台配置的百炼语音模型合成，可能产生费用。'
              : v.engine === 'layers'
                ? 'Agent 会读取规则和所选参考资料，在本机沙箱运行绘图代码并逐镜看图返工。规划、绘制和审核可能多次调用模型。'
                : '将发送试片内容、规则及审核帧至执行模型，可能产生费用。'}
        </small>
        <button
          className="primary"
          disabled={
            busy ||
            (fframes && (!fframesAvailable || (!local && v.engine !== 'javascript' && rustAvailable === false))) ||
            v.gaps.length > 0 ||
            v.state === 'draft' ||
            (v.engine === 'javascript' && !v.grants.includes('script'))
          }
          onClick={() =>
            run(async () => {
              const p = await request('/api/films', {
                ...settings,
                trial: true,
                skill: entry.id,
                number: v.number,
                text,
                model: !local,
                audioInput: !!media && !srt,
                media: media && (await upload(media)),
                srt: srt && (await upload(srt)),
                asset: asset && (await upload(asset)),
              });
              onOpen(p.id);
            })
          }
        >
          {local ? '生成本地试片' : '授权制作试片'}
        </button>
      </div>
    </div>
  );
}

function Rules({version, body}) {
  const [raw, toggle] = useState(false);
  const sections = body.split(/\n(?=## )/);
  return (
    <>
      <div className="sk-line">
        <strong>适用环节</strong>
        {version.scopes?.length ? (
          version.scopes.map((scope) => (
            <span className="sk-badge" key={scope}>
              {scope}
            </span>
          ))
        ) : (
          <small>自动判断</small>
        )}
        <span className="sk-space" />
        <button className="text-button" onClick={() => toggle(!raw)}>
          {raw ? '阅读模式' : '查看原文'}
        </button>
      </div>
      {raw ? (
        <pre>{version.rules}</pre>
      ) : (
        <div className="sk-reading">
          {sections.map((section, i) => {
            const [title, ...lines] = section.split('\n');
            const content = title.startsWith('## ') ? lines : [title, ...lines];
            return (
              <div key={i}>
                {title.startsWith('## ') && <h3>{title.slice(3)}</h3>}
                {content
                  .filter((line) => line.trim())
                  .map((line, j) => (
                    <p key={j}>{line.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/^- /, '• ')}</p>
                  ))}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function StylePreview({entry, version, thumbnail = false}) {
  const [coverFailed, setCoverFailed] = useState(false);
  const trial = version.baseline || version.tests.at(-1);
  const cover = entry.referenceId && !coverFailed
    ? `/api/douyin/downloads/${entry.referenceId}/cover.jpg`
    : undefined;
  const className = thumbnail ? 'sk-art' : 'sk-poster';

  if (trial?.passed && (!thumbnail || !cover)) {
    return (
      <video
        key={trial.file}
        aria-label={thumbnail ? undefined : '风格试片'}
        controls={!thumbnail}
        muted={thumbnail}
        playsInline
        preload="metadata"
        poster={cover}
        src={fileURL(trial.project, trial.file) + (thumbnail ? '#t=0.35' : '')}
      />
    );
  }
  if (cover) {
    return (
      <img
        className={className + ' sk-reference-cover'}
        src={cover}
        alt={thumbnail ? '' : version.name + '的参考视频封面'}
        onError={() => setCoverFailed(true)}
      />
    );
  }
  if (entry.id === 'free') {
    return <img className={className} src={ideaCover} alt={thumbnail ? '' : '跟随创意，纸飞机从展开的书页间飞向天空'} />;
  }
  if (thumbnail) return <span className="sk-art"><Icon name="layers" size={23} /></span>;
  return (
    <div className="sk-poster">
      <Icon name="library" size={40} />
      <strong>暂无试片</strong>
      <small>验证后可在此预览</small>
    </div>
  );
}

function Detail({entry, v, select, projects, run, onOpen, onUse, busy, fframesAvailable, rustAvailable}) {
  const [modal, contextHolder] = Modal.useModal();
  const [rules, write] = useState(v.rules);
  const [name, rename] = useState(v.name);
  const [assets, add] = useState({});
  const [tuning, tune] = useState('');
  const [editing, edit] = useState(false);
  const manage = (action, extra = {}) =>
    run(() => request('/api/skills/' + entry.id, {action, number: v.number, ...extra}));
  const last = v.tests.at(-1);
  const preview = v.baseline || last;
  const linked = projects.filter((p) => p.skill === entry.id && p.number === v.number);
  const suggestions = {};
  for (const p of projects.filter((p) => p.skill === entry.id))
    for (const f of p.feedback) (suggestions[f.message] ??= []).push(p.name);
  const pendingScript = v.engine === 'javascript' && !v.grants.includes('script');
  const [tab, show] = useState(
    v.gaps.length ? 'rules' : pendingScript ? 'files' : v.state === 'ready' ? 'trial' : 'rules',
  );
  const canEdit = entry.id !== 'free';
  const menu = [
    {key: 'copy', label: '复制风格', onClick: () => manage('copy', {name: v.name + ' 副本'})},
    {key: 'download', label: <a href={'/api/skills/' + entry.id + '/' + v.number + '/export'}>导出 ZIP</a>},
    canEdit && {key: 'check', label: '重新检查', onClick: () => manage('check')},
    canEdit &&
      !['published', 'draft'].includes(v.state) && {
        key: 'draft',
        label: '保存草稿',
        onClick: () => manage('draft'),
      },
    canEdit &&
      !!entry.active && {
        key: 'disable',
        label: entry.disabled ? '恢复使用' : '停用',
        onClick: () => manage('disable'),
      },
    canEdit &&
      v.state === 'published' &&
      entry.active !== v.number && {key: 'rollback', label: '回滚到此版', onClick: () => manage('rollback')},
    canEdit && {type: 'divider'},
    canEdit && {
      key: 'delete',
      danger: true,
      label: '删除风格',
      onClick: () =>
        modal.confirm({
          title: '删除风格？',
          content: `「${v.name}」将从“制作风格”中移除，已锁定该风格的工程会保留。`,
          okText: '删除风格',
          okButtonProps: {danger: true},
          cancelText: '取消',
          onOk: () => manage('delete'),
        }),
    },
  ].filter(Boolean);
  const tabs = [
    ['rules', '制作规则' + (v.gaps.length ? ' · ' + v.gaps.length + ' 项待补齐' : '')],
    ['files', pendingScript ? '权限待确认' : '文件与权限'],
    ...(canEdit
      ? [
          ['trial', '制作试片'],
          ['tune', '调教与反馈'],
        ]
      : []),
    ['history', '验证与项目'],
  ];
  const [description, ...body] = v.rules
    .replace(/^---[\s\S]*?---/, '')
    .replace(/^# .+/m, '')
    .trim()
    .split('\n');
  return (
    <div className="sk-detail">
      {contextHolder}
      <div className="sk-line sk-title">
        <h2>{v.name}</h2>
        <Status entry={entry} version={v} />
        <span className="sk-space" />
        <Pick
          label="版本"
          value={v.number}
          options={entry.versions.map((x) => [
            x.number,
            'v' +
              x.number +
              (entry.versions.length > 1 ? ' · ' + states[x.state] : '') +
              (entry.active === x.number ? ' · 当前' : ''),
          ])}
          onChange={select}
        />
        <Dropdown trigger={['click']} menu={{items: menu}} placement="bottomRight">
          <button disabled={busy} className="icon-button" aria-label="更多风格操作">
            <Icon name="more" />
          </button>
        </Dropdown>
      </div>
      <div className="sk-presentation">
        <StylePreview entry={entry} version={v} />
        <div className="sk-overview">
          <div className="sk-stack">
            <small>
              {v.origin} · {adaptation(v)}
            </small>
            <p className="sk-description">{description}</p>
          </div>
          <dl className="sk-stats">
            <div>
              <dt>默认帧率</dt>
              <dd>{v.defaults?.fps || 30} fps</dd>
            </div>
            <div>
              <dt>旁白速度</dt>
              <dd>{v.defaults?.speed || 1} 倍</dd>
            </div>
            <div>
              <dt>关联项目</dt>
              <dd>{linked.length} 个</dd>
            </div>
          </dl>
          <div className="sk-line">
            {v.state === 'confirm' && (
              <button
                className="primary"
                disabled={busy || !preview?.passed}
                onClick={() =>
                  modal.confirm({
                    title: '确认上架风格？',
                    content: `请确认已观看「${v.name}」v${v.number} 的试片并认可效果。上架后，新项目即可使用此版本。`,
                    okText: '确认上架',
                    cancelText: '取消',
                    onOk: () => manage('publish', {confirm: true, file: preview.file}),
                  })
                }
              >
                确认试片并上架
              </button>
            )}
            {!!entry.active && !entry.disabled && (
              <button
                className={v.state === 'confirm' ? 'secondary' : 'primary'}
                onClick={() => onUse({skill: entry.id, number: entry.active})}
              >
                使用 v{entry.active} 创作
              </button>
            )}
            {preview?.passed && !preview.detached && (
              <button className="secondary" onClick={() => onOpen(preview.project)}>
                <Icon name="library" size={16} />
                试片工程与报告
              </button>
            )}
            {canEdit && !preview?.passed && (
              <button
                className="secondary"
                onClick={() => show(v.gaps.length ? 'rules' : pendingScript ? 'files' : 'trial')}
              >
                {v.gaps.length ? '补齐文件' : pendingScript ? '查看授权' : '设置试片'}
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="sk-line sk-tabbar">
        <Tabs options={tabs} value={tab} onChange={show} label="风格详情" />
        {canEdit && tab === 'rules' && !v.gaps.length && (
          <button className="wb-ghost-btn" onClick={() => edit(!editing)}>
            <Icon name="rewrite" size={15} />
            {editing ? '取消编辑' : '编辑新版'}
          </button>
        )}
      </div>
      <div className="sk-sections">
        <section className="sk-stack" hidden={tab !== 'files'}>
          <p>运行依赖 · {v.dependencies.join('、')}</p>
          <p>导入脚本涉及 · {v.permissions.join('、') || '无'}。未授权的外部脚本不执行。</p>
          <p>适配方式 · {adaptation(v)}</p>
          <p>声明环节 · {v.scopes?.join('、') || '根据制作规则自动判断'}，其余环节沿用工作台默认能力。</p>
          <pre>{v.files.join('\n')}</pre>
          {entry.id !== 'free' && (
            <label>
              <input
                type="checkbox"
                checked={v.grants.includes('model')}
                onChange={(e) =>
                  manage('grant', {model: e.target.checked, script: v.grants.includes('script')})
                }
              />
              记住本版模型调用授权
            </label>
          )}
          {v.engine === 'layers' && v.files.some(file => file.endsWith('.py')) && (
            <label>
              <input type="checkbox" checked={v.grants.includes('script')}
                onChange={e => manage('grant', {model: v.grants.includes('model'), script: e.target.checked})} />
              允许新项目在本机沙箱内只读访问本版文件、导入 Python 绘图工具。禁止联网、写文件和启动其他进程。
            </label>
          )}
          {v.engine === 'javascript' && (
            <label>
              <input
                type="checkbox"
                checked={v.grants.includes('script')}
                onChange={(e) =>
                  manage('grant', {model: v.grants.includes('model'), script: e.target.checked})
                }
              />
              授权本版 scripts/vidflow.js 在独立 JavaScriptCore 中绘制，无文件和网络接口
            </label>
          )}
        </section>
        <section hidden={tab !== 'rules'} className="sk-stack">
          {v.gaps.map((g, i) => (
            <div className="sk-warning" key={i}>
              <strong>必需 · {g.path}</strong> {g.why}
              {g.path && <File label="指定文件" change={(f) => add({...assets, [g.path]: f})} />}
              {g.install && (
                <button className="secondary" onClick={() => manage('install', {confirm: true})}>
                  授权安装到独立环境
                </button>
              )}
            </div>
          ))}
          {editing || v.gaps.length ? (
            <>
              <Input aria-label="名称" value={name} onChange={(e) => rename(e.target.value)} />
              <Input.TextArea
                aria-label="制作规则"
                rows={12}
                value={rules}
                onChange={(e) => write(e.target.value)}
              />
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run(async () =>
                    request('/api/skills/' + entry.id, {
                      action: 'edit',
                      name,
                      rules,
                      number: v.number,
                      files: await Promise.all(
                        Object.entries(assets).map(async ([name, file]) => ({name, key: await upload(file)})),
                      ),
                    }),
                  )
                }
              >
                保存新版并检查
              </button>
            </>
          ) : (
            <Rules version={v} body={body.join('\n').trim()} />
          )}
          {v.gaps.length > 0 && (
            <button className="secondary" disabled={busy} onClick={() => manage('check')}>
              重新检查
            </button>
          )}
        </section>
        {canEdit && (
          <>
            <section hidden={tab !== 'trial'}>
              {pendingScript && <p className="sk-warning">请先在文件与权限中确认脚本授权。</p>}
              {v.gaps.length > 0 && <p className="sk-warning">请先在制作规则中补齐文件。</p>}
              {v.state === 'draft' && (
                <button className="secondary" disabled={busy} onClick={() => manage('check')}>
                  检查草稿
                </button>
              )}
              <Trial {...{entry, v, run, onOpen, busy, fframesAvailable, rustAvailable}} />
            </section>
            <section hidden={tab !== 'tune'} className="sk-stack">
              {Object.entries(suggestions)
                .filter(([, names]) => names.length > 1)
                .map(([message, names]) => (
                  <button className="secondary" key={message} onClick={() => tune(tuning + '\n' + message)}>
                    采纳「{message}」 · {names.join('、')}
                  </button>
                ))}
              <Input.TextArea
                rows={3}
                placeholder="写入下一个待验证版本，例如，让角色动作在切镜前停留半秒。"
                value={tuning}
                onChange={(e) => tune(e.target.value)}
              />
              <button
                className="secondary"
                disabled={!tuning.trim() || busy}
                onClick={() => manage('edit', {name, append: tuning})}
              >
                保存为待验证新版
              </button>
            </section>
          </>
        )}
        <section hidden={tab !== 'history'} className="sk-stack">
          <h3>验证记录（{v.tests.length}）</h3>
          {v.tests.map((t, i) => (
            <p key={i}>
              {new Date(t.at * 1000).toLocaleString()} · r{t.revision} · {t.language === 'rust' ? 'FFrames · Rust' : t.renderEngine === 'fframes' ? 'FFrames' : '跟随风格'} · {t.passed ? '通过' : t.error}
            </p>
          ))}
          <h3>关联项目（{linked.length}）</h3>
          {linked.map((p) => (
            <button key={p.id} className="text-button" onClick={() => onOpen(p.id)}>
              {p.name} · {p.stage}
            </button>
          ))}
        </section>
      </div>
    </div>
  );
}

export function SkillLibrary({onOpen, onUse, profiles, initial}) {
  const [data, setData] = useState({skills: [], projects: []});
  const [query, search] = useState('');
  const [id, choose] = useState(initial || 'gouache');
  const [num, select] = useState(0);
  const [creating, create] = useState(false);
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const refresh = async (signal) => {
    const r = await request('/api/skills', null, signal);
    if (!signal?.aborted) setData(r);
  };
  useEffect(() => poll(refresh, 5000, (e) => fail(e.message)), []);
  async function run(fn) {
    wait(true);
    fail('');
    try {
      const result = await fn();
      if (result?.versions) {
        choose(result.id);
        select(0);
        create(false);
        search('');
      }
      await refresh();
    } catch (e) {
      fail(e.message);
    } finally {
      wait(false);
    }
  }
  const list = data.skills.filter((s) =>
    s.versions.some((v) => (v.name + v.origin).toLowerCase().includes(query.toLowerCase())),
  );
  const entry = list.find((s) => s.id === id) || list[0];
  const v = entry?.versions.find((v) => v.number === num) || entry?.versions.at(-1);
  return (
    <section className="sk wb-workspace wb-page sk-library">
      <div className="sk-layout">
        <aside>
          <div className="sk-list-head sk-stack">
            <div className="sk-line">
              <h3>我的风格（{list.length}）</h3>
              <button
                className="primary wb-btn-sm"
                disabled={busy}
                onClick={() => {
                  create(true);
                  fail('');
                }}
              >
                <Icon name="plus" size={15} />
                新建风格
              </button>
            </div>
            <Input
              prefix={<Icon name="search" size={16} />}
              allowClear
              aria-label="搜索风格"
              placeholder="搜索名称或来源"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          <div className="sk-list">
            {list.map((s) => {
              const x = s.versions.at(-1);
              return (
                <button
                  className="sk-item"
                  key={s.id}
                  aria-pressed={!creating && entry?.id === s.id}
                  disabled={busy}
                  onClick={() => {
                    choose(s.id);
                    select(0);
                    create(false);
                    fail('');
                  }}
                >
                  <StylePreview entry={s} version={x} thumbnail />
                  <span className="sk-item-text">
                    <strong>{x.name}</strong>
                    <small>
                      v{x.number} · {x.origin}
                    </small>
                    <Status entry={s} version={x} />
                    {!!s.active && s.active !== x.number && <small>v{s.active} 可用</small>}
                  </span>
                </button>
              );
            })}
            {!list.length && <p className="sk-empty">没有匹配的风格</p>}
          </div>
        </aside>
        <article key={creating ? 'new' : entry?.id + '-' + v?.number} aria-busy={busy}>
          {error && (
            <p role="alert" className="sk-warning">
              {error}
            </p>
          )}
          {busy && <small role="status">正在处理，请稍候…</small>}
          {creating ? (
            <ImportForm
              {...{run, profiles, busy}}
              projects={data.projects}
              close={() => {
                create(false);
                fail('');
              }}
            />
          ) : v ? (
            <Detail {...{entry, v, run, select, onUse, onOpen, busy}} projects={data.projects}
              fframesAvailable={data.fframesAvailable} rustAvailable={data.rustAvailable} />
          ) : (
            <div className="sk-empty">{query ? '试试其他名称或来源' : '正在读取风格…'}</div>
          )}
        </article>
      </div>
    </section>
  );
}
