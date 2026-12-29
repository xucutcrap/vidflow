void drawLayers(){
 for(auto &o:layers){
   if(o.shape=="native"||o.shape=="asset"||omitted(o.name))continue;
   Transform a(o.name);
   double x=o.x/2,y=o.y/2,w=o.w/2,h=o.h/2;
   C k=a.shade(I);
   if(o.shape=="illustration")scene("original_"+o.label);
   if(o.shape=="panel")panel(k,x-w/2,y-h/2,w,h);
   if(o.shape=="rect")box(k,x-w/2,y-h/2,w,h,9);
   if(o.shape=="circle")oval(k,x,y,w/2,h/2);
   if(o.shape=="ring")ring(k,x,y,w/2,8,h/2);
   if(o.shape=="star")star(k,x,y,w/2,t*.55*o.beat);
   if(o.shape=="cat")cat(x,y,w/242,false,.09*sin(t*o.beat*3));
   if(o.shape=="car")autoCar(x,y,w/224,0);
   if(o.shape=="house")islandHouse(x,y,w/128,k);
   if(o.shape=="tree"){box(D,x-w*.07,y,w*.14,h*.5);oval(k,x,y-h*.18,w/2,h*.36);}
   if(o.shape=="sun")sun(x,y,w/160);
   if(o.shape=="cloud")cloud(x,y,w/160);
   if(o.shape=="text")txt(o.label,x,y,h,k,w);
   if(o.shape=="triangle")poly(k,{x-w/2,y+h/2,x,y-h/2,x+w/2,y+h/2});
   if(o.shape=="line")line(k,5,{x-w/2,y-h/2,x+w/2,y+h/2});
 }
}
