/* Local-only post-take mixing. No server, no external media fetching. */
"use strict";
let reviewTake=null,reviewJob=null,workletContext=null;
const dbGain=db=>Math.pow(10,db/20);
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
function stemWav(s,bus){const bytes=44+s.frames*6,ab=new ArrayBuffer(bytes),v=new DataView(ab);const four=(at,t)=>{for(let i=0;i<4;i++)v.setUint8(at+i,t.charCodeAt(i));};four(0,"RIFF");v.setUint32(4,bytes-8,true);four(8,"WAVE");four(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,s.rate,true);v.setUint32(28,s.rate*6,true);v.setUint16(32,6,true);v.setUint16(34,24,true);four(36,"data");v.setUint32(40,bytes-44,true);
 let at=44;for(const p of s.parts)for(let n=0;n<p.length;n+=4)for(let ch=0;ch<2;ch++){const x=Math.max(-1,Math.min(1,p[n+bus*2+ch]||0));let q=Math.round(x*(x<0?8388608:8388607));v.setUint8(at++,q&255);v.setUint8(at++,q>>8&255);v.setUint8(at++,q>>16&255);}return new Blob([ab],{type:"audio/wav"});}
function saveBlob(blob,name){const u=URL.createObjectURL(blob),a=document.createElement("a");a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),3000);}
function remixName(t,suffix,ext){return t.filename.replace(/\.[^.]+$/,"")+"-"+suffix+"."+ext;}
function showSelectedTake(t){
 const el=$("takePreview");el.pause();el.muted=true;el.controls=false;el.src=t.url;el.load();
 $("cameraPreview").hidden=true;$("cameraEmpty").hidden=true;$("audioPreviewEmpty").hidden=true;el.hidden=false;$("backLive").hidden=true;$("cameraInfo").textContent=t.filename;$("reviewTransport").hidden=false;
}
function selectRemix(t){
 if(remixBusy()||punchBusy())return;stopViewing();reviewTake=t;$("remixPanel").hidden=false;$("remixTitle").textContent=t.filename;$("remixVocal").value=t.vocalDb??-6;$("remixBack").value=t.backDb??-12;$("remixOffset").value=t.offset??0;$("remixVocalOffset").value=t.vocalOffset??0;
 $("remixHint").textContent=t.stems?.hasBacking?(t.backingSilent?"Warning: backing stem is silent or very quiet. Check the original player and record again.":"Two independent stereo stems. Change the balance without changing your original take."):t.mixed?"This take contains a pre-mixed return; the embedded vocal and backing cannot be separated.":"Vocal-only take. No separate backing was captured.";
 const usable=!!t.stems?.frames;$("videoRemix").disabled=false;$("reviewSeek").max=String(takeDuration(t));$("reviewSeek").value="0";$("reviewEnd").textContent=formatTime(takeDuration(t));$("reviewNow").textContent="00:00";$("punchIn").value="0";$("punchOut").value=String(Math.min(takeDuration(t),15));$("punchIn").max=$("punchOut").max=String(takeDuration(t));syncPunchUI();$("previewRemix").disabled=$("exportRemix").disabled=$("exportVocal").disabled=!usable;$("exportBack").disabled=$("remixBack").disabled=!usable||!t.stems.hasBacking;$("remixMessage").textContent=usable?(t.stems.complete?"Ready. Select audio or video preview, or export.":"Stem flush was incomplete; verify audio before export."):"No isolated stem data available. Download original video instead.";updateRemixValues();
 if(currentStep===4)showSelectedTake(t);
}
function updateRemixValues(){
 if(!reviewTake)return;
 for(const [id,key,out] of [["remixVocal","vocalDb","remixVocalDb"],["remixBack","backDb","remixBackDb"],["remixOffset","offset","remixOffsetText"],["remixVocalOffset","vocalOffset","remixVocalOffsetText"]]){
  const n=Number($(id).value);reviewTake[key]=n;$(out).textContent=n+((key==="offset"||key==="vocalOffset")?" ms":" dB");
 }
 if(previewSession?.playing){for(const [k,g] of Object.entries(previewSession.gains||{}))g.gain.setTargetAtTime(dbGain(reviewTake[k]),audioCtx.currentTime,.01);}
}
function initRemix(){
 for(const id of ["remixVocal","remixBack","remixOffset","remixVocalOffset"])$(id).oninput=updateRemixValues;
 $("resetVocalOffset").onclick=()=>{$("remixVocalOffset").value=0;updateRemixValues();};
 $("previewRemix").onclick=()=>startTakePreview("audio");$("videoRemix").onclick=()=>startTakePreview("video");$("pauseRemix").onclick=()=>previewSession?.playing?pauseTakePreview():startTakePreview(previewSession?.mode||"audio");$("stopPreview").onclick=()=>{stopViewing();if(reviewTake)showSelectedTake(reviewTake);$("reviewSeek").value=0;updatePlayhead(0);};$("reviewSeek").oninput=()=>{const p=Number($("reviewSeek").value);const was=!!previewSession?.playing;if(was)seekingResume=true;pauseTakePreview();updatePlayhead(p);if(previewSession?.mode==="video")try{$("takePreview").currentTime=p;}catch(e){}};$("reviewSeek").onchange=()=>{if(seekingResume){seekingResume=false;startTakePreview(previewSession?.mode||"audio");}};$("markIn").onclick=()=>{$("punchIn").value=Number($("reviewSeek").value).toFixed(2);syncPunchUI();};$("markOut").onclick=()=>{$("punchOut").value=Number($("reviewSeek").value).toFixed(2);syncPunchUI();};$("punchIn").oninput=$("punchOut").oninput=syncPunchUI;$("punchRecord").onclick=recordPunch;$("punchCancel").onclick=cancelPunch;$("exportRemix").onclick=()=>runRemix(true);$("cancelRemix").onclick=()=>cancelReview();
 $("exportVocal").onclick=()=>{if(reviewTake?.stems)saveBlob(stemWav(reviewTake.stems,0),remixName(reviewTake,"vocal","wav"));};
 $("exportBack").onclick=()=>{if(reviewTake?.stems?.hasBacking)saveBlob(stemWav(reviewTake.stems,1),remixName(reviewTake,"backing","wav"));};
}
function setReviewUI(on,exporting=false){
 $("remixState").textContent=on?(exporting?"EXPORTING":"PREVIEW"):"READY";$("cancelRemix").disabled=!on;$("remixProgress").hidden=!on;
 for(const id of ["previewRemix","videoRemix","pauseRemix","stopPreview","reviewSeek","exportRemix","exportVocal","exportBack","remixFormat","remixOffset","remixVocalOffset","resetVocalOffset","record","disconnect","connect","backLive"])$(id).disabled=on;
 $("remixVocal").disabled=exporting;$("remixBack").disabled=exporting||!reviewTake?.stems?.hasBacking;
 document.querySelectorAll(".take-actions button").forEach(b=>b.disabled=on);
 if(!on){$("exportBack").disabled=!reviewTake?.stems?.hasBacking;sync();}
}
function cancelReview(){if(!reviewJob)return;reviewJob.cancelled=true;reviewJob.finish?.(false);}
async function runRemix(exporting){
 if(!exporting){return startTakePreview("audio");}stopTakePreview();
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
   for(let i=0;i<bufs.length;i++){const src=audioCtx.createBufferSource(),g=audioCtx.createGain(),key=i?"backDb":"vocalDb";src.buffer=bufs[i];g.gain.value=dbGain(t[key]);src.connect(g);g.connect(dest||audioCtx.destination);job.sources.push(src);job.gains[key]=g;const offset=((t.offset||0)+(i?0:t.vocalOffset||0))/1000;const skip=Math.max(0,-offset+el.currentTime);if(skip<bufs[i].duration)src.start(now+Math.max(0,offset-el.currentTime),skip);}
   const paint=()=>{if(completed)return;job.draw?.();$("remixProgress").value=Math.min(1,el.currentTime/Math.max(.01,Number.isFinite(el.duration)?el.duration:t.seconds));rafId=requestAnimationFrame(paint);};paint();
  };
  el.addEventListener("playing",begin,{once:true});const end=()=>finish(true);el.addEventListener("ended",end,{once:true});job.cleanup.push(()=>{el.removeEventListener("playing",begin);el.removeEventListener("ended",end);});
  await el.play();begin();const ok=await done;
  if(exporting&&job.recordDone){await job.recordDone;if(ok&&!job.cancelled&&recParts.length){t.saved=true;const mime=r.mimeType,blob=new Blob(recParts,{type:mime});saveBlob(blob,remixName(t,"remix",mime.includes("mp4")?"mp4":"webm"));out.textContent="Remixed video download requested.";}else out.textContent="Export cancelled; original take retained.";}
  else out.textContent=ok?"Preview finished.":"Preview stopped.";
 }catch(e){finish(false);out.textContent=job.cancelled?"Cancelled. Original take retained.":e.message;}
 finally{for(const fn of job.cleanup)fn();reviewJob=null;setReviewUI(false);el.controls=true;el.muted=false;stopViewing();muteTabForReview(false);}
}

