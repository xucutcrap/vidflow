void stripe(string label,double x,double y,C bg,C ink,double w,double sz,double scale=1,double a=0){
 if(scale<.008)return;
 push(x,y,scale,a);box(bg,-w/2,-sz*.83,w,sz*1.68,12);txt(label,0,0,sz,ink,w-25);end();
}
void pencil(double x,double y,double s,double a){
 push(x,y,s,a);box(I,-12,-207,24,184);box(Y,-12,-204,21,181);line(O,6,{3,-25,3,-201});
 box(R,-12,-226,23,26);box(M,-13,-211,25,15,1);
 poly(A,{-12,-25,0,0,11,-25});poly(I,{-5,-10,0,2,5,-10});end();
}
void notebook(){
 panel(G,18,32,504,725);dust(23,Y);
 push(260,365+68*(1-e(0,.78)),1,-.068+.022*z);
 for(int j=6;j>=0;j--){push(j*2.,j*6.,1,j*.025);box(j%2?A:F,-181,-242,362,485,8);end();}
 line(R,3,{-139,-228,-139,226});txt("费马大定理",0,-182,44,I);
 line(B,5,{-116,-142,114,-142});scribble(-117,-104,262,6,I,25);scribble(-117,115,253,4,I,26,6);
 for(int j=0;j<5;j++)oval(G,-161,-157+79*j,6);
 double u=e(.53,1.27);curve(R,5,{-105,69,-75,63,-72,67,-105+102*u,65+7*sin(7*u)});
 pencil(-105+102*u,65+7*sin(7*u),1.02,.63+.065*sin(t*12));end();
 stripe("100 多页",281,632,R,F,295,57,pop(1.42),.049);
}
void cal(double x,double y,double s,double a){
 push(x,y,s,-.04+.03*z);
 box(I,-174,-163,365,351,19);box(F,-182,-179,364,350,19);
 box(R,-182,-179,364,80,14);box(R,-182,-149,364,51,0);
 for(int i:{-1,1}){oval(I,104*i,-143,14);line(Y,14,{104.*i,-194,104.*i,-142});}
 auto leaf=[](int k){
 for(int j=0;j<28;j++){
 double x=-139+46*(j%7),y=-60+49*(j/7);
 if(j==(k+4)%28){ring(R,x,y,18,5);continue;}
 if(j%7>=5)oval(O,x,y,8);
 else box(I,x-9,y-4,18,9,4,.72);
 }};
 leaf((int)a+1);
 double d=fr(a);
 push(0,-96,1,0,max(.0001,1-d*1.31));box(F,-179,0,358,257,6);push(0,96);leaf(int(a));end();end();
 if(d>.12){double h=65*sin((d-.12)*pi/.88);poly(A,{-175,-94,171,-94,163.,-95.-h,-157.,-89.-h*.86});}
 end();
}
void years(){
 panel(B,18,32,504,461);cal(271,257,.95,7*sm(p)+.4*t);
 panel(Y,18,505,223,252);clockface(131,633,1.14,t*8);
 panel(G,253,505,269,252);
 if(t<2.71){sheet(387,630,1.44,-.12);lens(363+32*z,606,.54,-.22);}
 else stripe("2 年",389,629,G,F,200,73,pop(2.7));
}
void oranges(){
 panel(G,18,32,504,469);dust(14,Y,370);
 oval(I,270,431,197,30,.51);
 int k=0;
 for(int j=0;j<4;j++)for(int l=0;l<4-j;l++,k++){
 double a=clamp1((t-.132*k)/.58);
 double x=270+(l-(3-j)*.5)*91,y=392-78*j;
 double u=pow(a,2);if(k>1)y-=(1-u)*(y+30)+21*max(0.,sin(clamp1((a-.81)/.19)*pi));
 push(x,y,1,k*.91+1.7*a);oval(D,1,4,46);oval(O,0,0,45);curve(Y,6,{-31,-10,-30,-21,-16,-32,-5,-32});oval(F,-10,-30,4);for(int i=0;i<4;i++)oval(R,12+7*sin(i*9),7+i*5,2);
 if(j==3)curve(M,0,{2,-41,-3,-81,37,-78,43,-78,36,-41,18,-47,2,-41});end();}
 panel(O,18,513,504,244);sheet(141,633,1.23,-.19+.08*z);sheet(154,632,1.23,.09+.05*z);
 stripe("250 页",354,632,F,I,219,51,pop(1.55),-.056);
}
void dozen(){
 for(int j=0;j<12;j++){
 int r=j/3,u=j%3;double x=18+171*u,y=32+153*r;
 C b[]={G,Y,B,R,I,O};panel(b[(j+2*r)%6],x,y,161,142,j*7);
 double v=pop(.068*j,.5);clockface(x+81,y+74,.727*(.26+.74*v),8*t+j*1.351);
 }
 panel(I,18,645,504,112);
 if(t<1.24)txt("12 位审稿人",270,701,42,F);
 else stripe("4 年",270,701,I,Y,236,58,pop(1.21));
}
void checking(bool ai){
 panel(ai?G:B,18,32,504,725);dust(18,F);
 if(ai){
 screen(271,264,.95,1);
 table(533);cat(215,598,1.06,true,.15*z);
 lens(260+93*sin(t*2),268+46*sin(3*t),.82,.22*z);
 }else{
 push(271,373,1,-.054);box(I,-168,-263,359,551);box(Y,-179,-279,359,552);box(F,-162,-252,324,505);
 box(I,-66,-286,132,47);box(L,-38,-273,76,17);
 for(int i=0;i<6;i++){
 double y=-178+i*74;box(B,-131,y-22,43,43,5);box(F,-125,y-16,31,31,2);scribble(-64,y-8,196,2,I,17,i*8);
 double u=e(.08+.29*i,.28);if(i<5&&u>0)line(G,9,{-124,y-4,-108.,y+10,-108+30*u,y+10-39*u});
 }
 end();
 double r=e(1.87,.79);lens(175+47*sin(t*4)+172*r,189+358*e(.07,2.08),.84,-.35+.22*z);
 stripe("99%",270,348,R,F,290,88,pop(2.52,.5),-.094);
 }
}
void brain(double x,double y,double s){
 push(x,y,s,.06*z);line(P,36,{14,31,50,104});oval(R,6,18,120,81);
 for(int i:{-1,1}){
 push();if(i==-1)CGContextScaleCTM(c,-1,1);
 oval(P,45,-44,46,55);oval(P,92,-12,44,54);oval(P,89,27,42,39);oval(P,42,41,45,49);
 curve(R,7,{50,-69,69,-51,56,-23,37,-23,15,-22,18,12,51,7,82,2,91,19,90,36});
 curve(R,7,{109,-23,98,-38,72,-27,79,-9});curve(R,7,{22,41,41,22,72,43,56,67});end();}
 curve(D,6,{0,-68,-17,-21,13,-1,0,76});end();
}
void ceiling(){
 panel(I,18,32,504,725);dust(23,L);double u=e(.18,2.52);
 double y=452-208*u+abs(sin(t*7))*11*e(2.49,.31);
 for(int j=0;j<4;j++)line(O,11,{41.+j*134,125.,85.+j*134,85.});
 line(Y,20,{23,122,517,122});brain(267,y,1.13);
 paperstack(270,696,285,696-y-127,G);
 for(int i:{-1,1}){push(270+145*i,183,pop(2.36,.47),i*.31);for(int j=-1;j<=1;j++)line(Y,8,{20.*j,2,37.*j,-31});end();}
 if(t<1.88)stripe("250 页 · 4 年",270,619,Y,I,312,40,1,.03);
 else stripe("生理极限",270,596,R,F,272,49,pop(1.92),-.06);
}
void thousand(){
 panel(B,18,32,504,725);dust(18,F);double u=e(.11,1.37);
 paperstack(151,640,127,34,G);paperstack(363,640,150,41+414*u,O);
 stripe("250 页",150,560,F,I,131,29);stripe("25 万页",364,550-408*u,Y,I,159,32);
 stripe("1000 倍",270,375,R,F,330,67,pop(1.15),-.081);
}
void hour(double x,double y,double scale,double k){
 push(x,y,scale);for(int j:{-1,1}){
 push();if(j<0)CGContextScaleCTM(c,1,-1);
 line(D,16,{-122,0,-122,170});line(D,16,{122,0,122,170});box(O,-150,157,300,30);box(Y,-147,153,294,14);
 curve(L,0,{-106,152,-113,76,-59,64,-5,0,54,59,107,86,106,152});
 curve(F,7,{-83,123,-82,98,-58,71,-36,63});end();}
 double l=137-95*k,w=88-63*k;
 poly(Y,{-w,-l,w,-l,5,-8,-5,-8});oval(O,0,-l,w,8);
 curve(Y,0,{-99,151,-81,144,-31,146-119*k,0,139-109*k,33,141-112*k,75,144,99,151});
 for(int j=0;j<14;j++)oval(Y,3*sin(j*5+t*11),-13+(146-107*k)*fr(t*2+j*.085),3.4);
 line(F,4,{-100,144,104,144});end();
}
void sand(bool old){
 panel(old?G:I,18,32,504,725);dust(21,Y);
 if(!old){
 hour(273,298,1.13,.1+.86*p);push(270,620,1,.05*z);
 if(t<2.16)txt("4 年 × 1000",0,0,53,F);
 else stripe("4000 年",0,0,Y,I,343,68,pop(2.13));
 end();
 }else{
 hour(303,363,1.45,.15+.75*p);
 cat(159,620,.93,false,-.06+.17*z);
 stripe("200 岁",261,137,F,I,230,44,1,-.08);
 }
}
void city(){
 panel(L,18,32,504,725);double d=e(.46,1.73);cloud(110+105*t,147,.74);sun(163+171*d,204-44*sin(pi*d),.84);
 for(int i=0;i<11;i++){
 double x=14.+i*48,h=(126+219*rnd(i+48))*e(.4+.073*i,1.04);
 if(h<5)continue;box(i%2?B:U,x,510-h,52,h);
 for(int j=0;j<10;j++)if(h>34+j*30)for(int q=0;q<2;q++)box((i+j+q)%4?M:Y,x+7+19*q,525-h+j*30,12,17,2);
 }
 push(272-595*d,508);box(R,-113,-164,226,165);box(D,-66,-116,132,120);line(Y,5,{0,-119,0,-4});
 for(int j=0;j<2;j++){
 push(0,-157-99*j,1-j*.26);box(R,-88,-87,176,93);
 curve(G,0,{-181,-32,-99,8,-39,-82,0,-104,56,-54,108,2,181,-32,146,20,-114,34,-181,-32});
 line(Y,8,{-169,-21,-98,2,102,2,169,-21});end();}
 end();panel(G,18,503,504,254);openbook(616,.87);
}
void eyes(){
 panel(Y,18,32,504,725);dust(12,R,250);
 for(int j:{-1,1}){
 push(270+106*j,318,1,0,1-.958*pow(max(0.,cos(3.4*t-2.54)),23));
 oval(F,0,0,96,117);oval(I,36*sin(3*t),-12*z,50,67);oval(F,36*sin(3*t)+14,-12*z-19,13);end();}
 cat(248,649,1.36,false,-.17*z);
 for(int j=-1;j<=1;j++)line(R,9,{270.+j*57,151.,270.+j*87,111.+18*z});
}
void calendar(){
 panel(O,18,32,504,474);cal(271,262,.96,16*e(0,2.25)+1.7*p);
 panel(I,18,517,504,240);chip(125,640,.91+.041*z);
 if(t<1.86){for(int j=0;j<4;j++)glyph(241+j*62,632+16*sin(t*3+j),1,j,pal[j],z);}
 else stripe("一个半月",340,632,F,I,227,40,pop(1.83,.54),-.06);
}
void gear(double x,double y,double s,double a,C col){
 push(x,y,s,a);
 for(int i=0;i<12;i++){push(0,0,1,i*pi/6);box(col,-14,-113,28,44,4);end();}
 ring(col,0,0,74,37);oval(col,0,0,31);
 for(int i=0;i<6;i++){push(0,0,1,i*pi/3);line(col,18,{0,0,0,-61});end();}
 oval(I,0,0,14);oval(F,2,-3,5);end();
}
void motor(){
 panel(I,18,32,504,420);dust(14,Y,336);double a=t*.47+t*t*.56;
 gear(168,220,1.02,a,Y);gear(352,311,.96,-a+.13,M);gear(333,119,.69,-a+.2,R);
 panel(G,18,465,504,292);
 chip(130,615,.92);
 for(int j=0;j<2;j++){
 double s=pop(j?3.8:1.62,.46);if(s<.01){for(int l=0;l<5;l++)glyph(255+51*l,550+110*j+7*sin(l+t*6),.82,l+j,pal[l],t);continue;}
 stripe(j?"孪生素数猜想":"哥德巴赫猜想",356,556+j*111,j?Y:F,I,267,36,s,j?-.025:.025);}
 stripe("假设",438,398,R,F,102,27);
}
void burst(){
 double v=e(2.67,.57);panel(B,18,32,504,725);dust(21,F);stripe("假设",267,108,I,Y,122,31);
 for(int i=0;i<2;i++){
 double h=31+(i?384:192)*e(.16+1.17*i,.92);
 double x=153+230*i;
 push(x+(i?241:-241)*v,670-85*v,1,(i?.43:-.43)*v);
 paperstack(0,0,167,h,i?O:G);stripe(i?"100 万页":"50 万页",0,-h-51,i?R:I,F,184,34);end();}
 if(v>0){
 for(int j=0;j<23;j++){
 double a=j*2.4,d=clamp1((t-2.65-.37*rnd(j))/.99);
 sheet(270+cos(a)*d*(285+230*rnd(j+7)),438+sin(a)*d*480-143*sin(d*pi)+220*d*d,1.12*sin(pi*d),a+3*d);}
 cat(248,497-69*v,1.26*v,false,.12*z);push(268,196,pop(2.92,.46),.1*z);txt("!",0,0,103,Y);end();}
}
void padlock(){
 panel(U,18,32,504,725);dust(19,F);double d=e(1.13,.78);
 for(int k:{-1,1})for(int j=0;j<4;j++){
 push(270+k*(116+64*j+162*d),462+204*d*d,1,.21*k+.05*z);
 ring(j%2?M:F,0,0,48,14,22);end();}
 push(270,422+22*z,1,.063*z);
 push(-95,-72,1,-.77*d);curve(I,49,{0,9,0,-76,-13,-177,93,-177,203,-177,189,-67,189,5});
 curve(F,34,{0,9,0,-76,-13,-177,93,-177,203,-177,189,-67,189,5});end();
 box(I,-144,-81,288,217,30);box(Y,-147,-99,294,220,29);
 oval(I,0,-25,32);poly(I,{-24,62,0,-26,24,62});end();
 stripe("200 岁",270,651,R,F,224,53,pop(1.38),-.045);
}
void quill(double x,double y,double a){
 push(x,y,1,a);
 curve(G,0,{0,-9,-23,-53,-55,-105,-23,-190,-11,-212,-11,-252,11,-278,44,-223,61,-151,37,-93,25,-60,15,-34,0,-9});
 for(int j=0;j<8;j++){
 double y=-52-j*22;line(M,4,{2,y,18.+13*sin(j*.48),y-19});if(j>1)line(B,4,{-1,y-11,-20.-10*sin(j*.48),y-36});}
 line(Y,6,{0,-9,0,-154,10,-262});poly(I,{-7,-32,9,-32,0,1});end();
}
void fermat(){
 panel(R,18,32,504,725);dust(16,Y);double d=e(.71,1.13);
 push(263-70*d,414+24*(1-d),.81+.33*d,-.055);
 box(I,-212,-237,437,497,11);box(O,-212,-246,425,490,8);box(F,-208,-254,416,485,8);
 line(A,6,{14,-244,14,221});line(A,2,{110,-235,110,211});
 scribble(-185,-211,189,22,I,19);scribble(29,-210,83,22,I,19);
 for(int j=0;j<4;j++){double u=e(1.78+.62*j,.56);
  if(u<=.001)continue;double y=-26+37*j;
  for(int k=0;k<=int(50*u);k++){double x=k/50.,b=y+4*sin(23*x+j)+2*sin(41*x);
  if(k)CGContextAddLineToPoint(c,126+63*x,b);else CGContextMoveToPoint(c,126,b);}
  stroke(R,3.9);}
 int j=clamp(int((t-1.78)/.62),0,3);
 double u=e(1.78+j*.62,.56);
 double pos=126+63*u,yy=-26+37*j+4*sin(23*u+j);
 if(j<3){double ret=e(2.31+.62*j,.09);pos-=63*ret;yy+=37*ret;}
 quill(pos+33*(1-d)+33*e(4.24,.74),yy-53*(1-d)-61*e(4.24,.74),.24+.04*sin(t*9));end();
 stripe("1637 年",209,148,I,F,235,45,1,-.041);
 star(Y,443,588,18+9*z);star(F,461,551,11+5*z);
}
void secondPart(string n){
 if(n=="wiles")notebook();else if(n=="years")years();else if(n=="balls")oranges();else if(n=="clocks")dozen();
 else if(n=="check")checking(false);else if(n=="ceiling")ceiling();else if(n=="kilo")thousand();
 else if(n=="sand")sand(false);else if(n=="history")city();else if(n=="eye")eyes();else if(n=="calendar")calendar();
 else if(n=="engine")motor();else if(n=="boom")burst();else if(n=="audit")checking(true);else if(n=="lock")padlock();
 else if(n=="old")sand(true);else if(n=="feather")fermat();
}
