# heel install on a real Windows machine (CI's windows-2025 runner, which
# runs elevated): installs the package this checkout packs, then checks what
# ADR 0014 and 0015 promise, as heel's account and as a standard user.
# Usage: pwsh test/e2e/windows/install.ps1 <package.tgz>
param([Parameter(Mandatory)] [string] $Package)
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$repo = (Resolve-Path "$here\..\..\..").Path
$programs = "C:\Program Files\heel"
$data = "C:\ProgramData\heel"
$node = "$programs\node.exe"
$heel = "$programs\node_modules\useheel\bin\heel.js"
$failures = @()

function Check([string] $what, [bool] $ok, [string] $detail = "") {
  if ($ok) { "ok   $what" } else { "FAIL $what $detail"; $script:failures += $what }
}

function Install-Heel {
  $output = & node "$repo\bin\heel.js" install --yes --package-file $Package 2>&1 | Out-String
  Write-Host $output
  return @{ code = $LASTEXITCODE; output = $output }
}

function Status-Elevated {
  $env:HEEL_HOME = $data
  $output = & $node $heel status 2>&1 | Out-String
  $code = $LASTEXITCODE
  Remove-Item Env:HEEL_HOME
  return @{ code = $code; output = $output }
}

"=== heel install"
$first = Install-Heel
Check "heel install exits 0" ($first.code -eq 0) "exit $($first.code)"
if ($first.code -ne 0) {
  Get-ChildItem "$data\logs" -ErrorAction SilentlyContinue | ForEach-Object { "--- $($_.Name)"; Get-Content $_.FullName }
  exit 1
}

"=== the service"
$qc = sc.exe qc heel | Out-String
Check "the service runs as NT SERVICE\heel" ($qc -match "SERVICE_START_NAME\s*:\s*NT SERVICE\\heel") $qc
Check "the service starts at boot" ($qc -match "AUTO_START") $qc
$process = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -like "*useheel*heel.js*serve*" } | Select-Object -First 1
$owner = $process | Invoke-CimMethod -MethodName GetOwner
Check "heel's process is NT SERVICE\heel's" ("$($owner.Domain)\$($owner.User)" -eq "NT SERVICE\heel") "$($owner.Domain)\$($owner.User)"

"=== heel's data"
$sddl = (Get-Acl -LiteralPath $data).Sddl
$sddl
Check "the data folder's DACL is protected" ($sddl -match "D:PAI?\(") $sddl
Check "the data folder grants no one else" (-not ($sddl -match ";;;(BU|AU|WD|IU)\)")) $sddl
Check "Program Files\heel is not Users' to change" (-not ((icacls $programs | Out-String) -match "BUILTIN\\Users:.*\((F|M|W)")) ""

"=== heel status, elevated, through the admin pipe"
$status = Status-Elevated
$status.output
Check "heel status answers" ($status.code -eq 0) "exit $($status.code)"

