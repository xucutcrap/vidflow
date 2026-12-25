void helm(double x,double y,double s,double a){
 push(x,y,s,a);
 for(int j=0;j<8;j++){push(0,0,1,j*pi/4);
 line(D,18,{0,0,0,-185});line(O,12,{-3,0,-3,-184});oval(Y,0,-173,14,27);end();}
 ring(D,0,0,133,40);ring(O,0,0,133,28);ring(Y,0,0,124,5);
 for(int j=0;j<8;j++)oval(F,134*cos(j*pi/4),134*sin(j*pi/4),6);
 oval(D,0,0,46);oval(Y,0,0,36);oval(I,0,0,20);star(F,0,0,15);end();
}
void sea(double y,int rows,bool rough=false){
 for(int i=0;i<rows;i++){double h=y+i*65;
 auto wave=[&](double x){return h+(rough?25:10)*sin(.047*x+i+t*(rough?4:2))+7*sin(.073*x-i-t);};
 CGContextMoveToPoint(c,10,775);
 for(int j=10;j<=530;j+=2)CGContextAddLineToPoint(c,j,wave(j));
 CGContextAddLineToPoint(c,530,775);color(i%3==0?G:i%3==1?B:U);CGContextFillPath(c);
 for(int j=0;j<6;j++){double x=44+j*77+13*sin(t*2+i);line(i%2?M:F,4,{x,wave(x)+20,x+12,wave(x+12)+19,x+24,wave(x+24)+20},.74);}
 }}
