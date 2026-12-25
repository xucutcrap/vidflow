"""Render a Codex-authored shot plan with the approved gouache engine."""
from pathlib import Path
import argparse, os, subprocess as sp, json, math, re, shutil, hashlib
import numpy as np
import cv2 as cv
from prepare import prepare,MODEL
from score import play

ROOT=Path(__file__).resolve().parents[1]
ENGINE=ROOT/'assets/engine'
FF=['ffmpeg','-v','error','-y']
def require(ok,msg):
    if not ok: raise ValueError(msg)

def probe(file):
    data=sp.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(file)])
    return json.loads(data)['streams']

def level(file):
    r=sp.run(['ffmpeg','-hide_banner','-nostats','-i',str(file),'-vn','-af','ebur128=peak=true:framelog=verbose','-f','null','-'],stderr=sp.PIPE,text=True,check=True)
    return tuple(float(re.findall(key+r':\s+([-\d.inf]+)',r.stderr)[-1]) for key in [' I','Peak'])

def digest(path):
    with open(path,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def stamp(t):
    m=round(t*1000)
    return f'{m//3600000:02}:{m//60000%60:02}:{m//1000%60:02},{m%1000:03}'

def timeline(p):
    frames=p['frames']
    length=frames/60
    speech=float(probe('speech.wav')[0]['duration'])
    require(0<=length-speech<=2,'时间轴与处理后的人声长度不符')
    shots=p['shots']
    caps=p['captions']
    for rows in (shots,caps):
        require(rows and rows[0][0]==0,'时间轴须从 0 开始')
        require(all(0<=a[0]<b[0]<=length and math.ceil(a[0]*60)<math.ceil(b[0]*60) for a,b in zip(rows,rows[1:]+[[length]])),'时间点重合或越界')
    lines=[]
    for (a,k,cam,fx),b in zip(shots,shots[1:]+[[length]]):
        require(re.fullmatch('[a-zA-Z][A-Za-z0-9_]*',k),f'{a} 秒需要场景 ID')
        require(cam in ['停','切','缓推','快推','拉远','横移'],'未知运镜 '+cam)
        for dt,kind in fx:
            require(0<=dt<b[0]-a and kind in ('落子','按键','翻页','提示','风浪'),f'音效越界或类型错误 {a} {kind}')
        lines.append(f'{a} {b[0]} {k} {cam}\n')
    srt=[]
    for (a,txt),b in zip(caps,caps[1:]+[[length]]):
        require(txt.strip() and '\n' not in txt and len(txt)<=21,f'请拆分或校正字幕 {a} {txt}')
        if txt!='_':srt.append(f'{len(srt)+1}\n{stamp(a)} --> {stamp(b[0])}\n{txt}\n\n')
    require(srt,'缺少字幕')
    Path('shots').write_text(''.join(lines))
    Path('captions').write_text(''.join(f'{a} {txt}\n' for a,txt in caps))
    Path('字幕.srt').write_text(''.join(srt))
    return length

def compile_engine():
    for f in ENGINE.iterdir():
        if f.is_file():shutil.copyfile(f,f.name)
    sp.run(['clang++','-O3','-std=c++17','-ffast-math','-framework','CoreGraphics','-framework','CoreFoundation','-framework','CoreText','film.cpp','-o','film'],check=True)

def render_range(args,output,filters):
    proc=sp.Popen(['./film',*map(str,args)],stdout=sp.PIPE)
    try:
        sp.run(FF+['-f','rawvideo','-s','1080x1920','-pix_fmt','rgba','-r','60','-i','-',*filters,str(output)],stdin=proc.stdout,check=True)
    finally:
        proc.stdout.close()
        rc=proc.wait()
    require(rc==0,'渲染器错误，请检查场景名称和绘图代码')

def sheets(n):
    Path('preview').mkdir(exist_ok=True)
    cols=min(5,n)
    rows=min(4,math.ceil(n/cols))
    for j,fraction in enumerate([.18,.65,.9]):
        render_range([fraction],f'preview/p{j}-%03d.jpg',['-vf',f'scale=180:320:flags=area,tile={cols}x{rows}:padding=2:color=white','-q:v','2','-fps_mode','vfr'])
        require(Path(f'preview/p{j}-{math.ceil(n/20):03}.jpg').exists(),'抽帧不足')

def picture(p):
    # Cache keys depend on every input that can affect these frames.
    cache=Path('cache')
    cache.mkdir(exist_ok=True)
    common=''.join(digest(f) for f in [Path('film.cpp'),*sorted(Path('.').glob('*.hpp')),Path('paint')])
    files=[]
    shots=Path('shots').read_text().splitlines()
    for a in range(0,p['frames'],1800):
        b=min(p['frames'],a+1800)
        active=[(i,l) for i,l in enumerate(shots) if float(l.split()[0])<b/60 and float(l.split()[1])>a/60]
        caps=[c for c,nextc in zip(p['captions'],p['captions'][1:]+[[p['frames']/60]]) if c[0]<b/60 and nextc[0]>a/60]
        key=hashlib.sha256(repr((common,active,caps,a,b,3)).encode()).hexdigest()[:20]
        path=cache/f'{a}-{key}.mp4'
        if not path.exists() or int(probe(path)[0]['nb_frames'])!=b-a:
            tmp=cache/'part.tmp.mp4'
            print(f'绘制 {a}–{b-1} 帧')
            render_range([a,b],tmp,['-vf','scale=out_color_matrix=bt709:flags=accurate_rnd+full_chroma_int,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-preset','fast','-crf','16','-an'])
            require(int(probe(tmp)[0]['nb_frames'])==b-a,'片段帧数不符')
            tmp.replace(path)
        else: print('复用已完成片段',a,b)
        files.append(f"file '{path}'\n")
    Path('video.list').write_text(''.join(files))

def mix(p):
    seed=int(digest('speech.wav')[:8],16)
    play(p,seed)
    voice,_=level('speech.wav')
    bg,_=level('music.wav')
    require(math.isfinite(voice) and voice>-66,'人声过低，需复核录音')
    v=-14.35-voice
    music_gain=-28.5-bg
    target=-11.2
    limit=.814
    fx_gain=float(p.get('fx_db',-13.5))
    for attempt in range(4):
        filt=(f'[0:a]volume={v}dB,pan=stereo|c0=c0|c1=c0[v];[1:a]volume={music_gain}dB[b];'
              f'[2:a]volume={fx_gain}dB[f];[v][b][f]amix=inputs=3:normalize=0,aresample=96000,'
              f'alimiter=limit={limit}:level=false:attack=4:release=75:latency=1,aresample=48000,'
              f'apad,atrim=end_sample={p["frames"]*800}[mix]')
        sp.run(FF+['-i','speech.wav','-i','music.wav','-i','fx.wav','-filter_complex',filt,'-map','[mix]','-c:a','aac','-b:a','256k','mix.m4a'],check=True)
        integrated,tp=level('mix.m4a')
        print('AAC',integrated,'LUFS',tp,'dBTP')
        if abs(integrated-target)<=.35 and tp<=-1:break
        if tp>-1:limit*=10**((-1.45-tp)/20)
        v+=target-integrated
    else:raise ValueError('混音未达标，请检查动态、削波和底噪')
    return dict(voice_db=round(v,2),music_db=round(music_gain,2),fx_db=fx_gain,limiter=round(limit,4),seed=seed)

def check_subtitles(file,p):
    # Check the decoded MP4, including intentional no-text gaps. Do not count
    # stroke animation in the decorative bar below the subtitle region.
    targets={math.ceil(t*60-1e-7):text for t,text in p['captions']}
    cap=cv.VideoCapture(file)
    try:
        for n in range(max(targets)+1):
            require(cap.grab(),f'缺失帧 {n}')
            if n not in targets:continue
            ok,img=cap.retrieve()
            require(ok,f'无法解码 {n}')
            strip=cv.cvtColor(img[1556:1728],cv.COLOR_BGR2GRAY)
            y,x=np.where(strip<135)
            if targets[n]=='_':
                require(not len(x),f'{n/60:.3f}s 空档有残留字幕')
            else:
                require(len(x)>20 and min(x)>24 and max(x)<1055 and min(y)>1 and max(y)<170,
                        f'{n/60:.3f}s 字幕缺失或边缘被裁')
    finally:
        cap.release()
    return len(targets)

def verify(file,p,gains):
    streams=probe(file)
    v,a=streams
    require((v['width'],v['height'],v['avg_frame_rate'],int(v['nb_frames']),a['sample_rate'],a['channels'])==(1080,1920,'60/1',p['frames'],'48000',2),'规格或帧数不符')
    require(abs(float(a['duration'])-float(v['duration']))<=1/60,'音画时差超过一帧')
    sp.run(FF+['-xerror','-i',file,'-f','null','-'],check=True)
    caption_count=check_subtitles(file,p)
    integrated,tp=level(file)
    require(abs(integrated+11.2)<=.4 and tp<=-1,'成片响度或峰值超限')
    import film_gate
    gate,_=film_gate.measure(file,template=None)
    Path('gate.json').write_text(json.dumps(gate,ensure_ascii=False,indent=2))
    print(gate['explain'])
    require(gate['verdict']!='red','门禁红灯。按 gate.json 修正后重新执行 render')
    out=Path('output')/digest(file)[:12]
    out.mkdir(exist_ok=True,parents=True)
    for src,dst in [(file,'完整片.mp4'),('字幕.srt','字幕.srt'),('gate.json','gate.json'),('plan.json','plan.json')]:
        shutil.copyfile(src,out/dst)
    warnings='\n'.join('- '+msg for code,msg in gate['explain']['look'])
    (out/'验收.md').write_text(f"""# 水粉动画技术验收

{p['frames']/60:.3f} 秒 · {p['frames']} 帧 · 1080 × 1920 · 60 fps · 48 kHz AAC 双声道

共 {len(p['shots'])} 镜，{sum(t!='_' for _,t in p['captions'])} 条字幕，旁白 {p['speed']} 倍速。综合响度 {integrated} LUFS，真峰值 {tp} dBTP。成片已完整解码，检查了 {caption_count} 个字幕起点与空档的画面边界。

门禁 {gate['gate_light']}，快动帧占比 {gate['fast_ratio']:.1%}，最长空画面 {gate['blank_run_s']} 秒。

{warnings}

自动检测无法判断字幕语义、隐喻或实际听感。另查项目 preview 内的每镜三时点拼图。

混音参数 {json.dumps(gains,ensure_ascii=False)}

SHA-256 {digest(file)}
""")
    print(out.resolve())

def main():
    parser=argparse.ArgumentParser()
    sub=parser.add_subparsers(dest='cmd',required=True)
    sub.add_parser('doctor')
    cmd=sub.add_parser('prepare')
    cmd.add_argument('audio',type=Path)
    cmd.add_argument('folder',type=Path)
    cmd.add_argument('--speed',type=float,default=1.08)
    cmd.add_argument('--srt',type=Path)
    for name in ['preview','render']:sub.add_parser(name).add_argument('folder',type=Path)
    opt=parser.parse_args()
    if opt.cmd=='doctor':
        for tool in ['ffmpeg','ffprobe','clang++']:
            require(shutil.which(tool),tool+' 未安装')
        require((ENGINE/'paint').stat().st_size==8294400,'纹理文件不完整')
        import onnx_asr,opencc
        print('引擎、依赖可用。模型路径',MODEL)
        for name in ['encoder_model_quantized.onnx','decoder_model_merged_quantized.onnx','vocab.json','added_tokens.json','config.json']:
            require((MODEL/name).is_file(),'模型缺少 '+name+'。仍可使用 --srt')
    elif opt.cmd=='prepare':prepare(opt.audio,opt.folder,opt.speed,opt.srt)
    else:
        require((opt.folder/'custom.hpp').is_file() and (opt.folder/'plan.json').is_file(), '请先用 prepare 新建独立的制作目录')
        os.chdir(opt.folder)
        plan=json.loads(Path('plan.json').read_text())
        timeline(plan)
        compile_engine()
        sheets(len(plan['shots']))
        if opt.cmd=='preview':return
        picture(plan)
        gains=mix(plan)
        sp.run(FF+['-f','concat','-safe','0','-i','video.list','-i','mix.m4a','-map','0:v','-map','1:a','-c','copy','-movflags','+faststart','candidate.mp4'],check=True)
        verify('candidate.mp4',plan,gains)

if __name__=='__main__':main()
