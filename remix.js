/* Local-only post-take mixing. No server, no external media fetching. */
"use strict";
let reviewTake=null,reviewJob=null,workletContext=null;
const dbGain=db=>Math.pow(10,db/20);
// The displayed timing describes vocal relative to backing. The picture and vocal
// timestamps are fixed; only independent backing moves in the opposite direction.
function stemTimingSeconds(t,bus){return bus===1&&t.stems?.hasBacking&&!t.mixed?-(Number(t.vocalTimingMs)||0)/1000:0;}
function stemSchedule(t,bus,position,when){
 const shift=stemTimingSeconds(t,bus);
 return {skip:Math.max(0,position-shift),start:when+Math.max(0,shift-position)};
}

function remixBusy(){return !!reviewJob;}
async function prepareStemCapture(ctx,vocal,backing,dest){
 if(!ctx.audioWorklet||typeof AudioWorkletNode!=="function")throw Error("Isolated recording requires AudioWorklet (HTTPS; use current Chrome or Edge).");
 if(workletContext!==ctx){await ctx.audioWorklet.addModule("./stem-worklet.js");workletContext=ctx;}
 const node=new AudioWorkletNode(ctx,"zi-stem-capture",{numberOfInputs:2,numberOfOutputs:1,outputChannelCount:[1],channelCount:2,channelCountMode:"explicit",channelInterpretation:"speakers"});
 const capture={node,parts:[],frames:0,rate:ctx.sampleRate,hasBacking:!!backing,closed:false,resolve:null};
 node.port.onmessage=e=>{if(e.data.type==="chunk"){capture.parts.push(e.data.data);capture.frames+=e.data.data.length/4;}else if(e.data.type==="done"){capture.closed=true;capture.resolve?.();}};
 vocal.connect(node,0,0);if(backing)backing.connect(node,0,1);node.connect(dest);capture.sources=[vocal,backing].filter(Boolean);return capture;
}
function startStems(c){c.node.port.postMessage("start");}
async function stopStems(c){
 if(!c)return null;
 try{await new Promise(resolve=>{let timer=setTimeout(resolve,1500);c.resolve=()=>{clearTimeout(timer);resolve();};c.node.port.postMessage("stop");});}
 finally{for(const n of c.sources)try{n.disconnect(c.node)}catch(_){}try{c.node.disconnect()}catch(_){}c.node.port.onmessage=null;}
 return {parts:c.parts,frames:c.frames,rate:c.rate,hasBacking:c.hasBacking,complete:c.closed};
}
function hasRecordedBacking(s){if(!s?.hasBacking)return false;const threshold=Math.pow(10,-55/20);for(const p of s.parts)for(let i=2;i<p.length;i+=4)if(Math.max(Math.abs(p[i]),Math.abs(p[i+1]))>=threshold)return true;return false;}
function stemBuffer(ctx,s,bus){const n=s.frames,buf=ctx.createBuffer(2,n,s.rate);const left=buf.getChannelData(0),right=buf.getChannelData(1);let k=0;
 for(const p of s.parts)for(let i=0;i<p.length&&k<n;i+=4,k++){left[k]=p[i+bus*2];right[k]=p[i+bus*2+1];}return buf;}
function stemWav(s,bus,shiftSeconds=0){const bytes=44+s.frames*6,ab=new ArrayBuffer(bytes),v=new DataView(ab);const four=(at,t)=>{for(let i=0;i<4;i++)v.setUint8(at+i,t.charCodeAt(i));};four(0,"RIFF");v.setUint32(4,bytes-8,true);four(8,"WAVE");four(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,s.rate,true);v.setUint32(28,s.rate*6,true);v.setUint16(32,6,true);v.setUint16(34,24,true);four(36,"data");v.setUint32(40,bytes-44,true);
 // Clip shifted samples to the original recording window and zero-fill the uncovered edge.
 // Keep the original in-memory PCM and both left/right channels untouched.
 const shift=Math.round(shiftSeconds*s.rate);let frame=0;
 for(const p of s.parts)for(let n=0;n<p.length&&frame<s.frames;n+=4,frame++){
  const out=frame+shift;if(out<0||out>=s.frames)continue;
  let at=44+out*6;for(let ch=0;ch<2;ch++){const x=Math.max(-1,Math.min(1,p[n+bus*2+ch]||0));const q=Math.round(x*(x<0?8388608:8388607));v.setUint8(at++,q&255);v.setUint8(at++,q>>8&255);v.setUint8(at++,q>>16&255);}
 }return new Blob([ab],{type:"audio/wav"});}
