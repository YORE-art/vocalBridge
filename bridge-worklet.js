// Fixed-capacity stereo playback queue. Used for recording only, never live monitoring.
class ZIBridgeReceiver extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap=131072;this.mask=this.cap-1;this.l=new Float32Array(this.cap);this.r=new Float32Array(this.cap);
    this.read=0;this.write=0;this.phase=0;this.rate=48000;this.ready=false;this.underruns=0;this.overruns=0;this.blocks=0;this.expected=null;
    this.port.onmessage=e=>{
      const {rate,seq,pcm}=e.data;if(!(pcm instanceof Float32Array)||rate<8000||rate>384000)return;
      if(rate!==this.rate||(this.expected!==null&&seq!==this.expected)){
        this.read=this.write;this.phase=0;this.ready=false;this.overruns++;
      }
      this.rate=rate;const n=pcm.length/2;this.expected=(seq+n)>>>0;
      if(this.write-this.read+n>this.cap||this.write-this.read>rate*.35){
        this.read=this.write;this.phase=0;this.ready=false;this.overruns++;
      }
      for(let i=0;i<n;i++){const j=this.write++&this.mask;this.l[j]=pcm[i*2];this.r[j]=pcm[i*2+1];}
    };
  }
  process(inputs,outputs){
    const l=outputs[0][0],r=outputs[0][1];if(!l||!r)return true;
    const target=Math.max(512,this.rate*.09);
    if(!this.ready&&this.write-this.read>=target){this.ready=true;this.port.postMessage({type:"ready"});}
    // Mild adaptive resampling corrects independent clock drift. The DAW output is untouched.
    const queued=this.write-this.read;
    const correction=Math.max(-.002,Math.min(.002,(queued-target)/(target*300)));
    const step=this.rate/sampleRate*(1+correction);
    for(let i=0;i<l.length;i++){
      if(!this.ready||this.write-this.read<2){if(this.ready){this.underruns++;this.ready=false;}l[i]=r[i]=0;continue;}
      const a=this.read&this.mask,b=(this.read+1)&this.mask;
      l[i]=this.l[a]+(this.l[b]-this.l[a])*this.phase;r[i]=this.r[a]+(this.r[b]-this.r[a])*this.phase;
      this.phase+=step;const n=Math.floor(this.phase);this.phase-=n;this.read=Math.min(this.read+n,this.write);
    }
    if(++this.blocks%100===0)this.port.postMessage({type:"stats",queuedMs:Math.round((this.write-this.read)*1000/this.rate),underruns:this.underruns,overruns:this.overruns});
    return true;
  }
}
registerProcessor("zi-bridge-receiver",ZIBridgeReceiver);
