import {diffArrays} from 'diff';

// Ignore formatting during alignment, but keep the original character positions
// so replacements never move punctuation, segment breaks or word timestamps.
const spoken = /[\p{L}\p{N}]/u;
const number = /[\p{N}零〇一二三四五六七八九十百千万亿两]/u;
const digit = /\p{Nd}/u;
const mismatch = '原稿和口播差异较大，请检查是否为同一份完整讲稿。';

function indexText(rows) {
  const letters = [], positions = [], raw = [];
  rows.forEach((words, segment) => {
    words.forEach((text, word) => {
      const chars = Array.from(text);
      chars.forEach((char, i) => {
        // Decimal points and percentages change the value, even if the digits match.
        const numericSign = (/[.．]/.test(char) && digit.test(raw.at(-1)) && digit.test(chars[i + 1])) ||
          (/[％%‰]/.test(char) && digit.test(raw.at(-1))) ||
          (/[-−+]/.test(char) && digit.test(chars[i + 1]));
        if (spoken.test(char) || numericSign) {
          letters.push(char.normalize('NFKC').toLowerCase());
          positions.push({segment, word, offset: raw.length});
        }
        raw.push(char);
      });
    });
  });
  return {letters, positions, raw};
}

function snippet({raw, positions}, start, end, insertionPoint) {
  const left = insertionPoint ?? positions[start]?.offset ?? raw.length;
  const right = end > start ? positions[end - 1].offset + 1 : left;
  return [raw.slice(Math.max(0, left - 12), left).join(''), raw.slice(left, right).join(''),
    raw.slice(right, right + 12).join('')];
}

export function compareScript(segments, script) {
  const rows = segments.map(segment => segment.words?.map(word => word.text) ?? [segment.text]);
  const source = indexText(rows);
  const target = indexText([[script]]);
  if (!target.letters.length) throw new Error('请提供包含文字或数字的原稿。');
  if (!source.letters.length) throw new Error('请先识别口播文字。');
  const length = Math.max(source.letters.length, target.letters.length);
  if (Math.min(source.letters.length, target.letters.length) < length * .45) throw new Error(mismatch);
  const diff = diffArrays(source.letters, target.letters, {timeout: 700, maxEditLength: 3000});
  if (!diff) throw new Error(mismatch);
  const equal = part => !part.added && !part.removed;
  const matches = diff.reduce((n, part) => n + (equal(part) ? part.count : 0), 0);
  if (matches < length * .45) throw new Error(mismatch);

  const changes = [];
  let a = 0, b = 0;
  for (let i = 0; i < diff.length;) {
    if (equal(diff[i])) {
      a += diff[i].count;
      b += diff[i++].count;
      continue;
    }
    const left = diff[i - 1]?.count;
    const start = a, from = b;
    while (i < diff.length && !equal(diff[i])) {
      if (diff[i].removed) a += diff[i].count;
      else b += diff[i].count;
      i++;
    }
    const right = diff[i]?.count;
    const slots = source.positions.slice(start, a);
    const replacement = target.positions.slice(from, b).map(pos => target.raw[pos.offset]);
    const after = snippet(target, from, b);
    const prev = source.positions[start - 1];
    const next = source.positions[start];
    // At a subtitle boundary, "开始[的]。论力气" finishes the previous line,
    // whereas "开始。[再]论力气" belongs at the start of the next one.
    const insertAfter = !slots.length && (!next || (prev && prev.segment !== next.segment &&
      /^[。！？!?；;，,、.\n]/u.test(after[2]) && !/[。！？!?；;，,、.\n]\s*$/u.test(after[0])));
    const first = insertAfter ? prev : next;
    const segment = first.segment;
    const sameLength = slots.length === replacement.length;
    const before = snippet(source, start, a, insertAfter ? first.offset + 1 : undefined);
    const suggested = sameLength && slots.length <= 6 &&
      (left ?? 0) + (right ?? 0) >= 4 && matches >= length * .6 &&
      !number.test(before[1] + after[1]) && replacement.every(char => spoken.test(char)) &&
      slots.every(pos => spoken.test(source.raw[pos.offset]));
    const line = segments[segment];
    changes.push({segment, lastSegment: slots.at(-1)?.segment ?? segment, start: line.words?.[0]?.begin_time ?? line.start,
      before, after, suggested, offsets: slots.map(pos => pos.offset),
      anchor: first.offset, insertAfter, replacement: replacement.join('')});
  }
  return {rows, changes};
}

export function initialDecisions({changes}) {
  return changes.map(change => change.suggested ? {mode: 'script', value: change.replacement}
    : {mode: 'pending', value: change.before[1]});
}

export function applyCorrections(segments, comparison, decisions) {
  const edits = new Map();
  const prefixes = new Map(), suffixes = new Map();
  comparison.changes.forEach(({offsets, anchor, insertAfter}, index) => {
    const {mode, value} = decisions[index];
    if (mode !== 'script' && mode !== 'edited') return;
    const chars = Array.from(value);
    if (!offsets.length) {
      (insertAfter ? suffixes : prefixes).set(anchor, value);
      return;
    }
    // Spread a replacement across its existing timed positions. Each change
    // addresses the original text, so editing one cannot shift later changes.
    offsets.forEach((offset, i) => {
      const part = chars.slice(Math.floor(i * chars.length / offsets.length),
        Math.floor((i + 1) * chars.length / offsets.length)).join('');
      edits.set(offset, part);
    });
  });
  let offset = 0;
  return comparison.rows.map((row, index) => {
    const segment = segments[index];
    const texts = row.map(text => Array.from(text, char => {
      const index = offset++;
      return (prefixes.get(index) ?? '') + (edits.get(index) ?? char) + (suffixes.get(index) ?? '');
    }).join(''));
    if (texts.every((text, i) => text === row[i])) return segment;
    const text = texts.join('').trim();
    if (!segment.words) return {...segment, text};
    const video = segment.words[0]?.end_time != null;
    if (!video && texts.some(item => !spoken.test(item))) {
      // The audio editor supports whole-line edits, including an empty line.
      return {...segment, text, words: undefined};
    }
    if (video && !spoken.test(text)) {
      throw new Error(`第 ${index + 1} 段没有可显示的文字。请补入文字，或忽略这处差异以保留整段。`);
    }
    const words = [];
    let prefix = '';
    texts.forEach((label, i) => {
      const word = segment.words[i];
      if (!spoken.test(label)) {
        const previous = words.at(-1);
        if (previous) {
          previous.text += label;
          previous.end_time = word.end_time;
        } else prefix += label;
      } else {
        words.push({...word, text: prefix + label, begin_time: words.length ? word.begin_time : segment.words[0].begin_time});
        prefix = '';
      }
    });
    if (video && words.some(word => Array.from(word.text).length > 120)) {
      throw new Error(`第 ${index + 1} 段补入的文字太长，请缩短或忽略这处差异。`);
    }
    return {...segment, text, words};
  });
}
