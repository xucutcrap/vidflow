#include <CoreGraphics/CoreGraphics.h>
#include <CoreText/CoreText.h>
#include <algorithm>
#include <string>
#include <vector>
#include <map>
#include <cmath>
#include <fstream>
#include <iostream>
using namespace std;
using C=int;
const int W=1080,H=1920;
constexpr C I=0x142e4a,K=0x202233,R=0xde4835,Y=0xffcf48,O=0xf58b33,G=0x328b67,B=0x439bdb,L=0x91d6ef,M=0x97e1c5,P=0xf49ba0,F=0xfff9e9,A=0xffca99,U=0x2155ac,D=0xb53e2b,T=0xfffcf5;
C pal[]={Y,R,M,L,F,O,P,G};
double pi=M_PI,t,p,z,sec; int id;
double clamp1(double a){return min(1.,max(0.,a));}
double sm(double a){a=clamp1(a);return a*a*(3-2*a);}
double e(double a=0,double d=.6){return sm((t-a)/d);}
double pop(double a=0,double d=.55){double b=clamp1((t-a)/d)-1;return 1+b*b*(2.5*b+1.5);}
double fr(double x){return x-floor(x);}
double rnd(int i){return fr(sin(74.43*i+2)*13281.444);}
CGContextRef c;
using Pt=CGPoint;
void push(double x=0,double y=0,double s=1,double a=0,double v=1){CGContextSaveGState(c);CGContextTranslateCTM(c,x,y);CGContextRotateCTM(c,a);CGContextScaleCTM(c,max(.0001,s),max(.0001,s*v));}
void end(){CGContextRestoreGState(c);}
void color(C k,double a=1){CGContextSetRGBFillColor(c,(k>>16)/255.,(k>>8&255)/255.,(k&255)/255.,a);}
void stroke(C k,double w,double a=1){CGContextSetRGBStrokeColor(c,(k>>16)/255.,(k>>8&255)/255.,(k&255)/255.,a);CGContextSetLineWidth(c,w);CGContextStrokePath(c);}
void oval(C k,double x,double y,double r,double h=0,double op=1){if(!h)h=r;color(k,op);CGContextFillEllipseInRect(c,CGRectMake(x-r,y-h,2*r,2*h));}
void ring(C k,double x,double y,double r,double w,double h=0){if(!h)h=r;CGContextAddEllipseInRect(c,CGRectMake(x-r,y-h,r*2,h*2));stroke(k,w);}
void path(initializer_list<double> q){auto a=q.begin();CGContextMoveToPoint(c,a[0],a[1]);for(a+=2;a<q.end();a+=2)CGContextAddLineToPoint(c,a[0],a[1]);}
void line(C k,double w,initializer_list<double> q,double op=1){path(q);stroke(k,w,op);}
void poly(C k,initializer_list<double> q){path(q);color(k);CGContextFillPath(c);}
void curve(C k,double w,initializer_list<double> q,double op=1){auto a=q.begin();CGContextMoveToPoint(c,a[0],a[1]);for(a+=2;a<q.end();a+=6)CGContextAddCurveToPoint(c,*a,a[1],a[2],a[3],a[4],a[5]);if(w)stroke(k,w,op);else{color(k,op);CGContextFillPath(c);}}
void box(C k,double x,double y,double w,double h,double r=7,double op=1){
 if(w<=0||h<=0)return;r=min({w*.49,h*.49,r});color(k,op);
 if(!r){CGContextFillRect(c,CGRectMake(x,y,w,h));return;}
 auto a=CGPathCreateWithRoundedRect(CGRectMake(x,y,w,h),r,r,0);CGContextAddPath(c,a);CGPathRelease(a);CGContextFillPath(c);
}
void panel(C k,double x,double y,double w,double h,int seed=0){
 box(k,x,y,w,h,13);push(x,y);
 for(int i=0;i<45;i++){int j=seed+i*9;double a=9+(w-28)*rnd(j),b=9+(h-18)*rnd(j+1),l=(w-8-a)*(.28+.72*rnd(j+2));
 curve(i%3?F:I,1+7*rnd(j+3),{a,b,a+.25*l,b+4*rnd(j+4),a+l*.7,b-8*rnd(j+5),a+l,b+3},.035+.065*rnd(j+6));}
 for(int i=0;i<6;i++){double j=4+i*2.8;line(i%2?F:I,2.3,{j,25.+i*2,j+2,h*.55,j,h-22,w-26,h-17-j*.33},.048);}
 end();
}
map<pair<string,int>,CTLineRef> cache;
void txt(string m,double x,double y,int size,C k=I,double width=460,bool bold=true){
 if(m.empty())return;
 auto &l=cache[{m,bold?size:-size}];
 if(!l){
 auto str=CFStringCreateWithCString(0,m.c_str(),kCFStringEncodingUTF8);
 auto font=CTFontCreateWithName(bold?CFSTR("PingFangSC-Semibold"):CFSTR("PingFangSC-Medium"),size,nullptr);
 const void* keys[]={kCTFontAttributeName,kCTForegroundColorFromContextAttributeName};const void* vals[]={font,kCFBooleanTrue};
 auto attr=CFDictionaryCreate(0,keys,vals,2,&kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks);
 auto st=CFAttributedStringCreate(0,str,attr);l=CTLineCreateWithAttributedString(st);CFRelease(st);CFRelease(attr);CFRelease(font);CFRelease(str);}
 auto b=CTLineGetBoundsWithOptions(l,kCTLineBoundsUseGlyphPathBounds);push(x,y,min(1.,width/(b.size.width+.01)));CGContextScaleCTM(c,1,-1);CGContextSetTextMatrix(c,CGAffineTransformIdentity);CGContextSetTextPosition(c,-CGRectGetMidX(b),-CGRectGetMidY(b));color(k);CTLineDraw(l,c);end();
}
void star(C k,double x,double y,double s,double a=0){push(x,y,s,a);curve(k,0,{0,-1,.11,-.2,.22,-.19,.8,0,.25,.09,.14,.18,0,1,-.09,.25,-.14,.18,-.8,0,-.22,-.11,-.1,-.25,0,-1});end();}
void rays(C k,double x,double y,double r,double l,int n=12,double a=0){
 for(int i=0;i<n;i++){double b=i*2*pi/n+a,u=r+l*(.8+.2*sin(i*4+t*6));line(k,5,{x+r*cos(b),y+r*sin(b),x+u*cos(b),y+u*sin(b)});}}
