<#
  Installs the runtimes this tool needs as portable ZIPs, from each project's own
  official download, into  %LOCALAPPDATA%\MeituanHappyDog\runtimes\<name>\.

  Deliberately non-invasive:
    * no MSI / installer is ever run, nothing is registered anywhere;
    * the machine PATH, the registry and any existing install are never touched;
    * START.bat only prepends these folders for its own window, so closing it
      removes the change completely;
    * deleting %LOCALAPPDATA%\MeituanHappyDog removes the whole thing again.

  Supply-chain rules (an external reviewer confirmed these were missing):
    * the versions installed are PINNED below, not "whatever is newest today", so
      a hostile or hijacked index cannot silently change what gets installed;
    * the archive is only unpacked after its SHA256 is re-read from the vendor's
      own published checksum source for that exact version and matches, and - on
      the pinned path - also matches the digest recorded in $Pinned;
    * every URL, including the final URL after redirects, must be https and on the
      vendor allowlist.

  -Want takes any of: node python java.  -DryRun resolves the URLs and the
  published checksums and stops.  -FollowLatest asks the vendor for the current
  newest build instead of the pinned one (it still verifies that build's own
  published checksum before unpacking anything).

  START.bat launches this with -ExecutionPolicy Bypass; that is unchanged, and
  nothing here adds a new bypass.
