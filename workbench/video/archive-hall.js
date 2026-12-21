import {Etching, pow, noise, ease, clamp, sin, cos, abs, tau, ink, black, brass, paper} from './archive-art';

let library;
export class Library extends Etching {
  // The same perspective construction is reused at every gallery level.
  shelves(x, y, width, height, level) {
    const c=this.c;
    this.group(x,y,1,0,()=>{
      c.transform(1,(424-y)*.00135,0,1,0,0);
      this.rect(0,0,width,height,black);
      const h=height/4;
      for(let row=0;row<4;row++){
        let p=0;
        while(p<width-3){
          const n=level*147+row*99+p;
          const w=1+noise(n)*3.8,bh=(.54+noise(n+3)*.45)*h;
          const color=['#623a22','#94815b','#3b4c47','#203131','#8c542c','#5e533b'][Math.floor(noise(n+5)*6)];
          this.rect(p,h*(row+1)-bh,w,bh,color);
          this.rect(p,h*(row+1)-bh,w*.19,bh,'#000809ac');
          this.rect(p,h*(row+1)-bh*.75,w*.86,.52,'#e6c080');
          this.rect(p,h*(row+1)-bh*.18,w*.86,.5,'#c1924b');
          p+=w+.65;
        }
        this.rect(0,h*(row+1)-1.5,width,2.5,ink);
        this.rect(0,h*(row+1)-1.6,width,.57,brass);
      }
      for(let k=0;k<=4;k++) {
        const a=k*width/4;
        this.rect(a-4,-5,8,height+8,ink);
        this.rect(a-1,-2,1,height,brass);
        this.rect(a+2,0,1,height,'#695635');
        this.rect(a-6,-2,12,3,'#836741');
      }
      this.rect(0,height,width,13,black);
      this.rect(0,height+4,width,1.5,'#bc8d49');
      this.rail(0,height,width,13);
      if(level%2===0)this.lamp(width-4,height-25,.5);
      for(let k=0;k<4;k++)this.path('M'+(k*width/4)+' '+(height+10)+'h23l-23 16Z',ink,'#664622',.5);
    });
  }

  buildHall() {
    const c=this.c;
    this.plate('arcade',0,-32,1.08);
    this.rect(0,0,540,960,'#101e1dd1');
    this.glow(270,392,365,'#f1bc74bd');
    for(let side=0;side<2;side++){
      c.save();
      if(side){c.translate(540,0);c.scale(-1,1);}
      for(let j=0;j<11;j++){
        this.shelves(94,57+j*66,102,48,j);
      }
      this.rect(85,0,120,840,'#26444570');
      for(let j=0;j<8;j++){
        this.shelves(-11,-111+j*116,150,97,j);
      }
      this.path('M0 0H270V58Q140 66 132 245L119 252Q117 105 0 80Z',ink,brass,2);
      for(let j=0;j<7;j++){
        const r=144+j*8;
        c.beginPath();c.arc(270,210,r,Math.PI,1.5*Math.PI);
        c.lineWidth=j===2?5:1;c.strokeStyle=j%3?'#987347':'#4a3821';c.stroke();
      }
      for(let j=0;j<17;j++){
        const a=j*.093;
        this.line(270-145*cos(a),210-145*sin(a),270-192*cos(a),210-192*sin(a),'#937349',.8);
      }
      for(const x of [16,119]){
        this.rect(x-8,204,16,561,ink);
        for(let k=0;k<4;k++)this.rect(x-7+k*4,204,1,561,k===3?'#dcab64':'#5c4c2f');
        for(let j=0;j<6;j++){
          const y=209+j*100;
          this.rect(x-12,y,24,6,black);
          this.rect(x-12,y,24,1.5,brass);
          this.rect(x-9,y+6,18,2,'#a17541');
        }
      }
      this.line(85,0,85,343,black,1.4);this.lamp(85,344,1.1);
      this.line(53,0,53,520,black,1.4);this.lamp(53,520,.7);
      c.restore();
    }
    this.glow(270,225,170,'#ffcb6ba6');
    this.circle(270,204,108,ink,brass,3);
    this.circle(270,204,99,'#b0552c',brass,1);
    for(let j=0;j<32;j++){
      const a=j*tau/32;
      this.line(270+10*cos(a),204+10*sin(a),270+100*cos(a),204+100*sin(a),ink,j%4?1:3);
    }
    for(const r of [24,59,87,97])this.circle(270,204,r,null,ink,3);
    this.circle(270,204,54,'#ffd993',brass,3);
    this.glow(270,204,122,'#fff3b4ed');
    this.glow(270,550,244,'#ffdd9aaf');
    for(let j=0;j<4;j++){
      const y=352+j*92;
      this.path('M124 '+y+' Q270 '+(y+20)+' 416 '+y+'v38Q270 '+(y-8)+' 124 '+(y+38)+'Z','#142321','#ba9049',.84);
      this.rail(130,y+2,280,13);
    }
    this.fade(660,301,'#08101100','#04090a');
  }

