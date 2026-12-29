// Keep the 540 x 960 design space. Small previews rasterize at their own
// resolution instead of sending 8 MB per frame through a downscaling pipe.
int rasterW=W, rasterH=H;
bool measuring=false;
double pending=-1;
void prepareRaster(int argc,char **argv){
 if(argc<5)return;
 if(string(argv[4])=="motion"){measuring=true;rasterW=320;rasterH=568;}
 if(string(argv[4])=="preview"){rasterW=540;rasterH=960;}
}

// The texture is anchored to the frame. Resolve its displacement map once,
// including the paper margin. Color-dependent grain is still applied per frame.
struct Texel { int src; signed char ink,paper; };
vector<Texel> texels;
void prepareTexture(){
 if(measuring)return;
 texels.resize(rasterW*rasterH);
 int ratio=W/rasterW;
 for(int y=0;y<rasterH;y++)for(int x=0;x<rasterW;x++){
   int xx=x*ratio, yy=y*ratio, i=4*(yy*W+xx), k=y*rasterW+x;
   bool art=yy>42&&yy<1538&&xx>20&&xx<W-20;
   int dx=art?paint[i]/ratio:0, dy=art?paint[i+1]/ratio:0;
   texels[k]={4*(k+dx+rasterW*dy),paint[i+(art?2:3)],paint[i+3]};
 }
}
void emitFrame(){
 if(measuring){
   // Untextured art only. Ignore caption changes and every camera boundary,
   // even when a hard cut happens to look like continuous motion.
   static int previous=-1;
   static unsigned char older[320*568];

   int sum=0, span=0, count=rasterW*int(round(.82*rasterH));
   for(int i=0;i<count;i++){
     auto q=raw+4*i;
     int gray=(54*q[0]+183*q[1]+19*q[2]+128)>>8;
     sum+=abs(gray-int(out[i]));
     span+=abs(gray-int(older[i]));
     older[i]=out[i];
     out[i]=gray;
   }
   double change=previous==id?double(sum)/count:-1.;
   // A-B-A is a one-frame flash. Delay one pair so both halves can be ignored.
   if(change>=9&&pending>=9&&span<count)pending=change=0;
   if(previous>=0)printf("%.4f\n",pending);
   pending=change;
   previous=id;
   return;
 }
 int count=rasterW*rasterH;
 // Four pixels per vector. Saturating bytes preserve the exact clamped
 // texture, including the separate grain on untouched paper.
 using Pixels=unsigned int __attribute__((ext_vector_type(4)));
 using Signed=int __attribute__((ext_vector_type(4)));
 using Bytes=unsigned char __attribute__((ext_vector_type(16)));
 for(int i=0;i<count;i+=4){
   Pixels rgba, ink, paper;
   for(int k=0;k<4;k++){
     auto &tex=texels[i+k];
     unsigned int pixel;
     __builtin_memcpy(&pixel,raw+tex.src,4);
     rgba[k]=pixel;
     ink[k]=int(tex.ink);
     paper[k]=int(tex.paper);
   }
   auto blank=(rgba&0x00ffffffu)==0x00f5fcffu;
   Pixels delta=blank?paper:ink;
   Pixels plus=((Signed)delta>0?delta:Pixels{})*0x010101u;
   Pixels minus=((Signed)delta<0?-delta:Pixels{})*0x010101u;
   Bytes result=__builtin_elementwise_sub_sat(__builtin_elementwise_add_sat((Bytes)rgba,(Bytes)plus),(Bytes)minus);
   Pixels pixels=(Pixels)result|0xff000000u;
   __builtin_memcpy(out+i*4,&pixels,16);
 }
 fwrite(out,4,count,stdout);
}
