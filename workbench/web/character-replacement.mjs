// Keep edits inside the drawing brief. Spoken anchors, captions, assets and host cues stay intact.
export function suggestedCharacter(scenes) {
  for (const scene of scenes) {
    if (scene.shotType !== 'mechanism') continue;
    const descriptions = [scene.direction?.action || scene.visualAction, scene.camera, ...scene.beats.flatMap(b => [b.label, b.value])];
    for (const text of descriptions) {
      const match = text?.match(/(像素|体素)(?:猫咪|小猫|猫|狗狗|小狗|兔子|小熊|萌宠|吉祥物)/);
      if (match) return {from: match[0], to: match[1] + '卡通小人'};
    }
  }
  return {from: '', to: ''};
}

export function replaceCharacter(scenes, from, to) {
  const changes = [];
  let count = 0;
  if (!from || !to || from === to) return {scenes, changes, count};
  const human = /小人|人物|男孩|女孩|少年|少女|引导员|工程师|讲解员/.test(to);
  const useShirtColors = /^(像素|体素)卡通小人$/.test(to);
  const next = scenes.map((scene, index) => {
    if (scene.shotType !== 'mechanism') return scene;
    function replace(text, field) {
      if (!text?.includes(from)) return text;
      const parts = text.split(from);
      count += parts.length - 1;
      if (human) {
        for (let i = 0; i < parts.length - 1; i++) {
          parts[i] = parts[i].replace(/([一二两三四五六七八九十几多\d])只((?:原创|可爱|卡通|橘白|灰白)*)$/, '$1位$2');
          if (useShirtColors) {
            parts[i] = parts[i].replace(/橘白和灰白$/, '蓝衣和黄衣两位').replace(/橘白$/, '蓝衣').replace(/灰白$/, '黄衣');
          }
        }
      }
      const result = parts.join(to);
      changes.push({index, field, result});
      return result;
    }
    const before = count;
    const visualAction = replace(scene.direction?.action || scene.visualAction, '主体动作');
    const direction = scene.direction && {...scene.direction, action: visualAction};
    if (direction) {
      for (const [key, label] of [['entry', '入镜状态'], ['exit', '出镜状态'], ['intent', '本镜叙事意图'], ['continuity', '主体造型与场景约定']]) {
        if (direction[key]) direction[key] = replace(direction[key], label);
      }
    }
    const camera = replace(scene.camera, '机位与景别');
    const beats = scene.beats.map((beat, i) => ({
      ...beat, label: replace(beat.label, `第 ${i + 1} 拍对象`), value: replace(beat.value, `第 ${i + 1} 拍画面`),
    }));
    return before === count ? scene : {...scene, visualAction, camera, beats, ...(direction && {direction})};
  });
  return {scenes: next, changes, count};
}
