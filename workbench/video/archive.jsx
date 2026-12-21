import React, {useLayoutEffect, useRef} from 'react';
import {cancelRender, continueRender, delayRender} from 'remotion';
import arcade from './archive-arcade.webp';
import stairs from './archive-stairs.webp';
import mill from './archive-mill.webp';
import {Stage} from './archive-stage';

let plates;
let loading;
export function prepareArchive() {
  if (!loading) loading = Promise.all(Object.entries({arcade,stairs,mill}).map(async ([name,src])=>{
    const img=new Image();
    img.src=src;
    await img.decode();
    return [name,img];
  })).then(images=>{ plates=Object.fromEntries(images); });
  return loading;
}

export function Archive({shots, progress, seconds, audit}) {
  const ref=useRef(null);
  const i=Math.max(0,shots.findLastIndex(s=>progress>=s.at));
  const current=shots[i];
  const local=(progress-current.at)/((shots[i+1]?.at ?? 1)-current.at);
  useLayoutEffect(()=>{
    const canvas=ref.current;
    function paint() {
      const c=canvas.getContext('2d',{alpha:false,willReadFrequently:audit});
      c.save();
      c.scale(canvas.width/540,canvas.height/960);
      c.fillStyle='#081416';
      c.fillRect(0,0,540,960);
      new Stage(c,plates,seconds).paint(current.shot,local);
      c.restore();
    }
    if(plates) { paint(); return; }
    const handle=delayRender('Preparing engraving plates');
    let active=true;
    prepareArchive().then(()=>{if(active)paint();}).catch(cancelRender).finally(()=>continueRender(handle));
    return ()=>{active=false;};
  },[current,local,seconds,audit]);
  return <canvas ref={ref} data-archive-shot={current.shot} width={1080} height={1920}
    style={{display:'block',width:'100%',height:'100%'}}/>;
}
