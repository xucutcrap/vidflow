void cut(double x,double y,double w,double h){push();auto a=CGPathCreateWithRoundedRect(CGRectMake(x,y,w,h),12,12,0);CGContextAddPath(c,a);CGContextClip(c);CGPathRelease(a);}
void scribble(double x,double y,double w,int count,C k=I,double gap=17,int seed=3){
 for(int i=0;i<count;i++){double v=y+i*gap,b=x+(.66+.33*rnd(i+seed))*w;
 line(k,gap*.32,{x,v,b-18,v+1},.78);line(k,gap*.29,{b-8,v,b,v},.58);}
}
void sheet(double x,double y,double s,double a=0,C k=F,bool written=true){
 push(x,y,s,a);box(I,-45,-58,98,130,4,.22);box(k,-49,-65,98,130,4);
 if(written){line(R,6,{-34,-48,5,-48});scribble(-35,-29,72,6,I,13);}
 poly(A,{29,65,49,47,29,47});end();
}
void clockface(double x,double y,double s,double r){
 push(x,y,s);oval(I,4,7,75);oval(R,0,0,75);oval(F,0,0,64);
 for(int j=0;j<12;j++){push(0,0,1,j*pi/6);line(I,j%3?3:6,{0,-55,0,-48});end();}
 for(int j:{0,1}){push(0,0,1,j?r:r/12);line(j?R:I,j?5:8,{0,4,0,j?-43.:-30.});end();}oval(I,0,0,7);end();
}
void passage(){
 double a=e(.21,1.85);
 panel(L,18,32,504,447);cut(18,32,504,447);box(I,18,32,504,447,0,a);
 if(a>.01){push();CGContextSetAlpha(c,a);dust(22,F,358);end();}
 sun(141+335*a,190+373*a,1.13);cloud(358+230*a,146,.9);cloud(28+265*a,312,.64);
 push(343,492-325*a,1,.37);oval(Y,0,0,58);oval(I,21,-15,52);star(F,65,29,14+4*z);end();
 for(int i=0;i<11;i++){double x=11+i*49,h=73+111*rnd(i+8);box(i%2?U:B,x,479-h,52,h+1,4);
 for(int j=0;j<h/27-1;j++)for(int l=0;l<2;l++)box(rnd(i*3+j+l)>.32?Y:M,x+8+19*l,491-h+j*25,10,14,2,.23+a*.77);}
 end();
 table(488);clockface(413,613,1.05,12*t);oval(D,204,693,156,17);
 cat(185,527,1.34,true,.21*sin(3.3*t));
}
void fish(double x,double y,double s,double a){push(x,y,s,a);poly(R,{-32,0,-65,-26,-62,23});oval(O,1,0,43,25);oval(I,23,-4,4);curve(F,4,{-7,-20,3,-9,2,12,-6,20});end();}
void symbols(){
 panel(U,18,32,504,404);screen(269,215,.98,1);
 panel(Y,18,448,504,309);cat(166,616,1.04,false,-.12+.32*e(.47));
 for(int i=0;i<3;i++)oval(F,243+18*i,552-17*i,5+3*i);
 push(384,531,1,.05*z);oval(F,0,0,104,64);
 double a=e(1.14,.5);if(a<1)fish(-12+10*z,0,1.09*(1-a),-.11*z);
 if(a>.01)txt("?",0,0,max(1,int(84*a)),R);end();
 for(int i=0;i<7;i++){double u=fr(i*.19+t*.51);
 glyph(126+285*u,135+117*sin(pi*u)+26*sin(i*17),sm(u*5)*sm((1-u)*5)*1.2,i,pal[i],t+i);}
}
void gap(){
 double m=e(1.27,1.03);panel(I,18,32,504,725);dust(27,Y);
 push(270,180,1,-.035);chip(0,0,1.15+.08*z);end();
 for(int j=0;j<9;j++){double s=fr(.6*t+j*.11);
 glyph(85+365*rnd(j+6),268+131*s,sin(s*pi)*1.02,j,pal[j%8],j+t);}
 for(int j=0;j<2;j++){
 double x=j?554-69*m:-14+69*m;
 push(x,380,.95,j?-.58:.58);
 for(int i=0;i<3;i++)line(j?Y:M,17,{-22.+i*39,0,i*39.-5,107});end();}
 for(int j=0;j<2;j++){double y=400+j*46;curve(j?L:R,7,{26,y,165,y+71*z,241,y-86*z,515,y});}
 panel(G,18,509,504,248);cut(18,509,504,248);
 cat(262-466*m,643,.92,true,-.13*z);
 push(685-415*m,614,.90,.05*z);
 curve(B,0,{-148,184,-130,77,-14,83,10,87,110,80,140,145,153,184});
 box(A,-36,66,72,54,19);curve(Y,9,{-41,105,-23,144,39,129,43,105});
 for(int i:{-1,1})oval(A,i*102,14,24,30);
 curve(A,0,{-110,2,-122,-132,124,-145,111,1,119,134,-116,156,-110,2});
 curve(K,0,{-115,-22,-137,-148,99,-162,115,-34,39,-60,-24,-32,-115,-22});
 for(int i:{-1,1}){oval(F,55*i,0,31,27);oval(I,55*i+6*z,-7,15,18);oval(F,55*i+8*z-3,-13,5);oval(P,i*75,35,19,11);
 curve(I,5,{i*85.,-29,i*74.,-33-8*m,i*61.,-39-10*m,i*37.,-35});}
 line(O,5,{1.,8,-6.,26,6.,27});oval(D,0,62,11,13+4*z);end();end();
}
void lens(double x,double y,double s,double a){
 push(x,y,s,a);line(I,34,{49,54,129,150});line(R,22,{64,70,129,149});line(Y,7,{109,138,122,125});
 oval(L,0,0,91,91,.24);ring(I,0,0,94,14);ring(Y,0,0,86,5);
 curve(F,8,{-67,-24,-60,-46,-47,-60,-24,-66});oval(F,-70,-3,5);end();
}
void paper(bool review){
 panel(review?G:R,18,32,504,725);dust(21,Y);
 double reveal=e(.15,.92);
 push(270,390+(review?0:164*(1-reveal)),review?1:.59+.41*reveal,review?.066:-.179+.128*reveal+.015*z);
 box(I,-201,-277,420,580,9,.34);panel(F,-210,-286,420,573);
 line(I,4,{-184,-254,183,-254});line(I,3,{-184,-177,183,-177});txt("数学快讯",0,-216,44,I);
 txt("黎曼猜想？",3,-121,53,I,343);
 panel(L,-182,-63,213,179);
 for(int j=-2;j<=2;j++){line(F,2,{-77.+j*34,-54,-77.+j*34,102},.7);line(F,2,{-171,22.+j*34,20,22.+j*34},.7);}
 curve(U,6,{-170,62,-132,54,-123,-50,-84,-26,-40,-5,-30,110,16,25});
 line(R,4,{-76,-56,-77,98});for(int i=0;i<4;i++)oval(Y,-77,-41+42*i+6*z,7);
 scribble(52,-51,143,10,I,17);scribble(-177,144,175,7);scribble(10,144,174,7);
 if(!review){
 double k=pop(2.28,.43);if(k>.01){push(60,157,k,-.146);box(R,-112,-39,224,78);txt("有待验证",0,0,40,F);end();}
 }
 end();
 if(review){
 double d=e(.06,1.37);lens(127+191*d,364+35*sin(4*t),1.06,-.28+.46*d);
 push(267,567,pop(.57,.53),-.065);box(I,-151,-54,302,108);txt("审计中",0,-4,58,Y);for(int j=0;j<3;j++)oval(F,-20+j*20,36,4+2*sin(t*7+j));end();
 }
}
void chalk(){
 panel(G,18,32,504,473);panel(B,18,517,248,240);panel(Y,278,517,244,240);
 for(int j=0;j<3;j++){
 string eq[]={"1 + 2 + 3 + …","f(x) = x²","a² + b² = c²"};
 push(267,145+117*j,1,.05*sin(2*t+j));txt(eq[j],0,0,54,F);end();}
 for(int j=0;j<3;j++){double d=e(1.19+.13*j,.48);if(d)line(Y,14,{75.,168.+j*112,75+378*d,168.+j*112-45*d});}
 for(int i=0;i<4;i++)glyph(86+93*(i%2),592+(i/2)*86,.98,i,Y,.3*z+i);cat(377,648,.78,false,.16*z);
}
void envelope(){
 panel(Y,18,32,504,725);dust(21,F);double u=e(.3,.8),r=e(1.14,1.59);
 push(270,509+12*z*(1-r),1,.065*(1-r));
 box(I,-201,-105,403,245,9,.3);box(U,-206,-116,412,238,9);
 poly(B,{-206,-116,0.,-115-178*u,206,-116});poly(I,{-190,-110,0.,-96-144*u,190,-110});
 push(0,-13-191*r,.93+.07*r,-.08*r);sheet(0,0,3.6,0,F,false);
 double k=pop(2.28,.49);if(k>.01){push(0,-8,k,.07*z);txt("?",0,0,146,R);end();}
 end();
 poly(B,{-206,-116,2,3,206,-116,206,122,-206,122});
 poly(U,{-205,121,0,-28,206,121});line(L,4,{-205,119,0,-28,206,119});
 oval(R,0,18,35);star(Y,0,18,23+.89*z);end();
}
void paperstack(double x,double y,double w,double h,C k){
 if(h<1)return;
 push(x,y);box(k,-w*.5+4,-h+8,w,h,4);
 box(F,-w*.5,-h,w-5,h,5);
 for(int i=1;i<h/9;i++)line(i%3?A:k,2.6,{-w*.5+1.,-9.*i,w*.45-27*rnd(i),-9.*i-1},.86);
 line(k,8,{-w*.51,-h,w*.47,-h});end();}