void storm(){
 panel(I,18,32,504,725);double k=e(1.22,2.16);
 for(int j=0;j<54;j++){double x=33+482*rnd(j),y=36+fr(t*1.2+rnd(j*7))*506;line(L,3,{x,y,x-10,y+23},.42);}
 cloud(146-23*z,151,.86);cloud(406+31*z,117,1.19);
 for(int i=0;i<2;i++){double r=pop(1.52+1.29*i,.24)*(1-e(1.92+1.29*i,.26));
 if(r>.01){push(i?111:399,158,r);poly(Y,{0,0,-56,87,-10,84,-42,149,42,59,-3,63,22,0});end();}}
 sea(479,3,true);
 push(263+21*z,445+61*k+24*z,1,.16*z+.59*k);
 line(O,12,{0,45,0,-255});poly(F,{-9,-228,-9,-8,-155,-8});poly(Y,{11,-196,11,-8,140,-8});
 poly(R,{0,-261,76,-233,0,-209});poly(D,{-192,7,191,7,125,105,-111,105});line(Y,11,{-171,23,169,23});
 for(int j=-1;j<=1;j++){oval(F,j*72,60,19);oval(I,j*72,60,12);}end();
 sea(536,3,true);helm(114+239*k,614+35*z,.35,4*t);
}
void steering(bool split){
 if(split){
 panel(G,18,32,504,350);gear(140,189,.87,t*1.85,Y);gear(289,244,.74,.11-t*1.85,M);chip(411,141,.78);
 panel(I,18,394,504,363);helm(269,575,.79,-.43+.99*e(2.56,1.32)+.09*z);
 for(int i:{-1,1}){push(270+i*128,697+83*(1-e(2.51,.63)),.47,i*.37);hand(0,0,1,0,4.7,i==1);end();}
 }else{
 panel(L,18,32,504,725);cloud(170+25*t,136,.86);sun(398,177,.87);sea(413,6);
 helm(272,395,1.02,-.85+1.87*e(.13,2.67)+.18*z);cat(158,644,.88,true,-.13+.17*z);}
}
void chat(){
 panel(B,18,32,504,725);dust(17,Y);chip(266,385,1.12+.07*z);
 speech(155,158,.84,F,"AI",U,-1);speech(397,228,.8*pop(.21),Y);
 speech(151,500,.81*pop(1.09),M,"?",I,-1);speech(378,604,.93*pop(1.82),F,"✓",G);
}
void compass(double x,double y,double s,double a){
 push(x,y,s);oval(I,4,6,103);oval(F,0,0,103);ring(O,0,0,93,7);
 for(int j=0;j<16;j++){push(0,0,1,j*pi/8);line(I,j%4?3:6,{0,-82,0,j%4?-76.:-67.});end();}
 push(0,0,1,a);poly(R,{-24,0,0,-73,24,0});poly(U,{-24,0,0,73,24,0});oval(Y,0,0,12);end();end();
}
void mapview(){
 panel(G,18,32,504,725);dust(18,M);
 push(264,346,1,-.084+.044*z);
 for(int i=-1;i<=1;i++){
 double x=i*137,h=i==0?24:-24;
 poly(i?Y:F,{x-68,-212+h,x+69,-212-h,x+69,218-h,x-68,218+h});
 for(int j=0;j<8;j++){double X=x-45+rnd(12*i+j)*83,y=-161+43*j;
 poly(j%2?G:O,{X-13,y+12,X,y-16,X+15,y+12});}}
 curve(B,16,{-201,-44,-114,-89,-122,83,-5,45,95,14,141,177,202,119});
 for(int j=0;j<23;j++){double a=j/22.;oval(R,-159+302*a,127-264*a+32*sin(8*a),5+1.5*sin(j-t*7));}
 for(int j=0;j<4;j++)glyph(-160+106*j,-139+247*(j%2),.82,j,I,.12*z);
 end();compass(299,567,1.19,sin(t*4)+e(.49,2.7)*9.43);star(Y,129,597,24+8*z);
}
void autoCar(double x,double y,double s,double a){
 push(x,y,s,a);oval(I,0,47,107,16,.37);
 box(R,-103,-33,206,77,22);poly(R,{-78,-24,-48,-84,31,-88,82,-21});poly(L,{-61,-29,-40,-74,28,-77,64,-29});line(I,7,{0,-76,0,-27});line(Y,5,{-92,8,84,8});oval(Y,93,-13,10);
 for(int i:{-1,1}){push(i*62,39,1,t*6);oval(K,0,0,28);oval(F,0,0,16);line(B,5,{0,0,11,0});end();}end();
}
void road(bool fork){
 panel(L,18,32,504,725);cloud(132-19*t,190,.91);sun(381,135,.82);
 poly(G,{18,451,183,242,340,405,452,274,522,349,522,758,18,758});
 if(!fork){
 curve(I,99,{-60,704,150,544,352,760,420,499,461,343,218,492,186,319});
 curve(F,5,{-60,704,150,544,352,760,420,499,461,343,218,492,186,319});
 double u=e(.07,2.95);double x=67+358*u;
 autoCar(x,600+15*sin(u*5)-150*pow(u,5),.91-.25*u,-.04-.54*pow(u,4));
 push(x,439+9*z-138*pow(u,5),.84);oval(R,0,-41,39);poly(R,{-31,-16,0,29,32,-15});oval(F,0,-44,17);end();
 }else{
 line(I,101,{260,781,260,529,13,383});line(I,101,{260,529,535,372});line(Y,6,{260,781,260,529,13,383});line(Y,6,{260,529,535,372});
 push(263,432,1,.13*z);line(D,23,{0,-210,0,49});for(int j:{-1,1}){push(0,-159+j*49,1,.07*z);if(j<0)CGContextScaleCTM(c,-1,1);poly(j<0?F:Y,{-124,-40,99,-40,155,0,99,40,-124,40});if(j<0)CGContextScaleCTM(c,-1,1);txt("?",10,0,55,I);end();}end();
 autoCar(186+62*e(0,1.4),650,.79,.08*z);}
}
void machines(bool twin){
 panel(twin?I:B,18,32,504,725);dust(15,Y);
 screen(190,217,.64,1);screen(343,564,.65,1);
 for(int i=0;i<7;i++){
 double u=fr(.39*t+i/7.);double x=167+192*u+77*sin(u*pi*2);double y=325+121*u;
 glyph(x,y,1.09*sin(pi*u),i,pal[i],t+i);}
 if(!twin){speech(422,203,.58,F,"?",I,-1);double u=pop(3.65,.52);
 if(u>.001)speech(118,538,.65*u,Y,"AI",I);}
 else{chip(423,195,.61+.06*z);chip(106,561,.62-.04*z);}
}
void thoughts(bool summarise){
 panel(summarise?G:U,18,32,504,725);dust(19,Y);
 if(summarise){
 double k=e(1.29,1.11);push(270,263,1-.51*k);
 panel(I,-213,-181,426,362);code(-187,-153,374,308);end();
 for(int j=0;j<3;j++){double u=fr(t*1.36+j*.333);oval(Y,270+16*sin(6*u),355+86*u,6*k);}
 speech(267,531,1.33*pop(1.99),F,"",I,-1);
 if(t>3.06)stripe("大白话",270,531,F,I,226,49,pop(3.09));
 }else{cat(227,540,1.44,false,-.13*z);
 for(int i=0;i<3;i++)oval(F,319+24*i,375-26*i,6+4*i);
 push(271,209,.89+.13*e(.24,1.16));oval(F,0,0,164,101);bulb(0,8,.61,e(.6,.84));end();}
}
void kitty(bool pet){
 panel(pet?R:G,18,32,504,725);dust(21,Y);double y=pet?477:512;
 cat(239,y+8*sin(t*4),pet?1.76:1.52,false,.13*z);
 if(pet){
 push(264-62*cos(3*t),223+20*z,.87,pi-.24+.2*z);hand(0,0,1,0,5);end();
 for(int j=0;j<3;j++){double p=fr(t*.74+.31*j);star(F,90+33*j,359-154*p,28*sin(pi*p),p);}
 }else{
 speech(158,169,.9,F,"",I,-1);speech(397,241,.81*pop(.91),Y,"?",R);star(F,386,179,19*z*z);
 }
}
void inflation(){
 panel(U,18,32,504,355);
 for(int i=0;i<6;i++)line(L,2,{52.,67.+52*i,481,67.+52*i},.55);
 line(F,6,{68,74,68,322,483,322});
 double x=0,y=0;
 for(int i=0;i<=163*e(.09,1.5);i++){x=76+2.45*i;y=298-188*pow(i/163.,2)+28*sin(i*.056);
 if(!i)CGContextMoveToPoint(c,x,y);else CGContextAddLineToPoint(c,x,y);}
 stroke(Y,8);oval(R,x,y,11);txt("f(x)",167,143,54,F);
 panel(R,18,401,504,356);
 for(int i=0;i<4;i++)for(int j=0;j<3+int(i*3*e(1.45,1.69));j++){
 double a=100+i*109,b=689-17*j;oval(O,a,b,46,17);oval(Y,a,b-8,45,13);oval(O,a,b-9,29,6);}
 double k=e(1.62,1.44);line(F,9,{73,591,75+370*k,592-138*k});push(75+370*k,592-138*k,k,-.36);poly(F,{0,-18,38,0,0,18});end();
}
void hook(){
 panel(Y,18,32,504,725);double u=e(1.36,1.95);
 push(284,215+106*u,1,.17*z);line(I,12,{0,-369,0,2});oval(B,0,0,31);
 curve(I,14,{0,5,0,47,72,33,72,94,72,161,-43,160,-44,88});
 for(int j=0;j<3;j++){
 double a=pop(.52+j*.84);if(a<=.01)continue;
 push(11,140,a,(j-1)*.71);
 line(I,4,{0,0,0,103});box(pal[1+2*j],-63,95,126,110,17);
 glyph(0,152,1.53,j,F,.2*z);end();}end();
 cat(106,657,.74,true,.19*z);
}
void mind(bool boxIn){
 panel(boxIn?U:G,18,32,504,725);dust(25,Y);
 double d=e(.28,2.11);brain(270,393,1.08+.09*z);
 if(!boxIn){
 for(int i=0;i<5;i++){double a=i*2*pi/5-1.6+.26*sin(t*1.26);double h=pop(.18+.38*i);
 speech(270+157*cos(a),377+236*sin(a),.49*h,i%2?Y:F,"",I,i%2?1:-1);}
 stripe("三斤",270,671,Y,I,160,43,pop(3.61),-.051);
 }else{
 for(int i:{-1,1}){
 double a=270+i*(241-74*d),b=386+i*(315-153*d);
 line(Y,12,{a,386.-(315-153*d),a,386.+315-153*d});line(Y,12,{270.-(241-74*d),b,270.+241-74*d,b});}
 for(int i=0;i<5;i++)glyph(114+i*79,650+22*sin(t*3+i),1.08,i,F,t*.4);}
}
void limitWords(){
 panel(R,18,32,504,725);dust(17,Y);line(I,19,{24,160,516,160});
 for(int j=0;j<6;j++)line(I,9,{44.+j*79,153,83.+79*j,107});
 double k=e(.05,1.0);
 speech(268,425-170*k+abs(z)*23,1.11,F,"",I,-1);
 cat(218,600,1.04,true,.18*z);
}
void globe(){
 panel(I,18,32,504,725);dust(42,Y);
 push(273,359,1,-.23);oval(B,0,0,201);push();
 CGContextAddEllipseInRect(c,CGRectMake(-201,-201,402,402));CGContextClip(c);
 for(int i=-1;i<=1;i++){
 push(-110+452*i+130*t,0);
 poly(G,{-103,-115,-53,-126,43,-162,92,-98,8,-47,4,22,-60,12,-83,-45});
 poly(M,{-38,23,19,26,74,66,22,126,0,183,-22,119,-54,91});
 poly(G,{129,-93,235,-160,299,-93,253,4,195,3,166,81,121,26});end();}
 for(int i=-1;i<=1;i++)curve(F,4,{-211,91.*i,-44,43.*i,74,42.*i,211,91.*i},.31);
 end();ring(L,0,0,199,5);
 double x=248*cos(2*t),y=77*sin(2*t);
 curve(F,4,{-241,-9,-271,84,239,90,247,-8});star(Y,x,y,32,t);end();
 speech(262,635,.84,F,"?",I);
}
void house(){
 panel(L,18,32,504,725);sun(132,139,.73);cloud(405-32*t,143,.83);panel(G,18,640,504,117);
 for(int i=0;i<4;i++){
 double u=e(i*.48,.53);if(u<=0)continue;
 push(270,664-101*i,1,0,u);box(i%2?R:O,-169,-102,338,104,4);
 for(int j=-1;j<=1;j++){if(!i&&!j){box(I,-32,-80,64,81);oval(Y,20,-39,5);continue;}
 box(F,j*103-32,-83,65,61);box(U,j*103-25,-77,51,48);line(F,4,{j*103.,-77,j*103.,-28});}
 end();}
 double k=pop(1.92,.62);if(k>.01){push(269,269,1,0,k);poly(I,{-202,0,6,-102,201,0});line(Y,9,{-197,-4,6,-106,194,-4});end();}
 box(I,76,663,394,29,5);cat(424,688,.43,false,.12*z);
}
void ending(string n){
 if(n=="headline"){paper(false);stripe("假如",143,78,I,F,142,44,pop(.94),-.09);}
 else if(n=="storm")storm();else if(n=="chat")chat();else if(n=="wheel")steering(false);else if(n=="jobs")steering(true);
 else if(n=="map")mapview();else if(n=="car")road(false);else if(n=="fork")road(true);
 else if(n=="guide")machines(false);else if(n=="twins")machines(true);
 else if(n=="wish")thoughts(false);else if(n=="summary")thoughts(true);
 else if(n=="pet")kitty(true);else if(n=="talk")kitty(false);else if(n=="calculus")inflation();else if(n=="hook")hook();
 else if(n=="brain")mind(false);else if(n=="box")mind(true);else if(n=="limit")limitWords();else if(n=="world")globe();else if(n=="build")house();
 else if(n=="finale")desk(true);
}
