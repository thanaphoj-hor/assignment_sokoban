import { extendedGridSize, petoiLabel, petoiPoint, fieldPosition, virtualFrame, virtualCorners, drawPerimeter } from './petoi-field.js?v=7';
import { instructions, motion, guideLines, cameraCheck, petoiInstruction, pocketbotSteps } from './instructions.js?v=4';
import { grayscale, printedTags, detectCaps, Tracks, layout } from './vision.js?v=6';
import { Detector } from './vendor/js-aruco3/src/detector.js';
import { Dictionary } from './vendor/js-aruco3/src/dictionary.js';
import dict4x4 from './vendor/js-aruco3/src/dictionaries/dict-4x4-50.js';

const dictionary = new Dictionary(dict4x4);
const detector = new Detector({dictionary});
const pocketbotIds = new Set([20, 21, 22]);
let mappedRobots = [];

// Use the backend serving this page, including when testing on a second port.
const staticPreview = location.protocol === 'file:' || ['5500', '8000'].includes(location.port);
const API = window.POCKETBOT_API || (staticPreview ? 'http://127.0.0.1:8765' : location.origin);
const $ = (id) => document.getElementById(id);
let fieldData = null;
let lastResult = null;
let playbackTimer = null;
let playbackState = null;
let inspectLive = false;
let liveMatch = null;
const matchHoldMs = 600;
let cameraPetoi = null;
let lastPetoi = null;
let playbackActions = [];
let playbackIndex = 0;
let playbackHistory = [];
let petoiActionSequence = [];
let petoiPosition = {x:0, y:0};
let petoiHeading = 'E';
let petoiTimer = null;
let petoiRoute = [];
let petoiEntryNode = null;
let petoiStatus = 'Petoi is waiting on the outer grid.';
let petoiCarryingCap = null;
let petoiRecoveryInProgress = false;
let petoiRecoveryPlan = null;
let petoiRecoveryToken = 0;
let cameraStream = null;
let cameraStarting = false;
let cameraRenderFrame = null;
let cameraView = 'live';
let lastGridRenderAt = 0;
let lastScanAt = 0;
let robotDetections = [];
let capDetections = [];
const capTracks = new Tracks();
const robotTracks = new Tracks();
let fieldCorners = [];
let fieldDetectedType = null;
let detectionCanvas = null;
let fieldTemplates = null;
let fieldTemplatePromise = null;

async function refreshCameraList() {
  const select = $('camera-device');
  if (!navigator.mediaDevices?.enumerateDevices) {
    $('camera-status').className = 'badge text-bg-warning';
    $('camera-status').textContent = 'Unavailable';
    $('camera-message').textContent = 'This browser does not support webcam access.';
    $('camera-start').disabled = true;
    return;
  }
  try {
    const selected = select.value;
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'videoinput');
    select.innerHTML = '<option value="">Default camera</option>' + devices.map((device, index) => `<option value="${device.deviceId}">${device.label || `Camera ${index + 1}`}</option>`).join('');
    if (devices.some(device => device.deviceId === selected)) select.value = selected;
    $('camera-start').disabled = !devices.length || cameraStarting;
    if (!cameraStream && devices.length && $('camera-status').textContent==='Disconnected')
      $('camera-message').textContent='Choose the reconnected webcam and start live view again.';
    if (!devices.length) $('camera-message').textContent = 'No webcam was found. Connect a camera and try again.';
  } catch (error) {
    $('camera-message').textContent = `Could not list cameras: ${error.message}`;
  }
}

async function startWebcam() {
  if(cameraStarting)return;
  if (!navigator.mediaDevices?.getUserMedia) {
    $('camera-message').textContent = 'Webcam access requires a supported browser on localhost or HTTPS.';
    return;
  }
  cameraStarting=true;
  $('camera-start').disabled=true;
  stopWebcam();
  try {
    const deviceId = $('camera-device').value;
    const video = deviceId ? {deviceId:{exact:deviceId},width:{ideal:1280},height:{ideal:720}} : {width:{ideal:1280},height:{ideal:720}};
    cameraStream = await navigator.mediaDevices.getUserMedia({video,audio:false});
    const element = $('field-camera');
    const stream=cameraStream;
    stream.getVideoTracks()[0].addEventListener('ended',()=>{
      if (cameraStream!==stream) return;
      stopWebcam();
      $('camera-status').textContent='Disconnected';
      $('camera-message').textContent='Webcam disconnected. Reconnect it and select it from the list.';
      refreshCameraList();
    }, {once:true});
    element.srcObject = stream;
    await element.play();
    setCameraView(cameraView);
    $('camera-placeholder').hidden = true;
    $('camera-capture').disabled = false;
    $('camera-stop').disabled = false;
    $('camera-status').className = 'badge text-bg-success';
    $('camera-status').textContent = 'Live';
    $('camera-message').textContent = 'Live view is ready. Capture a still image with the field and any visible caps.';
    if (cameraRenderFrame === null) cameraRenderFrame = requestAnimationFrame(cameraRenderLoop);
    await refreshCameraList();
  } catch (error) {
    cameraStream = null;
    $('camera-status').className = 'badge text-bg-danger';
    $('camera-status').textContent = 'Camera error';
    $('camera-message').textContent = error.name === 'NotAllowedError'
      ? 'Camera permission was denied. Allow camera access for localhost in the browser and try again.'
      : error.name === 'NotFoundError'
        ? 'The selected webcam is unavailable. Choose another camera.'
        : `Could not start webcam: ${error.message}`;
  } finally {
    cameraStarting=false;
    if($('camera-start'))$('camera-start').disabled=false;
  }
}

function stopWebcam() {
  if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
  cameraStream = null;
  if (cameraRenderFrame !== null) cancelAnimationFrame(cameraRenderFrame);
  cameraRenderFrame = null;
  const video = $('field-camera');
  if (video) video.srcObject = null;
  if ($('camera-placeholder')) $('camera-placeholder').hidden = false;
  if ($('camera-capture')) $('camera-capture').disabled = true;
  if ($('camera-stop')) $('camera-stop').disabled = true;
  if ($('camera-status')) {
    $('camera-status').className = 'badge text-bg-secondary';
    $('camera-status').textContent = 'Camera off';
  }
  clearFieldCorners();
  setCameraView(cameraView);
}

function usesGridCanvas() {
  return cameraView==='grid' || cameraView==='petoi';
}

function setCameraView(view) {
  cameraView=view;
  $('camera-placeholder').hidden=!!cameraStream || view==='petoi';
  $('field-camera').hidden=view!=='live';
  $('robot-live-overlay').hidden=view!=='live';
  $('field-live-only').hidden=view!=='field';
  $('field-live-grid').hidden=!usesGridCanvas();
  $('petoi-readout').hidden=view!=='petoi' && view!=='live';
  for (const mode of ['live','field','grid','petoi']) {
    const tab=$('camera-tab-'+mode);
    tab.className='btn btn-sm '+(mode===view?'btn-primary':'btn-outline-primary');
    tab.setAttribute('aria-selected',String(mode===view));
  }
  $('field-live-grid').setAttribute('aria-label',view==='petoi'?'Petoi virtual field with outer nodes':'Live webcam with field grid overlay');
  const mapped=fieldCorners.length===4;
  $('petoi-video-control').hidden=view!=='petoi' || !cameraStream || !mapped;
  $('field-cutout-status').textContent=!cameraStream && view==='petoi'
    ? 'Preview · Click an outer node to set the simulated Petoi start. Start the webcam to use a tag.'
    : !cameraStream ? 'Start live view first.'
    : !mapped ? (view==='live'?'Choose a field tab to mark the paper corners.':'Mark the A3 paper only, clockwise from the top left.')
    : view==='petoi' ? 'Place the Petoi tag on a dark outer node. Pale nodes are outside the camera view.'
    : view==='live' ? 'Outer nodes show where to place Petoi ID 10 beyond the paper.'
    : 'Field mapped. Clear corners to map again.';
  if (usesGridCanvas()) drawGridLiveFrame();
  else if (view==='field') drawFieldOnlyFrame();
  else drawLiveRobotOverlay();
}

async function loadFieldTemplates() {
  if(fieldTemplates) return fieldTemplates;
  if(fieldTemplatePromise) return fieldTemplatePromise;
  fieldTemplatePromise=Promise.all(['A3_3X4','A3_3X5'].map(async type=>{
    const image=new Image();
    image.src=`/assets/field-patterns/grid_map_${type==='A3_3X4'?'3x4':'3x5'}_A3.png`;
    await image.decode();
    const canvas=document.createElement('canvas');canvas.width=120;canvas.height=170;
    const context=canvas.getContext('2d',{willReadFrequently:true});context.drawImage(image,0,0,canvas.width,canvas.height);
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
    return {type,pixels};
  })).then(items=>{fieldTemplates=items;return items;}).catch(()=>null);
  return fieldTemplatePromise;
}

async function classifyField(video,corners) {
  const templates=await loadFieldTemplates();
  if(!templates||!cameraStream) return null;
  const sw=320,sh=Math.max(120,Math.round(sw*video.videoHeight/video.videoWidth));
  if(!detectionCanvas||detectionCanvas.width!==sw||detectionCanvas.height!==sh){detectionCanvas=document.createElement('canvas');detectionCanvas.width=sw;detectionCanvas.height=sh;}
  const sourceContext=detectionCanvas.getContext('2d',{willReadFrequently:true});sourceContext.drawImage(video,0,0,sw,sh);
  const source=sourceContext.getImageData(0,0,sw,sh).data;
  const points=corners.map(point=>({x:point.x*sw/video.videoWidth,y:point.y*sh/video.videoHeight}));
  const live=[];const outW=120,outH=170;
  const sampleTransform=projectiveTransform(points,outW,outH);
  if(!sampleTransform) return null;
  for(let y=0;y<outH;y++) for(let x=0;x<outW;x++) {
    const point=sampleTransform(x,y),px=Math.max(0,Math.min(sw-1,Math.round(point.x))),py=Math.max(0,Math.min(sh-1,Math.round(point.y)));
    const offset=(py*sw+px)*4;live.push((source[offset]+source[offset+1]+source[offset+2])/3<125?1:0);
  }
  let best=null;
  for(const template of templates){let error=0;for(let i=0;i<live.length;i++) error+=Math.abs(live[i]-(template.pixels[i*4]<128?1:0));const score=error/live.length;if(!best||score<best.score)best={type:template.type,score};}
  return best&&best.score<.32?best.type:null;
}

function pagePoint(field,node) {
  const {x,y}=guidePosition(field,node);
  return petoiPoint(field,x,y);
}

function guidePosition(field,node) {
  return node.startsWith('p') ? petoiPositionFromNode(field,node) : fieldNodeGridPosition(field,node);
}

function guideNode(field,pos) {
  return pos.x>=1 && pos.x<=field.columns && pos.y>=1 && pos.y<=field.rows
    ? nodeId((pos.y-1)*field.columns+pos.x-1) : petoiLabel(field,pos);
}