  // Cache the thousands of static book spines, not the moving waterfall.
  hallBase() {
    if(!library){
      library=document.createElement('canvas');
      library.width=1620;library.height=2880;
      const ctx=library.getContext('2d');
      ctx.scale(3,3);
      new Library(ctx,this.plates,0).buildHall();
    }
    this.c.drawImage(library,0,0,540,960);
  }

  cascade(t,p) {
    // Gravity accelerates the sheets down three spillways. Two crossed streams
    // break against the balconies; the last few metres fan out at foot level.
    const c=this.c;
    c.save();
    for(let i=1;i<=1380;i++){
      const lane=i%3-1;
      const f=(noise(i*7)+t*(.27+noise(i*2)*.085))%1;
      const depth=noise(i*9);
      const spread=noise(i*13)-.5;
      const y=230+lane*19+500*f*f+spread*39;
      const x=270+lane*(68+sin(f*6+.42)*24)+spread*(32+f*f*132)+sin(i+f*12)*(7+f*15);
      const angle=i+f*8;
      const size=(2+7*depth*depth)*(1+f*1.28);
      c.globalAlpha=clamp(f*10)*(.5+.5*depth);
      if(i%5===0){
        this.page(x,y,size*1.5,angle*.7,angle*1.8);
      }else{
        const l=size*cos(angle),h=size*sin(angle);
        this.line(x-l*.55,y-h*.55,x+l*.55,y+h*.55,depth>.48?'#ffedc4':'#d8b681',size*(.21+.48*abs(sin(angle*1.6))));
      }
    }
    c.restore();
    for(let side=0;side<2;side++){
      c.save();
      if(side){c.translate(540,0);c.scale(-1,1);}
      for(let i=0;i<178;i++){
        const x=noise(i+5)*260;
        const y=746-(1-abs(x-135)/155)*(28+62*p)*noise(i*7)+4*sin(t*5+i);
        this.page(x,y,10+noise(i+9)*14,sin(i+t*.7)*.55,i);
      }
      c.restore();
    }
  }

  landing() {
    this.path('M198 722H342L514 960H26Z',ink,brass);
    for(let i=0;i<22;i++){
      const y=726+i*5+i*i*.35,w=66+(y-722)*.72;
      this.rect(270-w,y,2*w,5,'#080e10');
      this.line(270-w,y,270+w,y,'#a67a45',1+i*.07);
    }
    for(let i=0;i<2;i++){
      this.rail(i?326:0,728,214,24);
      this.lamp(i?328:212,686,.65);
      this.rect(i?326:210,696,4,31,black);
    }
  }

  deluge(p) {
    const t=this.t,c=this.c;
    const pull=ease((p-.04)/.58),zoom=1+8.6*pow(1-pull,1.82);
    const anchor=628+93*pull;
    this.group(270,anchor,zoom,0,()=>{
      c.translate(-270,-719);
      this.hallBase();
      this.shaft(206,200,103,-.05,.85);
      this.cascade(t,p);
      this.landing();
      this.glow(270,678,69,'#ffda8bb0');
      this.traveler(270+6*(1-pull),722,62,{lean:-.11+.08*pull,wind:1.15,reach:.7*clamp(1-p*3)});
    });
    for(let i=0;i<32;i++){
      const u=(noise(i*17)+t*(.31+noise(i)*.22))%1;
      const x=270+(i%2?1:-1)*(64+noise(i*8)*250)+60*sin(u*4+i);
      this.page(x,u*1200-118,13+noise(i*6)**3*65,i+u*7,i+u*10);
    }
    this.glow(270,212,146,'#ffb35640');
  }
}
