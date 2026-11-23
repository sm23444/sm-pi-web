# Windows PowerShell 5.1. No PowerShell script blocks run on thread-pool callbacks.
[CmdletBinding()]
param(
    [ValidateSet('install', 'uninstall', 'tray', 'start', 'stop', 'restart', 'status', 'open')]
    [string]$Action = 'status',
    [string]$ConfigPath,
    [string]$InstallConfig,
    [switch]$NoAutostart,
    [switch]$OpenBrowser,
    [switch]$LibraryOnly
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-Config($Config, [switch]$RequireFiles) {
    $allowed = @('version', 'packageRoot', 'nodePath', 'port', 'browserPath')
    if ($null -eq $Config -or @($Config.PSObject.Properties.Name | Where-Object { $_ -notin $allowed }).Count -or
        @($allowed | Where-Object { $_ -notin $Config.PSObject.Properties.Name }).Count -or $Config.version -isnot [int] -or $Config.version -ne 1) {
        throw '托盘配置无效：仅支持 version、packageRoot、nodePath、port 和 browserPath 字段。'
    }
    foreach ($key in @('packageRoot', 'nodePath')) {
        $value = $Config.$key
        if ($value -isnot [string] -or $value -notmatch '^[a-zA-Z]:[\\/]' -or $value -match '[\x00-\x1f"<>|*?]' -or $value.Substring(2).Contains(':')) {
            throw "$key 必须是本地 Windows 绝对路径，且不能包含引号或控制字符。"
        }
    }
    $Config.packageRoot = [IO.Path]::GetFullPath($Config.packageRoot)
    $Config.nodePath = [IO.Path]::GetFullPath($Config.nodePath)
    if ([IO.Path]::GetFileName($Config.nodePath) -ine 'node.exe') { throw 'nodePath 必须指向 node.exe。' }
    if (($Config.port -isnot [int] -and $Config.port -isnot [long]) -or $Config.port -lt 1 -or $Config.port -gt 65535) { throw '端口必须是 1 到 65535 之间的整数。' }
    if ($Config.browserPath -isnot [string] -or $Config.browserPath -notmatch '^/(?!/)' -or
        $Config.browserPath -match '[\\\x00-\x20"?#]|%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)') { throw '浏览器路径必须是本地网址的路径部分，不能包含查询参数或片段。' }
    if ($RequireFiles) {
        foreach ($file in @($Config.nodePath, (Join-Path $Config.packageRoot 'package.json'),
                (Join-Path $Config.packageRoot 'bin\pi-web.js'), (Join-Path $Config.packageRoot '.next\BUILD_ID'))) {
            if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "缺少必要文件：$file。请先生成生产构建，托盘不会自动构建。" }
        }
    }
}

