import { layout } from './vision.js?v=6';

export function extendedGridSize(field) {
  return {width:field.columns+2,height:field.rows+2};
}

export function petoiLabel(field,{x,y}) {
  return 'p'+String(y*(field.columns+2)+x+1).padStart(2,'0');
}

// Extend the measured pitch past the paper rather than stretching the A3 map.
export function petoiPoint(field,x,y) {
  const {left,top,dx,dy}=layout(field);
  return {x:left+(x-1)*dx,y:top+(y-1)*dy};
}

export function fieldPosition(center,field,petoi=false) {
  const {left,top,dx,dy}=layout(field);
  let x=Math.round((center.x-left)/dx)+1;
  let y=Math.round((center.y-top)/dy)+1;
  if (x<0 || x>field.columns+1 || y<0 || y>field.rows+1) return null;
  // A marker placed just beyond the sheet belongs to the outer lane even
  // when it is closer to a printed junction than to the next projected one.
  if (petoi) {
    if (center.x<0) x=0;
    if (center.x>1) x=field.columns+1;
    if (center.y<0) y=0;
    if (center.y>1) y=field.rows+1;
  }
  return {x,y};
}

export function virtualFrame(field,pitch=120) {
  const {width,height}=extendedGridSize(field);
  const {left,top,dx,dy}=layout(field);
  const pageWidth=pitch/dx, pageHeight=pitch/dy;
  const ox=1.5*pitch-left*pageWidth, oy=1.5*pitch-top*pageHeight;
  return {
    width:width*pitch,height:height*pitch,ox,oy,pageWidth,pageHeight,
    project:(u,v)=>({x:ox+u*pageWidth,y:oy+v*pageHeight})
  };
}

// Extend the same paper-to-camera transform through the virtual perimeter.
// The corners can fall outside the sensor. Unsampled pixels stay transparent.
export function virtualCorners(frame,project) {
  const {width,height,ox,oy,pageWidth,pageHeight}=frame;
  return [[0,0],[width-1,0],[width-1,height-1],[0,height-1]].map(([x,y])=>
    project((x-ox)/pageWidth,(y-oy)/pageHeight));
}

export function drawPerimeter(ctx,field,project,visibility,pose,live=false,showTag=false) {
  const {width,height}=extendedGridSize(field);
  const outer=(x,y)=>x===0 || y===0 || x===width-1 || y===height-1;
  const at=(x,y)=>{
    const p=petoiPoint(field,x,y);
    return project(p.x,p.y);
  };
  const start=at(0,0),end=at(1,0);
  const unit=Math.hypot(end.x-start.x,end.y-start.y);
  ctx.save();
  ctx.lineWidth=unit*.032;
  ctx.strokeStyle=live?'#dde3ee':'#939eaf';
  ctx.setLineDash([unit*.09,unit*.055]);
  ctx.beginPath();
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const a=at(x,y);
    for(const [i,j] of [[x+1,y],[x,y+1]]) {
      if (i>=width || j>=height || !(outer(x,y)||outer(i,j))) continue;
      const b=at(i,j);
      ctx.moveTo(a.x,a.y);
      ctx.lineTo(b.x,b.y);
    }
  }
  if (showTag) {
    ctx.strokeStyle='rgba(255,255,255,.85)';
    ctx.lineWidth=unit*.055;
    ctx.stroke();
    ctx.strokeStyle='#66758b';
    ctx.lineWidth=unit*.024;
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  const font=Math.max(12,unit*(live ? .25 : .19));
  ctx.font='bold '+font+'px monospace';
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    if (!outer(x,y)) continue;
    const p=petoiPoint(field,x,y);
    const seen=visibility(p);
    if (live && !seen) continue;
    const active=pose?.position?.x===x && pose.position.y===y;
    const a=at(x,y);
    ctx.fillStyle=active?'#7341bb':seen?'#36465e':'#a9b3c2';
    ctx.strokeStyle='white';
    ctx.lineWidth=unit*.025;
    ctx.beginPath();
    if (showTag && active) {
      ctx.arc(a.x,a.y,unit*.29,0,Math.PI*2);
      ctx.stroke();
      ctx.strokeStyle=ctx.fillStyle;
      ctx.lineWidth=unit*.04;
      ctx.stroke();
      ctx.strokeStyle='white';
    } else {
      ctx.arc(a.x,a.y,unit*(active ? .18 : .078),0,Math.PI*2);
      ctx.fill();
      ctx.stroke();
    }
    const ty=a.y+unit*(showTag && active ? (y===0 ? .38 : -.38) : pose?.heading==='S' && active ? -.32 : .31);
    ctx.lineWidth=font*.28;
    const label=petoiLabel(field,{x,y});
    ctx.strokeText(label,a.x,ty);
    ctx.fillText(label,a.x,ty);
  }
  ctx.restore();
}
