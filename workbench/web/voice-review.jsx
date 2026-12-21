import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Select} from 'antd';
import {request} from './api';
import {SkeletonField, selectClassNames, useMinSkeleton} from './ui';
import {TranscriptCorrection} from './transcript-correction';

export function VoiceUploadReview({job, busy, onAction, onUploadVoice}) {
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [fileError, setFileError] = useState('');
  const [transcriptEdits, setTranscriptEdits] = useState(null);
  const [audioChoice, setAudioChoice] = useState(job.voiceAudioChoice || 'enhanced');
  const [playbackError, setPlaybackError] = useState('');
  const input = React.useRef(null);
  const enhanced = React.useRef(null);
  const original = React.useRef(null);
  const audition = React.useRef(null);
  const stopAudition = useCallback(() => {
    const current = audition.current;
    if (!current) return;
    audition.current = null;
    clearTimeout(current.timer);
    current.player.removeEventListener('pause', current.onPause);
    current.player.pause();
  }, []);
  useEffect(() => stopAudition, [stopAudition, audioChoice, job.id, job.voiceFull?.version]);
  useEffect(() => {
    setTranscriptEdits(null);
    setAudioChoice(job.voiceAudioChoice || 'enhanced');
  }, [job.id, job.voiceFull?.version]);
  const limits = job.voiceUploadLimits;
  const audioSource = job.sourceType === 'audio';
  const working = ['queued', 'running'].includes(job.status);
  const locked = busy || working || uploading;
  const ready = job.status === 'review' && job.voiceState === 'full_ready' && job.voiceFull;
  const audioBase = `/api/jobs/${job.id}/`;
  const enhancedFile = job.voiceAudioChoice === 'original' ? 'narration-enhanced.wav' : 'narration.wav';
  const transcript = transcriptEdits ?? job.voiceTranscript ?? [];

  function transcriptPayload(rows) {
    const corrections = {};
    rows.forEach((segment, index) => {
      if (segment.words && segment.text !== job.voiceTranscript[index].text) {
        corrections[index] = segment.words.map(word => word.text);
      }
    });
    return {transcriptTexts: rows.map(segment => segment.text), transcriptWordTexts: corrections};
  }

  async function saveProof(rows) {
    if (!await onAction('save_voice_transcript', transcriptPayload(rows))) return false;
    setTranscriptEdits(null);
    return true;
  }

  async function upload() {
    if (!file || locked) return;
    if (limits && file.size > limits.bytes) {
      setFileError('录音超过上传上限，请压缩或缩短后重新上传。');
      return;
    }
    setFileError('');
    setUploading(true);
    try {
      if (await onUploadVoice(file)) {
        setFile(null);
        if (input.current) input.current.value = '';
      }
    } finally {
      setUploading(false);
    }
  }

  async function playSegment(index) {
    const {start} = transcript[index];
    const player = audioChoice === 'original' ? original.current : enhanced.current;
    if (!player) return;
    stopAudition();
    const end = Math.min(transcript[index].end ?? Infinity, transcript[index + 1]?.start ?? Infinity,
      job.voiceFull.duration * 1000) / 1000;
    if (end <= start / 1000) return;
    const current = {player, onPause: () => {
      if (player.paused && audition.current === current) stopAudition();
    }};
    audition.current = current;
    player.addEventListener('pause', current.onPause);
    // Follow the media clock even if playback buffers or the playback rate changes.
    function checkEnd() {
      if (audition.current !== current) return;
      const remaining = end - player.currentTime;
      if (remaining <= 0) {
        stopAudition();
        player.currentTime = end;
      } else {
        current.timer = setTimeout(checkEnd, Math.min(100, remaining * 1000 / player.playbackRate));
      }
    }
    setPlaybackError('');
    try {
      player.currentTime = start / 1000;
      await player.play();
      checkEnd();
    } catch {
      if (audition.current !== current) return;
      stopAudition();
      setPlaybackError('录音播放失败，请在「试听录音」中重试。');
    }
  }

  return <section className="wb-workspace wb-voice-workspace" id="task-review" aria-labelledby="voice-upload-title">
    <div className="wb-three-col wb-voice-grid">
      <aside className="wb-pane wb-pane-left">
        <div className="wb-pane-header">
          <h2 className="wb-pane-title" id="voice-upload-title">上传口播录音</h2>
        </div>
        <div className="wb-form-stack">
          <label className="wb-field">
            <span>{job.voiceFull ? '更换录音文件' : '选择录音文件'}</span>
            <input ref={input} type="file" accept={limits?.formats.join(',') || '.mp3,.wav,.m4a,.aac,.flac'}
              disabled={locked} onChange={event => {setFile(event.target.files[0] || null); setFileError('');}}/>
          </label>
          <small className="wb-muted-copy">MP3、WAV、M4A、AAC、FLAC{limits && ` · 最大 ${Math.round(limits.bytes / 1024**2)} MiB`}</small>
          <p className="wb-muted-copy">{audioSource ? '上传后在本机增强人声并识别口播文字。'
            : '上传按这份稿件录好的音频。本机会自动降噪、增强人声并平衡音量。'}</p>
          <button type="button" className="primary" disabled={!file || locked} onClick={upload}>
            {uploading ? '正在上传录音…' : audioSource ? '上传并识别口播' : '上传并增强人声'}
          </button>
          {fileError && <p className="inline-error" role="alert">{fileError}</p>}
        </div>
      </aside>
      <div className={`wb-pane wb-pane-center wb-voice-script-pane${audioSource ? ' wb-transcript-pane' : ''}`}>
        <div className="wb-pane-header">
          <h2 className="wb-pane-title">{audioSource ? '核对口播文字' : '口播稿'}</h2>
          {audioSource && ready && <span className="wb-transcript-count">{transcript.length} 段</span>}
        </div>
        {audioSource ? ready && transcript.length ? <div className="wb-transcript-review">
          <TranscriptCorrection segments={transcript} onSave={saveProof} locked={locked}
            storageKey={`audio.${job.id}.${job.voiceFull.version}`}
            play={playSegment} pause={stopAudition}/>
          {playbackError && <p className="inline-error" role="alert">{playbackError}</p>}
          <div className="wb-transcript-columns" aria-hidden="true"><span>序号</span><span>时间</span><span>字幕（可编辑）</span></div>
          <ol className="wb-transcript-list">
            {transcript.map((segment, index) => <li className="wb-transcript-row" key={index}>
              <span className="wb-transcript-index">{index + 1}</span>
              <button type="button" className="wb-transcript-play" aria-label={`播放第 ${index + 1} 段录音`}
                title={`从 ${(segment.start / 1000).toFixed(1)} 秒播放本句`} onClick={() => playSegment(index)}>
                {(segment.start / 1000).toFixed(1)}s
              </button>
              <input type="text" className="wb-transcript-text" disabled={locked} aria-label={`第 ${index + 1} 段口播文字`}
                title={segment.text} value={segment.text} onChange={event => {
                  const text = event.target.value;
                  setTranscriptEdits(transcript.map((item, i) =>
                    i === index ? {...item, text, words: undefined} : item));
                }}/>
            </li>)}
          </ol>
        </div> : <p className="wb-muted-copy">识别结果会显示在这里。</p> : <>
          <h3 className="wb-ref-title">{job.draft?.title}</h3>
          <div className="wb-voice-script-body">{job.approvedNarration}</div>
        </>}
      </div>
      <aside className="wb-pane wb-pane-right wb-voice-audio-pane">
        <div className="wb-pane-header"><h2 className="wb-pane-title">试听录音</h2></div>
        {working && job.voiceUpload && <p className="wb-muted-copy">正在处理 {job.voiceUpload.filename}</p>}
        {job.voiceFull ? <>
          <p className="wb-audio-choice-intro">对比试听后，选择用于成片的声音。</p>
          <div className={`wb-audio-card wb-choice-card${audioChoice === 'enhanced' ? ' is-matched' : ''}`}>
            <label className="wb-audio-choice"><input type="radio" name="voice-audio-choice" value="enhanced" checked={audioChoice === 'enhanced'} disabled={locked || !ready} onChange={() => setAudioChoice('enhanced')}/><span><strong>增强版</strong><small>降噪、提亮人声并平衡音量</small></span>{audioChoice === 'enhanced' && <em>用于成片</em>}</label>
            <p className="wb-audio-meta">{job.voiceFull.filename} · {job.voiceFull.duration.toFixed(1)} 秒</p>
            <audio ref={enhanced} controls preload="metadata" aria-label="试听增强版"
              onPlay={() => original.current?.pause()} src={`${audioBase}${enhancedFile}?v=${job.voiceFull.version}`}/>
          </div>
          <div className={`wb-audio-card wb-choice-card${audioChoice === 'original' ? ' is-matched' : ''}`}>
            <label className="wb-audio-choice"><input type="radio" name="voice-audio-choice" value="original" checked={audioChoice === 'original'} disabled={locked || !ready} onChange={() => setAudioChoice('original')}/><span><strong>原声</strong><small>保留录音原有的声音</small></span>{audioChoice === 'original' && <em>用于成片</em>}</label>
            <audio ref={original} controls preload="metadata" aria-label="试听原声" onPlay={() => enhanced.current?.pause()}
              src={`${audioBase}narration-original.wav?v=${job.voiceFull.version}`}/>
          </div>
        </> : !working && <p className="wb-muted-copy">处理完成后，可以在这里试听增强版和原声。</p>}
      </aside>
    </div>
    <footer className="wb-bottom-bar">
      <div className="wb-bottom-actions">
        {!audioSource && <button type="button" className="secondary" disabled={locked} onClick={() => onAction('return_script')}>
          返回口播稿
        </button>}
        <button type="button" className="primary"
          disabled={locked || !ready || (audioSource && !transcript.some(segment => segment.text.trim()))}
          onClick={() => onAction('approve_voice', {voiceAudioChoice: audioChoice,
            ...(audioSource ? transcriptPayload(transcript) : {})})}>
          {audioSource ? '确认口播，进入分镜' : '确认录音，进入分镜'}
        </button>
      </div>
    </footer>
  </section>;
}

