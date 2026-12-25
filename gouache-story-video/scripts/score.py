"""Original V2 synth voices. The score is generated per narration and runs in bounded blocks."""
import wave, math
import numpy as np
sr=48000

def add(x,start,y,pan):
 a=round(start*sr); b=min(N,a+len(y))
 if a>=N:return
 x[a:b]+=y[:b-a,None]*np.sqrt([1-pan,1+pan])
def note(beat,key,vol,kind='pluck',pan=0,length=.56):
 f=440*2**((key-69)/12)
 t=np.arange(int(sr*length*2.5))/sr
 p=t*(2*np.pi*f)
 env=(1-np.exp(-t/.004))*np.exp(-t/(length*.4))
 if kind=='bass':y=(np.sin(p)+.37*np.sin(2*p)+.18*np.sin(3*p))*env
 elif kind=='keys':y=(np.sin(p+.62*np.exp(-t*7)*np.sin(2*p))+.13*np.sin(2.002*p)+.04*np.sin(3*p))*env
 elif kind=='pluck':y=(np.sin(p)+.38*np.sin(p*2.01)*np.exp(-7*t)+.18*np.sin(p*4.05)*np.exp(-18*t))*env
 else:y=(np.sin(p)+.29*np.sin(3.997*p)*np.exp(-9*t)+.09*np.sin(9.06*p)*np.exp(-24*t))*env
 add(bg,beat*.5,y*vol,pan)
def drum(beat,v,kind):
 t=np.arange(sr//4)/sr;n=rng.normal(size=len(t))
 if kind==0:y=np.sin(2*np.pi*(66*t+2.1*(1-np.exp(-44*t))))*np.exp(-t*23)
 elif kind==1:y=(.5*np.sin(t*2*np.pi*427)+.28*n)*np.exp(-t*61)
 else:y=(n-np.roll(n,1))*.22*np.exp(-t*63)
 add(bg,beat*.5,y*v*(1-np.exp(-t*1100)),.3 if kind==2 else 0)
def touch(s,f,v,pan=0,decay=.035,noise=.2):
 t=np.arange(int(sr*decay*7))/sr; ph=2*np.pi*f*t
 y=(np.sin(ph)+.24*np.sin(2.13*ph)+.17*np.sin(ph*3.2))*np.exp(-t/decay)*(1-np.exp(-t*1250))
 y+=noise*rng.normal(size=t.size)*np.exp(-t/.008)
 add(fx,s,y*v,pan)
def paper(at,pan=0):
 t=np.arange(12480)/sr
 n=rng.normal(size=t.size)
 y=np.convolve(n,np.ones(13)/13,mode='same')
 y=(y-np.roll(y,42))*.045*np.sin(np.pi*t/.26)**2
 add(fx,at,y,pan)
chords=[(38,[54,57,61,64]),(35,[54,57,62,66]),(31,[50,54,59,62]),(33,[52,55,59,61]),(35,[54,57,62,66]),(33,[52,57,61,66]),(31,[50,54,57,59]),(30,[50,54,57,61]),(33,[52,55,59,62]),(38,[54,57,61,64])]
rhythms=[[(0,1),(.5,2),(1.5,3),(3,2)],[(.5,2),(1.5,1),(2.5,0)],
         [(0,0),(1.5,2),(2.5,1),(3,3)],[(1,2),(2,1)],
         [(0,2),(.75,1),(1.5,0),(2.75,1)],[(.5,1),(1,3),(2.5,2)],
         [(0,3),(1,2),(1.5,1),(2.5,0)],[(.5,0),(2,1),(3,2)]]
def play(plan,seed):
 global bg,fx,N,rng
 total=plan['frames']*800
 bars=max(1,math.ceil((total/sr-.25)/2))
 progressions=[[0,7,1,6,2,5,1,3],[2,5,0,7,1,6,2,8],[1,6,0,5,2,7,1,8],[0,4,6,5,2,7,1,8]]
 seq=np.random.default_rng(seed)
 harmony=[progressions[int(seq.integers(len(progressions)))] for _ in range(bars//8+1)]
 offset=int(seq.integers(8))
 cues=[(a+dt,kind) for a,k,cam,sounds in plan['shots'] for dt,kind in sounds]
 with wave.open('music.wav','wb') as music,wave.open('fx.wav','wb') as effects:
  for w in [music,effects]:w.setparams((2,2,sr,0,'NONE','NONE'))
  for origin in range(0,total,32*sr):
   start=max(0,origin-4*sr)
   N=min(total,origin+32*sr)-start
   bg=np.zeros((N,2),np.float32);fx=np.zeros_like(bg)
   for j in range(start//(2*sr),min(bars,(start+N+2*sr-1)//(2*sr))):
    rng=np.random.default_rng(seed+j)
    b=4*j-2*start/sr
    last=j==bars-1
    bass,c=chords[9 if last else 3 if j==bars-2 else harmony[j//8][j%8]]
    airy=last or j%8 in [0,6] or j%13==7
    for o in ([0] if airy else [0,2.5]):note(b+o,bass+(7 if o else 0),.34,'bass',0,1.08 if airy else .79)
    for o in ([0] if last else [0,2.5] if airy else [0,1.52,3]):
     for k,m in enumerate(c):note(b+o+.024*k,m,.112 if o else .14,'keys',(k-1.5)*.28,.75 if o else 1.28)
    phrase=[(t,c[k]+12) for t,k in rhythms[(j+j//9*3+offset)%8]]
    if j%16==0:phrase=[(0,74),(.5,78),(1.5,81),(3,76)]
    if airy:phrase=phrase[:2]
    if last:phrase=[(0,74),(.32,78),(.67,81),(1.5,74)]
    for i,(off,m) in enumerate(phrase):
     note(b+off,m,.238 if i else .274,'pluck' if airy or j%4<2 else 'wood',-.19 if j%2 else .22,1.05 if last else .48 if i else .69)
     note(b+off+.017,m-12,.116,'pluck',-.34,.54)
    if not airy:
     for q in [0,2.5]:drum(b+q,.22,0)
     for q in [1,3]:drum(b+q,.153,1)
     for q in [.54,1.54,2.54,3.54]:drum(b+q,.12,2)
   for ms,g in [(64,.07),(98,.056),(138,.043),(195,.038),(245,.031)]:
    d=sr*ms//1000
    bg[d:]+=bg[:-d,::-1]*g
   for i,(at,kind) in enumerate(cues):
    at-=start/sr
    if not 0<=at<N/sr:continue
    rng=np.random.default_rng(seed+10000+i)
    if kind=='翻页':paper(at,.18*(-1)**i)
    elif kind=='落子':touch(at,762+i%2*165,.071,(-1)**i*.15,.021,.37)
    elif kind=='按键':touch(at,358+205*rng.random(),.068,(-1)**i*.23,.017,.58)
    elif kind=='提示':touch(at,[587,740,494,659][i%4],.066,.07,.072,.10)
    elif kind=='风浪':
     t=np.arange(36480)/sr
     noise=np.convolve(rng.normal(size=t.size),np.ones(125)/125,mode='same')
     add(fx,at,noise*.58*np.exp(-t*5)*(1-np.exp(-t*130)),.11)
    else:raise ValueError('未知音效 '+kind)
   for w,x,scale,fade in [(music,bg,23500,.62),(effects,fx,139000,.18)]:
    n=min(N,int(fade*sr))
    if start+N==total:x[-n:]*=np.linspace(1,0,n)[:,None]
    y=x[origin-start:]*scale
    w.writeframes(y.clip(-32000,32000).astype('<i2').tobytes())
