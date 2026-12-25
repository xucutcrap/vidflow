"""Reconstruct the optional 1080×1920 gouache material into a new file."""
import cv2 as c, numpy as n
import sys
from pathlib import Path
if len(sys.argv)!=2:raise SystemExit("texture.py NEW_OUTPUT_PATH")
output=Path(sys.argv[1])
if output.exists():raise FileExistsError(output)
art=Path(__file__).resolve().parents[1]/"references"/"art"
r=n.random.default_rng(7)
h,w=1920,1080
def noise(x,y):
 return c.resize(r.standard_normal((y,x)).astype('f'),(w,h),interpolation=c.INTER_CUBIC)
def jitter():
 return noise(15,23)*1.5+noise(65,75)*.92+noise(230,350)*.74+noise(w,h)*.64
def sample(k,x,y,u,v):
 a=c.imread(str(art/f'{k}.PNG'),0)[y:v,x:u].astype('f')
 a-=c.GaussianBlur(a,(0,0),21)
 a=n.clip(a/a.std(),-2.8,2.8)
 return c.resize(a,(w,h),interpolation=c.INTER_CUBIC)
a=sample(22245,89,543,883,633)
b=sample(22245,93,940,470,1027)
d=sample(22247,180,854,570,1200)
g=3.4*a+3.6*b+3.2*d+noise(12,27)*2.1+2.6*noise(w,h)+noise(88,670)*1.2
for i in range(310):
 x=r.integers(-350,w);y=r.integers(h);l=r.integers(48,780)
 val=r.normal()*5
 for j in range(r.integers(1,8)):
  yy=y+int(r.normal()*7)
  c.line(g,(x+int(r.normal()*38),yy),(x+l,yy+int(r.normal()*6)),val+r.normal()*3,r.integers(1,5))
n.stack([jitter(),jitter(),g,noise(w,h)*1.6],2).round().clip(-50,50).astype('int8').tofile(str(output))
