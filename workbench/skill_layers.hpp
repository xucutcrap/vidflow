// VidFlow drawing instructions are data, never dynamically evaluated source.
struct Layer {
 string name, shape, font, label;
 double dx=0,dy=0,scale=1,alpha=1,x=0,y=0,w=0,h=0,travel=0,rise=0,turn=0,beat=1;
 int tint=-1;
};
struct Pose { double time=0, x=0, y=0, turn=0, scale=1; };
map<string,vector<Pose>> motion;
Pose samplePose(const string& name){
 const auto& keys=motion[name];
 if(keys.empty())return {};
 if(p<=keys.front().time)return keys.front();
 for(size_t i=1;i<keys.size();i++){
   const Pose &a=keys[i-1], &b=keys[i];
   if(p<=b.time){
     double u=sm((p-a.time)/(b.time-a.time));
     return {p,a.x+(b.x-a.x)*u,a.y+(b.y-a.y)*u,
             a.turn+(b.turn-a.turn)*u,a.scale+(b.scale-a.scale)*u};
   }
 }
 return keys.back();
}
vector<Layer> layers;
double camera=1;
string face;
// The engine clock selects a camera cut. Painting and motion stay on the
// enclosing board's clock, so a cut never restarts an actor's animation.
struct View {
 double x=270,y=395,zoom=1;
 vector<string> hidden;
};
vector<View> cinema;
vector<pair<double,double>> clocks;
map<string,string> parents;
void loadClocks(){
 ifstream times("clocks"), links("parents");
 double a,b;
 while(times>>a>>b)clocks.emplace_back(a,b);
 string child,parent;
 while(links>>child>>parent)parents[child]=parent;
}
void loadCinema(){
 ifstream f("cinema");
 int count;
 View view;
 while(f>>view.x>>view.y>>view.zoom>>count){
   view.hidden.resize(count);
   for(auto &name:view.hidden)f>>name;
   cinema.push_back(view);
 }
}
void applyCinema(double tm){
 if(cinema.empty())return;
 const auto &v=cinema.at(id);
 if(clocks.empty()){t=tm; p=tm/shots.back().b;}
 else {
   auto span=clocks.at(id);
   t=(tm-span.first)*1.08;
   p=(tm-span.first)/(span.second-span.first);
 }
 camera*=v.zoom;
 // Clamp the viewport to the painted region when following a subject.
 double dx=clamp((270-v.x)*v.zoom,-252*(v.zoom-1),252*(v.zoom-1));
 double dy=clamp((395-v.y)*v.zoom,-362*(v.zoom-1),362*(v.zoom-1));
 CGContextTranslateCTM(c,270+dx,395+dy);
 CGContextScaleCTM(c,v.zoom,v.zoom);
 CGContextTranslateCTM(c,-270,-395);
}
bool omitted(const string& name){
 if(cinema.empty())return false;
 const auto &hidden=cinema.at(id).hidden;
 return find(hidden.begin(),hidden.end(),name)!=hidden.end();
}
void loadLayers(){
 loadCinema();loadClocks();
 ifstream anim("motion");
 string name;
 Pose pose;
 while(anim>>name>>pose.time>>pose.x>>pose.y>>pose.turn>>pose.scale)motion[name].push_back(pose);
 ifstream f("layers");
 Layer o;
 while(f>>o.name>>o.shape>>o.dx>>o.dy>>o.scale>>o.alpha>>o.x>>o.y>>o.w>>o.h
        >>o.travel>>o.rise>>o.turn>>o.beat>>o.tint>>o.font){
   getline(f,o.label); if(!o.label.empty())o.label.erase(0,1);
   layers.push_back(o);
 }
}
Layer layer(string name){
 for(auto &o:layers)if(o.name==name)return o;
 return {};
}
struct Transform {
 Layer o;
 int depth=0;
 double alpha=1;
 void apply(const Layer &o){
   auto parent=parents.find(o.name);
   if(parent!=parents.end())apply(layer(parent->second));
   Pose pose=samplePose(o.name);
   // Editor nudges are screen pixels. Articulated motion lives in scene space.
   double k=clocks.empty()?camera:1.;
   push((o.dx/camera+(pose.x+sm(p)*o.travel)/k)/2,(o.dy/camera+(pose.y+sm(p)*o.rise)/k)/2);
   push(o.x/2,o.y/2,o.scale*pose.scale,(o.turn*sm(p)+pose.turn)*pi/180);
   push(-o.x/2,-o.y/2);
   depth++;
   alpha*=o.alpha;
 }
 Transform(string name):o(layer(name)){
   apply(o);
   CGContextSetAlpha(c,alpha);
   if(alpha<1)CGContextBeginTransparencyLayer(c,nullptr);
   face=o.font;
 }
 ~Transform(){
   face="";
   if(alpha<1)CGContextEndTransparencyLayer(c);
   while(depth-->0){end();end();end();}
 }
 C shade(C fallback){return o.tint<0?fallback:o.tint;}
};
void titleLayer(string text,double y){
 Transform a("caption");
 txt(text,270,y,32,a.shade(K),480);
}
