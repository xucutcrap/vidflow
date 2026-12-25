void cloud(double x,double y,double s){
 push(x,y,s);oval(F,-37,1,29,21);oval(F,-9,-11,28,31);oval(F,20,-6,22,20);oval(F,38,3,20,16);box(F,-46,0,88,21);end();
}
void sun(double x,double y,double s){push(x,y,s,t*.25);rays(F,0,0,51,19,11);oval(Y,0,0,40);curve(O,4,{-28,9,-23,23,-18,25,-5,29});end();}
void digger(double x,double y,double s){
 push(x,y,s);
 double a=sm((t-.16)/1.4),b=.74+.17*sin(pi*a);
 oval(D,0,122,131,14,.55);
 box(I,-112,66,222,63,31);box(K,-100,75,196,45,22);
 for(int i=-2;i<=2;i++){double x=i*37;oval(L,x,98,16);oval(I,x,98,7);line(B,4,{x,98,x+14*cos(4*a),98+14*sin(4*a)});}
 box(O,-57,45,126,25);box(Y,-103,-12,172,66,12);
 poly(Y,{-40,-8,-34,-99,32,-100,56,-29,54,27,-33,26});
 poly(I,{-29,-20,-25,-89,26,-89,41,-25});poly(L,{-20,-26,-19,-81,21,-81,32,-29});
 line(F,6,{-12,-57,9,-72});line(F,3,{-7,-45,19,-64});line(I,7,{-38,-99,34,-99});
 for(int i=0;i<3;i++)line(R,5,{-84.+10*i,2,-84.+10*i,24});
 line(O,5,{-91,42,43,41});line(I,8,{-69,-16,-69,-49,-77,-54});
 double X=54,Y1=18,ax=199-35*a,ay=-85-85*a,bx=250+9*a,by=79-147*a;
 line(I,9,{X-3,Y1-16,ax-29,ay-11,ax,ay});line(F,5,{X+10,Y1-30,ax-28,ay-11});
 line(O,37,{X,Y1,ax,ay,bx,by});line(Y,28,{X,Y1-5,ax,ay-6,bx,by-4});
 line(I,6,{ax+15,ay-12,bx+12,by-38});line(F,4,{ax+19,ay-4,bx+9,by-50});
 for(auto q:vector<Pt>{{X,Y1},{ax,ay},{bx,by}}){oval(O,q.x,q.y,17);oval(I,q.x,q.y,10);oval(F,q.x,q.y,4);}
 push(bx,by,1,.12+.38*a);
 for(int i=0;i<9;i++)oval(i%2?D:R,-15-i*7,15-18*sin(i*3.14/9),13);
 curve(I,0,{-89,12,-60,18,-27,15,5,-4,17,36,-41,76,-89,12});curve(B,4,{-57,34,-33,48,-20,35,-12,27});end();
 for(int i=0;i<6;i++){double u=fr(t*1.4+i*.143);if(a>.1)oval(D,bx-64-33*u+rnd(i)*31,by+29+(111-by)*u,6*(1-u)+2);}
 end();
}
void dig(){
 panel(L,18,32,504,494);cloud(170+24*t,105,.87);cloud(449-18*t,200,.7);sun(97,173,.82);
 curve(G,0,{18,345,120,245,150,402,301,347,404,277,466,271,522,323,522,353,522,460,522,498,409,503,131,502,18,510});
 panel(O,18,426,504,100);for(int i=0;i<18;i++)oval(i%3?D:Y,37+462*rnd(i),448+61*rnd(i+4),8,3);
 digger(167,329,1.03);
 panel(G,18,537,212,220);panel(Y,242,537,280,220);
 push(119,644+14*z,1,-.39+.21*z);line(A,14,{0,-47,0,44});line(F,9,{-19,-77,20,-77,15,-52,0,-42,-16,-52,-19,-77});
 curve(L,0,{-39,18,-28,13,21,12,38,18,47,54,19,85,0,90,-34,78,-47,46,-39,18});line(B,6,{0,22,2,60});end();
 for(int i=0;i<10;i++){double a=fr(t*.96+i*.32);oval(i%2?D:O,275+202*rnd(i),565+140*a*a,6+7*rnd(i+8));}
 for(int i=0;i<6;i++)oval(i%2?R:O,278+40*i,716,31,19+20*sin(i*.53));star(F,414,620,21+6*z);
}
void calculator(double x,double y,double s){
 push(x,y,s,-.104+.046*sin(2*t));box(I,-162,-212,332,446,26);box(F,-167,-224,330,445,24);box(I,-140,-194,274,94,12);
 const string val[]={"0","2","27","27 ×","27 × 3","27 × 34","918"};
 const int presses[]={9,0,7,10,4,14};int step=clamp(int(floor((t-.34)/.27))+1,0,6);
 txt(val[step],-3,-147,step==6?61:48,step==6?Y:M,240);
 for(int i=0;i<16;i++){
  double b=-117+(i%4)*77,d=-49+(i/4)*72;
  double down=0;for(int q=0;q<6;q++)if(i==presses[q])down=exp(-pow((t-.34-.27*q)/.088,2));
  C k=i%4==3?R:i>11?O:U;
  box(I,b-30,d-28,60,61,10);box(down>.34?G:k,b-30,d-34+7*down,60,59,10);
  string keys[]={"7","8","9","÷","4","5","6","×","1","2","3","−","0",".","=","+"};
  txt(keys[i],b,d-5+7*down,31,F);
 }
 end();
}
void calc(){
 panel(R,18,32,504,509);dust(19,Y,442);calculator(269,282+56*(1-e(0,.7)),.52+.42*pop(.01,.77));
 for(int i=0;i<3;i++){
 double x=18+i*172;panel(i==0?Y:i==1?B:G,x,552,160,205);
 push(x+80,652+17*sin(5*t+i),.7+.35*pop(i*.25),.16*sin(3*t+i));
 txt(i==0?"+":i==1?"×":"=",0,0,121,i?F:R);end();}
}
void board(double x,double y,double s){
 push(x,y,s,-.05+.044*sm(p));box(D,-218,-211,443,446,16);panel(Y,-224,-223,444,443);
 for(int i=-4;i<=4;i++){double u=i*47;line(I,2,{u,-188,u,188});line(I,2,{-188,u,188,u});}
 for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++)oval(I,i*94,j*94,4);
 int a[][2]={{1,1},{-1,-1},{1,-1},{2,1},{-2,2},{-1,2},{0,1},{0,-1},{1,2},{1,3},{-2,-2},{0,2},{-1,1},{2,0},{0,0},{-1,0},{1,0},{0,-2},{-3,2},{2,-1},{-2,0},{2,2},{-2,1},{-1,-2},{-3,0},{2,-2},{-1,3}};
 for(int j=0;j<27;j++){double d=j<12?1:pop(.08+(j-12)*.142,.24);if(d<.01)continue;
 double X=a[j][0]*47,Y1=a[j][1]*47;oval(O,X+3,Y1+4,22*d);oval(j%2?F:K,X,Y1,21*d);curve(j%2?A:L,2.7*d,{X-14*d,Y1-4*d,X-11*d,Y1-13*d,X-7*d,Y1-13*d,X-4*d,Y1-15*d});}
 end();
}
void chip(double x,double y,double s){
 push(x,y,s,.05*sin(3*t));for(int i=-2;i<=2;i++)for(int j:{-1,1}){line(Y,7,{i*21.,j*55.,i*21.,j*82.});line(M,7,{j*55.,i*21.,j*82.,i*21.});}
 box(F,-63,-63,126,126,12);box(I,-54,-54,108,108,9);txt("AI",0,0,54,F);end();
}
void game(){
 panel(G,18,32,504,517);board(269,289,.77+.255*pop(0,.72));panel(B,18,560,228,197);panel(I,257,560,265,197);
 push(131,661,.83,.12*sin(4*t));line(Y,15,{-54,66,54,66});line(Y,19,{0,17,0,63});ring(O,-53,-18,32,11);ring(O,53,-18,32,11);
 curve(Y,0,{-61,-62,-62,40,-14,31,0,35,51,32,59,-20,61,-62});star(F,0,-20,33-9*e(1.36,.32));end();
 chip(389,656,.78+.21*pop(1.42,.39)+.027*z);for(int j=0;j<4;j++)star(Y,294+192*(j%2),592+127*(j/2),10+5*sin(4*t+j));}