function saveBlob(blob,name){const u=URL.createObjectURL(blob),a=document.createElement("a");a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),3000);}
function remixName(t,suffix,ext){return t.filename.replace(/\.[^.]+$/,"")+"-"+suffix+"."+ext;}
function showSelectedTake(t){
 muteTabForReview(true);const el=$("takePreview");el.pause();el.muted=true;el.controls=false;el.src=t.url;el.load();
 $("cameraPreview").hidden=true;$("cameraEmpty").hidden=true;$("audioPreviewEmpty").hidden=true;el.hidden=false;$("backLive").hidden=true;$("cameraInfo").textContent=t.filename;$("reviewTransport").hidden=false;
}
function selectRemix(t){
 if(remixBusy()||punchBusy())return;stopViewing();reviewTake=t;waveData=makeWavePeaks(t.stems);$("remixPanel").hidden=false;$("remixTitle").textContent=t.filename;$("remixVocal").value=t.vocalDb??-6;$("remixBack").value=t.backDb??-12;$("remixVocalOffset").value=t.vocalTimingMs??0;
 const usable=!!t.stems?.frames;$("remixHint").textContent=t.backingSilent?"Backing was very quiet or silent in this take.":t.stems?.hasBacking?"Independent vocal and backing":t.mixed?"Pre-mixed audio — independent editing unavailable.":"Vocal-only recording";
 $("reviewSeek").max=String(takeDuration(t));$("reviewSeek").value="0";$("reviewEnd").textContent=formatTime(takeDuration(t));$("reviewNow").textContent="00:00";$("punchIn").value="0";$("punchOut").value="0";$("punchIn").max=$("punchOut").max=String(takeDuration(t));syncPunchUI();
 for(const id of ["exportRemix","exportVocal","remixVocal"])$(id).disabled=!usable;
 $("exportBack").disabled=$("remixBack").disabled=!usable||!t.stems.hasBacking;$("remixMessage").textContent=usable?(t.stems.complete?"":"Stem capture incomplete; check audio before export."):"No isolated stems. Save the original video instead.";
 updateRemixValues();
 if(currentStep===4)showSelectedTake(t);$("pauseRemix").disabled=false;$("stopPreview").disabled=false;drawTimeline();
}
function updateRemixValues(){
 if(!reviewTake)return;
 const oldTiming=reviewTake.vocalTimingMs||0;
 for(const [id,key,out] of [["remixVocal","vocalDb","remixVocalDb"],["remixBack","backDb","remixBackDb"],["remixVocalOffset","vocalTimingMs","remixVocalOffsetText"]]){
  const n=Number($(id).value);reviewTake[key]=n;$(out).textContent=n+((key==="vocalTimingMs")?" ms":" dB");
 }
 if(previewSession?.playing){for(const [k,g] of Object.entries(previewSession.gains||{}))g.gain.setTargetAtTime(dbGain(reviewTake[k]),audioCtx.currentTime,.01);
  if(oldTiming!==reviewTake.vocalTimingMs)reschedulePreviewLanes([1]);
 }
 drawTimeline();
}
function initRemix(){
 for(const id of ["remixVocal","remixBack","remixVocalOffset"])$(id).oninput=updateRemixValues;
 $("resetVocalOffset").onclick=()=>{$("remixVocalOffset").value=0;updateRemixValues();};
 $("pauseRemix").onclick=()=>previewSession?.playing||previewSession?.starting?pauseTakePreview():startTakePreview();
 $("stopPreview").onclick=()=>{stopTakePreview();muteTabForReview(true);if(reviewTake){seekReview(0,false);$("reviewMode").textContent="";}};
 $("reviewSeek").oninput=()=>{const p=Number($("reviewSeek").value);if(previewSession?.playing||previewSession?.starting){seekingResume=true;pauseTakePreview();}seekReview(p,false);};
 $("reviewSeek").onchange=()=>{if(seekingResume){seekingResume=false;startTakePreview();}};
 $("clearSelection").onclick=()=>setSelection(0,0);
 $("punchIn").oninput=$("punchOut").oninput=()=>{syncPunchUI();drawTimeline();};
 $("punchRecord").onclick=recordPunch;$("punchCancel").onclick=cancelPunch;$("exportRemix").onclick=()=>runRemix(true);$("cancelRemix").onclick=cancelReview;
 $("exportVocal").onclick=()=>{if(reviewTake?.stems)saveBlob(stemWav(reviewTake.stems,0),remixName(reviewTake,"vocal","wav"));};
 $("exportBack").onclick=()=>{if(reviewTake?.stems?.hasBacking)saveBlob(stemWav(reviewTake.stems,1,stemTimingSeconds(reviewTake,1)),remixName(reviewTake,"backing","wav"));};
 initTimeline();
}
function setReviewUI(on,exporting=false){
 $("remixState").textContent=on?(exporting?"EXPORTING":"PREVIEW"):"READY";$("cancelRemix").disabled=!on;$("remixProgress").hidden=!on;
 for(const id of ["pauseRemix","stopPreview","reviewSeek","exportRemix","exportVocal","exportBack","remixFormat","remixVocalOffset","resetVocalOffset","record","disconnect","connect","backLive"])$(id).disabled=on;
 $("remixVocal").disabled=exporting;$("remixBack").disabled=exporting||!reviewTake?.stems?.hasBacking;
 document.querySelectorAll(".take-actions button").forEach(b=>b.disabled=on);
 if(!on){$("exportBack").disabled=!reviewTake?.stems?.hasBacking;sync();}
}
function cancelReview(){if(!reviewJob)return;reviewJob.cancelled=true;reviewJob.finish?.(false);}
async function runRemix(exporting){
 if(!exporting){return startTakePreview();}stopTakePreview();
 const t=reviewTake;if(!t?.stems?.frames||busy()||reviewJob)return;let job={kind:exporting?"export":"preview",cancelled:false,sources:[],gains:{},cleanup:[]};reviewJob=job;setReviewUI(true,exporting);
 const out=$("remixMessage");out.textContent=exporting?"Rendering in real time. Keep this page visible.":"Playing original video with the adjusted stem mix.";
 let el=$("takePreview"),r,mediaStream=null,recParts=[],finishResolve,rafId=0,dest=null,completed=false;
 const finish=(ok)=>{if(completed)return;completed=true;el.pause();if(rafId)cancelAnimationFrame(rafId);for(const n of job.sources)try{n.stop();n.disconnect()}catch(_){}for(const n of Object.values(job.gains))try{n.disconnect()}catch(_){}if(r&&r.state!=="inactive")try{r.stop()}catch(_){}mediaStream?.getTracks().forEach(x=>x.stop());dest?.stream.getTracks().forEach(x=>x.stop());finishResolve?.(ok);};
 job.finish=finish;
 try{
  await ensureContext();if(job.cancelled)throw Error("Cancelled");
  // Don't play microphones back into a live loopback while reviewing/exporting.
  stopViewing();muteTabForReview(true);viewed=t;$("cameraPreview").hidden=true;$("cameraEmpty").hidden=true;$("takePreview").hidden=false;$("backLive").hidden=false;
  el.muted=true;el.controls=false;el.src=t.url;el.load();
  await new Promise((resolve,reject)=>{if(el.readyState>=2)return resolve();const timer=setTimeout(()=>reject(Error("Video did not load.")),8000);el.addEventListener("loadeddata",()=>{clearTimeout(timer);resolve();},{once:true});el.addEventListener("error",()=>{clearTimeout(timer);reject(Error("Video cannot be decoded."));},{once:true});});
  if(job.cancelled)throw Error("Cancelled");
  const bufs=[stemBuffer(audioCtx,t.stems,0)];if(t.stems.hasBacking)bufs.push(stemBuffer(audioCtx,t.stems,1));
  dest=exporting?audioCtx.createMediaStreamDestination():null;
  if(exporting){
   const mime=supportedMime($("remixFormat").value);if(!mime)throw Error("Selected format is not supported. Choose Auto or WebM.");
   // Draw only the original recorded camera image; the original mixed audio stays muted.
   const canvas=document.createElement("canvas");canvas.width=el.videoWidth;canvas.height=el.videoHeight;if(!canvas.width||!canvas.height)throw Error("Invalid camera footage.");
   if(!canvas.captureStream)throw Error("Video re-export requires canvas.captureStream.");
   const ctx=canvas.getContext("2d");ctx.drawImage(el,0,0);mediaStream=canvas.captureStream(t.fps||30);
   const v=mediaStream.getVideoTracks()[0];r=new MediaRecorder(new MediaStream([v,...dest.stream.getAudioTracks()]),{mimeType:mime,videoBitsPerSecond:8000000,audioBitsPerSecond:256000});
   r.addEventListener("dataavailable",e=>{if(e.data?.size)recParts.push(e.data);});const rDone=new Promise(resolve=>r.addEventListener("stop",resolve,{once:true}));job.recordDone=rDone;r.addEventListener("error",()=>{job.cancelled=true;finish(false);});r.start(1000);
   job.draw=()=>ctx.drawImage(el,0,0);
  }
  const done=new Promise(resolve=>{finishResolve=resolve;});
  let started=false;
  const begin=()=>{if(started||job.cancelled)return;started=true;const now=audioCtx.currentTime+.015;
   for(let i=0;i<bufs.length;i++){const src=audioCtx.createBufferSource(),g=audioCtx.createGain(),key=i?"backDb":"vocalDb";src.buffer=bufs[i];g.gain.value=dbGain(t[key]);src.connect(g);g.connect(dest||audioCtx.destination);job.sources.push(src);job.gains[key]=g;const {skip,start}=stemSchedule(t,i,el.currentTime,now);if(skip<bufs[i].duration)src.start(start,skip);}
   const paint=()=>{if(completed)return;job.draw?.();$("remixProgress").value=Math.min(1,el.currentTime/Math.max(.01,Number.isFinite(el.duration)?el.duration:t.seconds));rafId=requestAnimationFrame(paint);};paint();
  };
  el.addEventListener("playing",begin,{once:true});const end=()=>finish(true);el.addEventListener("ended",end,{once:true});job.cleanup.push(()=>{el.removeEventListener("playing",begin);el.removeEventListener("ended",end);});
  await el.play();begin();const ok=await done;
  if(exporting&&job.recordDone){await job.recordDone;if(ok&&!job.cancelled&&recParts.length){t.saved=true;const mime=r.mimeType,blob=new Blob(recParts,{type:mime});saveBlob(blob,remixName(t,"remix",mime.includes("mp4")?"mp4":"webm"));out.textContent="Remixed video download requested.";}else out.textContent="Export cancelled; original take retained.";}
  else out.textContent=ok?"Preview finished.":"Preview stopped.";
 }catch(e){finish(false);out.textContent=job.cancelled?"Cancelled. Original take retained.":e.message;}
 finally{for(const fn of job.cleanup)fn();reviewJob=null;setReviewUI(false);el.controls=false;el.muted=true;stopViewing();if(reviewTake&&currentStep===4){showSelectedTake(reviewTake);updatePlayhead(0);$("pauseRemix").disabled=false;$("stopPreview").disabled=false;}muteTabForReview(false);}
}

