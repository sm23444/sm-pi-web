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
        $script:DesktopNotificationForms = @()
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
            foreach ($notification in @($script:DesktopNotificationForms)) { if ($notification -and !$notification.IsDisposed) { $notification.Close(); $notification.Dispose() } }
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

function Show-DesktopNotification([string]$File) {
    $form = $null
    $timer = $null
    $iconImage = $null
    try {
        $payload = [IO.File]::ReadAllText($File, [Text.Encoding]::UTF8) | ConvertFrom-Json
        foreach ($key in @('title', 'sessionId', 'status', 'detail', 'view', 'later', 'now', 'url')) {
            if ($payload.$key -isnot [string] -or !$payload.$key) { throw '桌面通知内容无效。' }
        }
        $target = [Uri]$payload.url
        if ($target.Scheme -ne 'http' -or !($target.Host -eq 'localhost' -or $target.Host -eq '::1' -or $target.Host -match '^127\.')) {
            throw '通知链接必须指向本机 Pi Web。'
        }

        $form = New-Object Windows.Forms.Form
        $form.Text = 'Pi Web'
        $form.FormBorderStyle = [Windows.Forms.FormBorderStyle]::None
        $form.StartPosition = [Windows.Forms.FormStartPosition]::Manual
        $form.Size = New-Object Drawing.Size(468, 238)
        $form.BackColor = [Drawing.Color]::White
        $form.TopMost = $true
        $form.ShowInTaskbar = $false
        $form.AutoScaleMode = [Windows.Forms.AutoScaleMode]::Dpi
        $area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $form.Location = New-Object Drawing.Point([Math]::Max($area.Left + 12, $area.Right - $form.Width - 22), [Math]::Max($area.Top + 12, $area.Bottom - $form.Height - 20))

        $header = New-Object Windows.Forms.Panel
        $header.Location = New-Object Drawing.Point(0, 0)
        $header.Size = New-Object Drawing.Size(468, 62)
        $form.Controls.Add($header)

        $iconPath = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'public\icons\icon-192.png'
        if (Test-Path -LiteralPath $iconPath) {
            $iconImage = [Drawing.Image]::FromFile($iconPath)
            $picture = New-Object Windows.Forms.PictureBox
            $picture.Location = New-Object Drawing.Point(17, 14)
            $picture.Size = New-Object Drawing.Size(34, 34)
            $picture.SizeMode = [Windows.Forms.PictureBoxSizeMode]::Zoom
            $picture.Image = $iconImage
            $header.Controls.Add($picture)
        }

        $brand = New-Object Windows.Forms.Label
        $brand.Text = 'Pi Web'
        $brand.Location = New-Object Drawing.Point(62, 21)
        $brand.Size = New-Object Drawing.Size(56, 22)
        $brand.Font = New-Object Drawing.Font('Segoe UI', 10, [Drawing.FontStyle]::Bold)
        $brand.ForeColor = [Drawing.Color]::FromArgb(39, 59, 57)
        $header.Controls.Add($brand)

        $time = New-Object Windows.Forms.Label
        $time.Text = '·  ' + $payload.now
        $time.Location = New-Object Drawing.Point(119, 22)
        $time.Size = New-Object Drawing.Size(90, 20)
        $time.Font = New-Object Drawing.Font('Segoe UI', 9)
        $time.ForeColor = [Drawing.Color]::FromArgb(117, 129, 126)
        $header.Controls.Add($time)

        $close = New-Object Windows.Forms.Button
        $close.Text = '×'
        $close.Location = New-Object Drawing.Point(425, 14)
        $close.Size = New-Object Drawing.Size(30, 30)
        $close.FlatStyle = [Windows.Forms.FlatStyle]::Flat
        $close.FlatAppearance.BorderSize = 0
        $close.BackColor = [Drawing.Color]::White
        $close.Font = New-Object Drawing.Font('Segoe UI', 15)
        $close.Add_Click({ $this.FindForm().Close() })
        $header.Controls.Add($close)

        $divider = New-Object Windows.Forms.Panel
        $divider.Location = New-Object Drawing.Point(0, 61)
        $divider.Size = New-Object Drawing.Size(468, 1)
        $divider.BackColor = [Drawing.Color]::FromArgb(237, 240, 239)
        $form.Controls.Add($divider)

        $check = New-Object Windows.Forms.Label
        $check.Text = '✓'
        $check.Location = New-Object Drawing.Point(20, 76)
        $check.Size = New-Object Drawing.Size(28, 28)
        $check.TextAlign = [Drawing.ContentAlignment]::MiddleCenter
        $check.BackColor = [Drawing.Color]::FromArgb(224, 242, 235)
        $check.ForeColor = [Drawing.Color]::FromArgb(23, 115, 79)
        $check.Font = New-Object Drawing.Font('Segoe UI Symbol', 13, [Drawing.FontStyle]::Bold)
        $form.Controls.Add($check)

        $status = New-Object Windows.Forms.Label
        $status.Text = $payload.status
        $status.Location = New-Object Drawing.Point(58, 77)
        $status.Size = New-Object Drawing.Size(380, 28)
        $status.Font = New-Object Drawing.Font('Segoe UI', 13, [Drawing.FontStyle]::Bold)
        $status.ForeColor = [Drawing.Color]::FromArgb(29, 41, 39)
        $form.Controls.Add($status)

        $session = New-Object Windows.Forms.Label
        $session.Text = $payload.title
        $session.Location = New-Object Drawing.Point(58, 111)
        $session.Size = New-Object Drawing.Size(380, 24)
        $session.AutoEllipsis = $true
        $session.Font = New-Object Drawing.Font('Segoe UI', 10)
        $session.ForeColor = [Drawing.Color]::FromArgb(51, 65, 62)
        $form.Controls.Add($session)

        $detail = New-Object Windows.Forms.Label
        $detail.Text = $payload.detail
        $detail.Location = New-Object Drawing.Point(58, 135)
        $detail.Size = New-Object Drawing.Size(380, 22)
        $detail.Font = New-Object Drawing.Font('Segoe UI', 9)
        $detail.ForeColor = [Drawing.Color]::FromArgb(117, 129, 126)
        $form.Controls.Add($detail)

        $view = New-Object Windows.Forms.Button
        $view.Text = $payload.view
        $view.Location = New-Object Drawing.Point(58, 169)
        $view.Size = New-Object Drawing.Size(105, 34)
        $view.FlatStyle = [Windows.Forms.FlatStyle]::Flat
        $view.FlatAppearance.BorderSize = 0
        $view.BackColor = [Drawing.Color]::FromArgb(33, 107, 92)
        $view.ForeColor = [Drawing.Color]::White
        $view.Font = New-Object Drawing.Font('Segoe UI', 9, [Drawing.FontStyle]::Bold)
        $view.Tag = $payload.url
        $view.Add_Click({
            $window = $this.FindForm()
            Start-Process -FilePath ([string]$this.Tag)
            $window.Close()
        })
        $form.Controls.Add($view)

        $later = New-Object Windows.Forms.Button
        $later.Text = $payload.later
        $later.Location = New-Object Drawing.Point(172, 169)
        $later.Size = New-Object Drawing.Size(82, 34)
        $later.FlatStyle = [Windows.Forms.FlatStyle]::Flat
        $later.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(216, 224, 222)
        $later.BackColor = [Drawing.Color]::White
        $later.ForeColor = [Drawing.Color]::FromArgb(70, 84, 81)
        $later.Font = New-Object Drawing.Font('Segoe UI', 9)
        $later.Add_Click({ $this.FindForm().Close() })
        $form.Controls.Add($later)

        $trayLabel = New-Object Windows.Forms.Label
        $trayLabel.Text = 'Pi Web Tray'
        $trayLabel.Location = New-Object Drawing.Point(340, 178)
        $trayLabel.Size = New-Object Drawing.Size(100, 20)
        $trayLabel.TextAlign = [Drawing.ContentAlignment]::MiddleRight
        $trayLabel.Font = New-Object Drawing.Font('Segoe UI', 8)
        $trayLabel.ForeColor = [Drawing.Color]::FromArgb(138, 148, 145)
        $form.Controls.Add($trayLabel)

        $timer = New-Object Windows.Forms.Timer
        $timer.Interval = 14000
        $timer | Add-Member -NotePropertyName OwnerForm -NotePropertyValue $form
        $timer.Add_Tick({ $this.Stop(); $this.OwnerForm.Close() })
        $form.Tag = @{ Timer = $timer; IconImage = $iconImage }
        $form.Add_Shown({ $this.Tag.Timer.Start() })
        $form.Add_FormClosed({
            $state = $this.Tag
            $state.Timer.Stop()
            $state.Timer.Dispose()
            if ($state.IconImage) { $state.IconImage.Dispose() }
        })
        $form.Show()
        $form.Activate()
        Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
        $script:DesktopNotificationForms = @($script:DesktopNotificationForms | Where-Object { !$_.IsDisposed }) + @($form)
    } catch {
        if ($form -and !$form.IsDisposed) { $form.Dispose() }
        if ($timer) { $timer.Dispose() }
        if ($iconImage) { $iconImage.Dispose() }
        Show-Notice ('桌面通知显示失败：' + $_.Exception.Message)
    }
}

function Process-DesktopNotifications {
    if (!(Test-Path -LiteralPath $script:NotificationPath)) { return }
    foreach ($file in @(Get-ChildItem -LiteralPath $script:NotificationPath -Filter '*.json' -File -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -First 3)) {
        Show-DesktopNotification $file.FullName
    }
}

function Update-Tray {
    Update-Heartbeat
    Process-DesktopNotifications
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
    $script:NotificationPath = Join-Path (Split-Path $ConfigPath -Parent) 'pi-web-notifications'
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
