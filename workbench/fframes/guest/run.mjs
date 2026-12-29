// No WASI, filesystem, network or JS evaluation is exposed to the scene.
// The only imports are checked drawing operations. Never accept raw SVG.
import fs from 'node:fs';

function check(ok, message) {
  if (!ok) throw new Error(message);
}
function number(n) {
  check(Number.isFinite(n) && Math.abs(n) <= 100000, '绘图坐标超限');
  return Math.round(n * 1000) / 1000;
}
function color(rgb) {
  return '#' + (rgb & 0xffffff).toString(16).padStart(6, '0');
}

function render() {
  const {objects, cuts, frames, fps, start, count} = JSON.parse(fs.readFileSync(0, 'utf8'));
  let wasm, depth, parts, budget, operations;
  const decoder = new TextDecoder('utf-8', {fatal: true});
  function emit(s) {
    budget -= s.length;
    check(budget >= 0 && ++operations <= 5000, '单帧绘制过于复杂');
    parts.push(s);
  }
  const draw = Object.assign(Object.create(null), {
    shape(kind, x, y, a, b, size, rgb) {
      [x,y,a,b,size] = [x,y,a,b,size].map(number);
      const c = color(rgb);
      check(size >= 0 && (kind === 2 || (a >= 0 && b >= 0)), '图形尺寸不能为负数');
      if (kind === 0) emit(`<rect x="${x}" y="${y}" width="${a}" height="${b}" rx="${size}" fill="${c}"/>`);
      else if (kind === 1) emit(`<ellipse cx="${x}" cy="${y}" rx="${a}" ry="${b}" fill="${c}"/>`);
      else emit(`<path d="M${x} ${y}L${a} ${b}" stroke="${c}" stroke-width="${size}" stroke-linecap="round"/>`);
    },
    words(kind, ptr, len, x, y, size, rgb) {
      check(len >= 0 && len <= 16384, '路径或文字过长');
      const value = decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len));
      const c = color(rgb);
      size = number(size);
      check(size >= 0 && size <= 4096, '字号或描边宽度超限');
      if (kind === 2) {
        check(len <= 1024, '文字过长');
        const text = value.replace(/[\x00-\x1f]/g, ' ').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        emit(`<text x="${number(x)}" y="${number(y)}" font-family="PingFang SC, STHeiti, sans-serif" text-anchor="middle" font-size="${size}" fill="${c}">${text}</text>`);
      } else {
        check(/^[Mm][MmZzLlHhVvCcSsQqTtAaEe0-9., +\-]*$/.test(value), '路径仅允许 SVG 路径命令和数字');
        const style = kind === 0 ? `fill="${c}"` : `fill="none" stroke="${c}" stroke-width="${size}" stroke-linecap="round" stroke-linejoin="round"`;
        emit(`<path d="${value}" ${style}/>`);
      }
    },
    push(x,y,angle,scale,alpha) {
      check(++depth <= 16 && scale > 0 && scale <= 20 && alpha >= 0 && alpha <= 1, '检查变换层级、缩放或透明度');
      emit(`<g transform="translate(${number(x)} ${number(y)}) rotate(${number(angle)}) scale(${number(scale)})" opacity="${number(alpha)}">`);
    },
    pop() {
      check(--depth >= 0, '多余的 pop');
      emit('</g>');
    },
  });
  const module = new WebAssembly.Module(fs.readFileSync(process.argv[2]));
  check(WebAssembly.Module.imports(module).every(i => i.module === 'draw' && i.kind === 'function' && Object.hasOwn(draw,i.name)), 'Rust 程序包含未许可的外部调用');
  wasm = new WebAssembly.Instance(module, {draw}).exports;
  for (let n = start, i = 0; n < start + count; n++) {
    while (cuts[i+1]?.frame <= n) ++i;
    const cut = cuts[i], local = n - cut.frame, end = cuts[i+1]?.frame ?? frames;
    const result = [];
    budget = 512000;
    operations = 0;
    for (const obj of objects) {
      parts = [];
      depth = 0;
      if (!cut.hide.includes(obj.id)) {
        const data = Buffer.from(obj.id + obj.text);
        check(data.length <= 4096, '对象文字过长');
        new Uint8Array(wasm.memory.buffer, wasm.input(), data.length).set(data);
        wasm.render(obj.id.length, data.length, obj.color, obj.w, obj.h,
          n/fps, n/frames, frames/fps, i+1, local/fps, local/(end-cut.frame));
        check(depth === 0, 'push 和 pop 未配对');
      }
      result.push(parts.join(''));
    }
    // Synchronous writes keep memory bounded when FFrames applies backpressure.
    const line = Buffer.from(JSON.stringify(result) + '\n');
    for (let i = 0; i < line.length;) i += fs.writeSync(1, line, i, line.length-i);
  }
}
try {
  render();
} catch (e) {
  process.stderr.write(String(e.message).slice(0, 400));
  process.exitCode = 1;
}