void press(){
 panel(I,18,32,504,725);dust(22,M);double grow=e(.63,3.65);
 push(267,184-24*grow,1);box(B,-164,-77,328,147,22);box(L,-144,-62,288,99,18);
 box(K,-123,12,246,36);txt("AI",0,-26,47,I);oval(Y,109,-22,8+3*z);end();
 for(int i=0;i<7;i++){double d=fr(t*.93+i/7.);double u=d*d;
 sheet(264+110*sin(pi*d)*sin(i+4*d),202+(486-264*grow)*u,1.03*sin(pi*d),sin(5*d+i)*.74);}
 for(int i=-1;i<=1;i++)paperstack(267+i*148,702,140,36+(i?181:297)*grow+7*sin(6*t+i),i?O:G);
 double s=pop(2.97,.56);if(s>.001){push(270,330,s,-.048);box(R,-183,-55,366,110,19);txt("超过25万页",0,0,58,F,330);end();}
}
void books(){
 panel(B,18,32,504,725);dust(15,Y);push(271,155,1,.035*z);txt("近 8 套",0,0,75,F);end();
 for(int i=0;i<2;i++){
 double y=448+i*243;box(I,32,y,475,23);box(Y,31,y-6,477,17);
 for(int j=0;j<4;j++){
 double d=pop(.07+.24*(i*4+j),.51);
 if(d<.01)continue;
 push(102+112*j,y-5,1,0,d);
 for(int k=-1;k<=1;k++){
 C a[]={R,G,I,O};C col=a[(i*4+j)%4];double h=169+7*k;
 push(k*31,0,1,k==1?.045:0);
 box(col,-15,-h,29,h,4);
 for(double u:{-h+15,-h+26,-27.,-17.})line(Y,3,{-11,u,11,u});
 star(F,0,-99,10);line(F,4,{0,-75,0,-53},.75);end();}
 end();}
 }
}
void avalanche(){
 panel(R,18,32,504,725);dust(19,Y);
 for(int j=0;j<14;j++){double a=fr(t*.42+j*.31);sheet(52+424*rnd(j)+33*sin(t*3+j),-80+875*a,.97,.7*sin(t*2+j));}
 cat(241,408+39*e(.41,1.68),1.39,false,.12*z);
 for(int j=-2;j<=2;j++){double h=94+abs(j)*108+92*e(.12*(j+2),1.88);
 paperstack(270+j*106,756,114,h,j%2?B:O);}
}
void terminal(){
 panel(G,18,32,504,476);panel(I,18,520,243,237);panel(R,273,520,249,237);
 screen(269,236,1.05,1);push(142,636,.91+.08*z,.07*z);txt("</>",0,0,92,Y);end();
 push(396,637,.94+.08*z);line(F,19,{0,-75,0,28});poly(F,{-49,-6,49,-6,0,47});
 line(Y,11,{-67,32,-67,71,67,71,67,32});end();
}
void openbook(double y,double s){
 push(270,y,s,.036*z);
 for(int k:{-1,1}){push();if(k<0)CGContextScaleCTM(c,-1,1);
 poly(D,{0,-68,199,-102,226,-93,227,90,0,126});
 poly(O,{0,-71,205,-108,226,-97,224,75,0,112});
 curve(F,0,{0,-72,80,-128,172,-85,208,-115,202,-78,203,24,206,57,155,90,60,57,0,98});
 for(int j=0;j<7;j++){double yy=-62+j*20;
 curve(I,4,{21.,yy,69,yy-23,125,yy-2,184,yy-28},.58);}
 line(A,5,{4,-71,4,92});end();}
 double d=fr(t*.88);
 push();if(d>.5)CGContextScaleCTM(c,-1,1);
 CGContextScaleCTM(c,.01+abs(cos(pi*d)),1);
 double b=sin(pi*d)*83;
 curve(T,0,{0,-72,41,-103-b,152,-72-b,205,-116-b,204,-27-b,203,35-b,205,57-b,177,88-b,62,60-b,0,98});end();end();
}
void graph(){
 panel(U,18,32,504,725);dust(13,L,390);
 for(int i=0;i<9;i++){line(L,2,{80.+47*i,95,80.+47*i,451},.47);line(L,2,{78,95.+44*i,458,95.+44*i},.47);}
 line(F,5,{68,348,463,348});line(F,5,{268,85,268,463});
 double X=0,Y1=0;for(int j=0;j<=int(119*e(.07,1.55));j++){double a=j/119.;X=88+a*363;Y1=348-214*pow(2*a-1,2);
 if(!j)CGContextMoveToPoint(c,X,Y1);else CGContextAddLineToPoint(c,X,Y1);}
 stroke(Y,9);oval(R,X,Y1,12);txt("y = x²",167,406,35,F);
 openbook(591,.96);
}
void story(){
 panel(L,18,32,504,725);cloud(76+27*t,210,.74);cloud(405-26*t,119,.6);sun(156,133,.73);
 double d=e(.05,.92);
 push(258+45*sin(1.42*t),356+7*z+170*(1-d),d,.088*sin(4*t));
 poly(F,{-7,-177,-7,-9,-141,-9});poly(Y,{6,-142,115,-12,6,-12});
 line(I,6,{0,-191,0,10});poly(R,{0,-192,61,-167,0,-157});
 poly(D,{-152,3,156,3,103,68,-91,68});line(Y,7,{-124,23,132,23});for(int i=-1;i<=1;i++)oval(F,i*61,41,7);end();
 for(int i=0;i<3;i++){
 double y=405+i*39;
 CGContextMoveToPoint(c,18,556);
 for(int x=18;x<=522;x+=3)CGContextAddLineToPoint(c,x,y+12*sin(x*.043+i+t*3));
 CGContextAddLineToPoint(c,522,558);color(i==0?G:i==1?B:U);CGContextFillPath(c);
 for(int j=0;j<6;j++){double x=45+j*77+9*sin(t*3);line(M,4,{x,y+20,x+29,y+21+5*z});}}
 openbook(598,.99);
}
void nextPart(string n){
 if(n=="time")passage();else if(n=="glyph")symbols();else if(n=="valley2")gap();
 else if(n=="news")paper(false);else if(n=="lens")paper(true);else if(n=="formula")chalk();
 else if(n=="blank")envelope();else if(n=="tower")press();else if(n=="library")books();else if(n=="buried")avalanche();
 else if(n=="code")terminal();else if(n=="math")graph();else if(n=="novel")story();
}