// A single video transport. Audio buffers are cached per take and played from
// the picture clock. Changing vocal timing replaces only the backing schedule.
let previewSession=null,previewGeneration=0,seekingResume=false,previewRaf=0,waveData=null,drag=null;
const bufferCache=new WeakMap();
function takeDuration(t){return Math.max(.01,Math.min(t.seconds||Infinity,t.stems?.frames?t.stems.frames/t.stems.rate:Infinity));}
function makeWavePeaks(s,bins=1000){
 if(!s?.frames)return null;const peaks=[new Float32Array(bins),new Float32Array(bins)];let n=0;
 for(const part of s.parts)for(let k=0;k<part.length&&n<s.frames;k+=4,n++){const j=Math.min(bins-1,Math.floor(n*bins/s.frames));for(let bus=0;bus<2;bus++){const amp=Math.max(Math.abs(part[k+bus*2]||0),Math.abs(part[k+bus*2+1]||0));if(amp>peaks[bus][j])peaks[bus][j]=amp;}}
 return peaks;
}
function drawTimeline(){
 const cn=$("waveTimeline"),t=reviewTake;if(!cn?.getContext||!t)return;const rect=cn.getBoundingClientRect();if(rect.width<5||rect.height<5)return;
 const scale=Math.min(2,window.devicePixelRatio||1),w=rect.width,h=rect.height;if(cn.width!==Math.round(w*scale)||cn.height!==Math.round(h*scale)){cn.width=Math.round(w*scale);cn.height=Math.round(h*scale);}
 const c=cn.getContext("2d");c.setTransform(scale,0,0,scale,0,0);c.clearRect(0,0,w,h);
 const left=65,right=w-8,span=right-left,d=takeDuration(t),x=sec=>left+span*sec/d;
 c.fillStyle="#101e29";c.fillRect(0,0,w,h);c.fillStyle="#0c151d";c.fillRect(left,23,span,h-30);
 c.font="11px system-ui";c.fillStyle="#94a7b3";c.textBaseline="middle";
 for(let i=0;i<=4;i++){const pos=d*i/4,px=x(pos);c.fillText(formatTime(pos),Math.max(left,Math.min(right-33,px)),12);c.strokeStyle="#263642";c.beginPath();c.moveTo(px,23);c.lineTo(px,h-7);c.stroke();}
 const lanes=[{name:"VOCAL",y:51,col:"#77e0c3",shift:stemTimingSeconds(t,0)},{name:"BACKING",y:107,col:"#8aa9ed",shift:stemTimingSeconds(t,1)}];
 for(let bus=0;bus<2;bus++){const lane=lanes[bus];c.fillStyle="#99acb5";c.fillText(lane.name,7,lane.y);c.strokeStyle="#293d4b";c.beginPath();c.moveTo(left,lane.y);c.lineTo(right,lane.y);c.stroke();if(!waveData||(bus&&!t.stems?.hasBacking))continue;
  const arr=waveData[bus];c.save();c.beginPath();c.rect(left,23,span,h-30);c.clip();c.strokeStyle=lane.col;c.beginPath();for(let px=0;px<span;px++){const sec=px/span*d-lane.shift,i=Math.floor(sec/(t.stems.frames/t.stems.rate)*arr.length);if(i<0||i>=arr.length)continue;const amp=Math.min(25,Math.sqrt(arr[i])*27);c.moveTo(left+px,lane.y-amp);c.lineTo(left+px,lane.y+amp);}c.stroke();c.restore();
 }
 const a=Number($("punchIn").value),b=Number($("punchOut").value);if(b>a){c.fillStyle="rgba(111,225,199,.19)";c.fillRect(x(a),23,x(b)-x(a),h-30);c.strokeStyle="#77e0c3";c.strokeRect(x(a),23,x(b)-x(a),h-30);}
 const play=x(Number($("reviewSeek").value)||0);c.strokeStyle="#fff";c.lineWidth=1.5;c.beginPath();c.moveTo(play,23);c.lineTo(play,h-7);c.stroke();
}
function setSelection(a,b){if(!reviewTake)return;const d=takeDuration(reviewTake),clamp=v=>Math.max(0,Math.min(Math.floor(d*100)/100,v));$("punchIn").value=clamp(Math.min(a,b)).toFixed(2);$("punchOut").value=clamp(Math.max(a,b)).toFixed(2);syncPunchUI();drawTimeline();}
function initTimeline(){const cn=$("waveTimeline");const at=e=>{const r=cn.getBoundingClientRect();return Math.max(0,Math.min(1,(e.clientX-r.left-65)/(r.width-73)))*takeDuration(reviewTake);};
 cn.addEventListener("pointerdown",e=>{if(!reviewTake||busy()||e.button!==0)return;e.preventDefault();pauseTakePreview();const p=at(e);drag={start:p,x:e.clientX};cn.setPointerCapture?.(e.pointerId);});
 cn.addEventListener("pointermove",e=>{if(!drag)return;if(Math.abs(e.clientX-drag.x)>3)setSelection(drag.start,at(e));});
 cn.addEventListener("pointerup",e=>{if(!drag)return;const p=at(e),a=drag.start;if(Math.abs(e.clientX-drag.x)<=3)seekReview(p,false);else{setSelection(a,p);seekReview(Math.min(a,p),false);}drag=null;});
 cn.addEventListener("pointercancel",()=>{drag=null;});
 cn.addEventListener("keydown",e=>{if(!reviewTake||busy()||!["ArrowLeft","ArrowRight"].includes(e.key))return;e.preventDefault();pauseTakePreview();const p=Number($("reviewSeek").value)||0,q=Math.max(0,Math.min(takeDuration(reviewTake),p+(e.key==="ArrowRight"?.25:-.25)));if(e.shiftKey){const a=Number($("punchIn").value),b=Number($("punchOut").value);setSelection(b>a?(Math.abs(p-a)<.02?b:a):p,q);}seekReview(q,false);});
 window.addEventListener("resize",drawTimeline);
}
function updatePlayhead(p){const t=reviewTake;if(!t)return;const pos=Math.max(0,Math.min(takeDuration(t),Number(p)||0));$("reviewSeek").value=String(pos);$("reviewNow").textContent=formatTime(pos);$("reviewEnd").textContent=formatTime(takeDuration(t));drawTimeline();}
function seekReview(p,resume){if(!reviewTake)return;const el=$("takePreview");updatePlayhead(p);if(el.readyState>=1)try{el.currentTime=Number($("reviewSeek").value);}catch(_){}if(resume)startTakePreview();}
function stopLane(job,i){const lane=job?.lanes?.[i];if(!lane)return;const now=audioCtx.currentTime;const dispose=()=>{try{lane.src.disconnect();lane.g.disconnect();}catch(_){}};if(lane.scheduled){try{lane.src.onended=dispose;lane.g.gain.setTargetAtTime(0,now,.003);lane.src.stop(now+.012);}catch(_){dispose();}}else dispose();delete job.lanes[i];delete job.gains[lane.key];}
function stopPreviewNodes(job){if(!job)return;for(const i of Object.keys(job.lanes||{}))stopLane(job,i);job.lanes={};job.gains={};}
function stopTakePreview(){
 previewGeneration++;if(previewRaf)cancelAnimationFrame(previewRaf);previewRaf=0;
 const job=previewSession;if(job){stopPreviewNodes(job);previewSession=null;muteTabForReview(false);}
 $("takePreview").pause();$("pauseRemix").textContent="▶ Play";$("pauseRemix").disabled=!reviewTake;$("stopPreview").disabled=!reviewTake;$("reviewMode").textContent="";
}
function pauseTakePreview(){
 const job=previewSession;if(!job)return;const p=$("takePreview").currentTime;stopTakePreview();muteTabForReview(true);updatePlayhead(p);
}
function timelineSource(t,i,position,when,buf,dest){
 const src=audioCtx.createBufferSource(),g=audioCtx.createGain(),key=i?"backDb":"vocalDb";
 src.buffer=buf;g.gain.value=0;src.connect(g);g.connect(dest);
 const {skip,start}=stemSchedule(t,i,position,when);
 if(skip<buf.duration){g.gain.setValueAtTime(0,start);g.gain.setTargetAtTime(dbGain(t[key]??0),start,.003);src.start(start,skip);}
 return {src,g,key,skip,start,scheduled:skip<buf.duration};
}
function reschedulePreviewLanes(indices){
 const job=previewSession,t=reviewTake;if(!job?.playing||!t||job.raw)return;
 const pos=$("takePreview").currentTime,when=audioCtx.currentTime+.012;
 for(const i of indices){if(!job.buffers[i])continue;stopLane(job,i);const lane=timelineSource(t,i,pos+.012,when,job.buffers[i],audioCtx.destination);job.lanes[i]=lane;job.gains[lane.key]=lane.g;}
}
function previewVideoAt(el,t,pos){
 return new Promise((resolve,reject)=>{
  let timer;const clean=()=>{clearTimeout(timer);el.removeEventListener("loadedmetadata",meta);el.removeEventListener("seeked",seeked);el.removeEventListener("error",failed);};
  const failed=()=>{clean();reject(Error("Video cannot be decoded or seeked."));};const seeked=()=>{clean();resolve();};
  const meta=()=>{if(Math.abs(el.currentTime-pos)<.02)return seeked();try{el.currentTime=pos;}catch(e){failed();}};
  timer=setTimeout(()=>{if(Math.abs(el.currentTime-pos)<.1)seeked();else failed();},5000);
  el.addEventListener("seeked",seeked);el.addEventListener("error",failed);el.addEventListener("loadedmetadata",meta);
  if(el.getAttribute("src")!==t.url){el.src=t.url;el.load();}else if(el.readyState>=1)meta();
 });
}
async function startTakePreview(){
 const t=reviewTake;if(!t||busy())return;
 const duration=takeDuration(t),requested=Number($("reviewSeek").value)||0,pos=requested>=duration-.02?0:requested;
 stopTakePreview();const generation=++previewGeneration,job={playing:false,starting:true,lanes:{},gains:{},buffers:[],raw:!t.stems?.frames};previewSession=job;
 backing.pause();muteTabForReview(true);$("pauseRemix").textContent="❚❚ Pause";$("stopPreview").disabled=false;
 const el=$("takePreview");try{
  await ensureContext();if(generation!==previewGeneration)return;
  if(!job.raw){let cache=bufferCache.get(t.stems);if(!cache){cache=[stemBuffer(audioCtx,t.stems,0)];if(t.stems.hasBacking)cache.push(stemBuffer(audioCtx,t.stems,1));bufferCache.set(t.stems,cache);}job.buffers=cache;}
  el.muted=!job.raw;el.controls=false;$("cameraPreview").hidden=true;$("cameraEmpty").hidden=true;$("audioPreviewEmpty").hidden=true;el.hidden=false;$("backLive").hidden=true;
  await previewVideoAt(el,t,pos);if(generation!==previewGeneration)return;await el.play();if(generation!==previewGeneration){el.pause();return;}
  job.starting=false;job.playing=true;reschedulePreviewLanes([0,1]);
  const paint=()=>{if(generation!==previewGeneration||!job.playing)return;updatePlayhead(el.currentTime);if(el.ended||el.currentTime>=duration-.02){stopTakePreview();muteTabForReview(true);updatePlayhead(duration);return;}previewRaf=requestAnimationFrame(paint);};paint();
 }catch(e){if(generation===previewGeneration){stopTakePreview();$("reviewMode").textContent=e.message;}}
}
// Vocal region replacement is non-destructive: share untouched chunks with the
// original take and copy only chunks overlapping the punch region.
let punchJob=null;
function punchBusy(){return !!punchJob;}
function punchRegion(t,a,b){
 const start=Number(a),end=Number(b);
 if(!t?.stems?.frames||t.mixed||!t.stems.hasBacking||!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>takeDuration(t)+.0001||end-start<.1||end-start>120)return null;
 return {start,end,duration:end-start};
}
function syncPunchUI(){
 const region=reviewTake&&punchRegion(reviewTake,$("punchIn").value,$("punchOut").value);
 // Without an independent backing there is nothing to shift. Freeze timing during retakes/exports.
 $("remixVocalOffset").disabled=$("resetVocalOffset").disabled=!reviewTake?.stems?.frames||!reviewTake.stems.hasBacking||reviewTake.mixed||busy();
 $("punchRecord").disabled=!connected||!$("rights").checked||!region||busy();
 $("punchCancel").disabled=!punchJob;$("punchCancel").hidden=!punchJob;
 for(const id of ["punchIn","punchOut","clearSelection"])$(id).disabled=!!punchJob||remixBusy();
 if(!punchJob)$("punchStatus").textContent=!connected?"Connect your vocal input before recording.":!region?"Drag over the waveform to select the phrase to redo (0.1–120 seconds). ":"Ready: 1.2 second lead-in, then the selected region. Original picture and backing stay unchanged.";
}
function patchVocal(original,fresh,start,end,lead){
 const s=original.stems,oldRate=s.rate,rate=fresh.rate;
 const first=Math.max(0,Math.round(start*oldRate)),last=Math.min(s.frames,Math.round(end*oldRate));
 const freshStart=lead*rate;
 const l=new Float32Array(fresh.frames),r=new Float32Array(fresh.frames);let j=0;
 for(const p of fresh.parts)for(let k=0;k<p.length&&j<fresh.frames;k+=4,j++){l[j]=p[k];r[j]=p[k+1];}
 if(last<=first)throw Error("Selected region lies outside the vocal stem.");
 const fade=Math.min(Math.round(oldRate*.02),Math.floor((last-first)/2));let base=0,changed=0;
 const parts=s.parts.map(p=>{const n=p.length/4,next=base+n;if(next<=first||base>=last){base=next;return p;}
 const copy=p.slice();for(let i=Math.max(first,base);i<Math.min(last,next);i++){
  const sourcePos=freshStart+(i/oldRate-start)*rate,k=Math.floor(sourcePos),f=sourcePos-k;
  if(k<0||k+1>=fresh.frames)continue;
  const w=fade?Math.min(1,(i-first+1)/fade,(last-i)/fade):1,idx=(i-base)*4;
  copy[idx]=p[idx]*(1-w)+(l[k]*(1-f)+l[k+1]*f)*w;copy[idx+1]=p[idx+1]*(1-w)+(r[k]*(1-f)+r[k+1]*f)*w;changed++;
 }base=next;return copy;});
 if(changed===0)throw Error("No replacement frames were available.");
 return {...s,parts,complete:s.complete&&fresh.complete};
}
function cancelPunch(){if(punchJob){punchJob.cancelled=true;punchJob.finish?.();}}
async function recordPunch(){
 const t=reviewTake,region=t&&punchRegion(t,$("punchIn").value,$("punchOut").value);
 if(!region||!connected||busy()||!$("rights").checked||!vocalRoute)return;
 stopTakePreview();showSelectedTake(t);seekReview(region.start,false);muteTabForReview(true);backing.pause();
 const job={cancelled:false,capture:null,source:null,gain:null,raf:0};punchJob=job;sync();
 let fresh=null;
 try{
  await ensureContext();if(job.cancelled)throw Error("Cancelled");
  const lead=1.2,tail=1.2,reference=stemBuffer(audioCtx,t.stems,1);
  // Silent output from capture worklet; the only audible signal is recorded backing.
  job.capture=await prepareStemCapture(audioCtx,vocalRoute,null,audioCtx.destination);
  if(job.cancelled)throw Error("Cancelled");
  const now=audioCtx.currentTime;
  const src=audioCtx.createBufferSource(),g=audioCtx.createGain();src.buffer=reference;g.gain.value=dbGain(t.backDb??-12);src.connect(g);g.connect(audioCtx.destination);job.source=src;job.gain=g;
  const cueStart=region.start-lead,{skip,start:when}=stemSchedule(t,1,cueStart,now);
  startStems(job.capture);if(skip<reference.duration)src.start(when,skip);
  const cue=()=>{if(punchJob!==job||job.cancelled)return;const elapsed=audioCtx.currentTime-now;updatePlayhead(Math.max(0,Math.min(region.end,region.start+elapsed-lead)));$("punchStatus").textContent=elapsed<lead?"Get ready · "+Math.max(1,Math.ceil(lead-elapsed))+" s":elapsed<lead+region.duration?"● Recording selected vocal":"Finishing retake…";job.raf=requestAnimationFrame(cue);};cue();
  await new Promise(resolve=>{const timer=setTimeout(resolve,Math.ceil((lead+region.duration+tail)*1000));job.finish=()=>{clearTimeout(timer);resolve();};});
  if(job.raf)cancelAnimationFrame(job.raf);fresh=await stopStems(job.capture);job.capture=null;
  if(job.cancelled||!audioTrack||audioTrack.readyState==="ended")throw Error("Retake cancelled or input disconnected.");
  const edited=patchVocal(t,fresh,region.start,region.end,lead);
  const name=t.name+" · vocal edit "+(++takeSequence);
  const newTake={...t,name,filename:t.filename.replace(/\.[^.]+$/,"")+"-vocal-edit-"+takeSequence+"."+ (t.mime.includes("mp4")?"mp4":"webm"),stems:edited,saved:false,patched:true,region:{start:region.start,end:region.end}};
  takes.push(newTake);punchJob=null;renderTakes();selectRemix(newTake);message("Vocal replacement saved as a new take. Play and export it; original is unchanged.");
 }catch(e){if(job.capture)await stopStems(job.capture);message(job.cancelled?"Retake cancelled. Original retained.":"Retake failed: "+e.message);}
 finally{if(job.raf)cancelAnimationFrame(job.raf);try{job.source?.stop();job.source?.disconnect();job.gain?.disconnect();}catch(e){}punchJob=null;muteTabForReview(currentStep===4);sync();}
}

