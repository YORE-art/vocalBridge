"use strict";
const $=id=>document.getElementById(id);
let mode="pro", backingType="web", stream=null, videoTrack=null, audioTrack=null, audioCtx=null, inputNode=null,
 split=null, analyserL=null, analyserR=null, monitorGain=null, monitorOn=false, channels=null, raf=0,
 connected=false, connecting=false, epoch=0, recorder=null, stopping=false, chunks=[], recordGraph=null,
 tick=null, regionTimer=null, startAt=0, recordingMeta=null, takeSequence=0, takes=[], viewed=null,
 localURL=null, localNode=null, localGain=null, pendingFailure="";
let sharedTab=null,backStream=null,backTrack=null,backNode=null,backSplit=null,backAnalyserL=null,backAnalyserR=null,backChannels=null,vocalRoute=null,routeNodes=[],unlocking=false,localSplit=null,localAnalyserL=null,localAnalyserR=null;
const message=(t)=>$("statusMsg").textContent=t;
const backing=$("backing");
const descriptions={
 web:"Paste a link, or share an already open browser tab.",
 local:"Choose your own audio or video file. It will be recorded as a separate backing track.",
 daw:"Connect an isolated DAW backing return, separate from the Bridge vocal bus.",
 app:"Send your desktop player to a separate Windows loopback or virtual cable, then connect it below.",
 system:"Choose an isolated system-audio loopback. Do not include your DAW vocal in the loopback.",
 none:"Record without an independent accompaniment. A pre-mixed DAW return cannot be separated later."
};
const endpointMode=()=>["daw","app","system"].includes(backingType);
function backingReady(){if(backingType==="none")return true;if(backingType==="local")return !!localURL&&$("mixBacking").checked;return !!backTrack&&backTrack.readyState==="live"&&backingSignalSeen&&(backingType==="web"?backStream===sharedTab:backStream!==sharedTab);}
function backingRequirement(){if(backingType==="local")return "Choose your local media file and enable Include backing.";if(!backTrack)return backingType==="web"?"Share a browser tab with its audio enabled. Pasting a link alone does not connect sound.":"Connect a separate backing input first.";return "Play the accompaniment until the backing signal indicator turns green.";}
const busy=()=>!!recorder||stopping||remixBusy()||punchBusy();
let currentStep=1;
const stepInfo=[null,["Connect vocal & camera","Open Bridge in your DAW, confirm isolated routing, then connect."],["Connect backing","Choose a source, share its audio, and check the backing meter before recording."],["Record performance","Check both levels. Sing using direct DAW monitoring."],["Edit & export","Choose a take, preview, adjust the mix, or record a vocal retake."]];
function showStep(n){if((busy()||connecting)&&n!==currentStep)return;if(n===3&&(!connected||!backingReady())){message(!connected?"Connect vocal and camera first.":backingRequirement());n=connected?2:1;}currentStep=Math.max(1,Math.min(4,n));$("workspace").setAttribute("data-step",String(currentStep));$("stepTitle").textContent=stepInfo[currentStep][0];$("stepHint").textContent=stepInfo[currentStep][1];for(let i=1;i<=4;i++)$("step"+i).setAttribute("aria-current",i===currentStep?"step":"false");for(const panel of document.querySelectorAll("[data-steps]")){const on=panel.dataset.steps.split(" ").includes(String(currentStep));panel.classList.toggle("step-hidden",!on);}$("prevStep").disabled=currentStep===1;$("nextStep").disabled=currentStep===4;$("nextStep").textContent=currentStep===4?"Done":("Next: "+["","Backing","Record","Edit"][currentStep]+" →");$("stageTitle").textContent=currentStep===4?"Take preview":"Live capture";$("reviewTransport").hidden=currentStep!==4||!reviewTake;
 if(currentStep!==4){stopViewing();muteTabForReview(false);if(connected){const vs=videoTrack?.getSettings()||{};$("cameraInfo").textContent=(vs.width||"?")+" × "+(vs.height||"?");}}else {$("reviewTabWarning").hidden=!(sharedTab&&!tabSuppressed);if(reviewTake)showSelectedTake(reviewTake); }}
