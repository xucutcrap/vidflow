// Coordinates are in a 540 x 960 camera gate. All motion is evaluated from the
// playhead, including cloth and page rotation, so scrubbing never needs history.
export const {sin, cos, PI, pow, abs} = Math;
export const tau = PI * 2;
export const noise = n => (sin(n*167.33+78.12)*12345.67 % 1+1)%1;
export const clamp = n => Math.max(0,Math.min(1,n));
export const ease = n => clamp(n)**2 * (3-2*clamp(n));
export const ink = '#0a1416', black = '#050b0d', paper = '#ffedbd', brass = '#d2a664';

export class Etching {
  constructor(ctx, plates, time) {
    this.c = ctx;
    this.plates = plates;
    this.t = time;
  }

  group(x,y,zoom,rotation,paint) {
    const c=this.c;
    c.save();
    c.translate(x,y);
    c.rotate(rotation);
    c.scale(zoom,zoom);
    paint();
    c.restore();
  }

  rect(x,y,w,h,fill) {
    this.c.fillStyle=fill;
    this.c.fillRect(x,y,w,h);
  }

  path(d,fill,stroke,width=1) {
    const c=this.c, path=new Path2D(d);
    if(fill){ c.fillStyle=fill; c.fill(path); }
    if(stroke){ c.strokeStyle=stroke; c.lineWidth=width; c.stroke(path); }
  }

  line(x,y,u,v,color,width=1) {
    const c=this.c;
    c.beginPath(); c.moveTo(x,y); c.lineTo(u,v);
    c.strokeStyle=color; c.lineWidth=width; c.stroke();
  }

  circle(x,y,r,fill,stroke,width=1) {
    const c=this.c;
    c.beginPath(); c.arc(x,y,r,0,tau);
    if(fill){ c.fillStyle=fill; c.fill(); }
    if(stroke){ c.strokeStyle=stroke; c.lineWidth=width; c.stroke(); }
  }

  glow(x,y,r,center,edge='#f9b14900') {
    const g=this.c.createRadialGradient(x,y,0,x,y,r);
    g.addColorStop(0,center);g.addColorStop(1,edge);
    this.rect(x-r,y-r,r*2,r*2,g);
  }

  fade(y,h,from,to) {
    const g=this.c.createLinearGradient(0,y,0,y+h);
    g.addColorStop(0,from); g.addColorStop(1,to);
    this.rect(-120,y,780,h,g);
  }

  plate(id,x=0,y=0,z=1) {
    const im=this.plates[id], h=1040*z,w=h*im.width/im.height;
    this.c.drawImage(im,270-w/2+x,480-h/2+y,w,h);
  }

  shaft(x,y,w,angle,opacity=1) {
    this.group(x,y,1,angle,()=>{
      const c=this.c;
      c.globalCompositeOperation='screen';
      c.globalAlpha*=opacity;
      const g=c.createLinearGradient(0,0,0,930);
      g.addColorStop(0,'#ffeecba0');g.addColorStop(1,'#fbc36800');
      for(let i=0;i<10;i++){
        const a=noise(i*4)*w, b=noise(i+1)*w*.9;
        c.globalAlpha=opacity*(.06+.15*noise(i+8));
        this.path('M'+a+' 0h'+b+'l'+b+' 930h'+(-2*b)+'Z',g);
      }
    });
  }

  dust(count=110) {
    const c=this.c,t=this.t;
    c.save();
    for(let i=1;i<=count;i++){
      const r=.2+noise(i*13)**4*1.7;
      const x=(noise(i)*590+t*13*r+18*sin(i+t*.6))%590-25;
      const y=(noise(i*11)*1010+t*8*r+14*cos(i+t*.9))%1010-25;
      c.globalAlpha=.18+.54*abs(sin(t*1.8+i));
      this.circle(x,y,r,paper);
    }
    c.restore();
  }

