"""Run python3 draw.py with CairoSVG, Pillow, NumPy and a Chinese font installed.
The artwork input is cat.svg alone. No reference frame or video is needed.
"""
from io import BytesIO
from pathlib import Path
import cairosvg
import numpy as np
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parent
rng = np.random.default_rng(12900)
W,H = 1080,1920
def field(sx,sy):
    grid = rng.standard_normal((round(H/sy),round(W/sx)), dtype=np.float32)
    return np.asarray(Image.fromarray(grid).resize((W,H), Image.Resampling.BICUBIC))

def offset():
    # Wavy contours with much smaller dry bristle marks at the edges.
    return (1.45*field(31,31) + .76*field(6,6) + .53*field(2,2) + .86*field(1,1))

def bristles():
    # Short overlapping paint strokes, mostly horizontal, in clusters.
    marks=Image.new("F",(W,1530))
    draw=ImageDraw.Draw(marks)
    for _ in range(86):
        x,y = rng.uniform(-70,1150),rng.uniform(55,1520)
        width=rng.uniform(85,480)
        for _ in range(rng.integers(5,23)):
            xx=x+rng.normal(0,.21*width)
            yy=y+rng.normal(0,15)
            draw.line((xx-width*.5,yy,xx+width*.5,yy+rng.normal(0,1.5)),
                      fill=float(rng.normal(0,6.8)),width=int(rng.choice([1,2,3,4,5,6,9])))
    draw.ellipse((221,740,322,910),fill=-9)
    for x,y,length in [(110,229,222),(510,134,241),(213,745,490),(85,850,222),
                       (795,859,170),(100,1284,195),(332,1372,311),(634,1444,345)]:
        for _ in range(6):
            start = x + rng.normal(0,27)
            top = y + rng.normal(0,12)
            draw.line((start,top,start+length*rng.uniform(.44,1.1),top+rng.normal(0,2)),
                      fill=float(rng.uniform(-7,15)),width=int(rng.integers(2,8)))
    draw.rectangle((872,81,898,1497),fill=10)
    draw.rectangle((868,82,871,1495),fill=-4)
    stroke=np.asarray(marks)
    # Break the long overlaps into sections and soften the ends.
    patch=field(112,55)[:1530]
    return stroke * np.clip(.76+patch*.5,.20,1.35)

def render():
    base = Image.open(BytesIO(cairosvg.svg2png(url=str(root/'cat.svg'),scale=2))).convert('RGB')
    base = base.resize((W,H),Image.Resampling.LANCZOS)
    base.save(root/'flat.png')
    original = np.array(base)
    y,x=np.mgrid[:H,:W].astype(np.float32)
    sample_x=x+offset()
    sample_y=y+offset()
    # Leave the caption and footer crisp.
    sample_x[1530:]=x[1530:]
    sample_y[1530:]=y[1530:]
    x0=np.clip(np.floor(sample_x).astype('int32'),0,W-2)
    y0=np.clip(np.floor(sample_y).astype('int32'),0,H-2)
    dx=np.clip(sample_x-x0,0,1).astype('float32')
    dy=np.clip(sample_y-y0,0,1).astype('float32')
    color=np.empty(original.shape,dtype='float32')
    for c in range(3):
        a=original[:,:,c]
        color[:,:,c]=(1-dy)*((1-dx)*a[y0,x0]+dx*a[y0,x0+1])+dy*((1-dx)*a[y0+1,x0]+dx*a[y0+1,x0+1])
    painted=(color[:,:,2]<210) | (color[:,:,0]<180) | (color[:,:,1]<248)
    painted[1530:]=False
    # The cream portions of the cat and clouds also receive the shared grain.
    painted[85:1495,50:1031]=True
    paint = 1.25*field(24,22)+1.1*field(7,5)+1.35*field(113,2)
    paint[:1530] += bristles()
    grain=field(1,1)*(1.45+1.04*painted)+.78*field(2,2)
    color += (paint*painted+grain)[:,:,None]
    Image.fromarray(np.clip(color+.5,0,255).astype('uint8')).save(root/'cat.png')

if __name__ == '__main__':
    render()