for(let i=1;i<=4;i++)$("step"+i).onclick=()=>showStep(i);$("prevStep").onclick=()=>showStep(currentStep-1);$("nextStep").onclick=()=>{if(currentStep===1&&!connected){message("Connect the vocal input and camera first.");return;}if(currentStep===2&&!backingReady()){message(backingRequirement());return;}showStep(currentStep+1);};
let backingSignalSeen=false;
let tabPending=false,tabRequest=0,tabError="",tabBasicRetry=false;
let tabMonitorSource=null,tabMonitorGain=null,tabSuppressed=false,tabMuted=false,tabReviewMute=false;
function updateTabMonitor(){const level=Number($("tabVolume").value)/100;$("tabVolumeText").textContent=Math.round(level*100)+"%";$("tabMute").textContent=tabMuted?"Unmute":"Mute";$("tabMute").setAttribute("aria-pressed",String(tabMuted));if(tabMonitorGain)tabMonitorGain.gain.setTargetAtTime(tabMuted||tabReviewMute?0:level,audioCtx.currentTime,.015);}
function muteTabForReview(on){tabReviewMute=on;updateTabMonitor();}
function detachTabMonitor(){try{tabMonitorSource?.disconnect();tabMonitorGain?.disconnect()}catch(e){}tabMonitorSource=tabMonitorGain=null;tabSuppressed=false;tabMuted=false;tabReviewMute=false;}
async function enableTabPlayback(display){
 if(tabMonitorGain)return;await ensureContext();if(sharedTab!==display)return;
 const track=display.getAudioTracks()[0];tabMonitorSource=audioCtx.createMediaStreamSource(new MediaStream([track]));
 tabMonitorGain=audioCtx.createGain();tabMonitorGain.gain.value=0;tabMonitorSource.connect(tabMonitorGain);tabMonitorGain.connect(audioCtx.destination);updateTabMonitor();
}
async function setupTabMonitor(display){
 const track=display.getAudioTracks()[0],setting=track.getSettings().suppressLocalAudioPlayback;
 tabSuppressed=setting===true||display.getVideoTracks()[0]?.getSettings().suppressLocalAudioPlayback===true;
 // Never block the capture connection on optional monitor configuration.
 if(sharedTab!==display)return;
 $("tabMonitorOverride").checked=false;
 $("tabMonitorFallback").hidden=tabSuppressed;
 $("tabMonitorStatus").textContent=tabSuppressed?"Playback routed through VocalRoom. Change headphone volume during recording.":"Browser did not confirm suppression. If the original tab is inaudible, enable playback here; otherwise use its own volume.";
 if(tabSuppressed)await enableTabPlayback(display);
}
$("tabMonitorOverride").onchange=async()=>{
 if(!sharedTab)return;
 if($("tabMonitorOverride").checked){try{await enableTabPlayback(sharedTab);$("tabMonitorStatus").textContent="Captured tab playback enabled. If you hear double audio, turn it off."; }catch(e){$("tabMonitorOverride").checked=false;message("Playback could not be enabled: "+e.message);}}
 else if(!tabSuppressed){try{tabMonitorSource?.disconnect();tabMonitorGain?.disconnect();}catch(e){}tabMonitorSource=tabMonitorGain=null;$("tabMonitorStatus").textContent="Original player controls the headphone volume.";}
 sync();
};
$("tabVolume").oninput=updateTabMonitor;$("tabMute").onclick=()=>{tabMuted=!tabMuted;updateTabMonitor();};
function sync(){
 const locked=connected||connecting||busy()||unlocking;
 ["camera","audio","resolution","fps","vocalSource","channelMode","routeConfirm","unlockInputs"].forEach(id=>$(id).disabled=locked);
 if($("vocalSource").value==="bridge"){$("audio").disabled=true;$("channelMode").disabled=true;$("channelMode").value="stereo";}
 $("connect").disabled=connected||connecting||busy()||unlocking;
 $("captureTab").disabled=(connecting&&!tabPending)||tabPending||busy()||backingType!=="web";
 $("captureTab").textContent=tabPending?"Waiting for browser…":sharedTab?"Choose another tab":"Share tab audio";
 $("cancelTabShare").hidden=!tabPending;$("releaseTab").disabled=tabPending||connecting||busy()||!sharedTab;
 $("tabVolume").disabled=!tabMonitorGain;$("tabMute").disabled=!tabMonitorGain;
 $("tabRetry").hidden=!tabBasicRetry||tabPending||!!sharedTab;
 $("basicTabShare").disabled=connecting||busy()||tabPending;
 $("tabState").textContent=tabPending?"Choose a browser tab in the sharing dialog and enable Share tab audio. If no dialog opens, cancel the request and retry basic sharing.":sharedTab?(backingSignalSeen?"✓ Audio received — ready to record":"Audio track connected — play the tab to verify sound"):tabError||(!$("rights").checked?"Confirm recording permission above before sharing.":"Ready — click Share tab audio.");
 $("tabState").setAttribute("data-state",sharedTab&&backingSignalSeen?"ready":tabPending||tabError||sharedTab?"warning":"");
 $("backInput").disabled=connecting||busy()||!!backTrack;
 $("connectBacking").disabled=!connected||connecting||busy()||!!backTrack||!$("backInput").value||!endpointMode();
 $("refreshBacking").disabled=connecting||busy();$("releaseBacking").disabled=connecting||busy()||!backTrack||!!sharedTab;
 $("url").disabled=connecting||busy();$("openWebsite").disabled=connecting||busy()||!validWebsiteURL();
 const tabSettings=sharedTab?.getAudioTracks()[0]?.getSettings();
 $("tabAudioInfo").textContent=tabSettings?((tabSettings.channelCount===2?"2 channels · stereo format":tabSettings.channelCount===1?"1 channel · mono":tabSettings.channelCount?tabSettings.channelCount+" channels":"Channel count not reported")+(tabSettings.sampleRate?" · "+tabSettings.sampleRate+" Hz":"")):"";
 $("tabMix").hidden=!sharedTab;$("localMonitorMix").hidden=backingType!=="local"||!localURL;$("endpointMonitorNote").hidden=!endpointMode();
 $("emptyConnect").disabled=$("connect").disabled;
 $("disconnect").disabled=!(connected||connecting)||busy();
 $("connect").textContent=connecting?"Waiting for permission…":connected?"Connected":"Connect devices";
 $("record").disabled=!connected||connecting||busy()||!$("rights").checked||!backingReady();
 $("backGain").disabled=!(backTrack||sharedTab||(backingType==="local"&&$("mixBacking").checked&&localURL));
 $("backStatus").textContent=backTrack?(backingSignalSeen?"VERIFIED":"CHECK SIGNAL"):backingType==="local"&&localURL?"LOCAL FILE": "NONE";
 $("mixHint").textContent=$("vocalSource").value==="mix"?"The vocal fader controls the entire pre-mixed return; individual stems cannot be separated.":"Recording faders set video mix. The headphone playback control changes your backing listening level independently.";
 $("stop").disabled=!recorder||stopping;
 ["pro","std","output","recordFormat","takeType","takeName","regionStart","regionEnd","localFile","chooseMedia","startBacking","mixBacking","rights"].forEach(id=>$(id).disabled=busy());
 for(const e of $("sourceButtons").querySelectorAll("button"))e.disabled=busy()||connecting;
 $("pro").setAttribute("aria-pressed",String(mode==="pro"));$("std").setAttribute("aria-pressed",String(mode==="std"));
 $("internal").hidden=mode==="pro";
 $("headerStatus").textContent=mode==="pro"?"Professional · DAW direct":monitorOn?"Standard · monitor on":"Standard · monitor muted";
 $("monitorSubtitle").textContent=mode==="pro"?"External DAW output":"Internal playback";
 $("modeNote").textContent=mode==="pro"?"DAW → audio interface. Captured audio is recorded and metered, not returned to your headphones.":"Internal vocal monitoring uses an additional buffered path. Disable duplicate DAW monitoring and use an isolated input.";
 $("arm").disabled=mode!=="std"||!connected||busy()||(!monitorOn&&!$("safe").checked);
 $("arm").textContent=monitorOn?"Mute internal playback":"Enable internal playback";
 // The mute action must remain available during capture.
 if(monitorOn)$("arm").disabled=false;
 $("safe").disabled=busy()&&!monitorOn;
 $("meterStatus").textContent=connected?"CONNECTED":"DISCONNECTED";
 $("liveState").textContent=stopping?"FINALISING":recorder?"RECORDING":connected?"LIVE":"STANDBY";
 $("liveState").className=recorder?"pill recording":"pill";
 $("recordBadge").hidden=!recorder||stopping;
 $("recordFormat").disabled=busy();$("regionFields").hidden=$("takeType").value!=="region";
 $("takeCounter").textContent=takes.length+" take"+(takes.length===1?"":"s");$("takeCount").textContent=String(takes.length);
 document.querySelectorAll(".take-actions button").forEach(b=>b.disabled=busy());
 syncPunchUI();for(let i=1;i<=4;i++)$("step"+i).disabled=busy()&&i!==currentStep;$("prevStep").disabled=busy()||currentStep===1;$("nextStep").disabled=busy()||connecting||currentStep===4;
}
function formatTime(seconds){if(!Number.isFinite(seconds))return "00:00";const t=Math.max(0,Math.floor(seconds));return String(Math.floor(t/60)).padStart(2,"0")+":"+String(t%60).padStart(2,"0")}
function safeName(s){return (s.trim().replace(/[^\p{L}\p{N} _.-]/gu,"_").replace(/[. ]+$/g,"").slice(0,75)||"Live performance")}
function stopMonitor(){
 monitorOn=false;
 if(monitorGain){try{monitorGain.gain.setValueAtTime(0,audioCtx.currentTime);vocalRoute?.disconnect(monitorGain);monitorGain.disconnect()}catch(e){}monitorGain=null}
 sync();
}
function updateMonitorGain(){
 const d=Number($("monitorGain").value);$("monitorText").textContent=(d<0?"−"+Math.abs(d):d)+" dB";
 if(monitorOn&&monitorGain)monitorGain.gain.setTargetAtTime(Math.pow(10,d/20),audioCtx.currentTime,.015);
}
$("monitorGain").oninput=updateMonitorGain;$("safe").onchange=()=>{if(!$("safe").checked)stopMonitor();sync()};
async function ensureContext(){
 if(!audioCtx||audioCtx.state==="closed"){const C=window.AudioContext||window.webkitAudioContext;if(!C)throw new Error("Web Audio unavailable");audioCtx=new C({latencyHint:"interactive"});localNode=null;localGain=null;localSplit=localAnalyserL=localAnalyserR=null}
 if(audioCtx.state==="suspended")await audioCtx.resume();
 return audioCtx;
}
async function setOutput(){
 const id=$("output").value;
 try{
  if(typeof backing.setSinkId==="function")await backing.setSinkId(id);
  else if(id&&!localNode)throw Error("Local player output selection unavailable. Use Windows Sound Settings.");
  if(audioCtx&&typeof audioCtx.setSinkId==="function")await audioCtx.setSinkId(id);
  else if(id&&(monitorOn||localNode))throw Error("Selected output unavailable in this browser. Use Windows Sound Settings.");
 }catch(e){stopMonitor();message("Output selection failed. Internal monitor muted. "+e.message);return false}
 return true;
}
$("output").onchange=setOutput;
async function arm(){
 if(monitorOn){stopMonitor();message("Internal playback muted.");return}
 if(busy()||mode!=="std"||!connected||!$("safe").checked||!inputNode)return;
 try{
   await ensureContext();if(!await setOutput())return;
   if(busy()||mode!=="std"||!connected||!$("safe").checked||!inputNode)return;
   monitorGain=audioCtx.createGain();monitorGain.gain.value=0;vocalRoute.connect(monitorGain);monitorGain.connect(audioCtx.destination);
   monitorOn=true;updateMonitorGain();sync();message("Internal playback enabled. Mute immediately if you hear feedback.");
 }catch(e){stopMonitor();message("Internal playback failed: "+e.message)}
}
$("arm").onclick=arm;
function switchMode(next){
 if(busy()||mode===next||next!=="pro")return;
 stopMonitor();mode=next;$("safe").checked=false;sync();
 message(mode==="pro"?"Professional mode: DAW direct; no internal vocal playback.":"Standard mode: enable internal playback only with an isolated input and headphones.");
}
$("pro").onclick=()=>switchMode("pro");$("std").onclick=()=>switchMode("std");
function listOptions(node,devices,kind,label){
 const p=node.value;node.replaceChildren(new Option(kind==="audiooutput"?"System default":kind==="videoinput"?"Default camera":node===$("backInput")?"Select an isolated backing input":"Select an input",""));
 devices.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=="default"&&d.deviceId!=="communications").forEach((d,i)=>node.append(new Option(d.label||label+" "+(i+1),d.deviceId)));
 if([...node.options].some(o=>o.value===p))node.value=p;
}
async function enumerate(){
 if(!navigator.mediaDevices?.enumerateDevices)return;
 try{const d=await navigator.mediaDevices.enumerateDevices();listOptions($("camera"),d,"videoinput","Camera");listOptions($("audio"),d,"audioinput","Input");listOptions($("backInput"),d,"audioinput","Input");listOptions($("output"),d,"audiooutput","Output")}catch(e){message("Device list unavailable: "+e.message)}
}
$("unlockInputs").onclick=async()=>{if(connected||connecting||unlocking)return;unlocking=true;sync();let access;try{access=await navigator.mediaDevices.getUserMedia({audio:true,video:false});await enumerate();message("Select the named DAW return and optional separate backing endpoint. No default microphone is selected automatically.")}catch(e){message("Audio permission failed: "+e.message)}finally{access?.getTracks().forEach(t=>t.stop());unlocking=false;sync()}};
$("vocalSource").onchange=()=>{const v=$("vocalSource").value;$("channelMode").value=v==="mic"?"left":"stereo";$("inputHint").textContent=v==="bridge"?"Receive the stereo bus from the VST3; no microphone capture is needed.":v==="mic"?"Direct physical microphone: dry audio, no DAW effects.":v==="mix"?"Choose a single pre-mixed stereo return. Vocal fader adjusts the whole mix.":"Choose a named DAW-only stereo endpoint, not the physical microphone.";sync()};
$("refresh").onclick=enumerate;navigator.mediaDevices?.addEventListener?.("devicechange",enumerate);
function resetMeter(){
 for(const side of ["L","R"]){$("level"+side).style.width=$("backLevel"+side).style.width="0%";$("db"+side).textContent=$("backDb"+side).textContent="−∞"}
}
function paintMeters(){
 const l=new Float32Array(analyserL.fftSize),r=new Float32Array(analyserR.fftSize);
 function peak(an,b){an.getFloatTimeDomainData(b);let p=0;for(const x of b)p=Math.max(p,Math.abs(x));return p>0?Math.max(-120,20*Math.log10(p)):-120}
 function loop(){if(!connected||!analyserL||!analyserR)return;const a=peak(analyserL,l),b=channels===1?-120:peak(analyserR,r);
  for(const [side,v] of [["L",a],["R",b]]){$("level"+side).style.width=Math.max(0,Math.min(100,(v+60)*100/60))+"%";$("db"+side).textContent=side==="R"&&channels===1?"N/A":v<=-100?"−∞":v.toFixed(1)}
  const useLocal=backingType==="local"&&$("mixBacking").checked&&!backTrack;const aL=backAnalyserL||(useLocal?localAnalyserL:null),aR=backAnalyserR||(useLocal?localAnalyserR:null);
  const backL=aL?peak(aL,l):-120,backR=aR&&backChannels!==1?peak(aR,r):-120;
  if(backTrack&&!backingSignalSeen&&Math.max(backL,backR)>-55){backingSignalSeen=true;sync();}
  $("backSignal").textContent=backTrack||useLocal?(Math.max(backL,backR)>-55?"✓ Audio signal received":backingSignalSeen?"✓ Verified · currently quiet":"No signal yet · play the accompaniment"):"No independent backing connected";
  $("backSignal").setAttribute("data-state",backingSignalSeen||useLocal&&localURL?"ready":"warning");
  for(const [side,v] of [["L",backL],["R",backR]]){$("backLevel"+side).style.width=Math.max(0,Math.min(100,(v+60)*100/60))+"%";$("backDb"+side).textContent=side==="R"&&backChannels===1?"N/A":v<=-100?"−∞":v.toFixed(1)}
  raf=requestAnimationFrame(loop);
 }loop();
}
function stopViewing(){
 stopTakePreview();
 $("takePreview").pause();$("takePreview").removeAttribute("src");$("takePreview").load();$("takePreview").hidden=true;$("audioPreviewEmpty").hidden=true;viewed=null;
 $("backLive").hidden=true;$("cameraPreview").hidden=!connected;$("cameraEmpty").hidden=connected;
}
$("backLive").onclick=stopViewing;
function release(){
 if(busy())return;if(tabPending)cancelTabRequest();
 if(typeof disconnectBridge==="function")disconnectBridge();
 epoch++;connecting=false;releaseBackingSource();stopMonitor();connected=false;if(raf)cancelAnimationFrame(raf);raf=0;
 if(stream)stream.getTracks().forEach(t=>t.stop());backStream?.getTracks().forEach(t=>t.stop());sharedTab?.getTracks().forEach(t=>t.stop());sharedTab=null;
 for(const n of [inputNode,split,analyserL,analyserR,backNode,backSplit,backAnalyserL,backAnalyserR,...routeNodes])try{n?.disconnect()}catch(e){}
 backStream=backTrack=backNode=backSplit=backAnalyserL=backAnalyserR=backChannels=vocalRoute=null;routeNodes=[];$("actualBackChannels").textContent="—";stream=null;videoTrack=null;audioTrack=null;inputNode=null;split=null;analyserL=null;analyserR=null;channels=null;
 $("cameraPreview").srcObject=null;stopViewing();$("cameraInfo").textContent="Camera disconnected";$("actualVideo").textContent=$("actualChannels").textContent=$("actualRate").textContent="—";
 $("safe").checked=false;resetMeter();sync();
}
$("disconnect").onclick=()=>{release();message("Camera and audio input released.")};
function setTabError(text,retry=false){tabError=text;tabBasicRetry=retry;message(text);sync();}
function tabErrorMessage(e){const name=e?.name||"Error",detail=e?.message||"";
 if(name==="NotAllowedError")return "Sharing cancelled or denied. Click Share tab audio again and allow the browser picker. If the browser blocks it, check site permissions.";
 if(name==="InvalidStateError")return "The browser requires a direct click in its active window. Return to this tab, then press Share tab audio again.";
 if(name==="NotReadableError"||name==="AbortError")return "The browser could not capture that tab. Try another tab, close any old sharing session, or retry basic sharing.";
 if(name==="NotFoundError")return "No shareable tab was available. Open a backing player in another browser tab first.";
 return name+": "+(detail||"Unable to share tab audio.");
}
function cancelTabRequest(){if(!tabPending)return;tabRequest++;tabPending=false;connecting=false;setTabError("Request cancelled. Close any open browser sharing dialog and click Share tab audio again.",true);}
async function shareAuthorizedTab(basic=false){
 if(busy()||connecting||tabPending||backingType!=="web"){setTabError("Finish the current operation before sharing a tab.");return;}
 if(!$("rights").checked){setTabError("Tick the recording permission checkbox above first.");$("rights").focus?.();return;}
 if(!navigator.mediaDevices?.getDisplayMedia){setTabError("Tab sharing is unavailable in this browser context. Open the plugin page in desktop Edge or Chrome.");return;}
 if($( "vocalSource").value==="mix"){setTabError("Use an isolated vocal source, not a pre-mixed return.");return;}
 if(backTrack||sharedTab)releaseBackingSource();
 tabError="";tabBasicRetry=false;const request=++tabRequest;tabPending=true;connecting=true;sync();message("Waiting for browser tab sharing permission.");
 let display=null;
 try{
  // Keep the call directly in the click event; never await another operation first.
  // Basic capture is an explicit new click because failed calls consume user activation.
  const constraints=basic?{video:true,audio:true}:{video:{displaySurface:"browser"},audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,suppressLocalAudioPlayback:true},preferCurrentTab:false,selfBrowserSurface:"exclude",systemAudio:"exclude"};
  display=await navigator.mediaDevices.getDisplayMedia(constraints);
  if(request!==tabRequest){display.getTracks().forEach(t=>t.stop());return;}
  if(!display.getAudioTracks().some(t=>t.readyState==="live"))throw Error("No tab audio was shared. Select a browser tab and enable Share tab audio in the picker.");
  if(display.getVideoTracks()[0]?.getSettings().displaySurface&&display.getVideoTracks()[0].getSettings().displaySurface!=="browser")throw Error("Select a browser tab, not a window or screen.");
  sharedTab=display;if(connected)attachBacking(display);else watchBacking(display);
  // Release capture controls immediately. Monitoring failures cannot discard a valid audio track.
  tabPending=false;connecting=false;sync();
  message(connected?"Tab audio connected. Play the tab and check the backing meter.":"Tab audio connected. Connect your vocal and camera next.");
  // Resolve the recording graph without waiting for monitor output or audio-context resume.
  setupTabMonitor(display).then(()=>{if(sharedTab===display)sync();}).catch(e=>{if(sharedTab!==display)return;$("tabMonitorFallback").hidden=false;$("tabMonitorStatus").textContent="Audio capture is connected. Headphone playback setup failed: "+e.message;sync();});
 }catch(e){
  if(display&&sharedTab!==display)display.getTracks().forEach(t=>t.stop());
  if(request!==tabRequest)return;
  if(sharedTab===display&&display)releaseSharedTab();
  tabPending=false;connecting=false;setTabError("Tab sharing failed: "+tabErrorMessage(e),true);
 }finally{if(request===tabRequest){tabPending=false;connecting=false;sync();}}
}
$("captureTab").onclick=()=>shareAuthorizedTab(false);
$("basicTabShare").onclick=()=>shareAuthorizedTab(true);
$("cancelTabShare").onclick=cancelTabRequest;
function releaseBackingSource(){const previous=backStream,tab=sharedTab;tabError="";tabBasicRetry=false;sharedTab=null;backStream=null;backTrack=null;backingSignalSeen=false;detachTabMonitor();for(const node of [backNode,backSplit,backAnalyserL,backAnalyserR])try{node?.disconnect()}catch(e){}backNode=backSplit=backAnalyserL=backAnalyserR=backChannels=null;previous?.getTracks().forEach(t=>t.stop());if(tab!==previous)tab?.getTracks().forEach(t=>t.stop());$("actualBackChannels").textContent="—";$("backSignal").textContent="No independent backing connected";sync();}
function releaseSharedTab(){releaseBackingSource();}
$("releaseTab").onclick=$("releaseBacking").onclick=()=>{if(!busy())releaseBackingSource();};
function watchBacking(second){for(const t of second.getTracks())t.addEventListener("ended",()=>{if(backStream!==second&&sharedTab!==second)return;if(recorder){pendingFailure="Backing source disconnected.";stopRecording();}else{releaseBackingSource();message("Backing disconnected. Vocal and camera are still connected.");}},{once:true});}
function attachBacking(second){backingSignalSeen=false;backStream=second;backTrack=second.getAudioTracks()[0];backChannels=backTrack.getSettings().channelCount||null;backNode=audioCtx.createMediaStreamSource(new MediaStream([backTrack]));backSplit=audioCtx.createChannelSplitter(2);backAnalyserL=audioCtx.createAnalyser();backAnalyserR=audioCtx.createAnalyser();backAnalyserL.fftSize=backAnalyserR.fftSize=1024;backNode.connect(backSplit);backSplit.connect(backAnalyserL,0);backSplit.connect(backAnalyserR,1);$("actualBackChannels").textContent=backChannels===2?"2 · reported":backChannels===1?"1 · mono":"Unknown";watchBacking(second);}
async function connectBackingEndpoint(){
 if(!connected||connecting||busy()||!endpointMode()||!$("backInput").value)return;
 if(!$("rights").checked){message("Confirm recording permission first.");return;}
 if($("vocalSource").value==="mix"){message("Select an isolated vocal return instead of a pre-mixed return.");return;}
 const id=$("backInput").value;if($("vocalSource").value!=="bridge"&&id===$("audio").value){message("Select a different input from the vocal return.");return;}
 if(backTrack||sharedTab)releaseBackingSource();
 connecting=true;sync();let second;
 try{second=await navigator.mediaDevices.getUserMedia({video:false,audio:{deviceId:{exact:id},channelCount:{ideal:2},echoCancellation:false,noiseSuppression:false,autoGainControl:false}});if(!second.getAudioTracks().length)throw Error("No audio returned");await ensureContext();attachBacking(second);message("Separate backing input connected. Play the accompaniment to verify its signal.");}
 catch(e){second?.getTracks().forEach(t=>t.stop());releaseBackingSource();message("Backing connection failed: "+e.message);}
 finally{connecting=false;sync();}
}
$("connectBacking").onclick=connectBackingEndpoint;$("backInput").onchange=sync;$("refreshBacking").onclick=async()=>{if(busy()||connecting)return;connecting=true;sync();let access;try{access=await navigator.mediaDevices.getUserMedia({audio:true,video:false});await enumerate();message("Select an isolated backing endpoint.");}catch(e){message("Cannot list audio inputs: "+e.message);}finally{access?.getTracks().forEach(t=>t.stop());connecting=false;sync();}};
async function connect(){
 if(connected||connecting||busy()||unlocking)return;
 const useBridge=$("vocalSource").value==="bridge";
 if(!useBridge&&!$("audio").value){message("Select a named vocal/DAW recording input first. Click Show audio device names if necessary.");return}
 if(!$("routeConfirm").checked){message("Confirm that the input routing is isolated before connecting.");return}
 if(sharedTab&&$("vocalSource").value==="mix"){message("Choose a DAW-only vocal return before adding tab backing.");return}
 if(!navigator.mediaDevices?.getUserMedia){message("Camera/audio access is unavailable in this browser context. Try opening the file in desktop Edge or Chrome.");return}
 const token=++epoch;connecting=true;sync();message("Allow camera and audio access when prompted. Nothing is being recorded yet.");
 const v={width:{ideal:Number($("resolution").value)*16/9},height:{ideal:Number($("resolution").value)},frameRate:{ideal:Number($("fps").value)}};
 v.width.ideal=Math.round(v.width.ideal);
 const a={channelCount:{ideal:2},echoCancellation:false,noiseSuppression:false,autoGainControl:false};
 if($("camera").value)v.deviceId={exact:$("camera").value};if($("audio").value)a.deviceId={exact:$("audio").value};
 let incoming=null,second=null;
 try{
  incoming=await navigator.mediaDevices.getUserMedia({video:v,audio:useBridge?false:a});
  if(useBridge){await ensureContext();const track=await connectBridge(audioCtx);incoming.addTrack(track);}
  if(token!==epoch){incoming.getTracks().forEach(t=>t.stop());return}
  const vc=incoming.getVideoTracks()[0],ac=incoming.getAudioTracks()[0];if(!vc||!ac)throw Error("Both camera and audio input are required.");
  if(sharedTab&&backingType==="web"){second=sharedTab;}
  await ensureContext();
  if(token!==epoch){incoming.getTracks().forEach(t=>t.stop());second?.getTracks().forEach(t=>t.stop());return}
  stream=incoming;videoTrack=vc;audioTrack=ac;channels=useBridge?2:ac.getSettings().channelCount||null;
  // Meter graph only; no connection from input to the playback destination in Professional mode.
  inputNode=audioCtx.createMediaStreamSource(new MediaStream([audioTrack]));split=audioCtx.createChannelSplitter(2);
  analyserL=audioCtx.createAnalyser();analyserR=audioCtx.createAnalyser();analyserL.fftSize=1024;analyserR.fftSize=1024;
  inputNode.connect(split);split.connect(analyserL,0);split.connect(analyserR,1);
  vocalRoute=inputNode;
  if($("channelMode").value!=="stereo"){const merger=audioCtx.createChannelMerger(2);const index=$("channelMode").value==="right"?1:0;split.connect(merger,index,0);split.connect(merger,index,1);vocalRoute=merger;routeNodes.push(merger)}
  if(second)attachBacking(second);
  connected=true;connecting=false;stopViewing();$("cameraPreview").muted=true;
  $("cameraPreview").srcObject=new MediaStream([videoTrack]);$("cameraPreview").play().catch(()=>{});
  const vset=vc.getSettings(),aset=ac.getSettings();const videoInfo=(vset.width||"?")+" × "+(vset.height||"?")+" · "+(vset.frameRate?Math.round(vset.frameRate)+" fps":"fps unknown");
  $("actualVideo").textContent=videoInfo;$("cameraInfo").textContent=videoInfo;
  $("actualChannels").textContent=channels===2?"2 · stereo":channels===1?"1 · mono":channels?channels+" · reported":"Unknown";
  $("actualRate").textContent=aset.sampleRate?aset.sampleRate+" Hz (input)":audioCtx.sampleRate+" Hz (context)";
  for(const t of incoming.getTracks())t.addEventListener("ended",()=>{if(token!==epoch)return;if(recorder){pendingFailure="A capture device disconnected.";stopRecording()}else{release();message("Capture device disconnected.")}},{once:true});
  sync();paintMeters();await enumerate();
  if(token!==epoch)return;
  message("Vocal input: "+(useBridge?"ZI VocalRoom Bridge (processed stereo)":ac.label||"selected endpoint")+". "+(channels===2?"Two channels reported; verify stereo effects.":"Mono or unknown: cannot recover DAW stereo from a dry mic.")+(backTrack?" Separate backing connected: "+(backTrack.label||"selected endpoint"):" No separate backing input connected."));
 }catch(e){if(incoming)incoming.getTracks().forEach(t=>t.stop());second?.getTracks().forEach(t=>t.stop());if(token!==epoch)return;release();message("Unable to connect capture devices: "+(e.message||e.name))}
}
$("connect").onclick=$("emptyConnect").onclick=connect;
function chooseSource(t){
 if(busy()||connecting||!descriptions[t])return;
 if(t!==backingType){releaseBackingSource();tabError="";tabBasicRetry=false;$("backInput").value="";backingSignalSeen=false;}
 backingType=t;for(const b of $("sourceButtons").querySelectorAll("button"))b.setAttribute("aria-pressed",String(b.dataset.source===t));
 $("sourceDesc").textContent=descriptions[t];$("externalLinks").hidden=t!=="web";$("endpointPanel").hidden=!endpointMode();$("localPanel").hidden=t!=="local";
 if(t!=="local")backing.pause();message(t==="web"?"Paste a link or share an already open tab.":descriptions[t]);sync();
}
for(const b of $("sourceButtons").querySelectorAll("button"))b.onclick=()=>chooseSource(b.dataset.source);
function validWebsiteURL(){try{const u=new URL($("url").value.trim());return u.protocol==="https:"&&!u.username&&!u.password?u:null;}catch{return null;}}
function updateWebsiteLink(){const u=validWebsiteURL();$("linkStatus").textContent=u?"✓ Link accepted. Open the website, then connect its audio.":$("url").value.trim()?"Enter a valid HTTPS website address.":"Copy and paste a website address here.";$("linkStatus").setAttribute("data-state",u?"ready":"");sync();}
$("url").oninput=updateWebsiteLink;
$("urlForm").onsubmit=e=>{e.preventDefault();const u=validWebsiteURL();if(!u)return;const a=document.createElement("a");a.href=u.href;a.target="_blank";a.rel="noopener noreferrer";a.click();$("linkStatus").textContent="✓ Link accepted. Return here after opening the player and click Share tab audio.";message("Website opened separately. Audio is not connected until you share its tab.");};
$("chooseMedia").onclick=()=>$("localFile").click();
$("localFile").onchange=async()=>{
 const f=$("localFile").files[0];if(!f||busy())return;
 backing.pause();backing.removeAttribute("src");backing.load();if(localURL)URL.revokeObjectURL(localURL);
 localURL=URL.createObjectURL(f);backing.src=localURL;$("mixBacking").checked=true;$("mediaName").textContent=f.name;$("localFile").value="";sync();
 try{await prepareLocalNode();await setOutput();}catch(e){message("Local playback setup: "+e.message);}
};
backing.volume=Number($("backVolume").value)/100;
$("backVolume").oninput=()=>{const v=Number($("backVolume").value)/100;$("backVolText").textContent=Math.round(v*100)+"%";if(localGain)localGain.gain.value=v;else backing.volume=v};
async function prepareLocalNode(){
 await ensureContext();
 if(!localNode){localNode=audioCtx.createMediaElementSource(backing);localGain=audioCtx.createGain();localNode.connect(localGain);localGain.connect(audioCtx.destination);localSplit=audioCtx.createChannelSplitter(2);localAnalyserL=audioCtx.createAnalyser();localAnalyserR=audioCtx.createAnalyser();localAnalyserL.fftSize=localAnalyserR.fftSize=1024;localNode.connect(localSplit);localSplit.connect(localAnalyserL,0);localSplit.connect(localAnalyserR,1)}
 // One gain stage, not both Web Audio and HTML media volume.
 backing.volume=1;localGain.gain.value=Number($("backVolume").value)/100;
}
$("mixBacking").onchange=sync;
function faderValue(id){return Math.pow(10,Number($(id).value)/20)}
function updateRecordFaders(){for(const id of ["vocalGain","backGain"]){const x=Number($(id).value);$(id+"Text").textContent=x+" dB";const node=recordGraph?.[id];if(node)node.gain.setTargetAtTime(faderValue(id),audioCtx.currentTime,.015)}}
$("vocalGain").oninput=$("backGain").oninput=updateRecordFaders;
backing.addEventListener("play",()=>{if(localNode)ensureContext().catch(()=>{})});
backing.addEventListener("error",()=>{if(localURL)message("Local media could not be decoded by this browser.")});
function supportedMime(preference,api=window.MediaRecorder){
 if(!api)return null;const mp4=["video/mp4;codecs=avc1.42001E,mp4a.40.2","video/mp4"],webm=["video/webm;codecs=vp8,opus","video/webm"];
 const candidates=preference==="webm"?webm:preference==="mp4"?mp4:[...mp4,...webm];
 return candidates.find(t=>api.isTypeSupported(t))||null;
}
function regionFrom(type,start,end){
 if(type!=="region")return null;
 const s=Number(start),e=Number(end);if(!Number.isFinite(s)||!Number.isFinite(e)||s<0||e<=s)throw Error("Enter a valid retake region: end after start.");
 return {start:s,end:e,duration:e-s};
}
function detachRecordGraph(){
 if(!recordGraph)return;
 for(const [source,gain] of recordGraph.links){try{source.disconnect(gain);gain.disconnect()}catch(e){}}
 recordGraph.destination.stream.getTracks().forEach(t=>t.stop());recordGraph=null;
}
function setTimer(){const seconds=(performance.now()-startAt)/1000;$("elapsed").textContent=$("overlayTimer").textContent=formatTime(seconds)}
async function finishTake(r){
 if(!recordingMeta||recordingMeta.finalizing)return;recordingMeta.finalizing=true;stopping=true;sync();
 clearInterval(tick);clearTimeout(regionTimer);tick=null;regionTimer=null;setTimer();
 const seconds=Math.max(0,(performance.now()-startAt)/1000);const mime=r.mimeType||recordingMeta.mime;
 const capture=recordGraph?.stemCapture;const stems=await stopStems(capture);
 let blob=new Blob(chunks,{type:mime});if(blob.size&&mime.includes("webm"))blob=await repairWebmDuration(blob,seconds).catch(()=>blob);
 if(blob.size>0){
  const filename=recordingMeta.name+"-"+String(++takeSequence).padStart(2,"0")+(mime.includes("mp4")?".mp4":".webm");
  takes.push({name:recordingMeta.name,filename,blob,url:URL.createObjectURL(blob),seconds,region:recordingMeta.region,saved:false,partial:!!pendingFailure,mime,stems,backingSilent:!!stems?.hasBacking&&!hasRecordedBacking(stems),vocalDb:Number($("vocalGain").value),backDb:Number($("backGain").value),mixed:$("vocalSource").value==="mix",vocalOffset:0,fps:videoTrack?.getSettings()?.frameRate||30,offset:0});
  message((pendingFailure?pendingFailure+" Partial take retained. ":"Take complete. ")+(stems?.hasBacking&&!hasRecordedBacking(stems)?"Warning: no usable backing signal detected in the recorded stem. ":"")+"Open Edit mix to set the vocal/backing balance, or download the original video.");
 }else message(pendingFailure||"No media bytes received. Check devices, encoder and permissions.");
 if(recordingMeta.startedBacking)backing.pause();
 const failure=pendingFailure;detachRecordGraph();recorder=null;stopping=false;chunks=[];recordingMeta=null;pendingFailure="";sync();renderTakes();if(stems?.frames&&blob.size){showStep(4);selectRemix(takes[takes.length-1]);}
 if(failure&&stream?.getTracks().some(t=>t.readyState==="ended"))release();else if(failure&&sharedTab&&sharedTab.getTracks().some(t=>t.readyState==="ended"))releaseSharedTab();else if(failure&&backStream?.getTracks().some(t=>t.readyState==="ended"))releaseBackingSource();
}
async function startRecording(){
 if(!connected||busy()||connecting||!$("rights").checked||!videoTrack||!audioTrack)return;
 if(!backingReady()){message(backingRequirement());showStep(2);return;}
 stopViewing();muteTabForReview(false);const token=epoch;let region=null,startedBacking=false,r=null;
 stopping=true;sync(); // lock controls during encoder preparation
 try{
  if(!window.MediaRecorder)throw Error("MediaRecorder is unavailable. Try current desktop Edge or Chrome.");
  const mime=supportedMime($("recordFormat").value);if(!mime)throw Error("Requested video format is unsupported. Choose Auto or WebM.");
  region=regionFrom($("takeType").value,$("regionStart").value,$("regionEnd").value);
  if(backingType==="local"&&$("mixBacking").checked&&!localURL)throw Error("Select your authorised local media first.");
  if(backingType==="local"&&$("startBacking").checked&&localURL&&region){
   if(Number.isFinite(backing.duration)&&region.end>backing.duration+.05)throw Error("Retake region extends beyond local media duration.");
   backing.pause();backing.currentTime=region.start;
  }
  stopViewing();
  const useLocal=backingType==="local"&&$("mixBacking").checked&&localURL;
  if(useLocal&&(backTrack||$("vocalSource").value==="mix"))throw Error("Do not add local backing twice. Disconnect the separate backing or use a DAW-only vocal return.");
  if(useLocal){await prepareLocalNode();if(!await setOutput())throw Error("Local output device could not be configured.");if(token!==epoch||!connected)throw Error("Capture changed during preparation.")}
  const dest=audioCtx.createMediaStreamDestination();recordGraph={destination:dest,links:[]};
  function addToMix(source,id){const g=audioCtx.createGain();g.gain.value=faderValue(id);recordGraph.links.push([source,g]);recordGraph[id]=g;source.connect(g);g.connect(dest)}
  addToMix(vocalRoute,"vocalGain");if(backNode)addToMix(backNode,"backGain");else if(useLocal)addToMix(localNode,"backGain");
  recordGraph.stemCapture=await prepareStemCapture(audioCtx,vocalRoute,backNode||(useLocal?localNode:null),dest);if(token!==epoch||!connected)throw Error("Capture changed during preparation.");
  const recAudio=dest.stream.getAudioTracks()[0];
  const combined=new MediaStream([videoTrack,recAudio]);r=new MediaRecorder(combined,{mimeType:mime,videoBitsPerSecond:Number($("resolution").value)>=2160?18000000:8000000,audioBitsPerSecond:192000});
  chunks=[];recordingMeta={name:safeName($("takeName").value),region,mime,startedBacking:false};pendingFailure="";
  r.addEventListener("dataavailable",e=>{if(e.data&&e.data.size)chunks.push(e.data)});
  r.addEventListener("error",e=>{pendingFailure=e.error?.message||"Recording encoder error.";if(r.state!=="inactive")stopRecording();else if(recorder===r)finishTake(r)});
  r.addEventListener("stop",()=>{if(recorder===r)finishTake(r)},{once:true});
  recorder=r;r.start(1000);startStems(recordGraph.stemCapture);startAt=performance.now();stopping=false;
  $("formatLabel").textContent=r.mimeType.includes("mp4")?"MP4":"WebM";
  tick=setInterval(setTimer,250);setTimer();
  regionTimer=setTimeout(stopRecording,region?Math.ceil(Math.min(region.duration,480)*1000):480000);
  if(backingType==="local"&&$("startBacking").checked&&localURL&&!backing.paused){
   // Existing playback is user-controlled; leave it running when full take starts.
  }else if(backingType==="local"&&$("startBacking").checked&&localURL){
   recordingMeta.startedBacking=true;backing.play().catch(e=>{if(recorder===r)message("Recording continues, but local backing could not start: "+e.message)});
  }
  sync();message("Recording video with selected "+(backTrack?"vocal + isolated backing input":useLocal?"vocal + local backing":"vocal / selected return")+". DAW monitor remains independent.");
 }catch(e){if(recordGraph?.stemCapture)await stopStems(recordGraph.stemCapture);if(r&&r.state!=="inactive")try{r.stop()}catch(_){}detachRecordGraph();recorder=null;stopping=false;chunks=[];recordingMeta=null;sync();message("Could not start recording: "+(e.message||e.name))}
}
function stopRecording(){
 if(!recorder||stopping)return;
 stopping=true;clearTimeout(regionTimer);sync();message("Finalising local video…");
 try{if(recorder.state!=="inactive")recorder.stop()}
 catch(e){pendingFailure=e.message;finishTake(recorder)}
}
$("record").onclick=startRecording;$("stop").onclick=stopRecording;$("rights").onchange=()=>{if($("rights").checked&&tabError.startsWith("Tick the recording"))tabError="";sync();};$("takeType").onchange=sync;
$("recordFormat").onchange=()=>{$("formatLabel").textContent=$("recordFormat").value.toUpperCase()};
$("full").onclick=()=>{if(document.fullscreenElement)document.exitFullscreen?.();else $("view").requestFullscreen?.()?.catch(e=>message("Full screen unavailable: "+e.message))};
function renderTakes(){
 const list=$("takeList");list.replaceChildren();if(!takes.length){const p=document.createElement("p");p.className="muted";p.textContent="Your recordings will appear here.";list.append(p)}
 for(const t of takes){
  const item=document.createElement("div");item.className="take-item";
  const detail=document.createElement("div");detail.className="take-detail";
  const name=document.createElement("b");name.textContent=t.filename;const info=document.createElement("small");
  info.textContent=formatTime(t.seconds)+" · "+(t.blob.size/1024/1024).toFixed(1)+" MB"+(t.region?" · Retake "+t.region.start+"–"+t.region.end+"s":"")+(t.partial?" · Partial":"")+(t.patched?" · Edited vocal":"");detail.append(name,info);
  const actions=document.createElement("div");actions.className="take-actions";
  
  const save=document.createElement("button");save.textContent=t.patched?"Export edit":t.saved?"Download again":"Save video";save.className=t.saved?"saved":"primary";
  save.onclick=()=>{if(t.patched){selectRemix(t);runRemix(true);return;}const link=document.createElement("a");link.href=t.url;link.download=t.filename;link.click();t.saved=true;renderTakes();message("Download requested. Confirm the file was saved in your browser downloads.")};
  
  const edit=document.createElement("button");edit.textContent="Edit mix";edit.className="primary";edit.onclick=()=>selectRemix(t);actions.append(edit,save);item.append(detail,actions);list.append(item);
 }
 const mb=takes.reduce((a,t)=>a+t.blob.size+(t.stems?.frames||0)*16,0)/1024/1024;
 $("memoryInfo").textContent=mb.toFixed(1)+" MB in this session. Keep the window open until each video has downloaded.";
 sync();
}
window.addEventListener("beforeunload",e=>{if(busy()||takes.some(t=>!t.saved||t.stems?.frames)){e.preventDefault();e.returnValue=""}});
window.addEventListener("pagehide",()=>{if(typeof disconnectBridge==="function")disconnectBridge();stopMonitor();stream?.getTracks().forEach(t=>t.stop());backStream?.getTracks().forEach(t=>t.stop());sharedTab?.getTracks().forEach(t=>t.stop());audioCtx?.close().catch(()=>{});if(localURL)URL.revokeObjectURL(localURL);for(const t of takes)URL.revokeObjectURL(t.url)});
initRemix();chooseSource("web");sync();showStep(1);enumerate();