export function VoiceReview({job, busy, onAction, openSettings}) {
  const [catalog, setCatalog] = useState(null);
  const [catalogError, setCatalogError] = useState('');
  const showCatalogSkeleton = useMinSkeleton(!catalog && !catalogError);
  const config = job.voiceConfig || job.voiceSelection || job.voicePreview;
  const [model, setModel] = useState(config?.model || 'cosyvoice-v3-flash');
  const [voice, setVoice] = useState(config?.voice || 'longanzhi_v3');
  const [seconds, setSeconds] = useState(config?.seconds || 10);

  useEffect(() => {
    const controller = new AbortController();
    request('/api/voice-catalog', null, controller.signal)
      .then(data => { if (!controller.signal.aborted) setCatalog(data); })
      .catch(err => { if (!controller.signal.aborted) setCatalogError(err.message); });
    return () => controller.abort();
  }, []);

  const voiceModels = useMemo(() => (catalog?.models || []).map(item => ({value: item.id, label: item.label})), [catalog]);
  const availableVoices = useMemo(() => (catalog?.voices || []).filter(item => item.model === model), [catalog, model]);
  const voiceLabelOf = useCallback((m, v) => {
    const hit = (catalog?.voices || []).find(item => item.model === m && item.id === v);
    return hit ? hit.label : v;
  }, [catalog]);

  const controlsDisabled = busy || job.status !== 'review';
  const previewMatched = !!job.voicePreview
    && job.voicePreview.model === model
    && job.voicePreview.voice === voice
    && job.voicePreview.seconds === seconds;
  const fullMatched = previewMatched && job.voiceState === 'full_ready' && !!job.voiceFull;

  const narration = job.draft?.narration || '';
  const previewApproxChars = Math.min(narration.length, Math.round(seconds * 4.2));
  const previewExcerpt = narration.slice(0, previewApproxChars);
  const restExcerpt = narration.slice(previewApproxChars);

  return <section className="wb-workspace wb-voice-workspace" id="task-review" aria-labelledby="voice-title">
    <div className="wb-three-col wb-voice-grid">
      {/* Left pane: Voice config */}
      <aside className="wb-pane wb-pane-left">
        <div className="wb-pane-header">
          <span className="wb-pane-title" id="voice-title">配音设置</span>
          <button type="button" className="text-button" onClick={openSettings}>设置百炼 API Key</button>
        </div>
        {!catalogError && (showCatalogSkeleton || !catalog) ? <SkeletonField rows={3} label="正在读取声音目录…"/> : <div className="wb-form-stack">
          <label className="wb-field">
            <span>配音模型</span>
            <Select className="workbench-select" classNames={selectClassNames} aria-label="配音模型"
              value={model} disabled={controlsDisabled} options={voiceModels}
              onChange={value => {
                setModel(value);
                if (!(catalog?.voices || []).some(item => item.model === value && item.id === voice)) {
                  const first = (catalog?.voices || []).find(item => item.model === value);
                  setVoice(first?.id || 'longanzhi_v3');
                }
              }}/>
          </label>
          <label className="wb-field">
            <span>声音角色</span>
            <Select className="workbench-select" classNames={selectClassNames} aria-label="声音角色"
              value={voice} disabled={controlsDisabled} showSearch optionFilterProp="label"
              options={availableVoices.map(item => ({value: item.id, label: item.label}))}
              onChange={setVoice}/>
          </label>
          <label className="wb-field">
            <span>试听时长</span>
            <Select className="workbench-select" classNames={selectClassNames} aria-label="试听时长"
              value={seconds} disabled={controlsDisabled}
              options={[{value: 5, label: '前 5 秒'}, {value: 10, label: '前 10 秒'}]}
              onChange={setSeconds}/>
          </label>
        </div>}

        {catalogError && <p className="inline-error" role="alert">声音目录加载失败：{catalogError}</p>}
      </aside>

      {/* Center pane: Full narration + highlighted audition range */}
      <div className="wb-pane wb-pane-center wb-voice-script-pane">
        <div className="wb-pane-header">
          <span className="wb-pane-title">口播稿</span>
        </div>
        <h3 className="wb-ref-title">{job.draft?.title || job.sourceTitle || '口播正文'}</h3>
        <div className="wb-voice-script-body">
          <mark className="wb-voice-range-mark">{previewExcerpt}</mark>
          <span>{restExcerpt}</span>
        </div>
      </div>

      {/* Right pane: Short preview & full audio playback */}
      <aside className="wb-pane wb-pane-right wb-voice-audio-pane">
        <div className="wb-pane-header">
          <span className="wb-pane-title">试听与完整配音</span>
        </div>

        {/* Short Preview Card */}
        <div className={`wb-audio-card${previewMatched ? ' is-matched' : job.voicePreview ? ' is-stale' : ''}`}>
          <div className="wb-audio-card-head">
            <h3>试听片段</h3>
            {previewMatched ? <span className="wb-pill wb-pill-done">已生成</span>
              : job.voicePreview ? <span className="wb-pill wb-pill-warn">需重新试听</span>
                : <span className="wb-pill">待生成</span>}
          </div>
          {job.voicePreview && <>
            <p className="wb-audio-meta">
              {voiceLabelOf(job.voicePreview.model, job.voicePreview.voice)} · {job.voicePreview.model} · 最长 {job.voicePreview.seconds} 秒
            </p>
            <audio controls preload="metadata" aria-label="播放试听片段"
              src={`/api/jobs/${job.id}/voice-preview.wav?v=${job.voicePreview.version}`}/>
          </>}
        </div>

        {/* Full Narration Card */}
        <div className={`wb-audio-card${fullMatched ? ' is-matched' : job.voicePrevious ? ' is-stale' : ''}`}>
          <div className="wb-audio-card-head">
            <h3>完整配音</h3>
            {fullMatched ? <span className="wb-pill wb-pill-done">已合成</span>
              : job.voicePrevious ? <span className="wb-pill wb-pill-warn">上一版配音</span>
                : <span className="wb-pill">待合成</span>}
          </div>
          {fullMatched ? <>
            <p className="wb-audio-meta">
              {voiceLabelOf(model, voice)} · {model}
            </p>
            <audio controls preload="metadata" aria-label="播放完整配音"
              src={`/api/jobs/${job.id}/narration.wav?v=${job.voiceFull.version}`}/>
          </> : job.voicePrevious ? <>
            <p className="wb-audio-meta">重新合成将覆盖上一版配音。</p>
            <audio controls preload="metadata" aria-label="播放当前配音"
              src={`/api/jobs/${job.id}/narration.wav?v=${job.version}`}/>
          </> : null}
        </div>
      </aside>
    </div>

    <footer className="wb-bottom-bar">
      <div className="wb-bottom-actions">
        <button type="button" className={previewMatched ? 'secondary' : 'primary'}
          disabled={controlsDisabled || !availableVoices.some(item => item.id === voice)}
          onClick={() => onAction('preview_voice', {model, voice, seconds})}>
          {previewMatched ? '重新试听' : '生成试听'}
        </button>
        <button type="button" className={previewMatched && !fullMatched ? 'primary' : 'secondary'}
          disabled={controlsDisabled || !previewMatched}
          onClick={() => onAction('generate_voice')}>
          {fullMatched ? '重新合成完整配音' : '合成完整配音'}
        </button>
        <button type="button" className="primary" disabled={controlsDisabled || !fullMatched}
          onClick={() => onAction('approve_voice')}>
          确认配音，进入分镜
        </button>
      </div>
    </footer>
  </section>;
}
