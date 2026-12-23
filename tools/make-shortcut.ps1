<#
  make-shortcut.ps1 - turn an extracted copy of this tool into
    1. a stable install at  %USERPROFILE%\Documents\LuaRestore\Deobfuscator-Luraph-V15-master
    2. a Desktop shortcut called Revelune.lnk that runs that install's START.bat
       with the Revelune crescent icon from assets\icon.ico

  Run it from inside the extracted folder (tools\make-shortcut.ps1), or let START.bat [9]
  run it. Nothing else on the machine is touched: no system PATH, no registry, no installer,
  no file outside the two destinations below is deleted.

  -NoCopy    only (re)creates the shortcut, leaves the install folder alone
  -Refresh   overwrite the install folder with this folder's files (robocopy /E adds and
             replaces, it never deletes what only exists there)
  -DryRun    print what would happen, change nothing
  -DesktopDir / -DestRoot  point the two outputs somewhere else (used by the tests)
#>
param(
    [string]$DestRoot = (Join-Path $env:USERPROFILE 'Documents\LuaRestore'),
    [string]$DesktopDir = '',
    [switch]$NoCopy,
    [switch]$Refresh,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$FolderName = 'Deobfuscator-Luraph-V15-master'
$LnkName    = 'Revelune.lnk'

$Source = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $Source 'START.bat'))) {
    Write-Host "[X] 這個資料夾裡沒有 START.bat, 不像是本工具: $Source"
    exit 1
}

$desktop = if ($DesktopDir) { $DesktopDir } else { [Environment]::GetFolderPath('Desktop') }
$dest    = Join-Path $DestRoot $FolderName
$bat     = Join-Path $dest 'START.bat'
$ico     = Join-Path $dest 'assets\icon.ico'
$lnk     = Join-Path $desktop $LnkName

Write-Host "來源     : $Source"
Write-Host "安裝到   : $dest"
Write-Host "桌面捷徑 : $lnk"