#>
param(
    [string]$Want = '',
    [string]$Root = "$env:LOCALAPPDATA\MeituanHappyDog\runtimes",
    [switch]$DryRun,
    [switch]$FollowLatest
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
$ProgressPreference = 'SilentlyContinue'

function Say($tag, $msg) { Write-Host ("[{0}] {1}" -f $tag, $msg) }

# 只允許這些主機：下載、抓驗證檔都只能落在自家官方網域（含其子網域，
# 例如 codeload/objects 的 CDN、github.com 上的 Adoptium releases）。
$AllowedHosts = @(
    'github.com', 'codeload.github.com', 'objects.githubusercontent.com',
    'github-releases.githubusercontent.com', 'release-assets.githubusercontent.com',
    'nodejs.org', 'python.org', 'www.python.org', 'adoptium.net', 'api.adoptium.net'
)

function Test-AllowedHost($Url, [string]$What) {
    # Emits nothing: a successful check must not leak a $true into the caller's
    # output stream (PowerShell would append it to the returned digest).
    $u = [System.Uri]"$Url"
    if ($u.Scheme -ne 'https') { throw ("只允許 https 下載，已拒絕：{0}（{1}）" -f $Url, $What) }
    $h = $u.Host.ToLowerInvariant()
    foreach ($base in $AllowedHosts) {
        if ($h -eq $base -or $h.EndsWith(".$base", [System.StringComparison]::OrdinalIgnoreCase)) { return }
    }
    throw ("主機 {0} 不在官方白名單內，已拒絕取得 {1}" -f $h, $What)
}

function Get-TextResponse($Url) {
    # 驗證檔有時是 text/plain（字串），有時是 octet-stream（byte[]），一律還原成文字。
    $content = (Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec 120).Content
    if ($content -is [byte[]]) { return [System.Text.Encoding]::UTF8.GetString($content) }
    if ($content -is [string]) { return $content }
    return [string]$content
}

function Get-FinalHost($Response) {
    # PS 5.1 用 BaseResponse.ResponseUri，PS 7 用 BaseResponse.RequestMessage.RequestUri。
    try { if ($Response.BaseResponse.ResponseUri) { return [string]$Response.BaseResponse.ResponseUri } } catch {}
    try { if ($Response.BaseResponse.RequestMessage.RequestUri) { return [string]$Response.BaseResponse.RequestMessage.RequestUri } } catch {}
    return $null
}

# ---------------------------------------------------------------------------
# 固定版號（2026-10-04 由官方來源查證，更新方法見檔案尾註解）
#   node   : https://nodejs.org/dist/v24.21.0/SHASUMS256.txt 的 node-v24.21.0-win-x64.zip 行
#   python : https://www.python.org/api/v2/downloads/release_file/?release=1126 裡
#            python-3.14.8-embed-amd64.zip 的 sha256_sum（12601679 bytes，ftp 表頭 Content-Length 相同）
#   java   : OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip.sha256.txt（Adoptium 在
#            github.com/adoptium/temurin21-binaries 的 release 上發表，與 api.adoptium.net
#            的 checksum 欄位一致；這個 release 只發 .sha256.txt，沒有 .sha512）
# 這些 digest 不是憑空寫的：下載時仍會另外抓官方驗證檔重新核對一次。
# ---------------------------------------------------------------------------
$Pinned = @{
    node = @{
        version  = 'v24.21.0'
        url      = 'https://nodejs.org/dist/v24.21.0/node-v24.21.0-win-x64.zip'
        exe      = 'node.exe'
        mode     = 'shasums'
        published = 'https://nodejs.org/dist/v24.21.0/SHASUMS256.txt'
        file     = 'node-v24.21.0-win-x64.zip'
        sha256   = '158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541'
    }
    python = @{
        version  = '3.14.8'
        url      = 'https://www.python.org/ftp/python/3.14.8/python-3.14.8-embed-amd64.zip'
        exe      = 'python.exe'
        mode     = 'pythonapi'
        published = 'https://www.python.org/api/v2/downloads/release_file/?release=1126'
        file     = 'python-3.14.8-embed-amd64.zip'
        sha256   = 'a93abe456ab01bd96d7a085b3cdb6566b3063f4241360d114142fbdb07f0a310'
    }
    java = @{
        version  = 'jdk-21.0.12.1+1'
        url      = 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.12.1%2B1/OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip'
        exe      = 'bin\java.exe'
        mode     = 'shasums'
        published = 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.12.1%2B1/OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip.sha256.txt'
        file     = 'OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip'
        sha256   = 'f9d6e191ab098c0d416e7d588a24420a8621cd2f4720dab2459b8b7b2d2d8b4e'
    }
}

# -FollowLatest 用各專案自己提供的 JSON 索引把「最新」先解析成確切版號，
# 之後一律照那個版號的官方驗證檔核對，才允許解壓。Python 不再用 regex 抓網頁。
function Resolve-LatestNode {
    $index = Invoke-RestMethod 'https://nodejs.org/dist/index.json' -TimeoutSec 60
    $lts = $index | Where-Object { $_.lts } | Select-Object -First 1
    if (-not $lts) { throw 'nodejs.org 的 index.json 裡找不到 LTS 版本' }
    $file = "node-$($lts.version)-win-x64.zip"
    @{ version = $lts.version; url = "https://nodejs.org/dist/$($lts.version)/$file"
       exe = 'node.exe'; mode = 'shasums'; file = $file; sha256 = $null
       published = "https://nodejs.org/dist/$($lts.version)/SHASUMS256.txt" }
}

function Resolve-LatestPython {
    $rels = Invoke-RestMethod 'https://www.python.org/api/v2/downloads/release/?is_published=true' -TimeoutSec 90
    $best = $null
    foreach ($r in $rels) {
        # 只要最終版（Python x.y.z），排掉 rc/alpha/beta。
        if ($r.name -match '^Python (\d+\.\d+\.\d+)$') {
            $v = [Version]$Matches[1]
            if (-not $best -or $v -gt $best.v) { $best = @{ v = $v; name = $Matches[1]; uri = $r.resource_uri } }
        }
    }
    if (-not $best) { throw 'python.org 的 release API 裡找不到正式版 Python' }
    $id = [regex]::Match($best.uri, '/release/(\d+)/').Groups[1].Value
    $files = Invoke-RestMethod "https://www.python.org/api/v2/downloads/release_file/?release=$id" -TimeoutSec 90
    $file = "python-$($best.name)-embed-amd64.zip"
    $hit = $files | Where-Object { $_.url -like "*/$file" } | Select-Object -First 1
    if (-not $hit) { throw "python.org 上沒有 $file" }
    @{ version = $best.name; url = $hit.url; exe = 'python.exe'; mode = 'pythonapi'
       file = $file; sha256 = $null; published = "https://www.python.org/api/v2/downloads/release_file/?release=$id" }
}

function Resolve-LatestJava {
    $q = 'https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=x64&image_type=jdk&os=windows&vendor=eclipse'
    $d = Invoke-RestMethod $q -TimeoutSec 60
    if (-not $d -or @($d).Count -eq 0) { throw 'adoptium.net 沒有回傳 JDK 21 的最新版' }
    $pkg = $d[0].binary.package
    if (-not $pkg.checksum_link) { throw "Adoptium 沒有發表 $($pkg.name) 的驗證檔" }
    @{ version = $d[0].release_name; url = $pkg.link; exe = 'bin\java.exe'; mode = 'shasums'
       file = $pkg.name; sha256 = $pkg.checksum; published = $pkg.checksum_link }
}

$Resolvers = @{
    node   = { Resolve-LatestNode }
    python = { Resolve-LatestPython }
    java   = { Resolve-LatestJava }
}

# 官方發表的 sha256：SHASUMS / .sha256.txt 是 "<digest>  <檔名>" 這種行；
# python.org 則是 release_file API 的 sha256_sum 欄位。
function Get-PublishedDigest($spec) {
    Test-AllowedHost $spec.published '官方驗證檔'
    if ($spec.mode -eq 'pythonapi') {
        $files = Invoke-RestMethod $spec.published -TimeoutSec 90
        $hit = $files | Where-Object { $_.url -like "*/$($spec.file)" } | Select-Object -First 1
        if (-not $hit -or -not $hit.sha256_sum) { throw "python.org 的驗證資料裡沒有 $($spec.file)" }
        return $hit.sha256_sum.ToLowerInvariant()
    }
    $text = Get-TextResponse $spec.published
    $m = [regex]::Match($text, '(?m)^([0-9a-fA-F]{64})\s+\*?' + [regex]::Escape($spec.file) + '\s*$')
    if (-not $m.Success) { throw "驗證檔裡找不到 $($spec.file) 的 sha256" }
    return $m.Groups[1].Value.ToLowerInvariant()
}

function Install-One($key) {
    if ($FollowLatest) { $spec = & $Resolvers[$key] } else { $spec = $Pinned[$key] }
    $tagline = if ($FollowLatest) { '最新版' } else { '鎖定版' }
    Say '抓取' "$key $tagline $($spec.version): $($spec.url)"
    Test-AllowedHost $spec.url "$key 下載位址"

    $published = Get-PublishedDigest $spec
    Say '驗證檔' "$key 官方發表 sha256 = $published"

    if ($DryRun) { return $true }

    New-Item -ItemType Directory -Force -Path $Root | Out-Null
    $dest = Join-Path $Root $key
    $zip = Join-Path $env:TEMP ("mhd-{0}.zip" -f $key)
    $resp = Invoke-WebRequest $spec.url -OutFile $zip -UseBasicParsing -TimeoutSec 1800 -PassThru
    $final = Get-FinalHost $resp
    if ($final) { Test-AllowedHost $final "$key 實際下載位址（重新導向後）" }

    # 先核 sha256 才準解壓：比對失敗就刪檔離開，絕不 Expand-Archive。
    $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $published) {
        Remove-Item $zip -Force
        throw ("{0} 驗證失敗：官方發表的 sha256 是 {1}，實際下載到的是 {2}。檔案已刪除，沒有解壓、也沒有放進 PATH。" -f $key, $published, $actual)
    }
    if ($spec.sha256 -and $actual -ne $spec.sha256.ToLowerInvariant()) {
        Remove-Item $zip -Force
        throw ("{0} 與本工具鎖定的 sha256 不符（鎖定 {1}，下載 {2}）。若官方確實換了檔，請改用 -FollowLatest 確認後更新 tools\fetch-runtimes.ps1 的鎖定值。" -f $key, $spec.sha256, $actual)
    }
    Say 'OK' "$key sha256 核對一致 ($actual)"

    $stage = Join-Path $env:TEMP ("mhd-{0}-x" -f $key)
    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
    Say '解壓' "$key -> $dest"
    Expand-Archive -LiteralPath $zip -DestinationPath $stage -Force
    New-Item -ItemType Directory -Force -Path $dest | Out-Null

    # The vendor ZIPs wrap everything in one version-named folder; flatten it so
    # START.bat can prepend a path that does not change with every release.
    $kids = @(Get-ChildItem $stage -Directory)
    $files = @(Get-ChildItem $stage -File)
    $src = if ($kids.Count -eq 1 -and $files.Count -eq 0) { $kids[0] } else { (Get-Item $stage) }
    Copy-Item -Path (Join-Path $src.FullName '*') -Destination $dest -Recurse -Force
    Remove-Item $stage -Recurse -Force
    Remove-Item $zip -Force

    if (-not (Test-Path (Join-Path $dest $spec.exe))) {
        Say 'X' "$key 解完找不到 $spec.exe，保留目錄讓你自己看"
        return $false
    }
    Say 'OK' "$key -> $dest"
    return $true
}

