"""Fit narration to the actual processed waveform. No uploads or automatic model downloads."""
import json, math, os, re, subprocess as sp
from pathlib import Path
import numpy as np

MODEL = Path(os.environ.get("GOUACHE_MODEL", "~/Library/Application Support/Freefall/models/whisper-small-quantized")).expanduser()
EQ = ("highpass=f=68,equalizer=f=280:t=q:w=1.1:g=-1.0,"
      "equalizer=f=3300:t=q:w=1:g=1.1,equalizer=f=9800:t=q:w=.76:g=.45")

def pauses(x):
    n = len(x)//160
    rms = np.sqrt(np.mean(x[:n*160].reshape(-1,160)**2, axis=1))
    loud = np.percentile(rms,90)
    threshold = min(loud*.17,max(loud*.043, np.percentile(rms,8)*1.6))
    silent = rms <= threshold
    edges = np.flatnonzero(np.diff(np.r_[0,silent,0]))
    return [(a/100,b/100) for a,b in edges.reshape(-1,2) if b-a>=10]

def transcribe(x,src,speed):
    import onnx_asr,onnxruntime as rt
    from opencc import OpenCC
    if not (MODEL/'encoder_model_quantized.onnx').exists():
        raise SystemExit('缺少本地 Whisper 模型，请设置 GOUACHE_MODEL，或用 --srt 导入原速字幕')
    so=rt.SessionOptions()
    so.intra_op_num_threads=4
    m=onnx_asr.load_model("whisper",path=MODEL,quantization="quantized",providers=["CPUExecutionProvider"],sess_options=so)
    cc=OpenCC('t2s')
    raw=np.frombuffer(sp.check_output(['ffmpeg','-v','error','-i',str(src),'-vn','-ac','1','-ar','16000','-f','f32le','-']),np.float32)
    gaps=pauses(x)
    end=len(x)/16000
    start=0
    result=[]
    while start < end:
        stop=end
        if end-start>17:
            choices=[(b-a-.018*abs(b-start-12),(a+b)/2) for a,b in gaps if start+7<(a+b)/2<start+16]
            stop=max(choices)[1] if choices else start+13
        clip=raw[round(start*16000*speed):round(stop*16000*speed) if stop<end else None]
        if not len(clip) or np.max(np.abs(clip))<.0001:
            start=stop
            continue
        text=cc.convert(m.recognize(clip,language='zh')).strip()
        phrases=[]
        for part in re.split(r'[，。！？；、,!?;\n]+',text):
            part=part.strip()
            if not part: continue
            # Keep abbreviations, decimals and units together when splitting.
            while len(part)>15:
                mid=round(len(part)/math.ceil(len(part)/14))
                candidates=[i for i in range(5,16) if not re.search(r'[A-Za-z0-9.％%]{2}',part[i-1:i+1])]
                i=min(candidates,key=lambda k:abs(k-mid)) if candidates else mid
                phrases.append(part[:i])
                part=part[i:]
            if part:phrases.append(part)
        if not phrases:raise ValueError(f'{start:.2f}–{stop:.2f} 秒无识别结果，请复核')
        weights=np.array([len(w)+1 for w in phrases])
        edges=start+(stop-start)*np.cumsum(weights)/weights.sum()
        prev=start
        for i,txt in enumerate(phrases):
            t=start if not i else float(edges[i-1])
            if i:
                a0=prev+.30
                a1=stop-.30*(len(phrases)-i)
                nearby=[(abs((a+b)/2-t)-min(.16,(b-a)*.45),(a+b)/2) for a,b in gaps
                        if a0<(a+b)/2<a1 and abs((a+b)/2-t)<.68]
                t=min(nearby)[1] if nearby else max(a0,min(t,a1))
            result.append([round(t,3),txt])
            prev=t
        print(f'{start:.2f}–{stop:.2f}  {text}')
        start=stop
    return result

def read_srt(path,speed):
    def seconds(stamp):
        h,m,s=stamp.replace(',','.').split(':')
        return (float(h)*3600+float(m)*60+float(s))/speed
    cues=[]
    for block in re.split(r'\n\s*\n',path.read_text(encoding='utf-8-sig').strip()):
        rows=block.splitlines()
        if rows[0].strip().isdigit(): rows=rows[1:]
        a,b=rows[0].split('-->')
        begin=round(seconds(a.strip()),3)
        if cues and begin<cues[-1][0]:raise ValueError('原速 SRT 交叠，请先核对')
        cues.append([begin,' '.join(rows[1:]).strip()])
        cues.append([round(seconds(b.strip()),3),'_'])
    return [c for i,c in enumerate(cues) if c[1]!='_' or i+1==len(cues) or cues[i+1][0]-c[0]>.25]

def prepare(src,folder,speed,srt):
    if not .75<=speed<=1.5:raise ValueError('请核对语速倍数')
    src=src.resolve(strict=True)
    folder.mkdir(exist_ok=True,parents=True)
    if (folder/'plan.json').exists() or (folder/'speech.wav').exists():
        raise SystemExit('该目录已有任务，请另选目录，或用 render 继续')
    filt=f'{EQ},atempo={speed},acompressor=threshold=0.185:ratio=1.7:attack=10:release=105'
    tmp=folder/'voice.tmp.wav'
    sp.run(['ffmpeg','-v','error','-y','-i',str(src),'-vn','-ac','1','-ar','48000','-af',filt,'-c:a','pcm_f32le',str(tmp)],check=True)
    audio=np.frombuffer(sp.check_output(['ffmpeg','-v','error','-i',str(tmp),'-ar','16000','-f','f32le','-']),np.float32)
    if len(audio)<8000 or not np.isfinite(audio).all() or np.max(abs(audio))<.0001:raise ValueError('音频过短、静音或解码异常')
    cues=read_srt(srt,speed) if srt else transcribe(audio,src,speed)
    if not cues:raise ValueError('没有可用的语音字幕')
    frames=math.ceil(len(audio)*60/16000)+39
    if cues[0][0]>.3:cues.insert(0,[0,'_'])
    else:cues[0][0]=0
    if cues[-1][1]!='_' and cues[-1][0]<frames/60-.45:cues.append([round(frames/60-.4,3),'_'])
    shots=[]
    for t,txt in cues:
        if txt!='_' and (not shots or (t-shots[-1][0]>=2.65 and frames/60-t>1.6)):
            shots.append([t if shots else 0,'','切',[]])
    (folder/'custom.hpp').write_text('bool custom(const string& n){\n return false;\n}\n')
    plan={'speed':speed,'frames':frames,'captions':cues,'shots':shots,
          'pauses':[[round(float(a),3),round(float(b),3)] for a,b in pauses(audio)]}
    tmp.replace(folder/'speech.wav')
    (folder/'plan.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2)+'\n')
    print(f'{frames} 帧。检查 plan.json 字幕、分镜及音效，按内容补写 custom.hpp。')