// One shared review transport. Audio preview has no video playback; video preview
// draws the original picture and schedules the independent edited stems.
let previewSession=null,previewGeneration=0,seekingResume=false,previewRaf=0;
function takeDuration(t){return Math.max(.01,Math.min(t.seconds||Infinity,t.stems?.frames?t.stems.frames/t.stems.rate:Infinity));}
function updatePlayhead(p){const t=reviewTake;if(!t)return;const pos=Math.max(0,Math.min(takeDuration(t),Number(p)||0));$("reviewSeek").value=String(pos);$("reviewNow").textContent=formatTime(pos);$("reviewEnd").textContent=formatTime(takeDuration(t));}
function stopPreviewNodes(job){for(const n of job?.sources||[])try{n.stop();n.disconnect()}catch(e){}for(const n of Object.values(job?.gains||{}))try{n.disconnect()}catch(e){}if(job){job.sources=[];job.gains={};}}
function stopTakePreview(){
 previewGeneration++;if(previewRaf)cancelAnimationFrame(previewRaf);previewRaf=0;
 const job=previewSession;if(job){stopPreviewNodes(job);$("takePreview").pause();previewSession=null;muteTabForReview(false);}
 $("pauseRemix").disabled=true;$("stopPreview").disabled=true;$("pauseRemix").textContent="Play";$("reviewMode").textContent="Select audio or video preview.";
}
function pauseTakePreview(){
 const job=previewSession;if(!job)return;previewGeneration++;if(previewRaf)cancelAnimationFrame(previewRaf);
 stopPreviewNodes(job);$("takePreview").pause();job.playing=false;$("pauseRemix").textContent="Play";$("reviewMode").textContent=job.mode==="video"?"Video paused":"Audio paused";
 // Preserve the playhead and the selected mode. Do not restart shared backing.
}
function timelineSource(t,i,position,when,buf,dest){
 const src=audioCtx.createBufferSource(),g=audioCtx.createGain(),key=i?"backDb":"vocalDb";
 const shift=((t.offset||0)+(i?0:t.vocalOffset||0))/1000;
 src.buffer=buf;g.gain.value=dbGain(t[key]??0);src.connect(g);g.connect(dest);
 const skip=Math.max(0,position-shift);if(skip<buf.duration)src.start(when+Math.max(0,shift-position),skip);
 return {src,g,key};
}
function previewVideoAt(el,t,pos){
 return new Promise((resolve,reject)=>{
  let timer;const clean=()=>{clearTimeout(timer);el.removeEventListener("loadedmetadata",meta);el.removeEventListener("seeked",seeked);el.removeEventListener("error",failed);};
  const failed=()=>{clean();reject(Error("Video cannot be decoded or seeked."));};
  const seeked=()=>{clean();resolve();};
  const meta=()=>{if(Math.abs(el.currentTime-pos)<.02)return seeked();try{el.currentTime=pos;}catch(e){failed();}};
  timer=setTimeout(()=>{if(Math.abs(el.currentTime-pos)<.1)seeked();else failed();},5000);
  el.addEventListener("seeked",seeked);el.addEventListener("error",failed);el.addEventListener("loadedmetadata",meta);
  if(el.getAttribute("src")!==t.url){el.src=t.url;el.load();}else if(el.readyState>=1)meta();
 });
}
async function startTakePreview(mode){
 const t=reviewTake;if(!t||busy())return;
 if(!t.stems?.frames){if(mode==="video"){stopViewing();showSelectedTake(t);const el=$("takePreview");el.controls=true;el.muted=false;await el.play().catch(e=>{$("reviewMode").textContent=e.message;});$("reviewMode").textContent="Original video — no isolated stems.";}return;}
 const pos=Math.min(Number($("reviewSeek").value)||0,Math.max(0,takeDuration(t)-.01));
 stopTakePreview();const generation=++previewGeneration;
 const job={mode,playing:false,sources:[],gains:{}};previewSession=job;
 backing.pause();muteTabForReview(true);
 $("pauseRemix").disabled=false;$("stopPreview").disabled=false;$("reviewMode").textContent="Preparing "+mode+" preview…";
 const el=$("takePreview");
 try{
  await ensureContext();if(generation!==previewGeneration)return;
  // Save video playback is exclusive with stem-only preview.
  el.pause();el.muted=true;el.controls=false;
  $("cameraPreview").hidden=true;$("cameraEmpty").hidden=true;$("audioPreviewEmpty").hidden=mode!=="audio";$("takePreview").hidden=mode!=="video";$("backLive").hidden=false;
  if(mode==="video"){await previewVideoAt(el,t,pos);if(generation!==previewGeneration)return;await el.play();if(generation!==previewGeneration){el.pause();return;}}
  const when=audioCtx.currentTime+.015, startPos=mode==="video"?el.currentTime:pos;
  const bufs=[stemBuffer(audioCtx,t.stems,0)];if(t.stems.hasBacking)bufs.push(stemBuffer(audioCtx,t.stems,1));
  for(let i=0;i<bufs.length;i++){const {src,g,key}=timelineSource(t,i,startPos,when,bufs[i],audioCtx.destination);job.sources.push(src);job.gains[key]=g;}
  job.playing=true;$("pauseRemix").textContent="Pause";$("reviewMode").textContent=mode==="video"?"Video preview · edited sound":"Audio-only preview";
  const paint=()=>{if(previewGeneration!==generation||!job.playing)return;const p=mode==="video"?el.currentTime:startPos+Math.max(0,audioCtx.currentTime-when);updatePlayhead(p);if(p>=takeDuration(t)-.02||mode==="video"&&el.ended){pauseTakePreview();return;}previewRaf=requestAnimationFrame(paint);};paint();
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
 $("punchRecord").disabled=!connected||!$("rights").checked||!region||busy();
 $("punchCancel").disabled=!punchJob;
 for(const id of ["punchIn","punchOut","markIn","markOut"])$(id).disabled=!!punchJob||remixBusy();
 if(!punchJob)$("punchStatus").textContent=!connected?"Connect your vocal input before recording.":!region?"Select a valid 0.1–120 second interval in a take with isolated backing.":"Ready: 1.2 second lead-in, then the selected region. Original picture and backing stay unchanged.";
}
function patchVocal(original,fresh,start,end,lead){
 const s=original.stems,oldRate=s.rate,rate=fresh.rate;
 const shift=((original.offset||0)+(original.vocalOffset||0))/1000;
 const first=Math.max(0,Math.round((start-shift)*oldRate)),last=Math.min(s.frames,Math.round((end-shift)*oldRate));
 const freshStart=(lead-(original.vocalOffset||0)/1000)*rate;
 const l=new Float32Array(fresh.frames),r=new Float32Array(fresh.frames);let j=0;
 for(const p of fresh.parts)for(let k=0;k<p.length&&j<fresh.frames;k+=4,j++){l[j]=p[k];r[j]=p[k+1];}
 if(last<=first)throw Error("Selected region lies outside the vocal stem.");
 const fade=Math.min(Math.round(oldRate*.02),Math.floor((last-first)/2));let base=0,changed=0;
 const parts=s.parts.map(p=>{const n=p.length/4,next=base+n;if(next<=first||base>=last){base=next;return p;}
 const copy=p.slice();for(let i=Math.max(first,base);i<Math.min(last,next);i++){
  const sourcePos=freshStart+((i/oldRate+shift)-start)*rate,k=Math.floor(sourcePos),f=sourcePos-k;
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
 stopViewing();muteTabForReview(true);backing.pause();
 const job={cancelled:false,capture:null,source:null,gain:null};punchJob=job;sync();
 let fresh=null;
 try{
  await ensureContext();if(job.cancelled)throw Error("Cancelled");
  const lead=1.2,tail=1.2,reference=stemBuffer(audioCtx,t.stems,1);
  // Silent output from capture worklet; the only audible signal is recorded backing.
  job.capture=await prepareStemCapture(audioCtx,vocalRoute,null,audioCtx.destination);
  if(job.cancelled)throw Error("Cancelled");
  const now=audioCtx.currentTime;
  const src=audioCtx.createBufferSource(),g=audioCtx.createGain();src.buffer=reference;g.gain.value=dbGain(t.backDb??-12);src.connect(g);g.connect(audioCtx.destination);job.source=src;job.gain=g;
  const cueStart=region.start-lead,shift=(t.offset||0)/1000;
  let skip=Math.max(0,cueStart-shift),when=now+Math.max(0,shift-cueStart);
  startStems(job.capture);if(skip<reference.duration)src.start(when,skip);
  $("punchStatus").textContent="Recording vocal patch… backing lead-in, selected phrase, then short tail.";
  await new Promise(resolve=>{const timer=setTimeout(resolve,Math.ceil((lead+region.duration+tail)*1000));job.finish=()=>{clearTimeout(timer);resolve();};});
  fresh=await stopStems(job.capture);job.capture=null;
  if(job.cancelled||!audioTrack||audioTrack.readyState==="ended")throw Error("Retake cancelled or input disconnected.");
  const edited=patchVocal(t,fresh,region.start,region.end,lead);
  const name=t.name+" · vocal edit "+(++takeSequence);
  const newTake={...t,name,filename:t.filename.replace(/\.[^.]+$/,"")+"-vocal-edit-"+takeSequence+"."+ (t.mime.includes("mp4")?"mp4":"webm"),stems:edited,saved:false,patched:true,region:{start:region.start,end:region.end}};
  takes.push(newTake);punchJob=null;renderTakes();selectRemix(newTake);message("Vocal replacement saved as a new take. Preview and export it; original is unchanged.");
 }catch(e){if(job.capture)await stopStems(job.capture);$("punchStatus").textContent=job.cancelled?"Retake cancelled. Original retained.":e.message;}
 finally{try{job.source?.stop();job.source?.disconnect();job.gain?.disconnect();}catch(e){}punchJob=null;muteTabForReview(false);sync();}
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
