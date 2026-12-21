import {useLayoutEffect, useRef} from 'react';
import {Etching} from './archive-art';
import React from 'react';

const ink = '#241f1b', ivory = '#fff9e6', teal = '#12696b', red = '#c5452c', gold = '#edb03a';
const repeat = (n, fn) => Array.from({length: n}, (_, i) => fn(i));
const pen = {stroke: ink, strokeWidth: 3, fill: ivory, strokeLinejoin: 'round', strokeLinecap: 'round'};
const rim = {stroke: ivory, strokeWidth: 13, paintOrder: 'stroke'};
const wave = Math.sin;

// All puppets use the same local 300-square stage. Independent joints keep a
// character performing even when its outer layer is holding a pose.
function Scholar({t, reading}) {
  const nod = wave(3*t), lift = wave(4*t);
  const blink = t % 2.7 < .15;
  const hair = 'M63 140 Q27 143 23 113 L39 115 Q10 99 19 73 L32 81 Q17 44 50 41 Q45 14 84 25 Q111 -4 132 17 Q172 5 178 36 Q202 46 183 71 L173 104 L100 158Z';
  const suit = 'M12 286 Q11 200 56 181 L96 165 L148 176 Q180 185 193 231 L218 278 L172 289Z';
  return <g {...pen}>
    <path d={suit} {...rim}/>
    <path d={suit} fill={ink}/>
    <path d="M20 280 Q27 199 67 187 L87 186 L64 215 L79 223 L61 230 L74 284Z" fill={teal}/>
    <path d="M95 169 L152 175 L168 278Z"/>
    <path d="M79 175 L49 210 L81 219 L64 227 L145 284 L156 284Z" fill={teal}/>
    <path d="M150 176 L175 197 L163 209 L181 211 L169 267Z" fill={teal}/>
    <path d="M92 159 L83 180 L119 204 L135 181 L156 199 L155 173Z"/>
    {repeat(15, i => <path key={i} d={`M${23+i*3} 275 l${5+i*.55} -${33+i*1.4}`} strokeWidth="1.3" stroke={ink}/>)}
    <path d="M117 199 Q104 187 99 198 L104 216 L128 207 L150 214 L150 191 L132 199Z" fill={red}/>
    <circle cx="128" cy="203" r="6" fill={red}/>
    <g transform={`rotate(${reading ? 12+nod*5 : nod*5-4} 106 164)`}>
      <path d={hair} {...rim}/><path d={hair}/>
      <path d="M31 94 Q43 113 65 95 M38 62 Q53 74 65 53 M69 43 Q66 28 89 34 M102 24 Q120 20 125 34 M144 25 Q162 26 161 39 M48 126 Q68 126 74 110" fill="none" strokeWidth="2"/>
      <path d="M88 80 Q107 58 113 48 Q139 68 165 54 L179 88 L180 131 Q178 175 145 178 L125 176 L102 163 L84 138 Q57 143 57 117 Q58 99 88 110Z" fill="#f6cb91"/>
      <path d="M64 118 Q75 106 81 128 M89 134 L105 153 M94 132 L108 149 M99 130 L112 144 M91 85 L90 113 L79 107" fill="none" strokeWidth="2"/>
      <path d="M94 82 Q107 63 133 77 L128 83 Q106 79 94 89Z M155 72 Q175 59 184 78 L166 74Z" fill={ink}/>
      <path d="M83 104 L100 101 M143 99 L157 98"/>
      {[121,175].map((x,i) => <g key={i}>
        <circle cx={x} cy={100-i*4} r={i ? 19 : 23} strokeWidth="4"/>
        <ellipse cx={x+6+wave(t*3)*3} cy={(reading?108:101)-i*4} rx="5" ry={blink ? 1 : 8} fill={ink} stroke="none"/>
        <path d={`M${x-15} 99 l10 -11 M${x-10} 102 l6 -7`} stroke="#b7d3cc" strokeWidth="2"/>
      </g>)}
      <path d="M152 96 Q159 109 177 114 Q197 125 178 132 L154 131" fill="#eb955d"/>
      <ellipse cx="151" cy="151" rx="12" ry={reading ? 3 : 6+5*wave(12*t)} fill={ink}/>
      <path d="M153 130 C130 114 121 149 99 132 Q109 163 151 142 Q181 157 195 139 Q182 145 170 132Z"/>
      <path d="M132 164 Q152 171 162 162 M92 88 L104 82 M100 114 L108 121" fill="none" strokeWidth="1.6"/>
    </g>
    {reading ? <g transform={`rotate(${lift*3} 156 246)`}>
      <path d="M68 210 L154 229 L269 195 L252 276 L161 294 L81 282Z" {...rim}/>
      <path d="M78 196 Q112 194 155 221 Q204 189 255 187 L236 256 L161 277 L89 250Z"/>
      <path d={`M155 225 Q${150+wave(t*5)*60} 171 ${154+wave(t*5)*76} 177 L163 257Z`}/>
      <path d="M68 210 L154 229 L269 195 L252 276 L161 294 L81 282Z" fill={red}/>
      <path d="M146 230 L153 290 M164 229 L171 288 M177 236 L249 213 L239 265 L181 276Z" fill="none" stroke={gold}/>
      <path d="M57 267 Q46 237 70 230 Q94 228 96 248 L80 247 L96 255 L91 263 L78 261 Q94 279 69 278Z" fill="#f6cb91"/>
    </g> : <g transform={`rotate(${-7+lift*10} 184 259)`}>
      <path d="M160 270 L219 177 L258 192 L227 273 Q193 305 160 270Z" {...rim}/>
      <path d="M215 185 L217 153 Q216 144 227 140 L244 101 Q251 87 258 103 L249 140 Q285 143 269 169 L246 201Z" {...rim}/>
      <path d="M215 185 L217 153 Q216 144 227 140 L244 101 Q251 87 258 103 L249 140 Q285 143 269 169 L246 201Z" fill="#f6cb91"/>
      <path d="M249 140 Q234 149 242 158 L251 151 M267 153 L253 165 M267 165 L258 173 M217 154 Q238 134 239 158 L229 169" fill="none" strokeWidth="2"/>
      <path d="M207 191 L214 173 L259 191 L250 215Z"/>
      <path d="M152 261 L206 182 L257 205 L223 275 Q181 305 152 261Z" fill={ink}/>
      {repeat(11,i => <path key={i} d={`M${166+i*4} ${259+i*1.4} l38 -${60-i*1.1}`} stroke={teal} strokeWidth="2"/>)}
      <circle cx="235" cy="215" r="4" fill={gold}/><circle cx="228" cy="229" r="4" fill={gold}/>
    </g>}
  </g>;
}