// MediaRecorder WebM commonly has an unknown-size Segment and missing Duration.
// Add the Info Duration when there are no indexed seek offsets to invalidate.
// Existing valid Duration values are left unchanged.
function ebmlVint(b,at,id=false){
 if(at>=b.length||!b[at])return null;let len=1,mask=128;while(!(b[at]&mask)){len++;mask>>=1;}if(len>8||at+len>b.length)return null;
 let v=BigInt(id?b[at]:b[at]&(mask-1));for(let i=1;i<len;i++)v=(v<<8n)|BigInt(b[at+i]);
 const unknown=!id&&v===(1n<<BigInt(7*len))-1n;
 return {len,value:v,unknown};
}
function ebmlSize(n,min=1){let len=min;while(BigInt(n)>=(1n<<BigInt(7*len))-1n)len++;const out=new Uint8Array(len);let v=BigInt(n)|(1n<<BigInt(7*len));for(let j=len-1;j>=0;j--){out[j]=Number(v&255n);v>>=8n;}return out;}
function ebmlElement(b,at){const id=ebmlVint(b,at,true);if(!id)return null;const sz=ebmlVint(b,at+id.len);if(!sz)return null;return {id:Number(id.value),start:at,sizeStart:at+id.len,sizeLen:sz.len,payload:at+id.len+sz.len,end:sz.unknown?Infinity:at+id.len+sz.len+Number(sz.value),unknown:sz.unknown};}
async function repairWebmDuration(blob,seconds){
 if(!(seconds>0))return blob;
 const b=new Uint8Array(await blob.slice(0,262144).arrayBuffer());let e=ebmlElement(b,0);
 if(!e||e.id!==0x1a45dfa3)return blob;
 const seg=ebmlElement(b,e.end);if(!seg||seg.id!==0x18538067||!seg.unknown)return blob;
 let info=null;
 for(let at=seg.payload;at<b.length;){e=ebmlElement(b,at);if(!e)break;if(e.id===0x114d9b74||e.id===0x1c53bb6b)return blob;if(e.id===0x1549a966){info=e;break;}if(!Number.isFinite(e.end)||e.end<=at)break;at=e.end;}
 if(!info||info.end>b.length)return blob;
 let scale=1000000;for(let at=info.payload;at<info.end;){e=ebmlElement(b,at);if(!e||e.end>info.end||e.end<=at)return blob;if(e.id===0x4489)return blob;if(e.id===0x2ad7b1){scale=0;for(let i=e.payload;i<e.end;i++)scale=scale*256+b[i];}at=e.end;}
 if(!(scale>0))return blob;
 const duration=new Uint8Array(11);duration.set([0x44,0x89,0x88]);new DataView(duration.buffer).setFloat64(3,seconds*1e9/scale,false);
 return new Blob([blob.slice(0,info.sizeStart),ebmlSize(info.end-info.payload+duration.length,info.sizeLen),blob.slice(info.payload,info.end),duration,blob.slice(info.end)],{type:blob.type});
}
