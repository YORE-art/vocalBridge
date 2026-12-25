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
function stemBuffer(ctx,s,bus){const n=s.frames,buf=ctx.createBuffer(2,n,s.rate);const left=buf.getChannelData(0),right=buf.getChannelData(1);let k=0;
 for(const p of s.parts)for(let i=0;i<p.length&&k<n;i+=4,k++){left[k]=p[i+bus*2];right[k]=p[i+bus*2+1];}return buf;}
function stemWav(s,bus){const bytes=44+s.frames*6,ab=new ArrayBuffer(bytes),v=new DataView(ab);const four=(at,t)=>{for(let i=0;i<4;i++)v.setUint8(at+i,t.charCodeAt(i));};four(0,"RIFF");v.setUint32(4,bytes-8,true);four(8,"WAVE");four(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,s.rate,true);v.setUint32(28,s.rate*6,true);v.setUint16(32,6,true);v.setUint16(34,24,true);four(36,"data");v.setUint32(40,bytes-44,true);
 let at=44;for(const p of s.parts)for(let n=0;n<p.length;n+=4)for(let ch=0;ch<2;ch++){const x=Math.max(-1,Math.min(1,p[n+bus*2+ch]||0));let q=Math.round(x*(x<0?8388608:8388607));v.setUint8(at++,q&255);v.setUint8(at++,q>>8&255);v.setUint8(at++,q>>16&255);}return new Blob([ab],{type:"audio/wav"});}
function saveBlob(blob,name){const u=URL.createObjectURL(blob),a=document.createElement("a");a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),3000);}
function remixName(t,suffix,ext){return t.filename.replace(/\.[^.]+$/,"")+"-"+suffix+"."+ext;}
function selectRemix(t){
 if(remixBusy())return;reviewTake=t;$("remixPanel").hidden=false;$("remixTitle").textContent=t.filename;$("remixVocal").value=t.vocalDb??-6;$("remixBack").value=t.backDb??-12;$("remixOffset").value=t.offset??0;$("remixVocalOffset").value=t.vocalOffset??0;
 $("remixHint").textContent=t.stems?.hasBacking?"Two independent stereo stems. Change the balance without changing your original take.":t.mixed?"This take contains a pre-mixed return; the embedded vocal and backing cannot be separated.":"Vocal-only take. No separate backing was captured.";
 const usable=!!t.stems?.frames;$("previewRemix").disabled=$("exportRemix").disabled=$("exportVocal").disabled=!usable;$("exportBack").disabled=$("remixBack").disabled=!usable||!t.stems.hasBacking;$("remixMessage").textContent=usable?(t.stems.complete?"Ready. Select Preview mix or export.":"Stem flush was incomplete; verify audio before export."):"No isolated stem data available. Download original video instead.";updateRemixValues();
 $("remixPanel").scrollIntoView?.({behavior:"smooth",block:"nearest"});
}
function updateRemixValues(){
 if(!reviewTake)return;
 for(const [id,key,out] of [["remixVocal","vocalDb","remixVocalDb"],["remixBack","backDb","remixBackDb"],["remixOffset","offset","remixOffsetText"],["remixVocalOffset","vocalOffset","remixVocalOffsetText"]]){
  const n=Number($(id).value);reviewTake[key]=n;$(out).textContent=n+((key==="offset"||key==="vocalOffset")?" ms":" dB");
 }
 if(reviewJob?.kind==="preview"){for(const [k,g] of Object.entries(reviewJob.gains||{}))g.gain.setTargetAtTime(dbGain(reviewTake[k]),audioCtx.currentTime,.01);}
}
function initRemix(){
 for(const id of ["remixVocal","remixBack","remixOffset","remixVocalOffset"])$(id).oninput=updateRemixValues;
 $("resetVocalOffset").onclick=()=>{$("remixVocalOffset").value=0;updateRemixValues();};
 $("previewRemix").onclick=()=>runRemix(false);$("exportRemix").onclick=()=>runRemix(true);$("cancelRemix").onclick=()=>cancelReview();
 $("exportVocal").onclick=()=>{if(reviewTake?.stems)saveBlob(stemWav(reviewTake.stems,0),remixName(reviewTake,"vocal","wav"));};
 $("exportBack").onclick=()=>{if(reviewTake?.stems?.hasBacking)saveBlob(stemWav(reviewTake.stems,1),remixName(reviewTake,"backing","wav"));};
}
function setReviewUI(on,exporting=false){
 $("remixState").textContent=on?(exporting?"EXPORTING":"PREVIEW"):"READY";$("cancelRemix").disabled=!on;$("remixProgress").hidden=!on;
 for(const id of ["previewRemix","exportRemix","exportVocal","exportBack","remixFormat","remixOffset","remixVocalOffset","resetVocalOffset","record","disconnect","connect","backLive"])$(id).disabled=on;
 $("remixVocal").disabled=exporting;$("remixBack").disabled=exporting||!reviewTake?.stems?.hasBacking;
 document.querySelectorAll(".take-actions button").forEach(b=>b.disabled=on);
 if(!on){$("exportBack").disabled=!reviewTake?.stems?.hasBacking;sync();}
}
function cancelReview(){if(!reviewJob)return;reviewJob.cancelled=true;reviewJob.finish?.(false);}
async function runRemix(exporting){
 const t=reviewTake;if(!t?.stems?.frames||busy()||reviewJob)return;let job={kind:exporting?"export":"preview",cancelled:false,sources:[],gains:{},cleanup:[]};reviewJob=job;setReviewUI(true,exporting);
 const out=$("remixMessage");out.textContent=exporting?"Rendering in real time. Keep this page visible.":"Playing original video with the adjusted stem mix.";
 let el=$("takePreview"),r,mediaStream=null,recParts=[],finishResolve,rafId=0,dest=null,completed=false;
 const finish=(ok)=>{if(completed)return;completed=true;el.pause();if(rafId)cancelAnimationFrame(rafId);for(const n of job.sources)try{n.stop();n.disconnect()}catch(_){}for(const n of Object.values(job.gains))try{n.disconnect()}catch(_){}if(r&&r.state!=="inactive")try{r.stop()}catch(_){}mediaStream?.getTracks().forEach(x=>x.stop());dest?.stream.getTracks().forEach(x=>x.stop());finishResolve?.(ok);};
 job.finish=finish;
 try{
  await ensureContext();if(job.cancelled)throw Error("Cancelled");
  // Don't play microphones back into a live loopback while reviewing/exporting.
  stopViewing();viewed=t;$("cameraPreview").hidden=true;$("cameraEmpty").hidden=true;$("takePreview").hidden=false;$("backLive").hidden=false;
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
  if(exporting&&job.recordDone){await job.recordDone;if(ok&&!job.cancelled&&recParts.length){const mime=r.mimeType,blob=new Blob(recParts,{type:mime});saveBlob(blob,remixName(t,"remix",mime.includes("mp4")?"mp4":"webm"));out.textContent="Remixed video download requested.";}else out.textContent="Export cancelled; original take retained.";}
  else out.textContent=ok?"Preview finished.":"Preview stopped.";
 }catch(e){finish(false);out.textContent=job.cancelled?"Cancelled. Original take retained.":e.message;}
 finally{for(const fn of job.cleanup)fn();reviewJob=null;setReviewUI(false);el.controls=true;el.muted=false;stopViewing();}
}