function Gear({x, y, r, angle}) {
  return <g transform={`translate(${x} ${y}) rotate(${angle}) scale(${r/50})`} fill={gold}>
    {repeat(12,i => <rect key={i} x="-6" y="-54" width="12" height="17" transform={`rotate(${30*i})`}/>)}
    <circle r="43"/><circle r="34" fill={ink}/>
    {repeat(6,i => <path key={i} d="M0 0V32" stroke={gold} strokeWidth="7" transform={`rotate(${60*i})`}/>)}
    <circle r="12"/><circle r="4" fill={ink}/>
  </g>;
}

function Press({t}) {
  const body = 'M23 252 L29 99 L60 71 L238 69 L270 100 L276 249 L253 268 H49Z';
  return <g {...pen}>
    <path d={body} {...rim}/><path d={body} fill={teal}/>
    <path d="M33 100 H267 V239 H33Z" fill={ink}/>
    <path d="M50 110 H247 V221 H50Z" fill={teal}/>
    <path d="M77 96 L72 57 H228 L222 96Z" fill={ink}/>
    <g transform={`translate(0 ${-27*(t*2%1)})`}>
      <path d="M86 94 L72 35 L211 35 L219 94Z"/>
      {repeat(5,i=><path key={i} d={`M95 ${43+i*10} h${i%2 ? 79 : 99}`} strokeWidth="2"/>)}
    </g>
    <path d="M45 98H254" strokeWidth="11"/>
    <Gear x={106} y={164} r={49} angle={t*110}/>
    <Gear x={187} y={147} r={33} angle={-t*165}/>
    <Gear x={204} y={200} r={22} angle={t*245}/>
    <path d="M19 227H281 V249 H19Z" fill={red}/>
    {repeat(24,i=><path key={i} d={`M${29+10*i} 232 l-3 11`} strokeWidth="1.3"/>)}
    <path d="M55 249 H245 L233 272 H67Z" fill={ink}/>
    <path d={`M79 255 H222 L${241+wave(t*7)*18} 290 H${62+wave(t*7)*18}Z`}/>
    {repeat(3,i=><path key={i} d={`M94 ${259+(i*10+t*50)%30} h108`} strokeWidth="2"/>)}
    {repeat(3,i=><circle key={i} cx="248" cy={125+i*25} r="7" fill={Math.floor(t*5)%3===i?gold:red}/>)}
  </g>;
}

