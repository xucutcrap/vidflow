void speech(double x,double y,double s,C k,string msg="",C ink=I,int side=1){
 if(s<.005)return;push(x,y,s,.036*sin(2.3*t+side));
 box(k,-127,-72,254,144,48);poly(k,{side*49.,62,side*98.,57,side*89.,106});
 if(msg.empty()){for(int i=-1;i<=1;i++)oval(ink,43*i,8*sin(5*t+i),12);}
 else txt(msg,0,0,67,ink,222);end();
}
void margin(){
 panel(R,18,32,504,725);push(247,395,1,-.04);
 box(I,-185,-289,423,602);box(F,-196,-301,419,601);
 scribble(-163,-256,263,20,I,27);line(A,4,{105,-283,105,276});
 for(int i=0;i<6;i++){
 double a=e(.05+i*.326,.32);if(a==0)continue;
 double y=-154+56*i;
 for(int k=0;k<=54*a;k++){double x=k/54.;double h=y+5*sin(x*22)+3*sin(x*43+i);if(!k)CGContextMoveToPoint(c,122,h);else CGContextAddLineToPoint(c,122+82*x,h);}stroke(R,5);}
 double a=e(1.9,.68);quill(127+66*sm(t/1.97)+8*z, -175+294*sm(t/2.16)+55*a,-.39+.11*sin(t*5));
 end();stripe("页边太窄",202,635,I,F,266,50,pop(2.16),-.06);
}
void reply(bool why=false){
 panel(why?G:B,18,32,504,725);dust(25,Y);screen(271,282,.99,why?3:1);
 table(526);cat(182,606,.99,true,.11*z);
 double d=why?1-e(1.27,.48):pop(.56,.48);
 speech(374,528,d,F,why?"?":"",I,-1);
 if(why){double w=e(1.05,.65);box(I,85,144,374,243*w,9);
 for(int j=0;j<5;j++)line(B,6,{103.,153+47*j*w,441.,153+47*j*w},w*.7);
 if(w>.5)chip(270,263,pop(1.4,.5)*.88);
 for(int j=0;j<3;j++){double u=fr(t*.86+j*.33);glyph(329+139*u,433+160*u,.7*sin(pi*u),j,F,t+j);}}
}
void overflow(){
 panel(I,18,32,504,725);dust(18,M);
 brain(268,467+58*e(2,1.2),1.21-.45*e(2.5,1.3));chip(270,159,.95);
 for(int i=0;i<19;i++){
 double a=fr(t*.51+i*.163),u=sm((a-.42)/.58);
 double x=268+49*sin(2*t+i)+u*(i%2?1:-1)*(152+92*rnd(i));
 double y=189+293*sm(a/.52)+367*u-160*sin(pi*u);
 sheet(x,y,.65*sin(a*pi)*(.29+.8*e(1,1.3)),i+a*4);}
 stripe("25 万页",269,318,R,F,265,52,pop(1.82),-.052);
 for(int i:{-1,1})paperstack(270+164*i,744,139,8+142*e(2.7,1.86),O);
}
void steps(int stage){
 panel(L,18,32,504,725);cloud(89+22*t,152,.78);sun(397,154,.91);cloud(403-28*t,285,.64);
 for(int i=0;i<3;i++){
 double y=374+137*i,x=18+168*i;C w[]={G,B,R};box(w[i],x,y,170,765-y);
 line(F,6,{x+4,y,x+165,y});for(int j=0;j<12;j++)line(I,3,{x+10+108*rnd(j),y+25+92*rnd(j+7),x+32+108*rnd(j),y+25+92*rnd(j+7)},.14);}
 double q=stage==0?e(.74,.99)+e(2.36,.98):stage==1?e(.31,1):1+e(.08,.91);
 double x=108+148*q,y=278+137*q-116*abs(sin(q*pi));
 oval(I,x,363+137*q,64,10,.4);cat(x,y,.71,false,.13*z);
 if(stage==0){for(int i=0;i<2;i++)stripe(i?"2":"1",264+i*162,579+137*i,F,I,65,36,pop(.5+1.53*i));}
 else stripe(stage==1?"第一步":"第二步",240,153,I,F,228,52,pop(.02),-.064);
 if(stage==1)for(int i=0;i<6;i++){double d=e(1.3,.99);glyph(260+178*d*cos(i*1.04),316+95*d*sin(i*1.04),d*.78,i,R,t+i);}
}
void explore(){
 panel(G,18,32,504,725);dust(26,Y);
 gear(182,312,1.04,t*.8,Y);gear(364,423,.89,-t*.8-.3,M);gear(350,193,.87,-t*.8,R);
 lens(159+204*e(.21,1.74),272+131*e(.41,1.41)+31*z,1.04,.15*z);
 stripe("知其所以然",270,643,F,I,353,54,pop(.59),-.04);
}
void signal(){
 panel(B,18,32,504,725);dust(21,M);box(I,246,471,48,284);box(K,145,64,250,518,62);
 double d=e(2.2,.42);
 for(int i=0;i<3;i++){
 double y=165+i*157;C k[]={R,Y,G};oval(I,270,y,73);
 double v=i==2?d:i==0?1-e(.85,.28):e(.88,.34)*(1-e(2.06,.24));
 oval(i==2?0x62e89f:k[i],270,y,67,67,.17+.83*v);
 curve(F,6,{222,y-9,223,y-23,239,y-38,252,y-44},.27+.6*v);}
 for(int i:{-1,1})for(int j=-1;j<=1;j++)line(Y,9,{270.+i*124,479.+j*47,270.+i*(124+53*d),479.+j*(47+37*d)},d);
 cat(131,660,.73,true,.15*z);
}
void result(){
 panel(G,18,32,504,477);screen(270,246,.96,2);
 panel(Y,18,521,243,236);panel(R,272,521,250,236);
 sheet(135,641,1.31,-.1+.07*z);line(G,9,{103.,636.,128.,656.,165.,611.});
 star(Y,392,637,62+14*z,t*.65);rays(F,394,640,79,14,9,t*.42);
}
void bulb(double x,double y,double s,double k){
 push(x,y,s);oval(Y,0,-24,82,82,.34+.66*k);box(O,-42,13,84,75);
 curve(F,6,{-24,52,-7,0,-66,-41,-27,-29,18,-7,-11,6,26,-30,61,-63,13,17,24,52});
 for(int i=0;i<3;i++)box(i==2?I:L,-42,54+15*i,84,13);
 for(int i=0;i<11;i++){double a=i*.46+.82*pi;line(Y,7,{117*cos(a),-24+117*sin(a),(117+37*k)*cos(a),-24+(117+37*k)*sin(a)},k);}
 end();
}
void magic(bool on){
 panel(on?G:I,18,32,504,725);dust(25,Y);double u=on?1:e(1.16,1.44);
 if(on)bulb(302,226,1.03,e(.34,.55));
 else for(int i=0;i<32;i++){double a=fr(t*.54+i*.24);star(pal[i%7],270+210*a*sin(i*39),512-u*a*435,26*u*sin(a*pi),t+i);}
 push(270,530);poly(U,{-170,-35,-17,-87,175,-38,170,118,0,188,-169,123});
 poly(B,{-170,-35,1,24,1,188,-169,123});poly(K,{-169,-35,0,24,175,-38,-17,-87});
 push(-168,-35,1,-u*1.44);poly(R,{0,0,170,59,339,-3,154,-53});line(Y,6,{0,0,170,59,339,-3});end();
 star(Y,74,73,36+7*z,t*.42);end();
}
void questions(bool exam){
 panel(exam?Y:B,18,32,504,725);dust(16,F);push(259,360,.98,.053*z);
 sheet(0,0,3.86,-.05,F,false);scribble(-144,-191,294,4,I,25);
 double u=e(.29,1.23);txt("?",-12,23,141,R);pencil(-64+139*u,116+6*z,.96,.59+.04*z);line(B,5,{-66.,118.,-66+143*u,116.});end();
 if(exam)stripe("微积分",272,644,I,F,237,51,pop(1.85),-.048);
 else cat(165,637,.82,true,.145*z);
}
void mountains(bool leap){
 panel(leap?I:L,18,32,504,725);if(leap)dust(20,Y);else{cloud(95+21*t,160,.77);sun(414,151,.75);}
 double u=leap?e(.32,2.7):0,dx=-123*u;
 push(dx,0);
 poly(B,{174,765,493,287-88*u,802,765});poly(M,{438,387-88*u,493,287-172*u,567,399-88*u,506,362-88*u,477,411-88*u});
 poly(G,{-89,760,258,267,616,761});poly(0x286b59,{258,267,618,763,223,760,308,594,231,477,273,371});
 poly(F,{178,379,258,263,346,387,299,356,275,386,242,345,215,379});
 double a=leap?1:e(.02,1.54);push();CGContextClipToRect(c,CGRectMake(0,758-370*a,550,380));
 curve(Y,14,{174,767,509,661,79,660,278,563,420,495,136,513,260,392});end();
 double x=258+238*u,y=213-84*u-42*sin(pi*u);double k=leap?1:pop(1.13);
 if(k>0){rays(Y,x,y,51*k,25*k,11,t*.3);oval(Y,x,y,37*k);oval(F,x-6,y-9,22*k);}
 end();cat(110,639,.81,true,-.11+.21*z);
}
void arithmetic(){
 panel(R,18,32,504,247);int i=0;
 for(auto m:{"+","−","×","÷"}){push(92+118*i,157+13*sin(4*t+i),.65+.35*pop(.21*i),.083*z);txt(m,0,0,96,F);end();i++;}
 panel(U,18,291,504,466);
 for(int j=0;j<8;j++){line(B,2,{77.+54*j,337,77.+54*j,714});line(B,2,{68,339.+53*j,473,339.+53*j});}
 line(F,5,{62,537,474,537});line(F,5,{264,328,264,725});
 int stop=1+193*e(1.42,1.91);
 for(int j=0;j<=stop;j++){double x=76+2*j,y=535-121*sin((x-264)*.019);if(!j)CGContextMoveToPoint(c,x,y);else CGContextAddLineToPoint(c,x,y);if(j==stop){stroke(Y,8);oval(R,x,y,12);}}
 stripe("f(x)",135,684,U,F,103,39,pop(1.89));
}
void beads(){
 panel(Y,18,32,504,725);dust(19,F);push(270,353,.97,.044*z);box(R,-214,-232,428,463,24);box(F,-192,-207,384,414,9);
 for(int j=0;j<5;j++){
 double y=-155+78*j;line(I,7,{-189,y,189,y});
 for(int i=0;i<6;i++){double d=e(.27*j+i*.16,.53);double x=-162+i*43+106*d;
 oval(i%2?B:G,x,y,20,29);line(M,4,{x-9,y-12,x-10,y-3});}}
 end();cat(271,663,.79,false,-.14*z);
}
void hand(double x,double y,double s,double a,double count=5,bool flip=false){
 push(x,y,s,a);if(flip)CGContextScaleCTM(c,-1,1);
 box(B,-72,59,145,134,16);box(L,-79,65,158,41,11);for(int i=-3;i<4;i++)line(U,3,{20.*i,76.,20.*i,94.});
 for(int i=0;i<4;i++){double l=sm(count-i),x=-58+39*i;
 line(A,38,{x,-11,x*(1+.18*l),-36-l*(113-abs(i-1)*20)});}
 line(A,47,{-44.,31.,-69.-51*sm(count-4),-11.-41*sm(count-4)});box(A,-78,-48,156,134,49);
 curve(O,4,{-57,10,-29,3,-12,15,-3,48},.55);end();
}
void hands(bool clap){
 panel(clap?B:G,18,32,504,725);dust(17,F);double d=e(.22,.74)-.36*e(1.12,.67);
 if(clap){txt("?",270,170,129,R);for(int i:{-1,1})hand(270+i*(180-57*d),457,.98,-i*(.45-.21*d),5,i<0);}
 else {hand(269,415,1.52,-.09+.052*z,5*e(.23,2.1));for(int i=0;i<5;i++){double k=pop(.46+.31*i);if(k>0)stripe(to_string(i+1),92+i*88,133,I,F,64,38,k);}}
}
void universe(bool deep){
 panel(I,18,32,504,725);dust(39,F);double a=deep?e(1.54,1.06):1;
 push(270,368,1,-.39);for(int i=0;i<3;i++){double r=110+53*i,h=r*.64;
 ring(B,0,0,r,3,h);double q=t*(.91-.15*i)+i*2.09;double x=r*cos(q),y=h*sin(q);
 if(deep){oval(pal[i],x,y,18+i*6);ring(F,x,y,26+i*7,3,7+i*3);}
 else glyph(x,y,1.31,i,pal[i],q);}
 end();
 if(deep){oval(Y,270,369,69+15*z);rays(O,270,369,90,32,17,t*.22);if(a<1)speech(264,367,1.25*(1-a),F,"1 = 1",I);}
 else {chip(270,366,.94);for(int i=0;i<7;i++){double r=pop(i*.22,.55);star(Y,63+69*i,659+16*sin(t*3+i),21*r,t);}}
}
void coding(){
 panel(U,18,32,504,725);panel(I,43,85,454,516);code(68,115,401,450,9);
 double k=e(.26,1.41);stripe("上千万行",270,664,F,I,285,48,k,-.04);for(int i=0;i<3;i++)oval(pal[i],78+i*21,61,6);
}
void scales(){
 panel(G,18,32,504,725);dust(19,M);poly(Y,{255,369,284,369,296,630,235,630});box(I,144,619,250,33);double a=.25*sin(3*t);
 push(270,365,1,a);line(Y,19,{-175,0,175,0});oval(R,0,0,24);oval(F,0,0,9);
 for(int i:{-1,1}){push(i*155,0,1,-a);line(F,5,{-78,145,0,1,78,145});curve(O,0,{-85,143,-60,221,63,220,85,143});if(i<0)sheet(0,95,.75);else star(Y,0,97,46,t*.61);end();}end();
 txt("?",270,174+12*z,147,F);
}
#include "end.hpp"
void last(string n){
 if(n=="margin")margin();else if(n=="reply")reply();else if(n=="overflow")overflow();else if(n=="stairs")steps(0);else if(n=="step1")steps(1);else if(n=="step2")steps(2);
 else if(n=="glass")explore();else if(n=="light")signal();else if(n=="tick")result();else if(n=="why")reply(true);else if(n=="magic")magic(false);else if(n=="lamp")magic(true);
 else if(n=="puzzle")questions(false);else if(n=="hill")mountains(false);else if(n=="leap")mountains(true);else if(n=="exam")questions(true);else if(n=="curve")arithmetic();
 else if(n=="abacus")beads();else if(n=="fingers")hands(false);else if(n=="orbit")universe(false);else if(n=="stream")coding();else if(n=="scale")scales();else if(n=="space")universe(true);else if(n=="clap")hands(true);else ending(n);
}
