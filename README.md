# ZI VocalRoom Bridge v0.1 — Windows VST3 development beta

Bridge is a stereo passthrough insert that copies processed audio from a DAW bus to its own local browser recorder. It does **not** create or change your vocal sound. The plugin editor serves a self-contained copy of VocalRoom v0.5 on an ephemeral 127.0.0.1 port. It does not need a remote server, virtual cable, microphone capture, or separate native service for its vocal connection. Your public GitHub Pages website is unchanged.

## Build for Windows x64
1. Create a separate GitHub repository, preferably private for your proprietary source. Upload the contents of this folder (including `.github/workflows/windows.yml`, not the containing folder); **do not overwrite the website repo**. If the browser upload omitted the hidden .github directory, use GitHub Add file → Create new file with the exact path `.github/workflows/windows.yml` and paste the contents of `windows-workflow.yml`.
2. Actions → Build VocalRoom Bridge Windows. The workflow compiles JUCE 8.0.6, runs tests and uploads the VST3 artifact. Download and unzip only after the green check.
3. Copy the whole `ZI VocalRoom Bridge.vst3` bundle to `C:\Program Files\Common Files\VST3\`, rescan in the DAW. If Windows requests admin rights for this folder, use normal Explorer elevation. The plugin build is unsigned.
4. Alternatively with Visual Studio C++ Build Tools, CMake and Git installed, from PowerShell in this folder run `./Build-Windows.ps1`. Build output is `build/VocalRoomBridge_artefacts/Release/VST3/`.

## Routing
- Set Waveform or REAPER to the existing ASIO interface, monitor the processed vocal through the DAW. Keep the physical mic off the direct-monitor path when appropriate.
- For independent post-mix, create a **Vocal Bus**. Route vocal track and vocal-only stereo reverb/delay returns into that bus (avoid routing the same returns additionally to master); route backing directly to master, not the vocal bus.
- Insert Bridge last on the stereo Vocal Bus. The master has both playback and vocal but Bridge captures only the bus. If placed last on Master instead, Bridge receives everything including backing, which cannot be unmixed independently. A master containing only vocal and vocal FX is fine.
- Click **Open VocalRoom** in the plugin. A local page opens. Keep the plugin and DAW processing; in the browser use the selected Bridge vocal source.
- For an independent authorised backing: choose Website, open the player, confirm recording rights, Share browser tab audio, select the correct tab and enable audio. Or choose an authorised local media file and include it in recording. Backing should not also be in the vocal bus.
- Confirm routing and connect devices. Grant camera access; the Bridge doesn't request a microphone. Both L/R meters should respond to a stereo test; play your keyboard or voice and verify that the same stereo effect is captured.
- Record a short take. Edit mix → Vocal/Backing level, Vocal timing (−1000 to +1000 ms, negative moves vocal earlier; zero reset), All audio ↔ video. Preview then export. WAV stem downloads preserve raw captured audio rather than the offset; corrected timing applies to remixed video. The original take is untouched.
- Disconnect in the plugin when finished; the session URL stops working. A restart creates a new key and port. One browser audio capture per plugin instance.

## Timing / reliability
The DAW audio buffer isn't modified and the processor reports 0 additional latency samples. Stereo frames are copied to a bounded SPSC queue and transmitted on a non-audio thread to the loopback browser; if backpressure occurs the capture may lose frames rather than block the DAW. The browser has an approximately 90 ms target jitter buffer, plus browser/encoder/video timing. This is not a measured total latency and not a sample-accurate remote transport. A gentle adaptive resampler handles nominal rate and small clock drift in the browser; it does not change the DAW output. The vocal shift control corrects constant timing mismatch, not dropped frames or nonlinear drift. Monitor still runs through your DAW. Keep the browser visible while recording/re-exporting. The existing take limit is eight minutes and unsaved takes are in memory.

## Privacy and platform
No telemetry or audio upload. The listener binds to IPv4 loopback only; random capability URL, strict Host/Origin checks, no CORS, and one audio client. Do not share the local session URL. Browser secure-context support for loopback and capture varies; use normal desktop Edge or Chrome. Camera and tab sharing depend on browser consent. This is a local-browser application launched from the plugin rather than the public GitHub Pages origin, intentionally avoiding cross-origin local networking restrictions.

## Validation / limitations
Linux native tests (bounded queue, stereo data, actual loopback HTTP streaming, Host/Origin/token checks) and JS tests (packet framing, stereo worklet, existing mocked device and recording paths, timing wiring) passed in the development environment. The full JUCE Windows plugin has not been built in this environment; GitHub Actions and a real Waveform/Windows session are required for confirmation. No true device/DAW latency, camera sync or export performance measurements yet. No guarantee of dropout-free long takes.
