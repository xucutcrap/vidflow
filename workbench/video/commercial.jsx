import React, {useLayoutEffect, useMemo, useRef} from 'react';
import {AbsoluteFill} from 'remotion';
import {createStage} from './scene-engine';

const TITLE_FONTS = {
  sans: '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif',
  serif: '"Songti SC", "Noto Serif CJK SC", serif',
  mono: '"SF Mono", "Menlo", "PingFang SC", monospace',
};

export function CommercialPicture({art, scene, frame, explain = false, referenceTheme = null, measureHost = false}) {
  const canvas = useRef(null);
  const stage = useRef(null);
  const shot = scene.cinema.find(cut => cut.start <= frame && frame < cut.end) || scene.cinema.at(-1);
  const fraction = Math.max(0, Math.min(1, (frame - shot.start) / Math.max(1, shot.end - shot.start - 1)));
  useLayoutEffect(() => {
    const live = createStage(canvas.current, art, explain);
    stage.current = live;
    return () => {
      stage.current = null;
      live.dispose();
    };
  }, [art, explain]);
  useLayoutEffect(() => {
    const bounds = stage.current.draw(shot, fraction, measureHost);
    if (measureHost) canvas.current.dataset.focusBounds = JSON.stringify(bounds);
  }, [art, shot, fraction, measureHost]);

  const titleProgress = Math.min(1, Math.max(0, (frame - shot.start - 3) / 12));
  const titleColor = contrastInk(art.palette.bg, '#f9ebd4', '#211d18');
  const beat = explain ? scene.beats.findLast(step => step.frame <= frame) : undefined;
  const typo = referenceTheme?.typography || {};
  const titleFont = TITLE_FONTS[typo.titleFont] || TITLE_FONTS.serif;
  const titleWeight = typo.titleWeight || 600;
  const titleAlign = typo.titleAlign || 'left';
  const showBar = typo.accentBar !== false;
  return <AbsoluteFill>
    <canvas ref={canvas} data-commercial-canvas style={{width:'100%',height:'100%',display:'block'}}/>
    <div aria-hidden style={{position:'absolute',inset:0,pointerEvents:'none',background: explain ?
      'linear-gradient(180deg, #101510ae, transparent 25%, transparent 60%, #0b110bd6), radial-gradient(ellipse at 50% 44%, transparent 26%, #141c11a0)' :
      'radial-gradient(ellipse at 50% 43%, transparent 35%, #13160e40 100%)'}}/>
    {explain && <div style={{position:'absolute',top:163,left:88,right:88,color:titleColor,textAlign:titleAlign,textShadow:'0 3px 14px #10150ee6'}}>
      {showBar && <div aria-hidden style={{height:4,width:56,background:art.palette.accent,marginBottom:22,marginInline:titleAlign === 'center' ? 'auto' : 0}}/>}
      <div data-layout-text style={{font:`${titleWeight} 69px/1.14 ${titleFont}`,
        overflowWrap:'anywhere'}}>{scene.title}</div>
    </div>}
    {beat && <div style={{position:'absolute',bottom:398,left:88,right:88,paddingTop:24,
      borderTop:`1px solid ${art.palette.accent}7a`,color:'#fff4dd',textShadow:'0 3px 13px #0b120a, 0 1px 4px #10140e'}}>
      <div data-layout-text style={{fontSize:29,fontWeight:650,letterSpacing:2,color:art.palette.accent,marginBottom:12}}>{beat.label}</div>
      <div data-layout-text style={{fontSize:beat.value.length > 35 ? 43 : 58,fontWeight:680,
        fontFamily:referenceTheme ? titleFont : undefined,
        lineHeight:1.16,overflowWrap:'anywhere'}}>{beat.value}</div>
    </div>}
    {!explain && shot.headline && <div style={{position:'absolute',top:152,left:88,right:88,opacity:titleProgress,
      transform:`translateY(${16 * (1 - titleProgress)}px)`,color:titleColor,textAlign:titleAlign}}>
      {showBar && <div style={{height:4,width:64,background:art.palette.accent,marginBottom:27,marginInline:titleAlign === 'center' ? 'auto' : 0}}/>}
      <div data-layout-text style={{font:`${titleWeight} 82px/1.1 ${titleFont}`,letterSpacing:3,
        overflowWrap:'anywhere',textShadow:titleColor === '#f9ebd4' ? '0 2px 14px #151813b0' : '0 1px 8px #f3e5cab0'}}>{shot.headline}</div>
    </div>}
  </AbsoluteFill>;
}

function contrastInk(bg, light, dark) {
  const rgb = bg.slice(1).match(/../g).map(pair => parseInt(pair,16) / 255)
    .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return rgb[0]*.2126 + rgb[1]*.7152 + rgb[2]*.0722 > .22 ? dark : light;
}

export function CommercialCaption({cue, referenceTheme = null}) {
  const fontSize = useMemo(() => Math.max(44, Math.min(53, 872 / Math.min(20, Array.from(cue.text).length))), [cue.text]);
  const cap = referenceTheme?.captionStyle;
  const bottom = cap?.position === 'mid-lower' ? 248 : 193;
  const outline = cap?.variant === 'outline';
  const radius = cap?.variant === 'pill' ? 999 : cap?.variant === 'bar' ? 4 : 9;
  const bg = outline ? 'transparent' : cap?.bg ? `${cap.bg}e0` : '#101411d9';
  const fg = cap?.fg || '#fff6e7';
  return <div style={{position:'absolute',left:82,right:82,bottom,display:'flex',
    justifyContent:'center',fontSize,fontWeight:660,lineHeight:1.28,textAlign:'center',
    color:fg,whiteSpace:'pre-line',textWrap:'balance',textShadow:'0 2px 12px #050804, 0 1px 4px #050804'}}>
    <span data-layout-caption style={{maxWidth:'100%',padding:outline ? '4px 10px' : '9px 23px',borderRadius:radius,
      background:bg,overflowWrap:'anywhere'}}>{cue.text}</span>
  </div>;
}
