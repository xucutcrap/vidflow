import React, {useRef, useState} from 'react';
import {Input, Modal} from 'antd';
import {Icon} from './ui';

const token = /[A-Za-z][A-Za-z0-9]*|〇/g;
const reading = (rules, word) => Object.hasOwn(rules || {}, word) ? rules[word] : word;
export const spokenLine = (line, rules) => line.replace(token, word => reading(rules, word));

export function FilmReadings({p, lines, rules, busy, apply, onOpen, board = false}) {
  const [draft, edit] = useState(null);
  const [listening, listen] = useState(null);
  const [problem, report] = useState('');
  const player = useRef(null);
  const words = new Map();
  lines.forEach((line, index) => {
    for (const word of new Set(line.match(token))) {
      if (!words.has(word)) words.set(word, []);
      words.get(word).push(index);
    }
  });
  if (!words.size || !p.readingSuggestions) return null;
  const next = Object.fromEntries([...words.keys()].flatMap(word => {
    const value = reading(draft ?? rules, word).trim();
    return value && value !== word ? [[word, value]] : [];
  }));
  const count = lines.filter(line => spokenLine(line, next) !== spokenLine(line, rules)).length;
  const suggested = [...words.keys()].filter(word => reading(p.readingSuggestions, word) !== word);
  const remaining = suggested.filter(word => reading(next, word) !== p.readingSuggestions[word]);
  const unfilled = remaining.filter(word => !Object.hasOwn(next, word));
  const matched = suggested.length - remaining.length;
  const update = (word, value) => edit(old => ({...old, [word]: value}));
  function close() {
    player.current?.pause();
    listen(null);
    edit(null);
  }
  function play(index) {
    const audio = player.current;
    report('');
    if (index === listening) {
      audio.pause();
      listen(null);
      return;
    }
    audio.src = '/api/films/' + p.id + '/speech/' + index + '.wav?generation=' + p.generation;
    audio.playbackRate = p.speed;
    listen(index);
    audio.play().catch(e => {
      if (e.name !== 'AbortError') {
        listen(null);
        report('本句暂时无法播放，请检查配音文件。');
      }
    });
  }
  return <>
    <button className="secondary film-readings-button" disabled={busy} onClick={() => {
      onOpen?.();
      report('');
      edit(rules || {});
    }}>配音读音 · {words.size} 项</button>
    <Modal title="配音读音" open={!!draft} onCancel={close} cancelText="取消"
      centered footer={(buttons, {OkBtn}) => count ? buttons : <OkBtn/>}
      okText={!count ? '完成' : board ? '更新配音' : '应用读音'}
      okButtonProps={{disabled: busy && !!count}}
      onOk={async () => {
        if (!count) return close();
        if (!busy && await apply(next) !== false) close();
      }} width={500} destroyOnHidden>
      <div className="sk sk-stack film-readings">
        <small>只改变本片的朗读，字幕保留原文。可将年份里的「〇」读作「零」，或用空格拆开英文字母。清空后按原文朗读。</small>
        {suggested.length > 0 && <div className="sk-line">
          {matched > 0 && <small>{count ? '已填入' : '已采用'} {matched} 个建议读音</small>}
          {unfilled.length > 0 && <button className="text-button" onClick={() =>
            edit({...draft, ...Object.fromEntries(unfilled.map(word => [word, p.readingSuggestions[word]]))})}>
            填入建议读音（{unfilled.length}）</button>}
          {!matched && !unfilled.length && <small>已自定义读音，可逐词恢复建议</small>}
        </div>}
        <div className="film-reading-list">
          {[...words].map(([word, indices]) => {
            const i = indices[0];
            const available = p.speechReady?.[i] && p.script[i].text === lines[i];
            return <div key={word} className="film-reading-row">
              <label><strong>{word}</strong>
                <Input aria-label={word + ' 的读音'} allowClear maxLength={100}
                  placeholder={'原文 · ' + word}
                  value={Object.hasOwn(draft || {}, word) ? draft[word] : ''}
                  onChange={e => update(word, e.target.value)}/></label>
              <div className="sk-line">
                <small>第 {i + 1} 句 · {lines[i]}{indices.length > 1 && '（共 ' + indices.length + ' 句）'}</small>
                {remaining.includes(word) &&
                  <button className="text-button" onClick={() => update(word, p.readingSuggestions[word])}>
                    用 {p.readingSuggestions[word]}</button>}
                {available && <button className="text-button" onClick={() => play(i)}>
                  <Icon name={listening === i ? 'pause' : 'play'} size={13}/>{listening === i ? '暂停' : '听原句'}
                </button>}
              </div>
            </div>;
          })}
        </div>
        <audio ref={player} onEnded={() => listen(null)}/>
        {problem && <small role="alert">{problem}</small>}
        <small role="status">{!count ? '当前读音没有变化，无需重复应用。'
          : busy ? '正在处理，请稍候。'
          : '修改涉及 ' + count + ' 句。' + (board
            ? '更新会合成缺少的配音，可能计费。分镜按新时长对齐，保留原画面。'
            : '应用后请生成配音。读音未变的句子会复用已有配音。')}</small>
      </div>
    </Modal>
  </>;
}
