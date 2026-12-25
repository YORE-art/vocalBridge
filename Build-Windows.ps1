$ErrorActionPreference = 'Stop'
cmake -S . -B build -A x64
if ($LASTEXITCODE -ne 0) { throw 'Configure failed' }
cmake --build build --config Release --parallel 2
if ($LASTEXITCODE -ne 0) { throw 'Compile failed' }
ctest --test-dir build -C Release --output-on-failure
if ($LASTEXITCODE -ne 0) { throw 'Tests failed' }
Write-Host 'Plugin: build/VocalRoomBridge_artefacts/Release/VST3/'