if (-not $Want) {
    $Want = @()
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $Want += 'node' }
    if (-not (Get-Command python -ErrorAction SilentlyContinue) -and -not (Get-Command py -ErrorAction SilentlyContinue)) { $Want += 'python' }
    if (-not (Get-Command java -ErrorAction SilentlyContinue)) { $Want += 'java' }
    $Want = $Want -join ' '
}
if (-not $Want.Trim()) { Say 'OK' 'node / python / java 都已經在本機，不需要抓取'; exit 0 }

$failed = @()
foreach ($key in ($Want -split '[\s,]+')) {
    if (-not $key) { continue }
    if (-not $Pinned.ContainsKey($key)) { Say '!' "未知的工具: $key"; continue }
    try {
        if (-not (Install-One $key)) { $failed += $key }
    } catch {
        Say 'X' "$key 抓取失敗: $($_.Exception.Message)"
        $failed += $key
    }
}

Say 'PATH' "這一個視窗會用到: $Root\node; $Root\python; $Root\java\bin"
if ($failed.Count) { Say '!' "未能取得: $($failed -join ', ')"; exit 1 }
exit 0

# 更新鎖定版號的步驟（都在 Git Bash 裡跑，數字要自己查，不要憑印象寫）：
#   node   : curl -s https://nodejs.org/dist/index.json            # 第一筆有 lts 的 version
#            curl -s https://nodejs.org/dist/<ver>/SHASUMS256.txt | grep win-x64.zip
#   python : curl -s "https://www.python.org/api/v2/downloads/release/?is_published=true"  # 最新的 Python x.y.z
#            curl -s "https://www.python.org/api/v2/downloads/release_file/?release=<id>"  # 取 embed-amd64.zip 的 sha256_sum
#   java   : curl -s "https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=x64&image_type=jdk&os=windows&vendor=eclipse"
#            # binary.package 的 link / checksum / checksum_link
