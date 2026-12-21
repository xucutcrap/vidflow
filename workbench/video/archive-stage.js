import {Library} from './archive-hall';
import {sin,cos,PI,tau,ease,noise,ink,black,brass,paper} from './archive-art';

export class Stage extends Library {
  colonnade(x) {
    this.rect(x-38,0,76,960,black);
    for(let j=0;j<13;j++){
      this.rect(x-31+j*5,0,1.6,960,j===12?brass:'#273032');
    }
    for(const y of [88,138,644,669]){
      this.rect(x-49,y,98,22,black);
      this.rect(x-49,y+3,98,1.8,'#765835');
      this.rect(x-43,y+9,86,3,'#283436');
    }
  }

  gust(p) {
    this.plate('arcade',40-80*p,-67,1.4);
    this.glow(357,342,397,'#f8d282de');
    this.shaft(211,-60,262,.14);
    this.rail(0,760,560,101);
    this.fade(745,240,ink,black);
    this.traveler(197-p*44,1305-240*p,976-180*p,{wind:.75+.31*sin(p*PI),lean:.16*ease(p),reach:.66*ease((p-.5)*2)});
    this.page(-180+900*p,366+206*sin(p*3.7),195-101*p,p*4-1,p*9+1,true);
  }

  chase(p) {
    const t=this.t;
    this.plate('stairs',145-291*p,0,1.34);
    this.glow(392,416,388,'#ffce78aa');
    this.shaft(252,-60,212,.18);
    for(let i=0;i<3;i++){
      const x=i*288-((380*p)%288);
      this.line(x,0,x,307,ink,2); this.lamp(x,314,1.5);
    }
    this.rect(0,733,540,228,ink);
    this.rail(-10,731,560,44);
    this.traveler(114+220*p,736,255,{walk:1,reach:.45+.45*p,lean:.17,wind:1.32});
    this.page(286+150*p,520-120*sin(4*p)+40*sin(7*p),58+12*sin(8*p),p*9,p*14,true);
    this.rail(-((t*320)%42),801,610,100);
    this.colonnade(670-1430*p);
  }

  clock(p) {
    const t=this.t;
    this.plate('arcade',-63,0,1.3);
    this.rect(0,0,540,960,'#00171870');
    this.group(176-42*p,244,1.03,0,()=>{
      this.group(0,107,1,.41*cos(p*PI*3),()=>{
        this.rect(-9,0,18,386,black);
        this.rect(1,0,2,386,brass);
        this.circle(0,401,62,'#79562f',black,9);
        this.circle(0,401,50,ink,brass,4);
        this.glow(13,381,57,'#ffc568cf');
      });
      this.circle(0,0,268,black,brass,5);
      this.circle(0,0,253,'#bd975d','#393022',8);
      this.circle(0,0,239,null,ink,3);
      this.circle(0,0,177,ink,black,4);
      for(let i=0;i<60;i++){
        const a=tau*i/60;
        this.line(231*cos(a),231*sin(a),221*cos(a),221*sin(a),ink,i%5?1:5);
      }
      for(let i=0;i<12;i++){
        this.group(0,0,1,i*PI/6,()=>{
          this.c.font='bold 29px Georgia';this.c.textAlign='center';this.c.fillStyle=ink;
          this.c.fillText(['XII','I','II','III','IV','V','VI','VII','VIII','IX','X','XI'][i],0,-188);
        });
      }
      for(let j=0;j<6;j++)this.circle(0,0,42+j*22,null,'#996f40',1);
      for(let j=0;j<32;j++){
        const a=j*PI/16;
        this.line(42*sin(a),42*cos(a),157*sin(a),157*cos(a),'#a7874b',.7);
      }
      for(const [r,angle] of [[140,-1.1],[216,Math.floor(p*7)*.105+.17]]) {
        this.group(0,0,1,angle,()=>{
          this.path('M0 -'+r+'L10 -100L5 29L0 51L-6 29L-10 -100Z',black,brass,2);
        });
      }
      this.circle(0,0,16,brass,black,4);
    });
    this.glow(40,70,409,'#fee29455');
    this.page(-123+830*p,642-132*sin(5*p),100+27*sin(t),1+6*p,t*4,true);
  }