function Hourglass({t}) {
  const p = t/4 % 1;
  return <g {...pen}>
    <path d="M52 22H248V278H52Z" fill="none" stroke={ivory} strokeWidth="24"/>
    {[55,245].map(x=><rect key={x} x={x-6} y="22" width="12" height="255" fill={gold}/>)}
    <path d="M79 40 C76 134 140 123 140 150 C140 174 76 171 79 260 H221 C221 171 160 174 160 150 C160 123 221 134 221 40Z"/>
    <path stroke="none" fill={red} d={`M${96+p*47} ${77+p*60} H${204-p*47} L150 148Z M89 254 L150 ${242-p*61} L211 254Z`}/>
    <path d="M150 144V250" stroke={red} strokeWidth="5" strokeDasharray="4 7" strokeDashoffset={-t*100}/>
    {[16,258].map(y=><g key={y}><rect x="34" y={y} width="232" height="25" fill={ink}/><path d={`M45 ${y+8} h210`} stroke={gold}/></g>)}
  </g>;
}

function Lens() {
  return <g {...pen}>
    <path d="M152 175 L255 274" stroke={ivory} strokeWidth="50"/>
    <path d="M152 175 L255 274" strokeWidth="37"/>
    <path d="M175 197 L255 274" stroke={red} strokeWidth="25"/>
    <path d="M182 195 L252 262" stroke={gold}/>
    <circle cx="115" cy="113" r="103" fill="none" stroke={ivory} strokeWidth="15"/>
    <circle cx="115" cy="113" r="96" fill={ivory} fillOpacity=".28" strokeWidth="14"/>
    <circle cx="115" cy="113" r="96" fill="none" stroke={gold} strokeWidth="4"/>
    <path d="M46 101 Q53 60 97 46" stroke={ivory} strokeWidth="10" fill="none"/>
  </g>;
}

function Volumes({t}) {
  return <g {...pen}>{repeat(8,i=>{
    const x=7+i%4*72, y=149+Math.floor(i/4)*136;
    return <g key={i}>{repeat(6,j=>{
      const k = Math.min(1,Math.max(0,(t-i*.17-j*.09)*7));
      return k>0 && <g key={j} transform={`translate(${x+wave(i+j)*3} ${y-j*21-20-(1-k)*100})`} opacity={k}>
        <rect width="70" height="20" rx="4" fill={[teal,red,ink][(i+j)%3]} stroke={ivory} strokeWidth="1.5"/>
        <path d="M8 4V16 M12 4V16 M58 4V16 M62 4V16 M26 10H44" stroke={gold} strokeWidth="2"/>
      </g>;
    })}</g>;
  })}</g>;
}