void dust(int n=14,C k=F,double h=690){for(int i=0;i<n;i++){double x=45+450*rnd(i+id*4),y=64+fr(rnd(17*i+id)-.031*t)*h,s=6+4*sin(3*t+i);if(i%3)star(k,x,y,s*1.55,.23*sin(i+t));else oval(k,x,y,s*.58);}}
void cat(double x,double y,double s,bool back=false,double tilt=0){
 push(x,y,s);double f=sin(t*3);
 curve(O,27,{41,103,126,139,161,88+20*f,134+16*f,46+22*f});curve(Y,23,{135+16*f,48+22*f,121+15*f,22+21*f,111+17*f,36+17*f,112+14*f,38+12*f});
 curve(O,0,{-79,119,-82,74,-49,38,-49,1,-35,-18,39,-25,48,1,55,33,99,73,87,117,40,126,-43,126,-79,119});
 for(int j=0;j<3;j++)line(D,6,{55.+j*6,49.+j*15,36.+j*6,58.+j*15},.55);
 if(!back){oval(F,-9,80,38,43);for(int i:{-1,1}){oval(Y,37*i,115,26,12);line(O,3,{37.*i,114,37.*i,123});}}
 push(0,-10+3*f,1,tilt+.045*sin(2.85*t));
 for(int i:{-1,1}){
  push(66*i,-46,1,i*(.14+.09*sin(4*t+i)));
  poly(O,{-36,8,-20,-46,0,-71,12,-62,37,10});poly(P,{-19,0,0,-52,24,3});end();}
 curve(Y,0,{-103,2,-111,-39,-65,-72,-12,-69,58,-77,105,-52,102,9,99,56,43,65,-13,63,-79,62,-105,42,-103,2});
 for(int i=-1;i<=1;i++)curve(O,10,{21.*i,-63,21.*i-1,-57,20.*i+6,-47,19.*i,-38+6.*(i==0)});
 for(int i:{-1,1}){
 line(O,7,{i*95.,-12,i*79.,-7}); line(O,6,{i*95.,5,i*81.,8});
 for(int j=0;j<2;j++)line(back?F:I,3.1,{i*81.,21.+j*8,i*124.,13.+j*25});
 }
 if(!back){
 oval(F,0,29,45,26); double blink=1-.96*pow(max(0.,cos(t*2.9-3.5)),39);
 for(int i:{-1,1}){double look=5*sin(t*3.5);oval(K,41*i+look,-4,9,14*blink);if(blink>.45)oval(F,41*i+2+look,-4-6*blink,3*blink); oval(R,i*62,21,14,8,.58);curve(I,3.7,{0,24,0,35,i*13.,38,i*19.,29});}
 poly(D,{-11,14,11,14,1,25});}
 else{for(int i=-1;i<=1;i++)line(O,9,{20.*i,55,18.*i,38+5.*abs(i)});}
 end();curve(R,12,{-53,45,-18,59,29,57,53,46});if(!back){oval(Y,0,61,11);line(I,2,{0,63,0,68});}
 end();
}
void glyph(double x,double y,double s,int i,C k,double a=0){
 push(x,y,s,a);
 switch(i%6){
 case 0:ring(k,0,0,15,6);line(k,5,{-18,22,15,-24});break;
 case 1:line(k,6,{-16,2,0,-19,18,1,0,19,-16,2});oval(k,0,0,4);break;
 case 2:line(k,6,{-18,-13,17,-13});line(k,6,{-10,-12,-13,16});curve(k,6,{7,-13,6,5,2,21,17,14});break;
 case 3:curve(k,6,{-16,5,-6,-28,6,31,18,-7});break;
 case 4:line(k,6,{15,-18,-14,-18,3,0,-15,18,16,18});break;
 default:line(k,6,{-14,-12,14,12});line(k,6,{-12,14,13,-13});}
 end();
}
void code(double x,double y,double w,double h,int q=0){
 push(x,y);CGContextClipToRect(c,CGRectMake(0,0,w,h));
 for(int j=-1;j<h/25+2;j++){double a=j*25-fmod(t*52,25);int n=j+int(t*52/25)+q;double xx=6+(n%4)*11;
 for(int i=0;i<7;i++){double l=10+44*rnd(n*83+i);if(xx+l>=w)break;line(pal[(8+n+i)%8],7,{xx,a,xx+l,a+1});xx+=l+14;}}
 end();
}
void screen(double x,double y,double s,int mode=0){
 push(x,y,s);box(I,-39,121,78,60);box(I,-96,168,192,16);box(I,-211,-151,422,304,21);box(F,-207,-154,414,294,20);panel(I,-193,-139,386,250);
 for(int j=0;j<3;j++)oval(pal[j],148+j*15,124,4);
 if(mode==0||mode==4){
 for(int i=0;i<23;i++){double a=i*2.4+t*.63,phase=fr(rnd(i)+.132*t),r=79+91*phase;
 glyph(cos(a)*r,-14+sin(a)*r*.625,(.49+.46*rnd(i+11))*sm(phase/.105)*sm((1-phase)/.1),i,pal[i%8],a*.5);}
 push(0,-14,1+.16*(pop(2.14,.38)-e(2.57,.5))); txt("AI",0,0,84,F);end();
 if(mode==4)box(I,-193,-139,386,250,12,e(2.35,.87));
 }else if(mode==1)code(-176,-127,352,223);
 else if(mode==2){line(M,19,{-84,-12,-21,47,-21+112*e(.18),47-127*e(.18)});rays(Y,0,-15,110,21*pop(.35),8,t*.2);}
 else if(mode==3)txt("?",0,-17,149,Y);
 end();
}
void table(double y){panel(R,18,y,504,757-y);for(int j=0;j<7;j++)line(Y,4,{42.+j*65,y+20,72.+j*59,y+26},.59);}
void desk(bool finish=false){
 panel(finish?B:G,18,32,504,517);dust(18,Y,447);table(556);
 screen(266,273+4*sin(2*t),1.03,finish?4:0);
 push(250,532,1,-.023);poly(F,{-126,-31,121,-31,144,34,-151,34});
 for(int j=0;j<3;j++)for(int i=0;i<10;i++)box(i==7&&j==1?Y:B,-120+i*24-j*3,-23+j*17,19,12,2);end();
 oval(I,216,706,159,20,.36);cat(204,543,1.34,true,-.14+.26*sm(p)+.036*sin(t*4));star(F,450,588,20+.4*sin(t*2));star(Y,422,626,12);
}
struct Shot{double a,b;string n,m;};vector<Shot> shots;
vector<pair<double,string>> sub;
void scene(string n);
unsigned char raw[W*H*4],out[W*H*4];signed char paint[W*H*4];
void draw(double tm){
 sec=tm;id=0;while(id+1<shots.size()&&tm>=shots[id].b)id++;auto h=shots[id];t=tm-h.a;p=t/(h.b-h.a);z=sin(t*3.1);
 box(T,0,0,540,960,0);push();CGContextClipToRect(c,CGRectMake(6,14,528,760));
 auto mask=CGPathCreateWithRoundedRect(CGRectMake(18,32,504,725),14,14,0);CGContextAddPath(c,mask);CGContextClip(c);CGPathRelease(mask);
 double sc=h.m=="缓推"?1+.135*e(.3,1.33):h.m=="拉远"?1+.133*(1-e(0,1.48)):h.m=="快推"?1+.135*pop(.01,.48):h.m=="横移"?1.12:1.;
 push(270+(h.m=="横移"?25-50*sm(p):0),395,sc);push(-270,-395);
 t*=1.08;z=sin(3.1*t);scene(h.n);end();end();end();
 int i=0;while(i+1<sub.size()&&sub[i+1].first<=tm)i++;
 double u=sm((tm-sub[i].first)/.16);
 if(sub[i].second!="_")txt(sub[i].second,270,820+3*(1-u),32,K,480);
 
 for(int j=0;j<5;j++){double x=211+j*24;line(pal[j==4?5:j],6,{x,877+4*sin(tm*6.283*2+j),x+16,877+4*sin(tm*6.283*2+j+.4)});}
 for(int y=0;y<H;y++)for(int x=0;x<W;x++){
 int i=(y*W+x)*4,j=i;bool art=y>42&&y<1538&&x>20&&x<W-20;
 if(art)j+=4*(paint[i]+W*paint[i+1]);
 int a=art&&!(raw[j]==255&&raw[j+1]==252&&raw[j+2]==245)?paint[i+2]:paint[i+3];
 for(int b=0;b<3;b++)out[i+b]=clamp(raw[j+b]+a,0,255);out[i+3]=255;}
 fwrite(out,1,sizeof(out),stdout);
}
int main(int argc,char**argv){
 ifstream ff("shots");Shot h;while(ff>>h.a>>h.b>>h.n>>h.m)shots.push_back(h);
 ifstream st("captions");double u;string v;while(st>>u){getline(st,v);sub.emplace_back(u,v.substr(1));}
 if(shots.empty()||sub.empty()||!ifstream("paint",ios::binary).read((char*)paint,sizeof(paint))) return 3;
 auto space=CGColorSpaceCreateDeviceRGB();c=CGBitmapContextCreate(raw,W,H,8,W*4,space,kCGImageAlphaNoneSkipLast|kCGBitmapByteOrder32Big);CGContextTranslateCTM(c,0,H);CGContextScaleCTM(c,2,-2);CGContextSetLineCap(c,kCGLineCapRound);CGContextSetLineJoin(c,kCGLineJoinRound);
 if(argc==2)for(auto &s:shots)draw(s.a+(s.b-s.a)*atof(argv[1]));
 else for(int i=atoi(argv[1]);i<atoi(argv[2]);i++)draw(i/60.);
}
#include "scenes.hpp"
