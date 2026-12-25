// New subject example. Coordinates are logical points in the 540 × 960 canvas.
void cottage(double x,double y,double s,C wall){
 push(x,y,s);
 box(wall,-58,-82,116,82,4);
 poly(I,{-73,-76,-8,-143,70,-76});line(Y,6,{-66,-76,-8,-134,60,-76});
 box(F,-45,-60,33,34,1);box(B,-40,-55,23,24,2);
 box(I,9,-51,30,51,2);oval(Y,16,-23,3);
 end();
}
void plank(double x,double y,double angle,double s){
 push(x,y,s,angle);
 box(D,-65,-12,130,31,4);box(O,-65,-19,130,29,4);
 for(int i=0;i<4;i++)line(i%2?Y:D,2,{-58.+9*i,-14.+6*i,12.+8*i,-13.+6*i,57,-14.+6*i},.53);
 for(int side:{-1,1})oval(I,52*side,-5,3);
 end();
}
void village(bool connected){
 panel(L,18,32,504,725);
 sun(376-34*p,147,.95);cloud(84+63*p,172,.81);cloud(483-58*p,241,.59);
 poly(G,{0,408,78,215,198,348,315,251,389,350,489,236,540,313,540,745,0,745});
 panel(B,18,413,504,350);
 for(int j=0;j<9;j++){
  double y=453+j*36;
  for(int i=0;i<6;i++){
   double x=fr(.1667*i+.11*t+j*.23)*540;
   curve(j%2?M:F,4,{x-25,y,x-11,y-17,x+4,y+13,x+26,y},.72);
  }
 }
 double gap=connected?1:sm(p*1.74);
 for(int side:{-1,1}){
  push(270+side*(4+160*gap),440);
  if(side<0)CGContextScaleCTM(c,-1,1);
  poly(D,{-11,-27,311,-27,311,324,-28,324,5,196,-24,104});
  for(int j=0;j<11;j++)line(O,5,{17.,44.+26*j,69.+18*sin(j),41.+26*j},.55);
  box(G,-17,-50,332,74,16);line(Y,9,{-11,-26,270,-26});
  cottage(56,-49,.74,side<0?R:O);cottage(161,-49,.9,side<0?Y:F);
  end();
 }
 if(connected){
  for(int j=0;j<3;j++)plank(155+115*j,419,0,.91);
  for(int j=0;j<4;j++)box(I,93+115*j,433,10,151,4);
  autoCar(248+191*sm(.02+1.20*p),367+2*sin(t*11),.60,-.012*z);
 }
}
bool custom(const string& n){
 if(n=="drive"){
  panel(L,18,32,504,725);
  sun(416-93*p,154,1.16);
  cloud(233-93*p,145,.96);cloud(513-113*p,224,.61);
  // Follow the car as the far hills and near village move at different speeds.
  for(int j=0;j<6;j++){
   double x=245*j-97-198*p;
   poly(G,{x-175,409,x,167+49*sin(8*j),x+198,411});
  }
  panel(B,18,392,504,370);
  for(int j=0;j<8;j++){
   double x=147*j-430*p;
   cottage(x,400,1.11,j%2?O:F);
  }
  for(int i=0;i<12;i++){
   double x=151*i-997*sm(.02+.94*p);
   box(I,x-8,528,26,250);
   plank(x,541,.01*sin(i),1.19);
   line(D,15,{x,588,x+148,763});
  }
  autoCar(148+190*p,418+4*sin(18*t),1.54,-.014*z);
  for(int j=0;j<3;j++)line(F,7,{13.,372.+38*j,95.+32*sin(t*9+j),372.+38*j},.77);
  return true;
 }
 if(n=="river"){village(false);return true;}
 if(n=="cross"){village(true);return true;}
 if(n!="join")return false;
 panel(B,18,32,504,725);
 for(int i=0;i<19;i++){
  double x=30+465*rnd(i),y=45+fr(.119*t+rnd(21+i))*701;
  line(M,5,{x-5,y,x+4,y+22,x-1,y+54},.74);
 }
 for(double x:{92.,448.}){
  box(I,x-14,46,28,700,13);box(O,x-10,43,15,697);
  for(int j=0;j<10;j++)line(Y,2,{x-8,66.+66*j,x+1,104.+66*j});
 }
 for(int i=0;i<3;i++){
  double d=e(.14+i*.69,.78),y=245+143*i;
  double x=270+(1-d)*(i==1?490:-490);
  plank(x,y-56*sin(pi*d),(.22-.18*i)*(1-d),3.55);
  if(d>.96){double g=pop(1.01+i*.69,.34);oval(I,270,y-13,33*g);txt(to_string(i+1),270,y-13,41,F,50*g);}
 }
 return true;
}