  threshold(p,open) {
    const c=this.c, shift=open?ease(p*1.55):0, gap=3+235*shift;
    this.plate('arcade',-40,6,1.16);
    this.glow(270,396,341,'#ffebbeea');
    this.shaft(181,115,152,0);
    this.fade(512,380,'#09222700','#091719');
    this.path('M0 657H540V960H0Z','#1b2421');
    for(let i=-8;i<=8;i++) this.line(270+i*22,657,270+i*108,960,'#ae88535c',1);
    for(let i=0;i<10;i++) this.rect(0,657+3.7*i*i,540,1.3,'#050909');
    this.desk(270,635,.52);
    for(let side=0;side<2;side++){
      c.save();
      if(side){c.translate(540,0);c.scale(-1,1);}
      c.translate(270-gap,0);
      this.rect(-332,0,332,964,ink);
      for(let j=0;j<58;j++)this.rect(-noise(j)*330,0,.5+noise(j+1)*3,960,'#60452436');
      for(const y of [-240,184,608]){
        this.rect(-273,y,245,400,'#040d0e');
        for(const b of [0,6,14,27]){
          this.path('M'+(-273+b)+' '+(y+b)+'h'+(245-2*b)+'v'+(400-2*b)+'h'+(2*b-245)+'Z',null,b===6?brass:'#785835',b===14?6:1);
        }
        for(let j=0;j<11;j++)this.rect(-231+j*16,y+41,2,318,'#372f20');
      }
      this.circle(-53,537,30,black,brass,2);
      this.circle(-53,541,18,null,brass,5);
      this.rect(-4,0,3,960,brass);
      c.restore();
    }
    if(shift<1){
      c.save();
      c.globalAlpha=1-shift;
      this.rect(0,775,540,185,'#0d1716');
      for(let i=-9;i<=9;i++) this.line(270+i*32,775,270+i*91,960,'#85603366',1.4);
      this.rect(0,775,540,3,brass);
      c.restore();
    }
    this.glow(270,457,112+111*shift,'#ffd18185');
    this.fade(733,227,'#13252800',black);
    const stride=open?ease((p-.16)/.84):0;
    const x=191+stride*62, y=808-73*stride;
    this.glow(x,y,63,'#c5935147');
    this.c.beginPath();this.c.ellipse(x,y,52,7,0,0,tau);this.c.fillStyle=black;this.c.fill();
    this.traveler(x,y,open?317-stride*172:240+77*p,
      {walk:open?sin(stride*PI):.38,forward:true,reach:open?1-shift:p,wind:.75});
    if(!open)this.page(520-250*ease(p),456+sin(6*p)*52,69*(1-p),p*7,p*12,true);
  }

  desk(x,y,k) {
    this.group(x,y,k,0,()=>{
      for(const dx of [-163,146]) this.rect(dx,0,17,206,black);
      this.path('M-186 -14H183L228 31H-226Z','#825737','#d9ae6d',2);
      this.rect(-226,31,454,38,black);
      this.rect(-226,34,454,3,'#b58444');
      this.path('M-169 1H-88L-105 -9H-155Z M-137 0L-156 -133L-151 -136L-130 0Z',ink,brass,1.5);
      this.line(-152,-130,-60,-175,ink,10);
      this.line(-155,-133,-60,-178,brass,2);
      this.circle(-152,-131,13,ink,brass,2);
      this.path('M-70 -184Q-21 -203 -8 -151L-98 -130Z','#102625',brass,2);
      this.path('M-98 -130L-8 -151L104 26H-173Z','#ffbe5640');
      this.glow(-46,-143,93,'#ffcf72ac');this.circle(-44,-137,8,paper);
      this.glow(-8,7,121,'#ffc163ac');
    });
  }

  empty(p) {
    this.plate('arcade',25,12,1.5);
    this.rect(0,0,540,960,'#041012bc');
    this.desk(301,655,1.71);
    const lift=ease((p-.61)/.39);
    this.page(345+35*sin(6*p),240+388*ease(p*2.05)-812*lift,141+64*lift,1.2-1.24*ease(p*2)+lift*4,1.3+4.79*ease(p*2)+p+lift*8,true);
  }

  wheel(x,y,r,angle,teeth) {
    this.group(x,y,r/150,angle,()=>{
      for(let i=0;i<teeth;i++)this.group(0,0,1,i*tau/teeth,()=>{
        this.rect(-8,-164,16,22,ink);this.rect(-7,-164,2,19,brass);
      });
      this.circle(0,0,148,null,ink,20);
      for(let i=0;i<10;i++)this.group(0,0,1,i*tau/10,()=>{
        this.path('M-17 0L-7 -144H8L16 0Z',black,'#ab834b',1.6);
        this.circle(0,-135,3,brass);
      });
      for(const i of [124,129,151])this.circle(0,0,i,null,brass,i===124?4:1);
      this.circle(0,0,41,ink,brass,4);this.circle(0,0,24,black,brass,1);
      this.path('M-14 -6L-6 -14H7L14 -6V7L6 14H-7L-14 7Z','#6b492b',brass,1.5);
    });
  }