  page(x,y,size,angle,phase,marked=false) {
    // The free corners lag behind the spine as the sheet rolls in the air.
    const c=this.c, h=sin(phase), bend=cos(phase)*.29;
    this.group(x,y,size,angle,()=>{
      c.scale(1,.08+.92*abs(h));
      c.transform(1,bend,.16*h,1,0,0);
      const shade=h>0?paper:'#c7a576';
      this.path('M-.5 -.64 Q-.14 -.78 .5 -.63 L.52 .64 Q.14 .46 -.5 .61Z',shade,'#422f22',.012);
      this.path('M.52 .64 Q.26 .46 -.47 .61 L-.29 .49 Q.16 .32 .52 .64','#a27f5144');
      if(size>24){
        for(let j=0;j<9;j++){
          const v=-.4+j*.091;
          this.line(-.38,v,.31-.2*noise(j),v-.015,'#5f452f8a',.018);
        }
        if(marked){
          this.path('M-.32 .25Q-.06 -.64 .26 -.23Q.51 -.02 .08 .2L-.18 -.24L.36 .32',null,'#8c301e',.024);
          this.circle(-.31,.37,.058,'#ac3423');
        }
      }
    });
  }

  // A walking figure seen from behind. The feet pivot under the pelvis, the
  // shoulders counter-rotate, and the scarf streams independently of the coat.
  traveler(x,y,height,{walk=0,reach=0,wind=1,lean=0,forward=false,grip=0,turn=0}={}) {
    const c=this.c, t=this.t, wave=sin(t*10)*walk;
    this.group(x,y,height/240,0,()=>{
      for(const side of [-1,1]){
        if(forward) {
          // Foreshortening and a lifted heel on the swing leg, a planted boot on the other.
          const step=Math.max(0,side*sin(t*9.5))*walk;
          const heel=89-26*step, knee=42-11*step;
          this.group(side*11,-91,1,side*.028,()=>{
            this.path('M-11 -15H11L9 '+knee+'L7 '+heel+'H-7L-11 '+knee+'Z',ink,'#94764d',.7);
            this.line(-8,knee,7,knee-4,'#5b5341',1.8);
            this.path('M-8 '+(heel-8)+'q9 -5 16 0v10h-16Z',black,brass,.7);
            this.rect(-7,heel-4,14,6*step,'#806043');
          });
          continue;
        }
        const offset=wave*side*24;
        this.group(side*12,-92,1,-offset/98,()=>{
          this.path('M-14 -22L12 -20 L9 48L7 83L16 89L14 92H-8L-12 60Z',black,'#86704a',.5);
          this.path('M4 20L10 32L4 76L6 36L-5 39Z','#29322d');
        });
      }
      this.group(forward?3*wave:0,-100+abs(wave)*4,1,lean-.025*wave,()=>{
        const edge=8*wind*sin(t*4);
        const coat='M-17 -95L-36 -86L-28 -23L'+(-48+edge)+' 52Q-28 59 -6 54L0 14L5 54L'+(40+edge)+' 49L26 -20L36 -85L14 -96Z';
        this.path(coat,ink,'#b58c54',1.05);
        this.path('M-32 -82L-6 -72L-19 -45L-6 -24L-35 45L-24 -24Z M5 -78L32 -84L14 -55L23 -26L7 -20Z','#273334');
        this.path('M-15 -92L0 -73L15 -95L27 -90L4 -67L1 -4L-4 -42L-24 -87Z',black);
        for(let j=0;j<30;j++){
          const u=noise(j)*53-26;
          this.line(u,-60+noise(j+8)*40,u*1.3,43-noise(j*2)*44,j%3?'#04090b95':'#b3935e5c',.45);
        }
        this.path('M-25 -20Q0 -16 26 -22L27 -16Q1 -11 -26 -15Z',black,'#aa834b',.45);
        this.path('M-32 -87Q-44 -84 -44 -57L-46 -13L-35 -8L-27 -38L-19 -72Z',ink,'#ba975d',.8);
        this.path('M-44 -15L-47 -6L-42 3L-36 0L-34 -12Z','#785235');
        this.group(29,-79,1,-reach*1.4+wave*.18,()=>{
          this.path('M-10 -7Q9 -10 13 14L16 38L-6 42L-10 13Z',ink,'#ac905a',1);
          this.group(5,36,1,-reach*.74-.12,()=>{
            this.path('M-12 -5L10 -4L7 34L-7 34Z',ink,'#c59b5c',.8);
            this.path('M-6 34H6L6 44L3 48H-5L-7 43Z','#855333',paper,.6);
            for(let j=0;j<4;j++){
              const u=j*3-4.5, fingertip=58-2*Math.abs(j-1)-grip*12;
              this.line(u,44,u*1.23,fingertip,paper,2.9);
              this.line(u,44,u*1.23,fingertip,'#96633a',2.2);
            }
            this.line(5,39,11-grip*9,48,paper,3.7);
            this.line(5,39,11-grip*9,48,'#98643b',3);
            this.line(-7,31,7,31,brass,1.2);
          });
        });
        c.save();
        c.translate(0,-98); c.rotate(turn); c.translate(0,98);
        this.path('M-15 -90L-13 -107Q-20 -118 -13 -132Q-4 -142 10 -136Q19 -132 16 -111L12 -106L14 -93Z',black,brass,.72);
        this.path('M-16 -120Q-23 -125 -17 -130L-20 -132L-10 -134L-15 -137L-2 -139L2 -144L4 -141Q19 -139 18 -130L20 -126L16 -115L12 -125L8 -114Q0 -108 -12 -114Z',ink,'#b2945e',.45);
        for(let j=0;j<17;j++){
          const u=noise(j)*25-13;
          this.line(u-3,-134+noise(j*6)*5,u+3,-121-noise(j*9)*9,'#bd9e6f88',.6);
        }
        c.restore();
        // Two ribbons propagate the gust from the collar towards the loose ends.
        for(let k=0;k<2;k++){
          const length=(85+wind*48)*(k?.76:1);
          const points=Array.from({length:25},(_,j)=>{
            const u=j/24;
            return [-8-u*length, -91+u*(22+k*24-wind*29)+(6+8*u)*sin(10*u-5*t+k)*u*wind];
          });
          const lower=points.map(([a,b],j)=>[a+3,b+9+4*sin(j*.52+t*3)]).reverse();
          this.path('M'+points.join('L')+'L'+lower.join('L')+'Z',k?'#9a2418':'#d3391d','#ef6530',.45);
        }
        this.path('M-20 -102L13 -105L19 -99L12 -88L-17 -90L-24 -95Z','#c72b19','#fb6931',.95);
        this.path('M-21 -98Q-3 -92 16 -101L12 -96L-14 -93Z','#771911');
      });
    });
  }

  lamp(x,y,size) {
    this.group(x,y,size,0,()=>{
      this.glow(0,0,70,'#ff9e2d9c');
      this.path('M-9 -12L8 -12L6 9H-6Z','#ffd88a',ink,1.8);
      this.path('M-13 -12L0 -24L13 -12Z M-8 10H8L0 16Z',ink,brass,.55);
      this.line(0,-12,0,10,ink,1);
      this.glow(0,0,17,'#ffedbece');
    });
  }

  rail(x,y,width,h) {
    const c=this.c;
    c.save();c.translate(x,y);
    for(let i=0;i<width;i+=h*.42){
      this.rect(i,-h,1.7,h,ink);
      this.circle(i,-h*.64,2,ink);
    }
    this.rect(0,-h,width,3,ink);
    this.rect(0,-h-1,width,.9,brass);
    this.rect(0,0,width,12,black);
    this.rect(0,3,width,.8,brass);
    c.restore();
  }
}
