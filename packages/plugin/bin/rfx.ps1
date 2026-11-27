#!/usr/bin/env pwsh
& node (Join-Path $PSScriptRoot "../dist/rfx.mjs") @args
exit $LASTEXITCODE