  drive(p,code) {
    this.plate('mill',-67+p*120,0,1.21);
    this.glow(230,277,275,'#ffbc668c');
    const spin=code?this.t*1.36:p*p*4.7+p;
    this.wheel(53,330,225,spin,42);
    this.wheel(412,329,112,-spin*2,21);
    this.wheel(359,624,152,spin*1.5,28);
    if(code) {
      this.group(-128,594-130*p,1,-.41,()=>{
        this.rect(0,0,965,148,'#dec18b');
        const travel=(p*720)%28;
        for(let i=0;i<35;i++){
          this.circle(i*28-travel,74,2,ink);
          for(let j=0;j<8;j++)if(noise((i+Math.floor(p*720/28))*8+j)>.46)
            this.circle(i*28-travel,14+j*16+(j>3?11:0),6,ink);
        }
        this.rect(0,2,945,2,brass);
        this.glow(260,72,121,'#fff2baaa');
      });
      this.wheel(64,756,215,-spin,39);
    } else {
      this.path('M125 507H427L464 612L88 615Z',black,brass,2);
      for(let i=0;i<14;i++){
        const k=(p+p*p*2+i*.015)%1;
        this.page(270+sin(i*22)*k*370,554+510*k,138+70*k,k*(i%3-1)*2,1.5+k*9,true);
      }
      this.rect(108,530,333,34,ink);
      for(let i=0;i<6;i++) this.rect(108,530+((spin*65+i*6)%34),333,1.1,brass);
    }
  }

  reach(p) {
    this.plate('arcade',0,0,1.14);
    this.glow(373,283,358,'#ffe5a5d4');
    for(let i=1;i<44;i++){
      const u=(noise(i)+p*1.7)%1;
      this.page(noise(i*5)*620-45+sin(i+u*7)*55,1130*u-120,18+noise(i*13)*46,i+u*9,i+u*11);
    }
    const slip=ease((p-.55)/.28);
    const hand=ease(p*2.5)-.47*slip;
    const grip=ease((p-.44)/.1)-ease((p-.67)/.22);
    this.traveler(101,1088,728,{wind:1.05,reach:hand,grip,lean:.085*hand-.07*slip,turn:.28*hand-.32*slip});
    this.page(488-57*ease(p*2.4)+251*ease((p-.52)*2.2),85+354*ease(p*2.1)+386*ease((p-.55)*2.32),132,p*4,1+5*p,true);
  }

  crossing(p,last) {
    const t=this.t;
    this.plate('stairs',last?26+88*p:118-265*p,0,last?1.6-.47*ease(p):1.3);
    this.glow(312,453,354,'#f4ca8073');
    this.shaft(305,-20,135,.32);
    if(!last){
      this.rect(0,0,540,960,'#05121561');
      // One proof repeatedly returns to earlier landings. Its red trace is left
      // behind, unlike the uninterrupted line of pages on the opposite bridge.
      const points=[[23,705],[432,499],[122,345],[294,271],[425,352],[112,530],[239,607],[458,482]];
      const f=p*6.99, active=Math.floor(f);
      for(let j=0;j<points.length-1;j++){
        const [x,y]=points[j],[u,v]=points[j+1];
        this.line(x,y,u,v,'#140f0e',12);
        this.line(x,y-6,u,v-6,'#d8ac6e',2);
        for(let n=0;n<=18;n++){
          const a=x+(u-x)*n/18,b=y+(v-y)*n/18;
          this.line(a,b,a,b-22,ink,1.8);
        }
        this.line(x,y-22,u,v-22,ink,3);
        if(j<=active){
          const k=Math.min(1,f-j);
          this.line(x,y-24,x+(u-x)*k,y+(v-y)*k-24,'#ea4b21',3.6);
        }
      }
      const [x,y]=points[active],[u,v]=points[active+1];
      const a=x+(u-x)*(f-active),b=y+(v-y)*(f-active)-57;
      this.glow(a,b,96,'#f6b54fb3');
      this.page(a,b,72,.35*sin(p*13),1.5+.8*sin(p*31),true);
      return;
    }
    const pull=ease(p);
    this.group(233,702,1.9-.9*pull,0,()=>{
      this.path('M-460 -3H3L-19 9L0 14L-30 33L-53 34L-79 46L-130 239L-459 240Z',black,brass,1.6);
      this.rail(-360,-5,339,27);
      this.path('M166 -5H501V240H262L240 65L185 45L173 26L191 20Z',black,brass,1.5);
      this.rail(185,-5,297,27);
      this.glow(-34,-80,117,'#ffd897af');
      this.traveler(-98+79*ease(p*1.68),-5,125,{walk:1-ease(p*1.9),lean:.09,wind:1.21});
      for(let i=0;i<18;i++){
        const u=(p*.81-i*.019+1)%1;
        this.page(-390+953*u,-98-64*sin(u*3.4)+13*sin(u*14+i),25-i*.8,i+2*u,u*11+i);
      }
    });
  }

  paint(shot,p) {
    switch(shot){
      case 'gust':this.gust(p);break;
      case 'chase':this.chase(p);break;
      case 'clock':this.clock(p);break;
      case 'door':this.threshold(p,false);break;
      case 'enter':this.threshold(p,true);break;
      case 'desk':this.empty(p);break;
      case 'press':this.drive(p,false);break;
      case 'deluge':this.deluge(p);break;
      case 'reach':this.reach(p);break;
      case 'tape':this.drive(p,true);break;
      case 'stairs':this.crossing(p,false);break;
      case 'bridge':this.crossing(p,true);break;
    }
    this.dust();
    this.glow(270,436,580,'#03090c00','#03090c99');
    this.fade(724,236,'#040a0b00','#04090aed');
  }
}