void compare(){
 panel(L,18,32,504,250);digger(185,178,.59);sun(425,114,.65);
 panel(R,18,293,224,227);calculator(128,406,.20+.22*pop(.12,.53));
 panel(G,253,293,269,227);board(385,407,.18+.28*pop(.21,.53));
 panel(I,18,531,504,226);
 for(int i=0;i<5;i++)glyph(62+101*i,637+17*sin(t*4+i),1.2,i,pal[i],.2*z);
 push(266,643,pop(.47,.52),-.05*z);oval(F,0,0,83,90);txt("?",0,0,130,R);end();
}
void kitten(){panel(B,18,32,504,725);dust(23,F);sun(130,148,.88);cloud(403-26*t,199,.81);
 cat(266,542-39*pop(0,.57),1.96,false,-.11+.24*e(.5,.85));
 for(int i=0;i<3;i++){double a=i*.51-2.1;line(Y,9,{267+102*cos(a),296+92*sin(a),267+146*cos(a),296+135*sin(a)});}}
void valley(bool second){
 panel(second?I:L,18,32,504,725);
 if(second)dust(21,Y);else{cloud(77+23*t,296,.67);cloud(457-22*t,215,.8);sun(258+147*e(.55,1.26),167+73*e(.65,1.2),.79);}
 double m=54*e(.15,1.33);
 for(int i:{-1,1}){
 push(270+i*(16+m),493);if(i==-1)CGContextScaleCTM(c,-1,1);
 poly(i==-1?U:G,{0,0,312,-12,300,288,15,287,5,175,25,121,6,85});
 line(i==-1?B:M,21,{5,1,239,-4});
 for(int j=0;j<11;j++){double x=28+156*rnd(j),y=38+192*rnd(j*9);line(I,5,{x,y,x+7,y+27*rnd(j+1)},.26);}
 end();}
 cat(143-m*.41,392,.77,true,.16*z);if(second)chip(399+m*.42,380,1+.07*z);else screen(397+m*.41,398,.43,1);
 for(int i=0;i<4;i++)glyph(255+30*rnd(i*4),375+332*fr(.42*t+i*.25),.61,i,F,t+i);
 if(!second){push(270,123,pop(1.48,.49),-.048);box(F,-148,-45,296,90,20);txt("认知隔离",0,0,53,I);end();}
}
void typing(){
 double reveal=e(1.92,.65);push(0,-192*reveal);panel(R,18,32,504,355);
 push(270,208,1,-.035);box(F,-211,-107,422,219,16);
 for(int j=0;j<4;j++)for(int i=0;i<9;i++){double x=-177+44*i,y=-76+48*j;double a=pow(max(0.,sin(t*14+.8*i+j)),8);box(I,x-18,y-16,37,40,7);box((i+j)%5?U:Y,x-18,y-19+6*a,37,36,7);line(F,4,{x-5,y-3+6*a,x+5,y-3+6*a});}end();
 for(int j:{-1,1}){push(270+117*j+12*sin(6*t+j),334,.91,.15*j);
 line(A,31,{-34.*j,-5,-68.*j,-29.+5*z});for(int i=-1;i<=2;i++){double x=i*32*j;line(A,30,{x,0,x,-109+abs(i)*22+23*sin(t*13+i*2+j)});}
 box(A,-(j<0?78:47),-47,126,87,28);box(G,-(j<0?85:54),12,141,41,12);end();}
 end();panel(G,18,399-192*reveal,504,358+192*reveal);
 cloud(91+20*t,491-181*reveal,.58);
 star(Y,440,500-173*reveal,20+7*z);star(F,401,465-173*reveal,16-5*z);
 oval(I,277,689,149*reveal,16,.22);
 cat(252,605-94*reveal+9*sin(5*t)*reveal,1.12+.32*reveal,false,-.1+.23*e(1.4)-.26*e(2.81,.62));
 for(int j=0;j<3;j++){double w=pop(2.51+j*.067,.33);if(w>.01)line(Y,8*w,{266.+j*25,313.+abs(j-1)*9,266.+j*25+(j-1)*18*w,313.+abs(j-1)*9-32*w});}
 
}
#include "chapter.hpp"
#include "second.hpp"
#include "last.hpp"
#include "custom.hpp"
void scene(string n){
 if(custom(n))return;
 if(n=="desk")desk();else if(n=="dig")dig();else if(n=="calc")calc();else if(n=="go")game();else if(n=="compare")compare();else if(n=="kitten")kitten();else if(n=="valley")valley(false);else if(n=="typing")typing();
 else if(n=="time"||n=="glyph"||n=="valley2"||n=="news"||n=="lens"||n=="formula"||n=="blank"||n=="tower"||n=="library"||n=="buried"||n=="code"||n=="math"||n=="novel") nextPart(n);
 else if(n=="wiles"||n=="years"||n=="balls"||n=="clocks"||n=="check"||n=="ceiling"||n=="kilo"||n=="sand"||n=="history"||n=="eye"||n=="calendar"||n=="engine"||n=="boom"||n=="audit"||n=="lock"||n=="old"||n=="feather") secondPart(n);
 else if(n=="margin"||n=="reply"||n=="overflow"||n=="stairs"||n=="step1"||n=="glass"||n=="light"||n=="tick"||n=="why"||n=="magic"||n=="lamp"||n=="step2"||n=="puzzle"||n=="hill"||n=="leap"||n=="exam"||n=="curve"||n=="abacus"||n=="fingers"||n=="orbit"||n=="stream"||n=="scale"||n=="space"||n=="clap"||n=="headline"||n=="storm"||n=="chat"||n=="wheel"||n=="jobs"||n=="map"||n=="car"||n=="fork"||n=="guide"||n=="wish"||n=="summary"||n=="pet"||n=="talk"||n=="calculus"||n=="hook"||n=="brain"||n=="limit"||n=="world"||n=="box"||n=="build"||n=="twins"||n=="finale") last(n);
 else {cerr<<"Unknown scene: "<<n<<endl;exit(2);}
}