function Write-Json($File, $Value) {
    $temp = "$File.tmp"
    [IO.File]::WriteAllText($temp, ($Value | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $temp -Destination $File -Force
}

function Get-OwnedProcess {
    if (!(Test-Path -LiteralPath $script:StatePath)) { return $null }
    try {
        $record = Get-Content -LiteralPath $script:StatePath -Raw | ConvertFrom-Json
        if ($record.pid -le 0 -or $record.pid -gt [int]::MaxValue) { return $null }
        $current = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$record.pid)"
        if (Test-ProcessIdentity $record $current $script:Config) { return $current }
    } catch { return $null } # Missing/inaccessible/stale evidence never grants stop authority.
    return $null
}

function Test-LauncherCommand([string]$CommandLine, [string]$Launcher) {
    $escaped = [regex]::Escape($Launcher)
    return $CommandLine -match ('(?:^|\s)(?:"' + $escaped + '"|' + $escaped + ')(?:\s|$)')
}

function Test-ProcessIdentity($Record, $Current, $Config) {
    if ($null -eq $Current) { return $false }
    $launcher = Join-Path $Config.packageRoot 'bin\pi-web.js'
    return ($Current.ProcessId -eq $Record.pid -and
        $Current.CreationDate.ToUniversalTime().ToString('o') -ceq $Record.created -and
        $Current.ExecutablePath -ieq $Config.nodePath -and
        $Current.CommandLine -ceq $Record.commandLine -and
        (Test-LauncherCommand $Current.CommandLine $launcher))
}

function Test-PortOccupied {
    # Any listener on this port blocks a second launch, including wildcard/IPv6 binds.
    # Failure to enumerate listeners fails closed rather than guessing the port is free.
    return @((Get-NetTCPConnection -State Listen -ErrorAction Stop) | Where-Object LocalPort -eq $script:Config.port).Count -gt 0
}

function Test-ExistingLauncher {
    # Recover conservatively if the tray died between spawning and recording a PID.
    # An unrecorded matching launcher can be reused, but never gains stop authority.
    $launcher = Join-Path $script:Config.packageRoot 'bin\pi-web.js'
    $portPattern = '--port\s+' + $script:Config.port + '(?:\s|$)'
    foreach ($candidate in @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'")) {
        if ($candidate.CommandLine -is [string] -and
            (Test-LauncherCommand $candidate.CommandLine $launcher) -and
            $candidate.CommandLine -match $portPattern) { return $true }
    }
    return $false
}

function Start-Launcher {
    # Node opens log files and passes the descriptors directly to the launcher.
    # This helper exits; the server keeps the handles even after CLI Restart exits.
    $helper = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\bin\pi-web-tray.js'))
    $output = & $script:Config.nodePath $helper '--spawn-owned' $script:ConfigPath
    if ($LASTEXITCODE -ne 0 -or "$output" -notmatch '^\d+$') { throw '无法启动服务，请检查 Node 和生产构建文件。' }
    return [int]$output
}

function Start-OwnedServer {
    if ($null -ne (Get-OwnedProcess)) { return '本托盘启动的服务已在运行或启动中。' }
    if (Test-PortOccupied) { return '已复用现有服务；该服务不由本托盘管理。' }
    if (Test-ExistingLauncher) { return '已复用现有启动进程；本托盘不会停止该进程。' }
    Assert-Config $script:Config -RequireFiles
    $launcherPid = Start-Launcher
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $launcherPid"
    if ($null -eq $current) { throw '服务在记录进程信息前已退出，请查看服务日志。' }
    $record = [pscustomobject]@{ pid = $launcherPid; created = $current.CreationDate.ToUniversalTime().ToString('o'); commandLine = $current.CommandLine }
    if (!(Test-ProcessIdentity $record $current $script:Config)) { throw '无法核实服务进程，本托盘不会接管其停止操作。' }
    Write-Json $script:StatePath $record
    return '服务已启动。'
}

function Stop-OwnedServer {
    $owned = Get-OwnedProcess
    if ($null -eq $owned) { return '没有可确认由本托盘启动的服务，其他服务保持运行。' }
    # Recheck immediately before taskkill, never use shared run-records or pi-web stop.
    $verified = Get-OwnedProcess
    if ($null -eq $verified -or $verified.ProcessId -ne $owned.ProcessId -or $verified.CreationDate -ne $owned.CreationDate) {
        throw '服务进程身份已变化，已取消停止操作。'
    }
    $result = & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $verified.ProcessId /T /F 2>&1
    if ($LASTEXITCODE -ne 0) { throw "无法停止本托盘启动的服务：$result" }
    Remove-Item -LiteralPath $script:StatePath -Force -ErrorAction SilentlyContinue
    return '服务及其子进程已停止。'
}

function Invoke-Control([scriptblock]$Operation) {
    $locked = $false
    try {
        try { $locked = $script:ControlMutex.WaitOne(10000) } catch [Threading.AbandonedMutexException] { $locked = $true }
        if (!$locked) { throw '另一个托盘操作正在执行，请稍后重试。' }
        & $Operation
    } finally { if ($locked) { $script:ControlMutex.ReleaseMutex() } }
}

function Test-TrayRunning {
    $locked = $false
    try {
        try { $locked = $script:TrayMutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
        return !$locked
    } finally { if ($locked) { $script:TrayMutex.ReleaseMutex() } }
}

function Get-LinkPaths {
    return @{
        Desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Pi Web Tray.lnk'
        StartMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Pi Web Tray.lnk'
        Startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Pi Web Tray.lnk'
    }
}

function Get-ShortcutArguments([string]$File) {
    $mode = if ($File -ieq (Get-LinkPaths).Startup) { 'start' } else { 'open' }
    return '"' + $script:VbsPath + '" "' + $script:ConfigPath + '" ' + $mode
}

function Test-OurLink($File) {
    if (!(Test-Path -LiteralPath $File)) { return $false }
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($File)
    return ($link.TargetPath -ieq (Join-Path $env:SystemRoot 'System32\wscript.exe') -and
        $link.Arguments -ceq (Get-ShortcutArguments $File))
}

function Set-Shortcut($File, [bool]$Enabled) {
    if ((Test-Path -LiteralPath $File) -and !(Test-OurLink $File)) { throw "快捷方式属于其他安装，无法覆盖或删除：$File" }
    if (!$Enabled) {
        if (Test-OurLink $File) { Remove-Item -LiteralPath $File -Force }
        return
    }
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($File)
    $link.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $link.Arguments = Get-ShortcutArguments $File
    $link.WorkingDirectory = $script:Config.packageRoot
    $link.Description = 'Pi Web 托盘 - 启动服务并打开网页'
    $iconPath = Join-Path $PSScriptRoot 'pi-web-tray.ico'
    $link.IconLocation = if (Test-Path -LiteralPath $iconPath) { $iconPath + ',0' } else { (Join-Path $env:SystemRoot 'System32\shell32.dll') + ',14' }
    $link.Save()
}

function Open-Browser {
    $url = 'http://127.0.0.1:' + $script:Config.port + $script:Config.browserPath
    # Follow redirects and receive the page before opening, as the normal launcher does.
    # The timeout bounds the wait; an existing password-protected page is also usable.
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        try {
            $request = [Net.HttpWebRequest]::Create($url)
            $request.Proxy = $null
            $request.Timeout = 1500
            $request.ReadWriteTimeout = 1500
            $response = $request.GetResponse()
            try { $response.GetResponseStream().CopyTo([IO.Stream]::Null) } finally { $response.Close() }
            break
        } catch [Net.WebException] {
            if ($null -ne $_.Exception.Response) { $_.Exception.Response.Close(); break }
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    # UseShellExecute passes the validated URL to its Windows association, without cmd.
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $url
    $info.UseShellExecute = $true
    [void][Diagnostics.Process]::Start($info)
}

function Get-TrayMenuItems {
    @(
        @{ Id = 'open'; Label = '打开网页' }
        @{ Id = 'start'; Label = '启动服务' }
        @{ Id = 'stop'; Label = '停止服务' }
        @{ Id = 'restart'; Label = '重启服务' }
        @{ Id = 'logs'; Label = '查看日志' }
        @{ Id = 'autostart'; Label = '登录后自动启动' }
        @{ Id = 'exit'; Label = '退出（停止本托盘启动的服务）' }
    )
}

function Get-TrayStatusText([bool]$Owned, [bool]$Listening, [int]$Port) {
    if ($Owned -and $Listening) { return "Pi Web - 服务运行中（端口 $Port）" }
    if ($Owned) { return "Pi Web - 服务启动中（端口 $Port）" }
    if ($Listening) { return "Pi Web - 已复用其他服务（端口 $Port）" }
    return "Pi Web - 服务已停止（端口 $Port）"
}

function Show-Tray {
    $locked = $false
    try {
        try { $locked = $script:TrayMutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
        if (!$locked) {
            Invoke-Control { Start-OwnedServer } | Out-Null
            if ($OpenBrowser) { Open-Browser }
            return
        }
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        [Windows.Forms.Application]::EnableVisualStyles()
        $script:Context = New-Object Windows.Forms.ApplicationContext
        $script:Notify = New-Object Windows.Forms.NotifyIcon
        $iconPath = Join-Path $PSScriptRoot 'pi-web-tray.ico'
        $customIcon = Test-Path -LiteralPath $iconPath
        $trayIcon = if ($customIcon) { New-Object Drawing.Icon($iconPath) } else { [Drawing.SystemIcons]::Application }
        $script:Notify.Icon = $trayIcon
        $script:Notify.Text = 'Pi Web - 右键打开菜单'
        $menu = New-Object Windows.Forms.ContextMenuStrip
        $script:Notify.ContextMenuStrip = $menu
        $script:Notify.Visible = $true
        foreach ($entry in (Get-TrayMenuItems)) {
            $item = $menu.Items.Add($entry.Label)
            $item.Tag = $entry.Id
            $item.Add_Click({
                try {
                    switch ($this.Tag) {
                        'open' { Invoke-Control { Start-OwnedServer } | Out-Null; Open-Browser }
                        'start' { $message = Invoke-Control { Start-OwnedServer }; Show-Notice $message }
                        'stop' { $message = Invoke-Control { Stop-OwnedServer }; Show-Notice $message }
                        'restart' { $message = Invoke-Control { Stop-OwnedServer; Start-OwnedServer }; Show-Notice ($message -join "`n") }
                        'logs' { Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"' + (Split-Path $script:ConfigPath -Parent) + '"') }
                        'autostart' {
                            Invoke-Control { Set-Shortcut (Get-LinkPaths).Startup (!(Test-OurLink (Get-LinkPaths).Startup)) }
                            Update-Tray
                        }
                        'exit' { Invoke-Control { Stop-OwnedServer } | Out-Null; $script:Context.ExitThread() }
                    }
                } catch { Show-Notice $_.Exception.Message }
            })
        }
        $script:Notify.Add_DoubleClick({ try { Invoke-Control { Start-OwnedServer } | Out-Null; Open-Browser } catch { Show-Notice $_.Exception.Message } })
        $timer = New-Object Windows.Forms.Timer
        $timer.Interval = 2000
        $timer.Add_Tick({
            try {
                if (Test-Path -LiteralPath $script:ExitPath) {
                    Invoke-Control { Stop-OwnedServer } | Out-Null
                    $script:Context.ExitThread()
                } else { Update-Tray }
            } catch { Show-Notice $_.Exception.Message }
        })
        try {
            try { Invoke-Control { Start-OwnedServer } | Out-Null } catch { Show-Notice $_.Exception.Message }
            if ($OpenBrowser) { try { Open-Browser } catch { Show-Notice $_.Exception.Message } }
            Update-Tray
            $timer.Start()
            [Windows.Forms.Application]::Run($script:Context)
        } finally {
            $timer.Stop(); $timer.Dispose()
            $script:Notify.Visible = $false; $script:Notify.Dispose(); $menu.Dispose(); $script:Context.Dispose()
            Remove-Item -LiteralPath $script:HeartbeatPath -Force -ErrorAction SilentlyContinue
            if ($customIcon) { $trayIcon.Dispose() }
        }
    } finally { if ($locked) { $script:TrayMutex.ReleaseMutex() } }
}

function Show-Notice([string]$Message) {
    $script:Notify.ShowBalloonTip(5000, 'Pi Web', $Message, [Windows.Forms.ToolTipIcon]::Info)
}

function Update-Heartbeat {
    [IO.File]::WriteAllText($script:HeartbeatPath, [DateTime]::UtcNow.ToString('o'))
}

function Update-Tray {
    Update-Heartbeat
    $owned = $null -ne (Get-OwnedProcess)
    $listening = Test-PortOccupied
    $script:Notify.Text = Get-TrayStatusText $owned $listening $script:Config.port
    $script:Notify.ContextMenuStrip.Items[5].Checked = Test-OurLink (Get-LinkPaths).Startup
}

# Tests load the definitions only: no config reads, mutexes, UI, files or processes.
if ($LibraryOnly) { return }
try {
    if (!$ConfigPath -or ![IO.Path]::IsPathRooted($ConfigPath) -or $ConfigPath -match '[\x00-\x1f"%]' -or $PSScriptRoot.Contains('%')) { throw '配置路径必须是绝对路径；脚本和配置路径不能包含引号、控制字符或百分号。' }
    $script:ConfigPath = [IO.Path]::GetFullPath($ConfigPath)
    $script:VbsPath = Join-Path $PSScriptRoot 'pi-web-tray.vbs'
    $script:StatePath = Join-Path (Split-Path $ConfigPath -Parent) 'pi-web-tray-owner.json'
    $script:ExitPath = Join-Path (Split-Path $ConfigPath -Parent) 'pi-web-tray-exit'
    $script:StdoutPath = Join-Path (Split-Path $ConfigPath -Parent) 'pi-web-tray.stdout.log'
    $script:StderrPath = Join-Path (Split-Path $ConfigPath -Parent) 'pi-web-tray.stderr.log'
    $script:HeartbeatPath = Join-Path (Split-Path $ConfigPath -Parent) 'pi-web-tray-heartbeat'
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $key = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($script:ConfigPath.ToLowerInvariant()))).Replace('-', '') } finally { $hash.Dispose() }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $script:TrayMutex = New-Object Threading.Mutex($false, "Local\PiWebTray-$sid-$key")
    $script:ControlMutex = New-Object Threading.Mutex($false, "Local\PiWebTrayControl-$sid-$key")
    try {
        if ($Action -eq 'install') {
            $script:Config = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($InstallConfig)) | ConvertFrom-Json
            Assert-Config $script:Config -RequireFiles
            Invoke-Control {
                if (Test-TrayRunning) { throw '请先退出托盘，再修改其配置。' }
                if (Test-Path -LiteralPath $script:ConfigPath) {
                    $previous = Get-Content -LiteralPath $script:ConfigPath -Raw | ConvertFrom-Json
                    Assert-Config $previous
                    $proposed = $script:Config
                    try { $script:Config = $previous; if ($null -ne (Get-OwnedProcess)) { throw '重新安装前请先停止本托盘启动的服务。' } }
                    finally { $script:Config = $proposed }
                }
                $links = Get-LinkPaths
                foreach ($file in $links.Values) {
                    if ((Test-Path -LiteralPath $file) -and !(Test-OurLink $file)) { throw "快捷方式属于其他安装：$file" }
                }
                [void][IO.Directory]::CreateDirectory((Split-Path $script:ConfigPath -Parent))
                Write-Json $script:ConfigPath $script:Config
                Remove-Item -LiteralPath $script:ExitPath -Force -ErrorAction SilentlyContinue
                Set-Shortcut $links.Desktop $true
                Set-Shortcut $links.StartMenu $true
                Set-Shortcut $links.Startup (!$NoAutostart)
                '快捷方式和配置已安装，尚未启动服务或执行构建。'
            }
            return
        }
        if (!(Test-Path -LiteralPath $script:ConfigPath)) {
            if ($Action -in @('status', 'uninstall')) { '托盘尚未安装（没有配置文件），不会操作任何服务进程。'; return }
            throw '托盘尚未安装，请先执行 pi-web-tray install。'
        }
        $script:Config = Get-Content -LiteralPath $script:ConfigPath -Raw | ConvertFrom-Json
        Assert-Config $script:Config
        if ($Action -eq 'tray') { Show-Tray; return }
        if ($Action -eq 'uninstall') {
            [IO.File]::WriteAllText($script:ExitPath, 'exit')
            $deadline = [DateTime]::UtcNow.AddSeconds(8)
            while ((Test-TrayRunning) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
            if (Test-TrayRunning) { throw '托盘正忙，请等待当前启动或打开网页操作结束后重试卸载。' }
        }
        Invoke-Control {
            switch ($Action) {
                'start' { Start-OwnedServer }
                'open' { Start-OwnedServer; Open-Browser }
                'stop' { Stop-OwnedServer }
                'restart' { Stop-OwnedServer; Start-OwnedServer }
                'status' {
                    "托盘运行中：$(if (Test-TrayRunning) { '是' } else { '否' })"
                    "本托盘管理的服务：$(if ($null -ne (Get-OwnedProcess)) { '是' } else { '否' })"
                    "端口 $($script:Config.port) 已监听：$(if (Test-PortOccupied) { '是' } else { '否' })"
                    "登录后自动启动：$(if (Test-OurLink (Get-LinkPaths).Startup) { '已启用' } else { '已关闭' })"
                    "访问地址：http://127.0.0.1:$($script:Config.port)$($script:Config.browserPath)"
                    "配置文件：$script:ConfigPath"
                    "日志文件：$script:StdoutPath ; $script:StderrPath"
                }
                'uninstall' {
                    Stop-OwnedServer
                    foreach ($file in (Get-LinkPaths).Values) { Set-Shortcut $file $false }
                    foreach ($file in @($script:ConfigPath, $script:StatePath, $script:ExitPath)) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
                    '托盘已卸载，服务日志保留，其他服务不受影响。'
                }
            }
        }
    } finally { $script:ControlMutex.Dispose(); $script:TrayMutex.Dispose() }
} catch {
    if ($Action -eq 'tray') {
        if ($ConfigPath) {
            try { [IO.File]::AppendAllText((Join-Path (Split-Path $ConfigPath -Parent) 'pi-web-tray.errors.log'), $_.Exception.ToString() + [Environment]::NewLine) } catch { }
        }
        Add-Type -AssemblyName System.Windows.Forms
        [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Pi Web 托盘', 'OK', 'Error')
    } else { [Console]::Error.WriteLine($_.Exception.Message) }
    exit 1
}