function nextInstruction(field) {
  if (!playbackState || playbackTimer || playbackState.field_id!==field.field_id) return null;
  if (petoiRoute.length && petoiRecoveryPlan)
    return petoiInstruction(guideNode(field,petoiPosition),petoiRoute[0]);
  return instructions(playbackState,playbackActions,playbackIndex,field.columns);
}

function renderInstructions(step) {
  $('hand-guide').hidden=!playbackState || !!playbackTimer;
  if ($('hand-guide').hidden) {
    liveMatch=null;
    return;
  }
  const extra=petoiEntryNode ? 0 : petoiActionSequence.length;
  const total=playbackActions.length+extra;
  const number=playbackIndex+extra-(petoiRecoveryPlan ? petoiRoute.length : 0)+1;
  $('hand-count').textContent=step ? `Next step · ${number} of ${total}` : 'Instructions complete';
  $('hand-title').textContent=step?.title || 'No more moves in this plan';
  $('hand-detail').textContent=step?.detail || 'Compare the caps on the field with the green goal outlines.';
  $('hand-back').disabled=!playbackHistory.length;
  $('hand-next').disabled=!step;
  $('hand-next').textContent=!step ? 'Finished' : number===total ? 'Done · Finish' : 'Done · Next';
  updateCameraCheck(step);
}

function updateCameraCheck(step) {
  if ($('hand-guide').hidden) return;
  const field=fieldData.fields.find(f=>f.field_id===playbackState.field_id);
  const ready=fieldCorners.length===4 && cameraStream?.active && field.field_id===$('field').value;
  let check={match:false,message:'Manual check'};
  if (ready) {
    const robots=robotDetections.filter(r=>robotTracks.confirmed(r.id)).map(r=>
      r.id===10 && r.position ? {...r,node:guideNode(field,r.position)} : r);
    const caps=capDetections.filter(c=>capTracks.confirmed(c.node));
    if (step) check=cameraCheck(step,robots,caps);
    else {
      const match=playbackState.goals.every(n=>caps.some(c=>c.node===n));
      check={match,message:match ? '✓ All goals filled' : 'Check goal positions'};
    }
  }
  const live=Boolean(step && ready && inspectLive);
  const automatic=live && $('auto-next').checked;
  $('auto-next-control').hidden=!live;
  $('hand-next').hidden=automatic;
  const action=petoiRecoveryPlan ? petoiRoute[0] : playbackActions[playbackIndex];
  if (!automatic || !check.match || !action) liveMatch=null;
  else {
    if (liveMatch?.action!==action) liveMatch={action,start:null};
    check.message=step.event ? '✓ Positions match · Advancing…' : '✓ Live match · Advancing…';
  }
  const status=$('hand-match');
  if (status.textContent!==check.message) status.textContent=check.message;
  status.className=check.match ? 'small text-success fw-semibold' : 'small text-secondary';
  $('hand-guide').classList.toggle('matched',check.match);
  $('board').classList.toggle('matched',check.match);
  $('hand-next').classList.toggle('btn-success',check.match);
  $('hand-next').classList.toggle('btn-danger',!check.match);
}

// Advance only on a fresh webcam observation, never on a redraw or timer.
function advanceOnMatch(video) {
  if (!liveMatch) return;
  if (video.paused || video.readyState<2 || video.currentTime===liveMatch.frame) {
    liveMatch.start=null;
    return;
  }
  const now=performance.now();
  liveMatch.frame=video.currentTime;
  if (liveMatch.start===null || now-liveMatch.last>matchHoldMs) liveMatch.start=now;
  liveMatch.last=now;
  if (now-liveMatch.start>=matchHoldMs) advanceInstruction();
}

function graphGuide(step,pos) {
  const lines=guideLines(step,node=>{
    const [x,y]=pos(node);
    return {x,y};
  },100);
  return lines.map(({points,preview,head})=>{
    const coords=points.map(p=>`${p.x},${p.y}`).join(' ');
    const style=preview ? (head ? 'guide-line preview-head' : 'guide-line preview') : 'guide-line';
    return `<g opacity="${preview ? .6 : 1}"><polyline class="${style} outline" points="${coords}"/><polyline class="${style}" points="${coords}"/></g>`;
  }).join('');
}

function drawCameraGuide(context,field,project) {
  const step=nextInstruction(field);
  if (!step) return;
  const point=node=>{
    const p=pagePoint(field,node);
    return project(p.x,p.y);
  };
  const here=pagePoint(field,step.from);
  const a=point(step.from), b=project(here.x+layout(field).dx,here.y);
  const spacing=Math.hypot(b.x-a.x,b.y-a.y);
  context.save();
  context.lineJoin=context.lineCap='round';
  for (const {points,preview,head} of guideLines(step,point,spacing)) {
    context.globalAlpha=preview ? .6 : 1;
    context.setLineDash(preview && !head ? [spacing*.07,spacing*.07] : []);
    context.beginPath();
    points.forEach(({x,y},i)=>i?context.lineTo(x,y):context.moveTo(x,y));
    context.strokeStyle='white';context.lineWidth=spacing*.08;context.stroke();
    context.strokeStyle=!preview && $('hand-guide').classList.contains('matched') ? '#168047' : '#e1122e';
    context.lineWidth=spacing*.05;context.stroke();
  }
  context.restore();
}

function drawCameraGoals(context,field,project,live=true) {
  if (!field || (live && fieldCorners.length!==4)) return;
  const {dx,dy}=layout(field);
  context.save();
  for (const node of new Set(parseNodes($('goals').value))) {
    if (!field.nodes.includes(node)) continue;
    const p=pagePoint(field,node);
    const at=(u,v)=>project(p.x+u*dx,p.y+v*dy);
    const center=at(0,0), right=at(.26,0);
    const r=Math.hypot(right.x-center.x,right.y-center.y);
    context.beginPath();
    for (let i=0;i<6;i++) {
      const a=i*Math.PI/3;
      const pt=at(.26*Math.cos(a),.26*Math.sin(a));
      if (i===0) context.moveTo(pt.x,pt.y); else context.lineTo(pt.x,pt.y);
    }
    context.closePath();
    context.strokeStyle='white';context.lineWidth=Math.max(4,r*.19);context.stroke();
    context.strokeStyle='#088449';context.lineWidth=Math.max(2,r*.11);context.stroke();
    const badge=at(p.x>.5?-.20:.20,p.y>.5?-.17:.17);
    context.fillStyle='#087743';context.beginPath();context.arc(badge.x,badge.y,r*.36,0,2*Math.PI);context.fill();
    context.fillStyle='white';context.font=`bold ${Math.round(r*.48)}px system-ui`;
    context.textAlign='center';context.textBaseline='middle';context.fillText('G',badge.x,badge.y);
  }
  context.restore();
  if (live) drawCameraGuide(context,field,project);
}