# ---- 1. copy the package to the stable location ---------------------------------
# robocopy /E writes and overwrites files but never removes what only exists in the
# destination, so a self-fetched decompiler-tools\_downloaded there survives.
$same = (Resolve-Path $Source).Path.TrimEnd('\') -ieq $dest.TrimEnd('\')
$keySource = Join-Path $Source 'src\astclean.js'
$keyDest = Join-Path $dest 'src\astclean.js'
$buildSame = $false
if ((Test-Path $keySource) -and (Test-Path $keyDest)) {
    $buildSame = (Get-FileHash $keySource -Algorithm SHA256).Hash -eq (Get-FileHash $keyDest -Algorithm SHA256).Hash
}
if ($NoCopy -or $same) {
    Write-Host '[跳過] 不需要複製（捷徑直接指向目前的資料夾）。'
    if (-not (Test-Path $bat)) {
        Write-Host "[X] 找不到 $bat"
        exit 1
    }
} else {
    # An install that already runs is left alone unless -Refresh says otherwise: a
    # half-edited install folder is worse than an older one. Say whether this ZIP is
    # different; "already installed" alone made a p700 user believe p701 was active.
    if ((Test-Path $bat) -and -not $Refresh) {
        if ($buildSame) {
            Write-Host "[=] 已安裝，且關鍵修正檔與這份 ZIP 相同: $dest"
        } else {
            Write-Host "[=] 已安裝，但本次沒有更新；現有安裝與這份 ZIP 不同: $dest"
            Write-Host '    要更新並保留舊版備份，請加 -Refresh。'
        }
    } elseif ($DryRun) {
        if ($Refresh -and (Test-Path $bat)) {
            Write-Host '[DryRun] 先將既有安裝備份到 Deobfuscator-Luraph-V15-master-backup-<時間>'
            Write-Host '[DryRun] 再把套件內也存在的目標檔時間戳往回撥到 2000-01-01, 強制覆寫等長內容'
        }
        Write-Host ('[DryRun] robocopy "' + $Source + '" "' + $dest + '" /E /IS /IT /XD __pycache__ output deob_output input_downloads')
    } else {
        New-Item -ItemType Directory -Force -Path $DestRoot | Out-Null
        if ($Refresh -and (Test-Path $bat)) {
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
            $backup = Join-Path $DestRoot ($FolderName + '-backup-' + $stamp)
            if (Test-Path $backup) { Write-Host "[X] 備份位置已存在: $backup"; exit 1 }
            robocopy $dest $backup /E /IS /IT /NFL /NDL /NJH /NJS /NP /XD __pycache__ output deob_output input_downloads inbox scratch | Out-Null
            if ($LASTEXITCODE -ge 8) { Write-Host "[X] 舊版備份失敗, robocopy 回 $LASTEXITCODE"; exit 1 }
            Write-Host "[OK] 舊版已備份: $backup"
            # robocopy 把「大小相同 + 時間戳相同」當作 Same 直接略過, 就算有 /IS /IT 也一樣
            # (2 秒 FAT 時間解析度會把快速連續寫入折成同一格), 因此等長檔案的內容更新會被靜默丟棄。
            # 只把「套件裡也有」的目標檔時間戳往回撥, 讓來源永遠勝出; 目標獨有的檔(自行抓的工具、
            # 使用者結果)既不撥時間戳也不被 /E 刪除。若某檔被鎖定而無法回撥, 如實記數並警告,
            # 不靜默當作成功 (robocopy 後續若真的複製失敗會以 >=8 中止)。
            $destAbs = (Resolve-Path -LiteralPath $dest).Path.TrimEnd('\')
            $stampFailed = 0
            Get-ChildItem -LiteralPath $dest -File -Recurse -ErrorAction SilentlyContinue |
                Where-Object { $_.FullName -notmatch '\\(__pycache__|output|deob_output|input_downloads|inbox|scratch)(\\|$)' } |
                ForEach-Object {
                    $rel = $_.FullName.Substring($destAbs.Length).TrimStart('\')
                    if (Test-Path -LiteralPath (Join-Path $Source $rel) -PathType Leaf) {
                        try { $_.LastWriteTime = [datetime]'2000-01-01T00:00:00' }
                        catch { $stampFailed++ }
                    }
                }
            if ($stampFailed -gt 0) { Write-Host "[!] 有 $stampFailed 個目標檔無法回撥時間戳 (可能被鎖定), 請確認更新結果" }
        }
        robocopy $Source $dest /E /IS /IT /NFL /NDL /NJH /NJS /NP /XD __pycache__ output deob_output input_downloads | Out-Null
        # robocopy uses 0-7 for success; only 8 and up mean files failed to copy
        if ($LASTEXITCODE -ge 8) {
            Write-Host "[X] 複製失敗, robocopy 回 $LASTEXITCODE"
            exit 1
        }
        Write-Host "[OK] 已複製到 $dest"
    }
}

# ---- 2. the Desktop shortcut -----------------------------------------------------
if ($DryRun) {
    # a fresh machine has nothing installed yet, so the target only appears after the
    # robocopy the dry run just printed - do not call that a failure
    Write-Host "[DryRun] 建立 $lnk -> `"$bat`""
    exit 0
}

if (-not (Test-Path $bat)) { Write-Host "[X] 捷徑要跑的檔案不存在: $bat"; exit 1 }
# a redirected/one-not-yet-created Desktop still deserves the shortcut
if (-not (Test-Path $desktop)) { New-Item -ItemType Directory -Force -Path $desktop | Out-Null }

$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = $bat
$s.WorkingDirectory = $dest
$s.IconLocation = if (Test-Path $ico) { "$ico,0" } else { "$bat,0" }
$s.Description = 'Lua / Luraph 反混淆：把檔案拖到這個捷徑上就會自動還原到桌面'
$s.Save()

if (Test-Path $lnk) {
    Write-Host "[OK] 桌面捷徑: $lnk"
    if (-not (Test-Path $ico)) { Write-Host '[!] assets\icon.ico 不見了, 捷徑改用內附圖示。' }
} else {
    Write-Host "[X] 捷徑沒建立成功: $lnk"
    exit 1
}
