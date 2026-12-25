void timber(double x,double y,double scale,double angle){
 push(x,y,scale,angle);
 box(D,-55,-9,110,38,5);box(O,-55,-11,110,30,4);
 for(int j=0;j<4;j++)curve(j%2?Y:D,1.4,{-46.,-7.+7*j,-5.,7.*j-1.,2.,7.*j-13.,47.,7.*j-6.},.67);
 for(double u:{-44.,44.})oval(I,u,5,3);
 end();
}
void islandHouse(double x,double y,double k,C shade){
 push(x,y,k);box(shade,-52,-95,104,95,3);
 poly(I,{-62,-88,1,-147,65,-88});line(Y,6,{-63,-89,0,-147,65,-89});
 box(F,-42,-69,40,41,4);box(B,-37,-64,30,31,1);
 line(F,3,{-22,-65,-22,-32});line(F,3,{-38,-49,-7,-49});
 box(I,9,-57,32,57);oval(Y,16,-28,3);end();
}
void blueHills(double delta){
 panel(L,0,0,540,772);sun(390-delta*.13,148,.91);
 cloud(175-delta*.34,160,.97);cloud(530-delta*.4,237,.65);
 for(int j=0;j<6;j++){
 double x=-38+191*j-.47*delta;double y=219+47*sin(26*j);
 poly(j%2?G:M,{x-182,438,x,y,x+179,447});
 poly(F,{x-28,y+36,x,y,x+29,y+36,x+11,y+27,x,y+39,x-16,y+31});
 }
 panel(B,0,421,540,363);
 for(int i=0;i<32;i++){
 double x=fr(rnd(22*i+12)+.12*t)*551,y=440+310*rnd(i)+7*sin(5*t+i);
 curve(i%2?F:L,4,{x-19,y,x+5,y+13,x+6,y-10,x+27,y},.76);
 }
}
bool custom(const string& n){
 if(n=="craft"){
 panel(G,18,32,504,362); dust(14,F,295);
 cat(215,253,1.1,false,-.14+.26*p);
 push(335,340,.93,.34+.33*sin(3.14*(t-.72)/.4));
 box(O,-11,-132,22,157);box(I,-44,-149,88,41);box(L,-40,-145,9,32);end();
 panel(Y,18,411,504,345);
 for(int j=0;j<3;j++){
 double d=pop(.20+.40*j,.64),y=482+97*j;
 timber(269+550*(1-d),y,2.2,.03*sin(j+2)+.2*(1-d));
 if(d>.9){oval(I,270,y+9,25);txt(to_string(j+1),270,y+9,32,F);}
 }return true;
 }
 if(n=="wheels"){
 double u=sm(p),delta=421*u;
 blueHills(delta);
 for(int i=0;i<5;i++)islandHouse(140+243*i-delta,444,1.53,i%2?Y:R);
 for(int i=0;i<8;i++){
 double x=115+212*i-1.47*delta;
 box(I,x-19,564,38,221);line(D,23,{x,621,x+130,758});timber(x,548,1.96,0);
 }
 autoCar(212+124*u,439+3*sin(14*t),1.32,-.02*z);
 for (int i=0;i<3;i++){
 double x=24+199*u;
 line(F,6,{x-55.,390.+27*i,x+12+13*sin(t*9+i),390.+27*i},.86);
 }return true;
 }
 bool open=n=="divide",done=n=="home";
 if(!open&&!done&&n!="build")return false;
 blueHills(187*p);
 double part=open?sm((p-.05)*1.54):1.;
 for(double sign:{-1.,1.}){
 double x=270+sign*part*155;
 push(x,500);if(sign<0)CGContextScaleCTM(c,-1,1);
 poly(D,{0,0,320,0,320,310,-20,310,12,164,-7,80});
 for(int j=0;j<9;j++)line(O,6,{22.,36.+29*j,72.+22*sin(j),32.+29*j});
 box(G,-7,-66,350,90);line(Y,13,{0,-14,317,-14});
 islandHouse(59,-63,.91,sign<0?R:Y);islandHouse(159,-64,1.13,sign<0?Y:R);
 end();
 }
 if(!open){
 for(double x:{218.,322.}){
 box(I,x-9,501,18,140);oval(L,x,641,29,6);oval(B,x,643,19,4);
 }
 for(int j=0;j<3;j++){
 double d=done?1:e(.065+j*.4536,.465);
 timber(166+104*j+86*(1-d),494-560*(1-d),.96,.6*(1-d));
 }
 }
 if(done){
 double q=1-pow(1-clamp1(p*1.42),1.58),x=211+243*q;
 autoCar(x,452+sin(27*t),.49,-.01*z);
 if(q>.91){double d=pop(1.48,.33);star(Y,381,390,24*d,t);star(F,452,363,23*d,-t);}
 }else if(open){
 autoCar(270-part*155-40,451,.49,0);
 if(p>.48){double b=pop(1.23,.42);oval(F,161,362,33*b);txt("?",161,362,48,I,38*b);};
 }
 return true;
}