// Warp the manually selected quadrilateral into a rectangular field view.
// A projective transform is needed here: interpolation along four edges alone
// cannot correct perspective convergence in the live camera image.
function solveLinearSystem(matrix, values) {
  const n = values.length;
  const rows = matrix.map((row, i) => [...row, values[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const divisor = rows[col][col];
    if (Math.abs(divisor) < 1e-10) return null;
    for (let j = col; j <= n; j++) rows[col][j] /= divisor;
    for (let row = 0; row < n; row++) if (row !== col) {
      const factor = rows[row][col];
      for (let j = col; j <= n; j++) rows[row][j] -= factor * rows[col][j];
    }
  }
  return rows.map(row => row[n]);
}

function projectiveTransform(sourcePoints, width, height, from) {
  // Solve in normalized destination coordinates to keep the matrix well
  // conditioned for large webcam frames and tall portrait fields.
  const destination = from || [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
  const matrix = [], values = [];
  sourcePoints.forEach((point, i) => {
    const {x:u,y:v} = destination[i];
    matrix.push([u,v,1,0,0,0,-point.x*u,-point.x*v]); values.push(point.x);
    matrix.push([0,0,0,u,v,1,-point.y*u,-point.y*v]); values.push(point.y);
  });
  const h = solveLinearSystem(matrix, values);
  return h && ((x,y) => {
    const u=width>1?x/(width-1):0,v=height>1?y/(height-1):0;
    const denominator = h[6]*u + h[7]*v + 1;
    return {x:(h[0]*u+h[1]*v+h[2])/denominator,y:(h[3]*u+h[4]*v+h[5])/denominator};
  });
}

function rectifySelectedField(video, outputWidth, outputHeight, corners=fieldCorners) {
  const canvas = document.createElement('canvas');
  canvas.width = outputWidth; canvas.height = outputHeight;
  const context = canvas.getContext('2d', {willReadFrequently:true});
  const sourceCanvas = document.createElement('canvas');
  sourceCanvas.width = video.videoWidth || video.width; sourceCanvas.height = video.videoHeight || video.height;
  const sourceContext = sourceCanvas.getContext('2d', {willReadFrequently:true});
  sourceContext.drawImage(video, 0, 0);
  const source = sourceContext.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
  const output = context.createImageData(outputWidth, outputHeight);
  const transform = projectiveTransform(corners, outputWidth, outputHeight);
  if (!transform) return canvas;
  for (let y=0; y<outputHeight; y++) for (let x=0; x<outputWidth; x++) {
    const point = transform(x,y), sx=Math.round(point.x), sy=Math.round(point.y);
    if (sx<0 || sy<0 || sx>=source.width || sy>=source.height) continue;
    const from=(sy*source.width+sx)*4, to=(y*outputWidth+x)*4;
    output.data[to]=source.data[from]; output.data[to+1]=source.data[from+1]; output.data[to+2]=source.data[from+2]; output.data[to+3]=255;
  }
  context.putImageData(output, 0, 0);
  return canvas;
}

function drawFieldOnlyFrame() {
  const video=$('field-camera'),canvas=$('field-live-only');
  if(!cameraStream||!video.videoWidth||cameraView!=='field') return;
  const points=fieldCorners;
  if(points.length<4) {
    if(canvas.width!==video.videoWidth||canvas.height!==video.videoHeight){canvas.width=video.videoWidth;canvas.height=video.videoHeight;}
    const context=canvas.getContext('2d');context.clearRect(0,0,canvas.width,canvas.height);context.drawImage(video,0,0,canvas.width,canvas.height);
    if(points.length) {
      context.save();context.strokeStyle='#32a9ef';context.fillStyle='rgba(85,190,255,.28)';context.lineWidth=Math.max(3,canvas.width/400);
      context.beginPath();points.forEach((point,index)=>index?context.lineTo(point.x,point.y):context.moveTo(point.x,point.y));
      if(points.length>=3){context.closePath();context.fill();}context.stroke();
      points.forEach((point,index)=>{context.beginPath();context.arc(point.x,point.y,Math.max(8,canvas.width/100),0,Math.PI*2);context.fillStyle='#26a6ef';context.fill();context.fillStyle='#fff';context.font=`bold ${Math.max(14,canvas.width/45)}px sans-serif`;context.textAlign='center';context.textBaseline='middle';context.fillText(String(index+1),point.x,point.y);});
      context.restore();
    }
    $('field-cutout-status').textContent=`Click the paper corners clockwise: top-left, top-right, bottom-right, bottom-left (${points.length}/4).`;
    return;
  }
  const topWidth=Math.hypot(points[1].x-points[0].x,points[1].y-points[0].y);
  const bottomWidth=Math.hypot(points[2].x-points[3].x,points[2].y-points[3].y);
  const leftHeight=Math.hypot(points[3].x-points[0].x,points[3].y-points[0].y);
  const rightHeight=Math.hypot(points[2].x-points[1].x,points[2].y-points[1].y);
  const width=Math.max(1,Math.round((topWidth+bottomWidth)/2));
  const height=Math.max(1,Math.round((leftHeight+rightHeight)/2));
  if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
  const rectified=rectifySelectedField(video,width,height);
  const context=canvas.getContext('2d');context.clearRect(0,0,width,height);context.drawImage(rectified,0,0);
  const field=fieldData?.fields.find(item=>item.field_id===(fieldDetectedType||$('field').value));
  drawCameraGoals(context,field,(x,y)=>({x:x*width,y:y*height}));
  drawMarkerOverlay(context,width,height,robotDetections);
  drawCapDetectionOverlay(context,width,height,capDetections);
  const typeLabel=fieldDetectedType==='A3_3X4'?'3 × 4 A3':fieldDetectedType==='A3_3X5'?'3 × 5 A3':'Choose the field type at left';
  $('field-cutout-status').textContent=`Manual map complete · ${typeLabel}.`;
}

function drawRectifiedGridOverlay(context, width, height, field, live=true) {
  if (!field) return;
  const position = node => {
    const p=pagePoint(field,node);
    return {x:p.x*(width-1),y:p.y*(height-1)};
  };
  context.save();
  context.strokeStyle='rgba(0,220,255,.96)'; context.fillStyle='rgba(0,220,255,.96)';
  context.lineWidth=Math.max(2,width/500); context.font=`bold ${Math.max(12,width/65)}px sans-serif`;
  context.textAlign='center'; context.textBaseline='middle';
  for (const [a,b] of field.edges) {
    const p1=position(a),p2=position(b);
    context.beginPath();context.moveTo(p1.x,p1.y);context.lineTo(p2.x,p2.y);context.stroke();
  }
  for (const node of field.nodes) {
    const point=position(node);
    context.beginPath();context.arc(point.x,point.y,Math.max(5,width/100),0,Math.PI*2);context.fill();
    context.fillStyle='#102a43';context.fillText(node,point.x,point.y-Math.max(12,width/60));context.fillStyle='rgba(0,220,255,.96)';
  }
  drawCameraGoals(context,field,(x,y)=>({x:x*width,y:y*height}),live);
  if (live) {
    drawMarkerOverlay(context,width,height,robotDetections.filter(r=>r.id!==10 || r.node));
    drawCapDetectionOverlay(context,width,height,capDetections);
  }
  context.restore();
}

function drawCapDetectionOverlay(context,width,height,detections) {
  for(const [index,cap] of detections.entries()) {
    if(!cap.center)continue;
    const x=cap.center.x*(width-1),y=cap.center.y*(height-1);
    const radius=Math.max(10,(cap.radius/(cap.sourceWidth||width))*width);
    context.save();context.strokeStyle='#e11d48';context.fillStyle='rgba(255,255,255,.12)';context.lineWidth=Math.max(3,width/260);
    context.beginPath();context.arc(x,y,radius,0,Math.PI*2);context.fill();context.stroke();
    context.fillStyle='#be123c';context.font=`bold ${Math.max(12,width/60)}px system-ui`;context.textAlign='center';context.textBaseline='middle';
    context.fillText(`C${index+1}`,x,y-radius-Math.max(9,width/90));context.restore();
  }
}

function drawMarkerOverlay(context,width,height,detections) {
  for(const robot of detections) {
    const corners=robot.corners.map(point=>({x:point.x*(width-1),y:point.y*(height-1)}));
    context.save();context.strokeStyle='#f02d3a';context.fillStyle='#f02d3a';context.lineWidth=Math.max(3,width/320);
    context.beginPath();corners.forEach((point,index)=>index?context.lineTo(point.x,point.y):context.moveTo(point.x,point.y));context.closePath();context.stroke();
    const center={x:robot.center.x*(width-1),y:robot.center.y*(height-1)};
    const tip={x:robot.forward.x*(width-1),y:robot.forward.y*(height-1)};
    const r=Math.hypot(tip.x-center.x,tip.y-center.y);
    const size=Math.max(12,r*1.65);
    context.shadowColor='white';context.shadowBlur=3;
    drawCameraArrow(context,center,tip,size);
    context.font=`bold ${Math.max(12,r*.83)}px system-ui`;context.textAlign='center';
    context.textBaseline='middle';
    const label=(robot.id===10?'P10':robot.id)+' '+robot.heading;
    const ty=center.y+(robot.heading==='S'?-1:1)*(r+10);
    context.strokeStyle='white';context.lineWidth=3;
    context.strokeText(label,center.x,ty);context.fillText(label,center.x,ty);
    context.restore();
  }
}

function drawLiveRobotOverlay() {
  const video=$('field-camera'),canvas=$('robot-live-overlay');
  if(cameraView!=='live'||!cameraStream||!video.videoWidth)return;
  if(canvas.width!==video.videoWidth||canvas.height!==video.videoHeight){canvas.width=video.videoWidth;canvas.height=video.videoHeight;}
  const context=canvas.getContext('2d');context.clearRect(0,0,canvas.width,canvas.height);
  // Project the rectified detections back onto the uncut webcam frame.
  const project = fieldCorners.length === 4 && projectiveTransform(fieldCorners, 2, 2);
  const toVideo = point => {
    const {x, y} = project(point.x, point.y);
    return {x:x / canvas.width, y:y / canvas.height};
  };
  const markers = project ? robotDetections.map(robot => ({
    ...robot, center:toVideo(robot.center), forward:toVideo(robot.forward),
    corners:robot.corners.map(toVideo)
  })) : robotDetections;
  if (project) {
    const field=fieldData?.fields.find(f=>f.field_id===$('field').value);
    if (field) drawPerimeter(context,field,project,visibleOnCamera(video,project),robotDetections.find(r=>r.id===10),true);
    drawCameraGoals(context,field,project);
    const caps=capDetections.map(cap=>{
      const center=toVideo(cap.center);
      const edge=toVideo({x:cap.center.x+cap.radius/cap.sourceWidth,y:cap.center.y});
      return {...cap,center,radius:Math.abs(edge.x-center.x)*canvas.width,sourceWidth:canvas.width};
    });
    drawCapDetectionOverlay(context,canvas.width,canvas.height,caps);
  }
  drawMarkerOverlay(context,canvas.width,canvas.height,markers);
}

function drawCameraArrow(context, center, tip, size) {
  const angle=Math.atan2(tip.y-center.y,tip.x-center.x);
  const start={x:center.x+Math.cos(angle)*size*.15,y:center.y+Math.sin(angle)*size*.15};
  const end={x:center.x+Math.cos(angle)*size,y:center.y+Math.sin(angle)*size};
  context.save();context.strokeStyle='#f02d3a';context.fillStyle='#f02d3a';context.lineWidth=Math.max(3,size*.14);context.lineCap='round';
  context.beginPath();context.moveTo(start.x,start.y);context.lineTo(end.x,end.y);context.stroke();
  context.beginPath();context.moveTo(end.x,end.y);context.lineTo(end.x-Math.cos(angle-.55)*size*.55,end.y-Math.sin(angle-.55)*size*.55);context.lineTo(end.x-Math.cos(angle+.55)*size*.55,end.y-Math.sin(angle+.55)*size*.55);context.closePath();context.fill();context.restore();
}

function markerPose({id, corners, kind='ArUco'}, width, height, field) {
  // The detector returns clockwise corners starting at the decoded top left.
  const center = corners.reduce((sum, p) => ({x:sum.x+p.x/4, y:sum.y+p.y/4}), {x:0,y:0});
  const front = {x:(corners[0].x+corners[1].x)/2, y:(corners[0].y+corners[1].y)/2};
  const dx = front.x-center.x, dy = front.y-center.y;
  const heading = Math.abs(dx)>Math.abs(dy) ? (dx>0?'E':'W') : (dy>0?'S':'N');
  const scale = p => ({x:p.x/width, y:p.y/height});
  const position=field && fieldPosition(scale(center),field,id===10);
  const node=position && position.x>0 && position.x<=field.columns && position.y>0 && position.y<=field.rows
    ? nodeId((position.y-1)*field.columns+position.x-1) : null;
  return {id,kind,node,position,heading,
    center:scale(center), forward:scale(front), corners:corners.map(scale)};
}

function markerArtwork(id) {
  if (robotDetections.some(r=>r.id===id && r.kind==='Printed'))
    return `<image href="/assets/robot-tags/pocketbot-${id}.png" x="-12" y="-12" width="24" height="24"/>`;
  const bits = dictionary.bitsFor(id);
  const cells = bits.map((white, i) => white
    ? `<rect x="${1+i%4}" y="${1+Math.floor(i/4)}" width="1" height="1" fill="white"/>` : '').join('');
  return `<svg viewBox="0 0 6 6" x="-12" y="-12" width="24" height="24"><rect width="6" height="6" fill="black"/>${cells}</svg>`;
}

function updateRobotDetectionPanel(message='') {
  const status=$('robot-detection-status'),list=$('robot-detection-list');
  if(!status||!list)return;
  const capList=$('cap-detection-list');
  if(!cameraStream){status.className='badge text-bg-secondary';status.textContent='Waiting';list.textContent='Start the webcam to scan robot markers.';if(capList)capList.textContent='Bottle-cap detection is waiting for the webcam.';return;}
  if(!robotDetections.length){status.className='badge text-bg-light';status.textContent='Scanning';list.textContent=message||(fieldCorners.length===4?'Looking for robot IDs 20–22 in the mapped field…':'Looking for robot IDs 20–22 in live view…');}
  else {
  status.className=fieldCorners.length===4?'badge text-bg-success':'badge text-bg-primary';
  status.textContent=`${robotDetections.length} robot${robotDetections.length===1?'':'s'} found${fieldCorners.length===4?' · mapped':''}`;
  list.innerHTML = robotDetections.map(robot =>
    `<div class="camera-detection-row"><span class="fw-semibold">${robot.id===10?'Petoi':'Pocketbot'} ${robot.id}</span>
     <span>${robot.id===10 && robot.position ? petoiNodeLabel(fieldData.fields.find(f=>f.field_id===$('field').value),robot.position) : robot.node || 'Unmapped'}</span><span>${robot.heading}</span>
     <span class="text-secondary">${robot.kind==='Printed'?'Printed tag':'ArUco · DICT_4X4_50'}</span></div>`).join('');
  }
  if(capList)capList.textContent=capDetections.length
    ? `Bottle caps · ${capDetections.length} detected${fieldCorners.length===4?`: ${capDetections.map(cap=>cap.node).join(', ')}`:''}`
    : 'Bottle caps · none detected';
  if (capList && capDetections.length>4) capList.textContent+=' · Simulation only above 4 caps.';
}

function syncDetectionsToPlanner() {
  const poses = robotDetections.filter(robot => robot.node && robot.id!==10).map(({id,node,heading}) => ({id,node,heading}));
  let changed = JSON.stringify(poses) !== JSON.stringify(mappedRobots);
  mappedRobots = poses;
  const capsValue = capDetections.map(cap=>cap.node).join(', ');
  if ($('caps').value !== capsValue) { $('caps').value = capsValue; changed = true; }
  const field=fieldData?.fields.find(f=>f.field_id===$('field').value);
  if (!field) return;
  const petoi=robotDetections.find(r=>r.id===10 && r.position);
  if (petoi) lastPetoi={position:petoi.position,heading:petoi.heading};
  if (lastPetoi && !petoi && robotDetections.some(r=>r.id!==10 && r.position &&
    r.position.x===lastPetoi.position.x && r.position.y===lastPetoi.position.y)) lastPetoi=null;
  const observed=petoi || lastPetoi;
  const pos=observed?.position || petoiPositionFromNode(field,$('petoi-start-node').value) || {x:0,y:0};
  const heading=observed?.heading || 'E';
  const seen=robotDetections.some(r=>r.id===10);
  const location=petoiNodeLabel(field,pos);
  const status=petoi ? `Petoi 10 · ${location} · ${heading}`
    : lastPetoi ? `Petoi 10 · last seen at ${location} · ${heading} · check marker`
    : `Petoi 10 ${seen?'outside the virtual field':'not detected'} · simulated start ${location}`;
  const label=fieldCorners.length!==4 ? 'Map the A3 corners to locate Petoi.' : status;
  if ($('petoi-readout').textContent!==label) $('petoi-readout').textContent=label;
  $('petoi-readout').classList.toggle('text-success',Boolean(petoi));
  $('petoi-readout').classList.toggle('text-warning-emphasis',!petoi && !!lastPetoi);
  if (cameraPetoi?.status!==status) changed=true;
  cameraPetoi={pos,heading,status};
  if (!playbackState && !petoiRecoveryInProgress && !petoiRoute.length) {
    petoiStatus=status;
    petoiPosition=pos;
    petoiHeading=heading;
  }
  if (changed && (!playbackState || inspectLive)) drawBoard();
  else if (playbackState) updateCameraCheck(nextInstruction(field));
}

function scanField() {
  if (!cameraStream) return;
  const video=$('field-camera'),hasField=fieldCorners.length===4;
  const field=hasField?fieldData?.fields.find(item=>item.field_id===(fieldDetectedType||$('field').value)):null;
  if(!video.videoWidth)return;
  try {
    let width,height,source;
    if(hasField&&field) {
      const [tl,tr,br,bl]=fieldCorners;
      const edgeWidth=(Math.hypot(tr.x-tl.x,tr.y-tl.y)+Math.hypot(br.x-bl.x,br.y-bl.y))/2;
      const edgeHeight=(Math.hypot(bl.x-tl.x,bl.y-tl.y)+Math.hypot(br.x-tr.x,br.y-tr.y))/2;
      const scale=Math.min(1,640/Math.max(1,edgeWidth));
      width=Math.max(1,Math.round(edgeWidth*scale));height=Math.max(1,Math.round(edgeHeight*scale));
      source=rectifySelectedField(video,width,height);
    } else {
      width=Math.min(1280,video.videoWidth);height=Math.max(1,Math.round(video.videoHeight*width/video.videoWidth));
      source=document.createElement('canvas');source.width=width;source.height=height;
      source.getContext('2d').drawImage(video,0,0,width,height);
    }
    const image=source.getContext('2d').getImageData(0,0,width,height);
    const frame = grayscale(image);
    const markers = detector.detect(image);
    const candidates = [...markers.filter(m=>pocketbotIds.has(m.id) || m.id===10), ...printedTags(frame)];
    // Petoi may be one junction beyond the paper. Project its full-frame
    // marker back into the same coordinate system as the cropped Pocketbots.
    if (field && !candidates.some(m=>m.id===10)) {
      const full=document.createElement('canvas');
      full.width=Math.min(1280,video.videoWidth);
      const ratio=full.width/video.videoWidth;
      full.height=Math.round(video.videoHeight*ratio);
      const ctx=full.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(video,0,0,full.width,full.height);
      const fullImage=ctx.getImageData(0,0,full.width,full.height);
      const inverse=projectiveTransform([{x:0,y:0},{x:width,y:0},{x:width,y:height},{x:0,y:height}],2,2,fieldCorners);
      const outside=[...detector.detect(fullImage).filter(m=>m.id===10),...printedTags(grayscale(fullImage),true)];
      if (inverse) for (const tag of outside) {
        const corners=tag.corners.map(p=>inverse(p.x/ratio,p.y/ratio));
        const {center}=markerPose({...tag,corners},width,height,field);
        if (center.x>=0 && center.x<=1 && center.y>=0 && center.y<=1) continue;
        candidates.push({...tag,corners});
        break;
      }
    }
    const poses = candidates.map(marker=>markerPose(marker,width,height,field));
    const pocketbotNodes=new Set(poses.filter(r=>r.id!==10 && r.node).map(r=>r.node));
    const unique=poses.filter(r=>r.id!==10 || !pocketbotNodes.has(r.node));
    robotDetections = robotTracks.update(unique, r=>r.id, r=>JSON.stringify([r.position,r.heading]))
      .filter(r=>r.id!==10 || !pocketbotNodes.has(r.node))
      .sort((a,b)=>a.id-b.id);
    const occupied = new Set(robotDetections.map(robot=>robot.node));
    const caps = field ? detectCaps(frame,field,occupied,capDetections) : [];
    capDetections = capTracks.update(caps, c=>c.node, c=>c.node)
      .filter(c=>!occupied.has(c.node)).sort((a,b)=>a.node.localeCompare(b.node));
    syncDetectionsToPlanner();
    advanceOnMatch(video);
    const otherIds = markers.filter(m => m.id!==10 && !pocketbotIds.has(m.id)).map(m => m.id);
    updateRobotDetectionPanel(otherIds.length ? `ArUco IDs ${otherIds.join(', ')} detected. Expected 10 or 20–22.` : '');
  } catch(error) {
    clearDetections();
    updateRobotDetectionPanel(`Camera detection error: ${error.message}`);
  }
}

function clearDetections() {
  liveMatch=null;
  lastPetoi=null;
  robotDetections = [];
  capDetections = [];
  robotTracks.clear();
  capTracks.clear();
  syncDetectionsToPlanner();
}

function visibleOnCamera(video,project) {
  return point=>{
    const {x,y}=project(point.x,point.y);
    return x>=0 && y>=0 && x<video.videoWidth && y<video.videoHeight;
  };
}

function drawVirtualField(video,canvas,field) {
  const frame=virtualFrame(field);
  const project=video && projectiveTransform(fieldCorners,2,2);
  if (video && !project) return;
  if (canvas.width!==frame.width || canvas.height!==frame.height) {
    canvas.width=frame.width;
    canvas.height=frame.height;
  }
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#eff3f8';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  const current=robotDetections.find(r=>r.id===10 && r.position);
  const tag=current || lastPetoi || {position:petoiPosition,heading:petoiHeading};
  const surroundings=video && $('petoi-video').checked;
  const width=Math.round(frame.pageWidth), height=Math.round(frame.pageHeight);
  if (surroundings) {
    const corners=virtualCorners(frame,project);
    ctx.drawImage(rectifySelectedField(video,frame.width,frame.height,corners),0,0);
  } else if (video) {
    ctx.drawImage(rectifySelectedField(video,width,height),frame.ox,frame.oy);
  } else {
    ctx.fillStyle='white';
    ctx.fillRect(frame.ox,frame.oy,width,height);
    $('petoi-readout').textContent='Simulated Petoi · '+petoiNodeLabel(field,tag.position);
  }
  drawPerimeter(ctx,field,frame.project,video ? visibleOnCamera(video,project) : ()=>true,tag,false,!!surroundings);
  ctx.save();
  ctx.translate(frame.ox,frame.oy);
  drawRectifiedGridOverlay(ctx,width,height,field,!!video);
  if (surroundings && current && !current.node) {
    // Draw the marker at its measured position, even between grid nodes.
    drawMarkerOverlay(ctx,width,height,[current]);
  }
  ctx.restore();
  if (surroundings && current) return;
  if (tag?.position && (tag.position.x===0 || tag.position.y===0 ||
      tag.position.x===field.columns+1 || tag.position.y===field.rows+1)) {
    const {x,y}=tag.position;
    const center=petoiPoint(field,x,y);
    const pixel=frame.project(center.x,center.y);
    const [dx,dy]={N:[0,-1],E:[1,0],S:[0,1],W:[-1,0]}[tag.heading];
    ctx.fillStyle='white';
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    ctx.font='bold 20px system-ui';
    ctx.fillText(current || !lastPetoi?'P':'?',pixel.x,pixel.y);
    if (!current && lastPetoi) return;
    const start={x:pixel.x+dx*22,y:pixel.y+dy*22};
    drawCameraArrow(ctx,start,{x:start.x+dx,y:start.y+dy},26);
  }
}

function drawGridLiveFrame() {
  const video=$('field-camera'),canvas=$('field-live-grid');
  const field=fieldData?.fields.find(item=>item.field_id===(fieldDetectedType||$('field').value));
  if (cameraView==='petoi' && !cameraStream && field) return drawVirtualField(null,canvas,field);
  if (!cameraStream || !video.videoWidth || !usesGridCanvas()) return;
  if(fieldCorners.length<4) {
    if(canvas.width!==video.videoWidth||canvas.height!==video.videoHeight){canvas.width=video.videoWidth;canvas.height=video.videoHeight;}
    const context=canvas.getContext('2d');context.clearRect(0,0,canvas.width,canvas.height);context.drawImage(video,0,0,canvas.width,canvas.height);
    context.save();context.strokeStyle='#32a9ef';context.fillStyle='rgba(85,190,255,.28)';context.lineWidth=Math.max(3,canvas.width/400);
    context.beginPath();fieldCorners.forEach((point,index)=>index?context.lineTo(point.x,point.y):context.moveTo(point.x,point.y));
    if(fieldCorners.length>=3){context.closePath();context.fill();}context.stroke();context.restore();
    return;
  }
  if (cameraView==='petoi' && field) {
    drawVirtualField(video,canvas,field);
    return;
  }
  const [tl,tr,br,bl]=fieldCorners;
  const edgeWidth=(Math.hypot(tr.x-tl.x,tr.y-tl.y)+Math.hypot(br.x-bl.x,br.y-bl.y))/2;
  const edgeHeight=(Math.hypot(bl.x-tl.x,bl.y-tl.y)+Math.hypot(br.x-tr.x,br.y-tr.y))/2;
  const scale=Math.min(1,850/Math.max(1,edgeWidth));
  const width=Math.max(1,Math.round(edgeWidth*scale)),height=Math.max(1,Math.round(edgeHeight*scale));
  if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
  const context=canvas.getContext('2d');context.clearRect(0,0,width,height);
  context.drawImage(rectifySelectedField(video,width,height),0,0);
  drawRectifiedGridOverlay(context,width,height,field);
}

function cameraRenderLoop() {
  if (!cameraStream) { cameraRenderFrame = null; return; }
  const now=performance.now();
  if(now-lastScanAt>=200){lastScanAt=now;scanField();}
  if (usesGridCanvas()) {
    if(now-lastGridRenderAt>=80){drawGridLiveFrame();lastGridRenderAt=now;}
  } else if(cameraView==='field') drawFieldOnlyFrame();
  else drawLiveRobotOverlay();
  cameraRenderFrame = requestAnimationFrame(cameraRenderLoop);
}

function markFieldCorner(event) {
  if (cameraView==='live' || (!cameraStream && cameraView!=='petoi') || fieldCorners.length >= 4) return;
  const canvas = usesGridCanvas() ? $('field-live-grid') : $('field-live-only');
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width/canvas.width,rect.height/canvas.height);
  const renderedWidth=canvas.width*scale,renderedHeight=canvas.height*scale;
  const offsetX=(rect.width-renderedWidth)/2,offsetY=(rect.height-renderedHeight)/2;
  const localX=Math.max(0,Math.min(renderedWidth,event.clientX-rect.left-offsetX));
  const localY=Math.max(0,Math.min(renderedHeight,event.clientY-rect.top-offsetY));
  if (!cameraStream) {
    const field=fieldData?.fields.find(f=>f.field_id===$('field').value);
    if (!field) return;
    const {width,height}=extendedGridSize(field);
    const x=Math.floor(localX*width/renderedWidth),y=Math.floor(localY*height/renderedHeight);
    if (x>=width || y>=height || (x>0 && y>0 && x<width-1 && y<height-1)) return;
    $('petoi-start-node').value=petoiLabel(field,{x,y});
    $('petoi-start-node').dispatchEvent(new Event('change'));
    return;
  }
  fieldCorners.push({x:localX/scale,y:localY/scale});
  $('field-corners-clear').disabled = false;
  $('field-cutout-status').textContent = fieldCorners.length < 4
    ? `Corner ${fieldCorners.length} marked. Blue highlights the selected area (${fieldCorners.length}/4).`
    : 'Four corners marked. Cutting background and mapping the grid…';
  if (usesGridCanvas()) drawGridLiveFrame(); else drawFieldOnlyFrame();
  if (fieldCorners.length===4) {
    clearDetections();
    resetAll();
    const selection = fieldCorners;
    classifyField($('field-camera'),selection).then(type=>{
      if (fieldCorners!==selection || !type) return;
      fieldDetectedType=type;
      if ($('field').value!==type) {
        $('field').value=type;
        clearDetections();
        drawBoard();
      }
      setCameraView(cameraView);
    });
  }
  updateRobotDetectionPanel();
}

function clearFieldCorners() {
  fieldCorners = [];
  fieldDetectedType = null;
  clearDetections();
  $('field-corners-clear').disabled = true;
  $('field-cutout-status').textContent = 'Click the paper corners clockwise: top-left, top-right, bottom-right, bottom-left.';
  if (usesGridCanvas()) drawGridLiveFrame(); else drawFieldOnlyFrame();
  if (inspectLive) inspectLive=false;
  drawBoard();
  updateRobotDetectionPanel();
}

function createGridFromCapture() {
  if (fieldCorners.length !== 4) {
    $('camera-message').textContent = 'Mark all four field corners first, then create the rectified grid image.';
    return;
  }
  const source=$('field-capture'),result=$('field-capture-grid');
  const topWidth=Math.hypot(fieldCorners[1].x-fieldCorners[0].x,fieldCorners[1].y-fieldCorners[0].y);
  const bottomWidth=Math.hypot(fieldCorners[2].x-fieldCorners[3].x,fieldCorners[2].y-fieldCorners[3].y);
  const leftHeight=Math.hypot(fieldCorners[3].x-fieldCorners[0].x,fieldCorners[3].y-fieldCorners[0].y);
  const rightHeight=Math.hypot(fieldCorners[2].x-fieldCorners[1].x,fieldCorners[2].y-fieldCorners[1].y);
  const width=Math.max(1,Math.round((topWidth+bottomWidth)/2)),height=Math.max(1,Math.round((leftHeight+rightHeight)/2));
  result.width=width;result.height=height;
  const context=result.getContext('2d');context.drawImage(rectifySelectedField(source,width,height),0,0);
  const field=fieldData?.fields.find(item=>item.field_id===(fieldDetectedType||$('field').value));
  if (field) drawRectifiedGridOverlay(context,width,height,field,false);
  $('capture-grid-result').hidden=false;
  $('camera-message').textContent='Created a perspective-corrected field image with the grid overlaid.';
}

function captureField() {
  const video = $('field-camera');
  if (!cameraStream || !video.videoWidth || !video.videoHeight) {
    $('camera-message').textContent = 'Wait for the live image to appear before capturing.';
    return;
  }
  const canvas = $('field-capture');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext('2d');
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  $('capture-preview').hidden = false;
  $('capture-time').textContent = `Field capture · ${new Date().toLocaleString()}`;
  $('camera-message').textContent = `Captured ${canvas.width} × ${canvas.height} pixels with visible caps. The still image stays in this page and is not uploaded.`;
}

function nodeId(index) { return `n${String(index).padStart(2, '0')}`; }
function parseNodes(value) { return value.split(',').map(x => x.trim()).filter(Boolean); }


function petoiPositionFromNode(field, value) {
  const size = extendedGridSize(field);
  const match = /^p(\d{1,2})$/i.exec(value.trim());
  const index = match ? Number(match[1]) - 1 : -1;
  if (index < 0 || index >= size.width * size.height) return null;
  return {x:index % size.width, y:Math.floor(index / size.width)};
}

function petoiNodeLabel(field, position=petoiPosition) {
  return petoiLabel(field,position);
}

function fieldNodeGridPosition(field, node) {
  const index = Number(node.slice(1));
  return {x:(index % field.columns) + 1, y:Math.floor(index / field.columns) + 1};
}

function nextPetoiCapNode(field) {
  const caps = parseNodes($('caps').value);
  const robots = requestBody().robots;
  const boundary = field.nodes.filter(node => Math.floor(Number(node.slice(1)) / field.columns) === field.rows - 1);
  return boundary.find(node => !caps.includes(node) && !robots.some(robot => robot.node === node)) || null;
}

function perimeterPath(field, target, start=petoiPosition, blocked=new Set()) {
  const size = extendedGridSize(field);
  const maxX = size.width - 1, maxY = size.height - 1;
  const key = p => `${p.x},${p.y}`;
  const queue = [{...start}];
  const previous = new Map([[key(start), null]]);
  let end = null;
  while (queue.length) {
    const p = queue.shift();
    if (p.x === target.x && p.y === target.y) { end = p; break; }
    for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const next = {x:p.x+dx,y:p.y+dy};
      if (next.x < 0 || next.y < 0 || next.x > maxX || next.y > maxY || previous.has(key(next))) continue;
      if (blocked.has(key(next))) continue;
      previous.set(key(next), p);
      queue.push(next);
    }
  }
  if (!end) return [];
  const path = [];
  for (let p=end; p && key(p)!==key(start); p=previous.get(key(p))) path.push(p);
  return path.reverse();
}

function startPetoiDelivery() {
  if (petoiTimer || petoiRoute.length) return;
  const field = fieldData?.fields.find(item => item.field_id === $('field').value);
  if (!field || Number($('remaining').value) <= 0) { drawBoard(); return; }
  const caps = parseNodes($('caps').value);
  if (caps.length >= 4) { petoiStatus = 'Petoi paused: four caps are already on the field.'; drawBoard(); return; }
  const node = nextPetoiCapNode(field);
  if (!node) { petoiStatus = 'Petoi paused: no free entry node remains on the field edge.'; drawBoard(); return; }
  const entry = fieldNodeGridPosition(field, node);
  const outside = {x:field.columns + 1, y:entry.y};
  petoiEntryNode = node;
  petoiCarryingCap = 'waiting-cap';
  petoiRoute = [...perimeterPath(field, outside), entry, outside];
  petoiActionSequence = petoiRoute.map(step => `move to ${petoiNodeLabel(field, step)}`);
  $('result').innerHTML = `<div class="small fw-semibold mb-2">Action sequence</div><ol class="small ps-4">${petoiActionSequence.map((action,i)=>`<li class="petoi-action">Action ${i+1}: Petoi · ${action}</li>`).join('')}${playbackActions.slice(playbackIndex).map((action,i)=>`<li>Action ${petoiActionSequence.length+i+1}: Pocketbot ${action.robot_id} · ${action.action}${action.pushed_cap ? ' · cap push' : ''}</li>`).join('')}</ol>`;
  petoiStatus = `Petoi walking to deliver a cap at ${node}.`;
  drawBoard();
}

function finishPetoiRoute() {
  if (petoiTimer) clearInterval(petoiTimer);
  petoiTimer = null;
  if (petoiRecoveryInProgress && petoiRecoveryPlan) {
    const recoveredPlan = petoiRecoveryPlan.result;
    petoiRecoveryInProgress = false;
    petoiRecoveryPlan = null;
    petoiEntryNode = null;
    petoiStatus = 'Petoi finished recovery and is waiting at its final node. Pocketbot is continuing.';
    drawBoard();
    showResult(recoveredPlan, false, playbackState);
    return;
  }
  if (petoiEntryNode) {
    petoiEntryNode = null;
    petoiCarryingCap = null;
  }
  petoiStatus = Number($('remaining').value) > 0 && parseNodes($('caps').value).length >= 4
    ? 'Petoi is waiting: four caps are on the field.'
    : Number($('remaining').value) > 0
      ? 'Petoi is ready to continue. Press Play or Step.'
      : `Petoi finished at ${fieldData ? petoiNodeLabel(fieldData.fields.find(item => item.field_id === $('field').value)) : 'its final node'}.`;
  drawBoard();
}

function advancePetoi() {
  if (!petoiRoute.length) { finishPetoiRoute(); return; }
  const field = fieldData?.fields.find(item => item.field_id === $('field').value);
  const previousPosition = petoiPosition;
  const next = petoiRoute.shift();
  petoiPosition = {x:next.x,y:next.y};
  const headingByDelta = {'0,-1':'N','1,0':'E','0,1':'S','-1,0':'W'};
  petoiHeading = next.heading || headingByDelta[`${petoiPosition.x-previousPosition.x},${petoiPosition.y-previousPosition.y}`] || petoiHeading;
  if (next.capFrom && petoiRecoveryPlan) {
    const cap=playbackState.active_caps.find(c=>c.track_id===petoiRecoveryPlan.capId);
    if (cap) cap.node=next.capTo;
  }
  if (next.event === 'pick' && petoiRecoveryPlan) {
    petoiCarryingCap = petoiRecoveryPlan.capId;
    petoiStatus = `Petoi picked up the cap at ${petoiRecoveryPlan.source}; carrying it to ${petoiRecoveryPlan.destination}.`;
  }
  if (next.event === 'drop' && petoiRecoveryPlan) {
    const caps = playbackState.active_caps;
    const cap = caps.find(item => item.track_id === petoiRecoveryPlan.capId);
    if (cap) cap.node = petoiRecoveryPlan.destination;

    petoiCarryingCap = null;
    petoiStatus = `Petoi placed the cap at ${petoiRecoveryPlan.destination}; Pocketbot will plan from here.`;
  }
  if (petoiEntryNode && field && petoiPosition.x === field.columns && petoiPosition.y === fieldNodeGridPosition(field, petoiEntryNode).y) {
    const currentCaps = parseNodes($('caps').value);
    const currentGoals = parseNodes($('goals').value);
    const nextGoal = field.goals.find(goal => !currentGoals.includes(goal)) || field.nodes.find(goal => !currentGoals.includes(goal));
    $('caps').value = [...currentCaps, petoiEntryNode].join(',');
    if (nextGoal) $('goals').value = [...currentGoals, nextGoal].join(',');
    $('remaining').value = Math.max(0, Number($('remaining').value) - 1);
    petoiCarryingCap = null;
    $('result-badge').className = 'badge text-bg-light';
    $('result-badge').textContent = 'Ready';
    $('result').innerHTML = '<p class="text-secondary mb-0">Petoi delivered a cap. Press Play or Step to continue with another waiting cap.</p>';
    petoiStatus = `Petoi placed a cap at ${petoiEntryNode}; walking back on the gray grid.`;
  }
  drawBoard();
  if (!petoiRoute.length) finishPetoiRoute();
}

function playPetoi() {
  if (petoiTimer) return;
  if (!petoiRoute.length && Number($('remaining').value) > 0 && !petoiRecoveryInProgress) {
    startPetoiDelivery();
    return;
  }
  if (!petoiRoute.length) { petoiStatus = 'Petoi has no queued action.'; drawBoard(); return; }
  petoiStatus = 'Petoi is moving.';
  drawBoard();
  petoiTimer = setInterval(advancePetoi, 500);
}

function stepPetoi() {
  if (petoiTimer) clearInterval(petoiTimer);
  petoiTimer = null;
  if (!petoiRoute.length && Number($('remaining').value) > 0 && !petoiRecoveryInProgress) {
    startPetoiDelivery();
    if (petoiTimer) clearInterval(petoiTimer);
    petoiTimer = null;
  }
  if (petoiRoute.length) advancePetoi();
}

function resetPetoi() {
  petoiRecoveryToken += 1;
  if (petoiTimer) clearInterval(petoiTimer);
  petoiTimer = null;
  petoiRoute = [];
  petoiEntryNode = null;
  petoiCarryingCap = null;
  petoiRecoveryInProgress = false;
  petoiRecoveryPlan = null;
  const field = fieldData?.fields.find(item => item.field_id === $('field').value);
  petoiPosition = field ? petoiPositionFromNode(field, $('petoi-start-node').value) || {x:0,y:0} : {x:0,y:0};
  petoiHeading = 'E';
  petoiStatus = `Petoi reset to ${field ? petoiNodeLabel(field) : 'p01'}.`;
  drawBoard();
}

function recoveryRoute(field,sourceNode,targetNode,occupied) {
  const source=fieldNodeGridPosition(field,sourceNode);
  const target=fieldNodeGridPosition(field,targetNode);
  const blocked=new Set([...occupied].map(node=>{
    const {x,y}=fieldNodeGridPosition(field,node);
    return `${x},${y}`;
  }));
  // Keep the body one node behind the gripper. Both must have a clear
  // path, and the marker must never cover the cap during camera checks.
  const key=p=>`${p.x},${p.y}`;
  const outer=p=>p.x===0 || p.y===0 || p.x===field.columns+1 || p.y===field.rows+1;
  const routes=[];
  const inside=field.nodes.map(n=>key(fieldNodeGridPosition(field,n)));
  for (const [dx,dy,heading] of [[1,0,'W'],[-1,0,'E'],[0,1,'N'],[0,-1,'S']]) {
    const body=p=>({x:p.x+dx,y:p.y+dy});
    const pickup=body(source), drop=body(target);
    if (blocked.has(key(pickup)) || blocked.has(key(drop))) continue;
    const approach=outer(pickup) && outer(petoiPosition)
      ? perimeterPath(field,pickup,petoiPosition,new Set(inside))
      : perimeterPath(field,pickup,petoiPosition,new Set([...blocked,key(source)]));
    if (!approach.length && key(pickup)!==key(petoiPosition)) continue;
    const obstacles=new Set(blocked);
    for (let x=0;x<=field.columns+1;x++) for (let y=0;y<=field.rows+1;y++) {
      if (outer({x,y}) || blocked.has(key(body({x,y})))) obstacles.add(key({x,y}));
    }
    const carry=perimeterPath(field,target,source,obstacles);
    if (!carry.length) continue;
    const exits=[{x:0,y:drop.y},{x:field.columns+1,y:drop.y},
      {x:drop.x,y:0},{x:drop.x,y:field.rows+1}];
    const exit=outer(drop) ? [] : exits.map(p=>perimeterPath(field,p,drop,new Set([...blocked,key(target)])))
      .filter(path=>path.length).sort((a,b)=>a.length-b.length)[0];
    if (!exit) continue;
    const route=[...approach,{...pickup,event:'pick',heading,capTo:sourceNode},
      ...carry.map((p,i)=>({...body(p),heading,capFrom:guideNode(field,carry[i-1] || source),capTo:guideNode(field,p)})),
      {...drop,event:'drop',heading,capTo:targetNode},...exit];
    routes.push(route);
  }
  // Prefer the outer lane when two routes have similar lengths.
  const score=route=>route.length+route.filter(p=>!outer(p)).length;
  const route=routes.sort((a,b)=>score(a)-score(b))[0];
  if (!route) return null;
  return route.map((p,i)=>{
    const prev=route[i-1] || petoiPosition;
    const direction=p.x!==prev.x ? (p.x>prev.x?'E':'W') : (p.y>prev.y?'S':'N');
    return {...p,node:guideNode(field,p),heading:p.heading || direction};
  });
}

async function startPetoiRecovery(originalResult,body) {
  if (petoiRecoveryInProgress) return;
  const recoveryToken = ++petoiRecoveryToken;
  petoiRecoveryInProgress = true;
  if (petoiTimer) clearInterval(petoiTimer);
  petoiTimer = null;
  petoiRoute = [];
  petoiEntryNode = null;
  petoiCarryingCap = null;
  const field = fieldData?.fields.find(item => item.field_id === $('field').value);
  if (!field) { petoiRecoveryInProgress = false; showResult(originalResult, false); return; }
  petoiStatus = 'Pocketbot has no route. Petoi is checking cap pickup and placement options.';
  $('result-badge').className = 'badge text-bg-info';
  $('result-badge').textContent = 'Petoi recovery';
  $('result').innerHTML = '<p class="text-secondary mb-0">Petoi is searching for a cap placement that Pocketbot can continue from.</p>';
  drawBoard();

  const goalNeighbors = field.edges.flatMap(([a,b]) => body.goals.includes(a) ? [b] : body.goals.includes(b) ? [a] : []);
  const freeGoals=body.goals.filter(n=>!body.active_caps.some(cap=>cap.node===n));
  const trapped=originalResult.trapped || [];
  const movable=body.active_caps.filter(c=>!trapped.length || trapped.includes(c.node));
  const distance=(a,b)=>{
    const p=fieldNodeGridPosition(field,a),q=fieldNodeGridPosition(field,b);
    return Math.abs(p.x-q.x)+Math.abs(p.y-q.y);
  };
  const robotNodes = new Set(body.robots.map(robot => robot.node));
  let selected = null;
  for (const cap of movable) {
    const targets=[...freeGoals].sort((a,b)=>distance(a,cap.node)-distance(b,cap.node));
    const orderedNodes=[...new Set([...targets,...goalNeighbors,...field.nodes])];
    const occupiedByOtherCaps = new Set(body.active_caps.filter(item => item.track_id !== cap.track_id).map(item => item.node));
    for (const destination of orderedNodes) {
      if (destination === cap.node || robotNodes.has(destination) || occupiedByOtherCaps.has(destination)) continue;
      const route=recoveryRoute(field,cap.node,destination,new Set([...robotNodes,...occupiedByOtherCaps]));
      if (!route) continue;
      const candidate = {...body, run_id:`${body.run_id}-petoi`, active_caps:body.active_caps.map(item => item.track_id === cap.track_id ? {...item,node:destination} : {...item})};
      try {
        const result = await api('/api/v2/plan', {method:'POST', body:JSON.stringify(candidate)});
        if (recoveryToken !== petoiRecoveryToken) return;
        if (result.status === 'planned') { selected = {capId:cap.track_id, source:cap.node, destination, result, route}; break; }
      } catch (_) { if (recoveryToken !== petoiRecoveryToken) return; }
    }
    if (selected) break;
  }
  if (recoveryToken !== petoiRecoveryToken) return;
  if (!selected) {
    petoiRecoveryInProgress = false;
    petoiStatus = 'Petoi checked every free field node for a single-cap move, but Pocketbot still has no valid plan. The current setup may need more than one cap repositioned.';
    drawBoard();
    showResult(originalResult, false);
    return;
  }

  playbackState=body;
  petoiRoute=selected.route;
  playbackActions=selected.result.robot_plans;
  playbackIndex=0;
  petoiActionSequence = petoiRoute.map((step,i) => {
    const from=i ? petoiRoute[i-1].node : guideNode(field,petoiPosition);
    const guide=petoiInstruction(from,step);
    return guide.title + (step.capFrom ? ` · cap ${step.capFrom} → ${step.capTo}` : '');
  });
  petoiRecoveryPlan = selected;
  petoiStatus = `Petoi 10 · Recover cap ${selected.source} → ${selected.destination} before Pocketbots start.`;
  showResult(selected.result,false,body);
  drawBoard();
}

function requestBody() {
  const robots = mappedRobots.map(robot => ({...robot, confidence:1}));
  const caps = parseNodes($('caps').value).map((node, i) => ({track_id: `cap-${i + 1}`, node, confidence: 1}));
  return {schema_version:2, run_id:`web-${Date.now()}`, field_id:$('field').value, field_revision:1,
    robots, active_caps:caps, simulation_only:true, goals:parseNodes($('goals').value),
    remaining_caps:Number($('remaining').value), phase_id:1, recovery_state:'clear', algorithm:$('algorithm').value};
}

function drawBoard() {
  if (!fieldData) return;
  if (cameraView==='petoi' && !cameraStream) drawGridLiveFrame();
  const field = fieldData.fields.find(f => f.field_id === $('field').value);
  const image = field.rows === 5 ? 'grid_map_3x4_A3.png' : 'grid_map_3x5_A3.png';
  const step=nextInstruction(field);
  renderInstructions(step);
  const simulation=playbackState && !inspectLive;
  const state=simulation ? playbackState : requestBody();
  const robots=state.robots;
  const displayPetoi=inspectLive && cameraPetoi ? cameraPetoi : {pos:petoiPosition,heading:petoiHeading,status:petoiStatus};
  const completed=state.active_caps.filter(c=>state.goals.includes(c.node) && (!simulation || c.track_id!==petoiCarryingCap)).length;
  const mode=simulation ? 'Simulation' : fieldCorners.length===4 ? 'Live field' : 'Waiting for field mapping';
  $('board-source').textContent=`${mode} · ${state.active_caps.length} caps · ${completed}/${state.goals.length} goals filled`;
  $('board-switch').hidden=!playbackState || fieldCorners.length!==4;
  $('board-switch').textContent=inspectLive?'Show simulation':'Show live field';
  const arrows = {N:'↑', E:'→', S:'↓', W:'←'};
  const headingList = robots.map(robot => `<span class="robot-heading-indicator"><span class="heading-arrow" aria-hidden="true">${arrows[robot.heading] || '↑'}</span> Pocketbot ${robot.id} · ${robot.node} · ${robot.heading}</span>`).join('');
  const gridWidth = field.columns + 2, gridHeight = field.rows + 2;
  $('petoi-start-help').textContent = `Expanded grid nodes: p01–p${String(gridWidth*gridHeight).padStart(2,'0')}.`;
  const width = gridWidth * 100, height = gridHeight * 100;
  const pos = node => {
    const {x,y}=guidePosition(field,node);
    return [50+x*100,50+y*100];
  };
  const outerEdges = [];
  for (let y=0; y<gridHeight; y++) for (let x=0; x<gridWidth-1; x++) outerEdges.push(`<line class="outer-edge" x1="${50+x*100}" y1="${50+y*100}" x2="${50+(x+1)*100}" y2="${50+y*100}"/>`);
  for (let x=0; x<gridWidth; x++) for (let y=0; y<gridHeight-1; y++) outerEdges.push(`<line class="outer-edge" x1="${50+x*100}" y1="${50+y*100}" x2="${50+x*100}" y2="${50+(y+1)*100}"/>`);
  const outerNodes = [];
  for (let y=0; y<gridHeight; y++) for (let x=0; x<gridWidth; x++) {
    const inField = x>=1 && x<=field.columns && y>=1 && y<=field.rows;
    if (!inField) outerNodes.push(`<circle class="outer-node" cx="${50+x*100}" cy="${50+y*100}" r="3.5"/>`+
      (x===displayPetoi.pos.x && y===displayPetoi.pos.y ? '' : `<text x="${50+x*100}" y="${69+y*100}" fill="#56647c" font-size="14" text-anchor="middle">${petoiLabel(field,{x,y})}</text>`));
  }
  const edges = field.edges.map(([a,b]) => {const [x1,y1]=pos(a),[x2,y2]=pos(b);return `<line class="edge" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;}).join('');
  const targetGoals = state.goals.filter(node => field.nodes.includes(node));
  const goals = targetGoals.map(n => {const [x,y]=pos(n);const r=26;const points=Array.from({length:6},(_,i)=>{const a=(Math.PI/3)*i;return `${x+Math.cos(a)*r},${y+Math.sin(a)*r}`}).join(' ');return `<polygon class="goal" points="${points}"/><text x="${x}" y="${y+4}" text-anchor="middle" font-size="9" fill="#247449">G</text>`;}).join('');
  const caps = state.active_caps.map((c,i) => {const [x,y]=pos(c.node);return `<circle class="cap" cx="${x}" cy="${y}" r="9.75"/><text x="${x}" y="${y+3}" text-anchor="middle" font-size="7">${i+1}</text>`;}).join('');
  const direction = {N:[0,-1],E:[1,0],S:[0,1],W:[-1,0]};
  const showMarker = $('show-robot-marker')?.checked;
  const headingAngle = {N:0,E:90,S:180,W:270};
  const robotMarkers = state.robots.map(robot => {const [x,y]=pos(robot.node);const [dx,dy]=direction[robot.heading] || [0,-1];const tag=showMarker?`<g transform="translate(${x} ${y}) rotate(${headingAngle[robot.heading]||0})">${markerArtwork(robot.id)}</g>`:'';const idLabel=showMarker?'':`<text class="robot-id-label" x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central">${robot.id}</text>`;const arrowX=x+dx*23;const arrowY=y+dy*(dy<0?40:23);return `<g class="graph-robot"><rect class="robot" x="${x-13}" y="${y-13}" width="26" height="26" rx="4"/>${tag}${idLabel}<text class="robot-heading-arrow" x="${arrowX}" y="${arrowY}" text-anchor="middle" dominant-baseline="central">${arrows[robot.heading] || '↑'}</text></g>`;}).join('');
  const nodes = field.nodes.map(n => {const [x,y]=pos(n);return `<circle class="node" cx="${x}" cy="${y}" r="4"/>`;}).join('');
  const nodeLabels = field.nodes.map(n => {const [x,y]=pos(n);return `<g class="node-label-group"><rect x="${x-18}" y="${y-30}" width="36" height="16" rx="3"/><text x="${x}" y="${y-18}" text-anchor="middle" class="graph-node-label">${n}</text></g>`;}).join('');
  const petoiX = 50 + displayPetoi.pos.x*100, petoiY = 50 + displayPetoi.pos.y*100;
  const petoiDirection = direction[displayPetoi.heading] || [1,0];
  const petoiCap = !inspectLive && petoiCarryingCap && !petoiRecoveryPlan ? `<circle class="petoi-carried-cap" cx="${petoiX+14}" cy="${petoiY-14}" r="8"/>` : '';
  const petoiMarker = `<g class="petoi-map-marker"><rect x="${petoiX-18}" y="${petoiY-18}" width="36" height="36" rx="7"/><text x="${petoiX}" y="${petoiY+1}" text-anchor="middle" dominant-baseline="central">P</text>${petoiCap}<text class="petoi-heading-arrow" x="${petoiX+petoiDirection[0]*25}" y="${petoiY+petoiDirection[1]*25}" text-anchor="middle" dominant-baseline="central">${arrows[displayPetoi.heading] || '→'}</text><text class="petoi-node-id" x="${petoiX}" y="${petoiY+(displayPetoi.heading==='S'?-26:35)}" text-anchor="middle">${petoiNodeLabel(field,displayPetoi.pos)}</text></g>`;
  $('board').innerHTML = `<svg class="graph-board" viewBox="0 0 ${width} ${height}" role="img" aria-label="Expanded field grid with Pocketbot field and Petoi outer grid">${outerEdges.join('')}${outerNodes.join('')}${edges}${nodes}${goals}${caps}${nodeLabels}${robotMarkers}${petoiMarker}${graphGuide(step,pos)}</svg><div class="d-flex align-items-center justify-content-between mt-2"><div id="petoi-status" class="small text-secondary" aria-live="polite">${displayPetoi.status}</div><div class="d-flex flex-wrap gap-2"><button id="plan-play" class="btn btn-sm btn-primary">${playbackTimer ? 'Pause' : 'Play'}</button><button id="plan-back" class="btn btn-sm btn-outline-primary" title="Step back">Step Back</button><button id="plan-forward" class="btn btn-sm btn-outline-primary" title="Step forward">Step Forward</button><button id="plan-reset" class="btn btn-sm btn-outline-secondary">Reset</button></div></div><div id="playback-control" class="playback-control mt-1 small text-secondary" aria-live="polite">${simulation ? 'Simulation · Playback leaves the final positions in place' : fieldCorners.length===4 ? `Live field · ${robots.length} robots · ${state.active_caps.length} caps` : 'Map the field to see live positions'}</div><details class="field-reference mt-3"><summary class="small fw-semibold">Show original A3 field pattern</summary><img class="field-pattern mt-2" src="/assets/field-patterns/${image}" alt="Original ${field.columns} by ${field.rows} A3 field pattern"></details><div class="robot-heading-list mt-3" aria-live="polite">${headingList || '<span class="small text-secondary">Waiting for mapped robot markers (20–22).</span>'}</div><div class="form-check form-switch mt-3"><input class="form-check-input" type="checkbox" role="switch" id="show-robot-marker" ${showMarker ? 'checked' : ''}><label class="form-check-label small" for="show-robot-marker">Show robot markers</label></div>`;
  $('show-robot-marker').addEventListener('change', drawBoard);
  $('plan-play').addEventListener('click',()=>{ inspectLive=false; playAll(); });
  $('plan-back').addEventListener('click', stepBack);
  $('plan-forward').addEventListener('click', stepAll);
  $('plan-reset').addEventListener('click', resetAll);
}

function showResult(data, allowPetoiRecovery = true, initial = requestBody()) {
  lastResult = data;
  if (data.status === 'no_plan' && allowPetoiRecovery) {
    return startPetoiRecovery(data,initial);
  }
  $('result-badge').className = `badge ${data.status === 'planned' ? 'text-bg-success' : data.status === 'invalid' ? 'text-bg-danger' : 'text-bg-warning'}`;
  $('result-badge').textContent = data.status || 'Error';
  if (data.diagnostics?.length) {
    $('result').innerHTML = `<div class="alert alert-danger mb-0"><strong>Input needs attention</strong><ul class="mb-0 mt-2">${data.diagnostics.map(d => `<li>${d.message}</li>`).join('')}</ul></div>`;
    drawBoard(); return;
  }
  const actions = data.robot_plans || [];
  const barriers = data.barriers || [];
  const field=fieldData.fields.find(f=>f.field_id===initial.field_id);
  const moves=pocketbotSteps(initial.robots,actions,field.columns);
  const noPlanMessage = data.status === 'limit'
    ? `Search stopped after ${data.expanded.toLocaleString('en-US')} states. A route may still exist. Try a smaller phase.`
    : data.status === 'no_plan'
    ? 'Petoi checked free field nodes, including goal nodes, but one cap move was not enough to create a valid Pocketbot route. Check the goals and occupied nodes, or reposition another cap.'
    : '';
  $('result').innerHTML = `<div class="row g-2 mb-3"><div class="col-4"><div class="result-code"><div class="small text-secondary">Actions</div><strong>${actions.length+petoiActionSequence.length}</strong></div></div><div class="col-4"><div class="result-code"><div class="small text-secondary">Push barriers</div><strong>${barriers.length}</strong></div></div><div class="col-4"><div class="result-code"><div class="small text-secondary">Expanded</div><strong>${data.expanded ?? 0}</strong></div></div></div>
    ${data.note ? `<div class="alert alert-info py-2">${data.note}</div>` : ''}
    ${noPlanMessage ? `<div class="alert alert-warning py-2">${noPlanMessage}</div>` : ''}
    ${actions.length || petoiActionSequence.length ? `<div class="small fw-semibold mb-2">Action sequence</div><ol class="small ps-4">${petoiActionSequence.map((action,i)=>`<li class="petoi-action">${action}</li>`).join('')}${moves.map(m=>`<li>Pocketbot ${m.id} · ${m.turn ? `Turn ${m.turn<0?'left':'right'} at ${m.from}` : `${m.from} → ${m.to}`} · Face ${m.facing}${m.capTo ? ` · Push cap ${m.to} → ${m.capTo}` : ''}</li>`).join('')}</ol>` : data.status === 'planned' ? '<p class="text-secondary">No actions required for this state.</p>' : ''}
    ${barriers.length ? `<div class="small fw-semibold">Recovery barriers</div><ul class="small">${barriers.map(b=>`<li>After action ${b.after_action}: wait for vision check (${b.required_robot_ids.join(', ')})</li>`).join('')}</ul>` : ''}`;
  drawBoard();
  if (data.status==='planned' && !petoiRecoveryInProgress) playPlan(actions,initial);
}

function playPlan(actions,initial) {
  playbackState = initial;
  playbackActions = actions;
  playbackIndex = 0;
  drawBoard();
}

function stepPocketbot() {
  if (!playbackState || playbackIndex >= playbackActions.length) return false;
  const action = playbackActions[playbackIndex++];
  const robot = playbackState.robots.find(r => r.id === action.robot_id);
  const field=fieldData.fields.find(f=>f.field_id===playbackState.field_id);
  const next=motion(robot,action,field.columns);
  robot.node=next.to;
  robot.heading=next.facing;
  if (action.pushed_cap) {
    const cap=playbackState.active_caps.find(c=>c.track_id===action.pushed_cap);
    cap.node=next.capTo;
  }
  drawBoard();
  return true;
}

function savePlaybackSnapshot() {
  playbackHistory.push({
    playbackState: playbackState ? JSON.parse(JSON.stringify(playbackState)) : null,
    playbackActions: JSON.parse(JSON.stringify(playbackActions)),
    playbackIndex,
    petoiPosition: {...petoiPosition}, petoiHeading, petoiRoute: JSON.parse(JSON.stringify(petoiRoute)),
    petoiEntryNode, petoiStatus, petoiCarryingCap, petoiRecoveryInProgress,
    petoiRecoveryPlan: petoiRecoveryPlan ? JSON.parse(JSON.stringify(petoiRecoveryPlan)) : null,
    petoiActionSequence: [...petoiActionSequence],
    caps: $('caps').value, goals: $('goals').value, remaining: $('remaining').value
  });
  if (playbackHistory.length > 500) playbackHistory.shift();
}

function stepAll() {
  inspectLive=false;
  savePlaybackSnapshot();
  if (petoiRoute.length) { advancePetoi(); return; }
  if (!stepPocketbot()) {
    if (Number($('remaining').value) > 0) startPetoiDelivery();
    else {
      playbackHistory.pop();
      petoiStatus = `Plan complete. Petoi remains at ${petoiNodeLabel(fieldData.fields.find(f => f.field_id === $('field').value))}.`;
      drawBoard();
    }
  }
}

function stepBack() {
  inspectLive=false;
  if (playbackTimer) clearInterval(playbackTimer);
  playbackTimer = null;
  const snapshot = playbackHistory.pop();
  if (!snapshot) return;
  playbackState = snapshot.playbackState;
  playbackActions = snapshot.playbackActions;
  playbackIndex = snapshot.playbackIndex;
  petoiPosition = snapshot.petoiPosition;
  petoiHeading = snapshot.petoiHeading;
  petoiRoute = snapshot.petoiRoute;
  petoiEntryNode = snapshot.petoiEntryNode;
  petoiStatus = snapshot.petoiStatus;
  petoiCarryingCap = snapshot.petoiCarryingCap;
  petoiRecoveryInProgress = snapshot.petoiRecoveryInProgress;
  petoiRecoveryPlan = snapshot.petoiRecoveryPlan;
  petoiActionSequence = snapshot.petoiActionSequence;
  $('caps').value = fieldCorners.length===4 ? capDetections.map(c=>c.node).join(', ') : snapshot.caps;
  $('goals').value = snapshot.goals;
  $('remaining').value = snapshot.remaining;
  drawBoard();
}

function playAll() {
  if (playbackTimer) {
    clearInterval(playbackTimer);
    playbackTimer = null;
    drawBoard();
    return;
  }
  if (!petoiRoute.length && playbackIndex >= playbackActions.length && Number($('remaining').value) > 0) startPetoiDelivery();
  if (!petoiRoute.length && playbackIndex >= playbackActions.length) {
    petoiStatus = 'Plan complete. Press Plan this phase to create another plan.';
    drawBoard();
    return;
  }
  if (petoiRoute.length) petoiStatus='Petoi is moving.';
  playbackTimer = setInterval(() => {
    if (!petoiRoute.length && playbackIndex >= playbackActions.length && Number($('remaining').value) <= 0) {
      clearInterval(playbackTimer); playbackTimer = null;
      petoiStatus = `Plan complete. Petoi remains at ${petoiNodeLabel(fieldData.fields.find(f => f.field_id === $('field').value))}.`;
      drawBoard();
      return;
    }
    stepAll();
  }, 450);
  drawBoard();
}

function resetAll() {
  inspectLive=false;
  if (playbackTimer) clearInterval(playbackTimer);
  playbackTimer = null;
  playbackState = null;
  playbackActions = [];
  playbackIndex = 0;
  playbackHistory = [];
  petoiActionSequence = [];
  resetPetoi();
  syncDetectionsToPlanner();
  drawBoard();
}

async function api(path, options = {}) {
  const response = await fetch(`${API}${path}`, {headers:{'Content-Type':'application/json'}, ...options});
  const data = await response.json();
  if (!response.ok && !data.status) throw new Error(data.message || `API error ${response.status}`);
  return data;
}

async function init() {
  refreshCameraList();
  try {
    fieldData = await api('/api/v2/fields');
    $('api-status').className = 'badge rounded-pill text-bg-success'; $('api-status').textContent = 'API ready';
    drawBoard();
    if (Number($('remaining').value) > 0) startPetoiDelivery();
  } catch (error) {
    $('api-status').className = 'badge rounded-pill text-bg-danger'; $('api-status').textContent = 'API offline';
    $('result').innerHTML = `<div class="alert alert-warning mb-0">Start the Python service to plan. ${error.message}</div>`;
  }
}

$('hand-back').addEventListener('click',()=>{
  const live=inspectLive;
  stepBack();
  inspectLive=live;
  drawBoard();
});
function advanceInstruction() {
  liveMatch=null;
  if (!playbackState || playbackTimer) return;
  if (!petoiRoute.length && playbackIndex>=playbackActions.length) return;
  savePlaybackSnapshot();
  if (petoiRoute.length) advancePetoi();
  else stepPocketbot();
}
$('hand-next').addEventListener('click',advanceInstruction);
$('auto-next').addEventListener('change',drawBoard);
$('board-switch').addEventListener('click',()=>{
  if (playbackTimer) clearInterval(playbackTimer);
  playbackTimer=null;
  inspectLive=!inspectLive;
  drawBoard();
});
$('camera-tab-live').addEventListener('click', () => setCameraView('live'));
$('camera-tab-field').addEventListener('click', () => setCameraView('field'));
$('camera-tab-grid').addEventListener('click', () => setCameraView('grid'));
$('camera-tab-petoi').addEventListener('click', () => setCameraView('petoi'));
$('petoi-video').addEventListener('change',drawGridLiveFrame);
$('field-live-only').addEventListener('click', markFieldCorner);
$('field-live-grid').addEventListener('click', markFieldCorner);
$('field-corners-clear').addEventListener('click', clearFieldCorners);
$('camera-start').addEventListener('click', startWebcam);
$('camera-stop').addEventListener('click', stopWebcam);
$('camera-capture').addEventListener('click', captureField);
$('capture-make-grid').addEventListener('click', createGridFromCapture);
$('capture-retake').addEventListener('click', () => {$('capture-preview').hidden = true; $('camera-message').textContent = 'Capture cleared. Live view is still running.';});
$('camera-device').addEventListener('change', () => {if (cameraStream) startWebcam();});
navigator.mediaDevices?.addEventListener('devicechange',refreshCameraList);
window.addEventListener('pagehide', stopWebcam);
['caps','goals'].forEach(id => $(id).addEventListener('input', () => drawBoard()));
$('caps').addEventListener('change', () => {
  if (Number($('remaining').value) > 0) startPetoiDelivery();
});
$('remaining').addEventListener('change', () => {
  drawBoard();
  if (Number($('remaining').value) > 0) startPetoiDelivery();
});
$('field').addEventListener('change', () => {
  fieldDetectedType = null;
  clearDetections();
  resetAll();
  petoiRecoveryToken += 1;
  if (petoiTimer) clearInterval(petoiTimer);
  petoiTimer = null;
  petoiRoute = [];
  petoiCarryingCap = null;
  petoiRecoveryInProgress = false;
  petoiRecoveryPlan = null;
  const field = fieldData?.fields.find(item => item.field_id === $('field').value);
  petoiPosition = field ? petoiPositionFromNode(field, $('petoi-start-node').value) || {x:0,y:0} : {x:0,y:0};
  if (field && !petoiPositionFromNode(field, $('petoi-start-node').value)) $('petoi-start-node').value = 'p01';
  petoiHeading = 'E';
  petoiStatus = 'Petoi is waiting on the outer grid.';
  if (field && parseNodes($('goals').value).some(node => !field.nodes.includes(node))) $('goals').value = '';
  drawBoard();
  if (Number($('remaining').value) > 0) startPetoiDelivery();
});
$('petoi-start-node').addEventListener('change', () => {
  const field = fieldData?.fields.find(item => item.field_id === $('field').value);
  if (!field) return;
  const position = petoiPositionFromNode(field, $('petoi-start-node').value);
  if (!position) {
    $('petoi-start-node').classList.add('is-invalid');
    $('petoi-start-help').textContent = `Use p01 through p${String(extendedGridSize(field).width*extendedGridSize(field).height).padStart(2,'0')}.`;
    return;
  }
  if (petoiTimer) clearInterval(petoiTimer);
  petoiTimer = null;
  petoiRoute = [];
  lastPetoi=null;
  petoiPosition = position;
  petoiHeading = 'E';
  syncDetectionsToPlanner();
  $('petoi-start-node').classList.remove('is-invalid');
  drawBoard();
  if (Number($('remaining').value) > 0) startPetoiDelivery();
});
$('plan').addEventListener('click', async () => {
  if (capDetections.length>8) {
    $('result').textContent = 'All detected caps are shown. The simulator supports up to eight caps.';
    return;
  }
  if (!mappedRobots.length) {
    $('result').textContent = 'Map the field and check that marker 20, 21 or 22 is visible.';
    return;
  }
  $('plan').disabled = true; $('plan').textContent = 'Planning…';
  resetAll();
  inspectLive=fieldCorners.length===4;
  const initial=requestBody();
  const token=petoiRecoveryToken;
  try {
    const result=await api('/api/v2/plan', {method:'POST',body:JSON.stringify(initial)});
    if (token===petoiRecoveryToken) await showResult(result,true,initial);
  }
  catch (error) { $('result').innerHTML = `<div class="alert alert-danger">${error.message}</div>`; }
  finally {$('plan').disabled = false; $('plan').textContent = 'Plan this phase';}
});
document.querySelectorAll('[data-event]').forEach(button => button.addEventListener('click', async () => {
  try {
    const result = await api('/api/v2/transition', {method:'POST', body:JSON.stringify({session_id:'web-preview', event:{type:button.dataset.event}})});
    $('fsm-state').textContent = result.state || 'Transition rejected';
    $('fsm-message').textContent = result.ok ? `${result.history.at(-1).from} → ${result.history.at(-1).event} → ${result.state}` : result.message;
  } catch (error) {$('fsm-message').textContent = error.message;}
}));
init();