"=== heel on the PATH"
$launcher = "$programs\bin\heel.cmd"
$machinePath = (Get-Item -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')
Check "heel's bin folder is on the machine's PATH" (($machinePath -split ';') -contains "$programs\bin") $machinePath
$version = & $launcher --version 2>&1 | Out-String
Check "heel.cmd runs the installed heel" ($LASTEXITCODE -eq 0 -and $version.Trim() -ne "") $version
# An elevated terminal needs no HEEL_HOME: heel finds the install's data itself.
$plain = & $launcher status 2>&1 | Out-String
$plain
Check "heel status from an elevated terminal finds heel's data" ($LASTEXITCODE -eq 0 -and $plain -match "running") "exit $LASTEXITCODE"
$restart = & $launcher restart 2>&1 | Out-String
$restart
Check "heel restart asks the service" ($LASTEXITCODE -eq 0 -and $restart -match "restarted, as NT SERVICE\\heel") "exit $LASTEXITCODE"
Start-Sleep 3

"=== a standard user"
$out = "C:\heel-e2e"
New-Item -ItemType Directory -Force $out | Out-Null
icacls $out /grant "*S-1-1-0:(OI)(CI)F" | Out-Null
Copy-Item "$here\*.mjs" $out
# A throwaway login for a test user that lives only on this runner: random, with each kind of character.
$secure = ConvertTo-SecureString ([guid]::NewGuid().ToString() + "Aa1!") -AsPlainText -Force
New-LocalUser -Name heelagent -Password $secure | Out-Null
$credential = New-Object System.Management.Automation.PSCredential("heelagent", $secure)
Start-Process -Credential $credential -Wait -NoNewWindow -WorkingDirectory $out -FilePath $node `
  -ArgumentList "`"$out\standard-user-probe.mjs`"", "`"$data`"", "`"$out\probe.json`""
$probe = Get-Content "$out\probe.json" | ConvertFrom-Json
$probe | Format-List
foreach ($name in "list data", "read master.key", "read admin-pipe.key", "read heel.db") {
  Check "a standard user can't $name" ($probe.$name -eq "EPERM" -or $probe.$name -eq "EACCES") $probe.$name
}
Check "heel answers a standard user's pipe with nothing past the handshake" ($probe.pipe -notlike "heel answered*") $probe.pipe
# With no terminal, as an agent's shell has none (stdin is a pipe or a file, not a console), heel never raises Windows' prompt.
Set-Content "$out\empty.txt" ""
Start-Process -Credential $credential -Wait -NoNewWindow -WorkingDirectory $out -FilePath $node `
  -ArgumentList "`"$heel`"", "status" -RedirectStandardInput "$out\empty.txt" -RedirectStandardOutput "$out\status.txt" -RedirectStandardError "$out\status-err.txt"
$userStatus = (Get-Content "$out\status.txt", "$out\status-err.txt" -ErrorAction SilentlyContinue) -join "`n"
$userStatus
Check "heel status as a standard user without a terminal asks for no elevation" ($userStatus -match "no terminal here to ask from") $userStatus

"=== a standard user takes heel's pipe name while heel is stopped"
Stop-Service heel
Start-Process -Credential $credential -NoNewWindow -WorkingDirectory $out -FilePath $node `
  -ArgumentList "`"$out\squatter.mjs`"", "`"$data`"", "`"$out\squat.txt`""
Start-Sleep 3
Get-Content "$out\squat.txt"
$squatted = Status-Elevated
$squatted.output
Check "elevated heel status refuses a pipe that can't prove it is heel" ($squatted.code -ne 0 -and $squatted.output -match "couldn't prove it is heel") "exit $($squatted.code)"
Start-Sleep 1
$bytes = 0
foreach ($line in Get-Content "$out\squat.txt") { if ($line -match "^got (\d+) bytes") { $bytes += [int]$Matches[1] } }
Check "the squatter got only the client's challenge" ($bytes -eq 32) "$bytes bytes"
Get-Process node -IncludeUserName -ErrorAction SilentlyContinue |
  Where-Object { $_.UserName -like "*heelagent" } | Stop-Process -Force
Start-Sleep 2
Start-Service heel

"=== heel install again"
$second = Install-Heel
Check "heel install again exits 0" ($second.code -eq 0) "exit $($second.code)"
# --package-file always reinstalls heel, since its version can't be told apart; everything else stays.
Check "heel install again keeps the service and data" ($second.output -match "the heel service, as NT SERVICE\\heel \(already there\)" -and $second.output -match "heel's data in C:\\ProgramData\\heel \(already there\)" -and -not ($second.output -match "heel init")) ""
$again = Status-Elevated
Check "heel status answers after the rerun" ($again.code -eq 0) "exit $($again.code)"

if ($failures.Count -gt 0) {
  "--- heel's logs"
  Get-ChildItem "$data\logs" -ErrorAction SilentlyContinue | ForEach-Object { "--- $($_.Name)"; Get-Content $_.FullName -Tail 40 }
  "$($failures.Count) check(s) failed"
  exit 1
}
"all checks passed"