function Book({t, story}) {
  return <g {...pen}>
    <path d="M14 143 L148 164 L287 137 L280 263 L150 287 L20 267Z" {...rim}/>
    <path d="M14 143 L148 164 L287 137 L280 263 L150 287 L20 267Z" fill={red}/>
    <path d="M20 123 Q95 104 150 150 Q211 109 280 126 L268 250 Q207 233 150 273 Q84 235 28 251Z"/>
    <path d="M150 150V273 M30 239 Q78 223 143 261 M159 260 Q213 225 267 239" fill="none"/>
    {repeat(8,i=><path key={i} d={`M${39+i} ${146+i*11} q52 -5 94 17 M169 ${161+i*11} q46 -19 91 -15`} strokeWidth="1.5" fill="none"/>)}
    {story ? <g transform={`translate(${38*wave(t*1.5)} ${5*wave(t*4)}) rotate(${5*wave(t*4)} 150 140)`}>
      <path d="M66 128 H232 L200 164 H99Z" fill={ink}/>
      <path d="M156 17 V135 M152 35 Q98 79 102 119 L152 112Z"/>
      <path d="M164 37 L218 114 H164Z" fill={gold}/>
      <path d="M156 16 L118 22 L156 34Z" fill={red}/>
      <path d="M44 160 q22 -22 42 0 t42 0 t42 0 t42 0 t42 0 v13 H44Z" fill={teal}/>
    </g> : <g>
      <path d="M150 160 L43 104 L99 36 L210 103 L246 27 L99 36 L150 160 L246 27" stroke={ink} strokeWidth="5" fill="none"/>
      <path d="M150 160 L43 104 L99 36 L210 103 L246 27 L99 36 L150 160 L246 27" stroke={red} strokeWidth="7" fill="none" strokeDasharray="65 300" strokeDashoffset={-t*130}/>
      {[[150,160],[43,104],[99,36],[210,103],[246,27]].map(([x,y],i)=><circle key={i} cx={x} cy={y} r={11+3*wave(t*5-i)} fill={i%2?gold:teal}/>)}
    </g>}
  </g>;
}

function Cat({t}) {
  const tail = `M120 260 Q25 280 37 179 Q${38+wave(t*3)*35} 106 62 86`;
  return <g {...pen}>
    <path d={tail} stroke={ivory} strokeWidth="35" fill="none"/><path d={tail} strokeWidth="23" fill="none"/>
    <path d="M83 272 Q50 216 137 116 H211 L226 254 Q263 254 255 274Z" fill={ink} {...rim}/>
    <g transform={`rotate(${8*wave(t*2)} 182 111)`}>
      <path d="M119 99 L105 25 L158 56 Q183 44 215 54 L252 16 L248 100 Q251 163 178 164 Q111 152 119 99" fill={ink} {...rim}/>
      {[161,219].map(x=><g key={x}><ellipse cx={x} cy="97" rx="20" ry="17" fill={gold}/><ellipse cx={x+6*wave(t*2)} cy="92" rx="5" ry="11" fill={ink}/></g>)}
      <path d="M180 116H202L193 125Z" fill={red}/><path d="M156 122L102 111 M156 129L95 134 M219 125L276 112 M219 131L275 137" stroke={ivory} strokeWidth="2"/>
    </g>
    <path d="M128 161 Q172 185 222 162" stroke={red} strokeWidth="13" fill="none"/><circle cx="186" cy="181" r="11" fill={gold}/>
  </g>;
}

function Traveler({t}) {
  const ref=useRef(null);
  useLayoutEffect(()=>{
    const ctx=ref.current.getContext('2d');
    ctx.clearRect(0,0,600,600);
    ctx.save();
    ctx.scale(2,2);
    new Etching(ctx,null,t).traveler(176,295,285,{wind:.8,lean:.04*Math.sin(t*2)});
    ctx.restore();
  },[t]);
  return <foreignObject width="300" height="300">
    <canvas ref={ref} width="600" height="600" style={{width:'100%',height:'100%'}}/>
  </foreignObject>;
}

const illustrations = {traveler: Traveler, scholar: Scholar, reader: props => <Scholar {...props} reading/>, press: Press,
  hourglass: Hourglass, lens: Lens, volumes: Volumes, formula: Book, novel: props => <Book {...props} story/>, cat: Cat};

export function Cutout({part, graphic, seconds}) {
  const [, x, y, size, name] = part;
  const Puppet = illustrations[name];
  return <g data-visual-shape={graphic} data-cutout={name} transform={`translate(${x} ${y}) scale(${size/300})`}>
    <Puppet t={seconds}/>
  </g>;
}
