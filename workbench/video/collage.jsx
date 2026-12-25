import React from 'react';

// A seeded paper scan substitute. Bake it once, including the coarse pulp,
// so a stationary sheet doesn't shimmer between separately rendered frames.
let grain;
function paperTexture() {
  if (grain || typeof document === 'undefined') return grain;
  let seed = 1367;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 512;
  const ctx = tile.getContext('2d');
  for (const side of [16, 48, 128, 512]) {
    const patch = document.createElement('canvas');
    patch.width = patch.height = side;
    const source = patch.getContext('2d');
    const pixels = source.createImageData(side, side);
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data.fill(Math.floor(random()*256), i, i+3);
      pixels.data[i+3] = 255;
    }
    source.putImageData(pixels, 0, 0);
    ctx.globalAlpha = side === 16 ? 1 : .38;
    ctx.drawImage(patch, 0, 0, 512, 512);
  }
  for (let i=0; i<1800; i++) {
    const x=random()*512, y=random()*512;
    ctx.strokeStyle = random() > .5 ? '#fff' : '#251904';
    ctx.beginPath();
    ctx.moveTo(x,y);
    ctx.lineTo(x+random()*6-3,y+random()*4-2);
    ctx.stroke();
  }
  grain = 'url(' + tile.toDataURL() + ')';
  return grain;
}

function torn(y, slope, seed) {
  return Array.from({length: 245}, (_,i) => {
    const x = i*2.5-30;
    const rough = (Math.sin(i*i*seed)*2 + Math.cos(i*2.343)*1.8) + Math.sin(i*.14)*3 + Math.sin(i*.052)*5;
    return `${x},${y+slope*x+rough}`;
  }).join(' ');
}

const papers = [
  torn(185, -.26, 15), torn(65, .3, 10), torn(215, -.12, 8), torn(56, .36, 12),
];
const bottom = torn(833, -.14, 17);

export function PaperBackdrop({variant, palette}) {
  const n = variant % 4;
  const pigments = [palette.body, palette.accent, palette.body, palette.metal];
  const top = 'M-30 -20 L' + papers[n] + ' L580 -20Z';
  return <svg viewBox="0 0 540 960" preserveAspectRatio="none" width="100%" height="100%" style={{position:'absolute', inset:0, zIndex:-1}}>
    <path d={top} fill={palette.paper} transform="translate(0 8)"/>
    <path d={top} fill={pigments[n]}/>
    <circle cx={[110,423,78,451][n]} cy={[406,417,492,457][n]} r={n%2?188:207} fill={pigments[(n+1)%4]}/>
    <circle cx={n%2?86:459} cy={n%2?230:177} r="72" fill={n===3?palette.accent:palette.metal}/>
    <path d={`M-30 980 L${bottom} L580 980Z`} fill={n===2?palette.accent:palette.body}/>
  </svg>;
}

export function PaperGrain({opacity = .72}) {
  return <div aria-hidden style={{position:'absolute', inset:0, pointerEvents:'none',
    backgroundImage:paperTexture(), backgroundSize:'68% auto', mixBlendMode:'soft-light', opacity}}/>;
}
