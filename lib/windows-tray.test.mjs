import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const require = createRequire(import.meta.url);
const { parseCommandLine, createConfig, validateConfig, buildPowerShellArgs, spawnLoggedLauncher, main } = require("../bin/pi-web-tray.js");
const script = fileURLToPath(new URL("../scripts/windows/pi-web-tray.ps1", import.meta.url));
const cli = fileURLToPath(new URL("../bin/pi-web-tray.js", import.meta.url));
const config = { version: 1, packageRoot: "D:\\sm-pi-web", nodePath: "D:\\Program Files\\nodejs\\node.exe", port: 30141, browserPath: "/" };
const acceptFiles = { exists: () => true };

test("tray CLI accepts only its small command set and install options", () => {
  for (const command of ["install", "uninstall", "start", "stop", "restart", "status", "open", "help"]) {
    assert.equal(parseCommandLine([command]).command, command);
  }
  assert.equal(parseCommandLine([]).command, "help");
  assert.equal(parseCommandLine(["status", "-h"]).command, "help");
  for (const args of [["serve"], ["stop", "--port", "30141"], ["start", "extra"], ["install", "--password", "secret"], ["install", "--host", "0.0.0.0"]]) {
    assert.throws(() => parseCommandLine(args));
  }
});

test("install defaults use exact Node executable, production root, fixed default port and pathname", () => {
  assert.deepEqual(createConfig({}, { root: "D:/sm-pi-web", node: config.nodePath }), config);
  const options = parseCommandLine(["install", "--port", "8080", "--path", "/sessions", "--no-autostart"]).values;
  assert.equal(createConfig(options).port, 8080);
  assert.equal(createConfig(options).browserPath, "/sessions");
  assert.equal(options["no-autostart"], true);
  assert.throws(() => createConfig({ port: "1e3" }), /Port/);
});

test("config refuses external browser URLs, secrets fields, invalid ports and unsafe executable paths", () => {
  assert.equal(validateConfig(config, acceptFiles), config);
  assert.doesNotThrow(() => validateConfig({ ...config, port: 80 }, acceptFiles));
  for (const browserPath of ["https://example.com/", "//example.com", "/\\example.com", "/?password=secret", "/#token", "/a\nb", "/%0d%0a", "/%5cexample", "/has space"]) {
    assert.throws(() => validateConfig({ ...config, browserPath }, acceptFiles), /[Bb]rowser|local/);
  }
  for (const port of [0, 65536, -1, 1.5, "30141", NaN]) assert.throws(() => validateConfig({ ...config, port }, acceptFiles), /Port/);
  for (const nodePath of ["node.exe", "D:\\node.cmd", "D:\\node.exe\" bad", "\\\\host\\node.exe", "D:\\x\nnode.exe", "D:\\node.exe:stream"]) {
    assert.throws(() => validateConfig({ ...config, nodePath }, acceptFiles));
  }
  assert.throws(() => validateConfig({ ...config, password: "secret" }, acceptFiles), /only/);
  assert.throws(() => validateConfig({ ...config, version: 2 }, acceptFiles), /Unsupported/);
});

test("install requires a production BUILD_ID and never builds missing artifacts", () => {
  const checked = [];
  assert.throws(() => validateConfig(config, { exists: (file) => { checked.push(file); return !file.endsWith("BUILD_ID"); } }), /Build|build production/);
  assert.deepEqual(checked, [config.nodePath, "D:\\sm-pi-web\\package.json", "D:\\sm-pi-web\\bin\\pi-web.js", "D:\\sm-pi-web\\.next\\BUILD_ID"]);
});

test("PowerShell transport preserves spaces and shell metacharacters as data", () => {
  const special = { ...config, packageRoot: "D:\\repo & literal $x (fork)" };
  validateConfig(special, acceptFiles);
  const args = buildPowerShellArgs("install", "D:\\agent space\\pi-web-tray.json", special, true);
  assert.equal(args[args.indexOf("-Action") + 1], "install");
  assert.equal(args[args.indexOf("-ConfigPath") + 1], "D:\\agent space\\pi-web-tray.json");
  assert.deepEqual(JSON.parse(Buffer.from(args[args.indexOf("-InstallConfig") + 1], "base64").toString("utf8")), special);
  assert.equal(args.at(-1), "-NoAutostart");
  assert.ok(args.includes("-STA"));
  assert.ok(!args.includes("-Command"));
});

test("help and unsupported platforms cannot launch a script or server", () => {
  const result = spawnSync(process.execPath, [cli, "help"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /external listener is reused/i);
  const noRun = () => assert.fail("must not spawn");
  assert.throws(() => main(["start"], { platform: "linux", run: noRun, launch: noRun }), /requires Windows/);
});

function powershell(body) {
  const result = spawnSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ErrorActionPreference = 'Stop'\n${body}`, "utf16le").toString("base64")],
    { encoding: "utf8", timeout: 15000 });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}
const psQuote = (text) => `'${text.replaceAll("'", "''")}'`;
const load = `. ${psQuote(script)} -LibraryOnly`;

test("Windows PowerShell 5.1 parses the tray script without executing it", { skip: process.platform !== "win32" }, () => {
  powershell(`$tokens = $null; $errors = $null
[void][Management.Automation.Language.Parser]::ParseFile(${psQuote(script)}, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors -join '\n') }`);
});

const iconPath = fileURLToPath(new URL("../scripts/windows/pi-web-tray.ico", import.meta.url));
const iconSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];

test("tray icon source is the original 512px PNG, identical to the favicon raster", () => {
  const original = readFileSync(new URL("../public/icons/icon-512.png", import.meta.url));
  const favicon = readFileSync(new URL("../app/favicon.ico", import.meta.url));
  assert.deepEqual(original.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(original.toString("ascii", 12, 16), "IHDR");
  assert.equal(original.readUInt32BE(16), 512);
  assert.equal(original.readUInt32BE(20), 512);
  assert.deepEqual(favicon, original, "favicon.ico is the same original PNG, despite its extension");
});

test("packaged tray ICO has all desktop and DPI sizes with 32-bit alpha and valid DIB masks", () => {
  const bytes = readFileSync(iconPath);
  assert.equal(bytes.readUInt16LE(0), 0, "reserved");
  assert.equal(bytes.readUInt16LE(2), 1, "Windows icon type");
  assert.equal(bytes.readUInt16LE(4), iconSizes.length);
  let nextOffset = 6 + 16 * iconSizes.length;
  for (const [index, size] of iconSizes.entries()) {
    const entry = 6 + 16 * index;
    assert.equal(bytes[entry], size === 256 ? 0 : size, `${size}px width byte`);
    assert.equal(bytes[entry + 1], size === 256 ? 0 : size, `${size}px height byte`);
    assert.equal(bytes[entry + 2], 0, "no palette");
    assert.equal(bytes[entry + 3], 0, "reserved");
    assert.equal(bytes.readUInt16LE(entry + 4), 1, "color planes");
    assert.equal(bytes.readUInt16LE(entry + 6), 32, "true color and alpha");
    const length = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    const maskStride = Math.ceil(size / 32) * 4;
    const pixelLength = size * size * 4;
    assert.equal(offset, nextOffset, "contiguous, non-overlapping payloads");
    assert.equal(length, 40 + pixelLength + maskStride * size, `${size}px DIB and AND mask length`);
    assert.ok(offset + length <= bytes.length, "payload within file");
    const dib = bytes.subarray(offset, offset + length);
    assert.equal(dib.readUInt32LE(0), 40, "BITMAPINFOHEADER");
    assert.equal(dib.readInt32LE(4), size);
    assert.equal(dib.readInt32LE(8), size * 2, "DIB height includes AND mask");
    assert.equal(dib.readUInt16LE(12), 1);
    assert.equal(dib.readUInt16LE(14), 32);
    assert.equal(dib.readUInt32LE(16), 0, "uncompressed BGRA");
    assert.equal(dib.readUInt32LE(20), length - 40);
    assert.equal(dib.readUInt32LE(32), 0, "no palette entries");
    const alpha = new Set();
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const opacity = dib[40 + (row * size + column) * 4 + 3];
        alpha.add(opacity);
        const mask = dib[40 + pixelLength + row * maskStride + (column >> 3)];
        assert.equal(Boolean(mask & (0x80 >> (column % 8))), opacity === 0, `${size}px mask agrees with alpha`);
      }
    }
    assert.ok(alpha.has(0), `${size}px transparent background preserved`);
    assert.ok(alpha.has(255), `${size}px opaque logo preserved`);
    assert.ok([...alpha].some((value) => value > 0 && value < 255), `${size}px antialiasing preserved`);
    nextOffset += length;
  }
  assert.equal(nextOffset, bytes.length, "no trailing or unreferenced data");
});

test("Windows drawing APIs decode the packaged icon and its 16/32/48/256px frames", { skip: process.platform !== "win32" }, () => {
  powershell(`Add-Type -AssemblyName System.Drawing
$bytes = [IO.File]::ReadAllBytes(${psQuote(iconPath)})
# Exercise Windows' native multi-frame selection as used by the shell.
$assemblyName = New-Object Reflection.AssemblyName('PiWeb.IconTest')
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($assemblyName, [Reflection.Emit.AssemblyBuilderAccess]::Run)
$module = $assembly.DefineDynamicModule('NativeMethods')
$type = $module.DefineType('PiWeb.IconTestNative', [Reflection.TypeAttributes]'Public, Abstract, Sealed')
$method = $type.DefinePInvokeMethod('LoadImageW', 'user32.dll',
    [Reflection.MethodAttributes]'Public, Static, PinvokeImpl', [Reflection.CallingConventions]::Standard,
    [IntPtr], [Type[]]@([IntPtr], [string], [uint32], [int], [int], [uint32]),
    [Runtime.InteropServices.CallingConvention]::Winapi, [Runtime.InteropServices.CharSet]::Unicode)
$method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
$method = $type.DefinePInvokeMethod('DestroyIcon', 'user32.dll',
    [Reflection.MethodAttributes]'Public, Static, PinvokeImpl', [Reflection.CallingConventions]::Standard,
    [bool], [Type[]]@([IntPtr]), [Runtime.InteropServices.CallingConvention]::Winapi,
    [Runtime.InteropServices.CharSet]::Auto)
$method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
$native = $type.CreateType()
foreach ($size in @(16, 32, 48, 256)) {
    # IMAGE_ICON = 1, LR_LOADFROMFILE = 0x10; the returned handle is owned here.
    $handle = $native.GetMethod('LoadImageW').Invoke($null, @([IntPtr]::Zero, ${psQuote(iconPath)}, [uint32]1, [int]$size, [int]$size, [uint32]0x10))
    if ($handle -eq [IntPtr]::Zero) { throw "Windows native icon loading failed: $size" }
    $icon = $null
    try {
        $icon = [Drawing.Icon]::FromHandle($handle)
        if ($icon.Width -ne $size -or $icon.Height -ne $size) { throw "Unexpected Windows native dimensions: $size" }
    } finally {
        if ($null -ne $icon) { $icon.Dispose() }
        [void]$native.GetMethod('DestroyIcon').Invoke($null, @($handle))
    }
}
foreach ($size in @(16, 32, 48)) {
    $icon = New-Object Drawing.Icon(${psQuote(iconPath)}, $size, $size)
    try {
        if ($icon.Width -ne $size -or $icon.Height -ne $size) { throw "Unexpected icon dimensions for $size" }
    } finally { $icon.Dispose() }
}
# Framework's multi-frame selector mistakes the 256px directory byte for zero.
# Isolate each frame to verify its actual decoder output, including 256px.
foreach ($size in @(16, 32, 48, 256)) {
    $entry = -1
    for ($index = 0; $index -lt [BitConverter]::ToUInt16($bytes, 4); $index++) {
        $candidate = 6 + 16 * $index
        $width = if ($bytes[$candidate] -eq 0) { 256 } else { $bytes[$candidate] }
        if ($width -eq $size) { $entry = $candidate; break }
    }
    if ($entry -lt 0) { throw "Missing frame: $size" }
    $length = [BitConverter]::ToUInt32($bytes, $entry + 8)
    $offset = [BitConverter]::ToUInt32($bytes, $entry + 12)
    $stream = New-Object IO.MemoryStream
    $writer = New-Object IO.BinaryWriter($stream)
    $icon = $null
    $bitmap = $null
    try {
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]1)
        $writer.Write($bytes, $entry, 12)
        $writer.Write([uint32]22)
        $writer.Write($bytes, [int]$offset, [int]$length)
        $writer.Flush()
        $stream.Position = 0
        $icon = New-Object Drawing.Icon($stream, $size, $size)
        if ($icon.Width -ne $size -or $icon.Height -ne $size) { throw "Unexpected decoded frame: $size" }
        $bitmap = $icon.ToBitmap()
        if ($bitmap.GetPixel(0, 0).A -ne 0) { throw "Lost transparent background: $size" }
        if ($bitmap.GetPixel([int]($size / 2), [int]($size / 2)).A -ne 255) { throw "Lost opaque logo: $size" }
    } finally {
        if ($null -ne $bitmap) { $bitmap.Dispose() }
        if ($null -ne $icon) { $icon.Dispose() }
        $writer.Dispose()
        $stream.Dispose()
    }
}`);
});

test("tray script preserves Chinese labels under Windows PowerShell 5.1 default encoding", { skip: process.platform !== "win32" }, () => {
  const bytes = readFileSync(script);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "Windows PowerShell 5.1 requires a UTF-8 BOM for non-ASCII script literals");
  powershell(`${load}
$items = @(Get-TrayMenuItems)
$expectedIds = @('open', 'start', 'stop', 'restart', 'logs', 'autostart', 'exit')
$expectedLabels = @('打开网页', '启动服务', '停止服务', '重启服务', '查看日志', '登录后自动启动', '退出（停止本托盘启动的服务）')
if ($items.Count -ne 7) { throw 'Missing tray actions' }
for ($index = 0; $index -lt $items.Count; $index++) {
    if ($items[$index].Id -cne $expectedIds[$index] -or $items[$index].Label -cne $expectedLabels[$index]) { throw 'Incorrect menu label or action identity' }
}
foreach ($sample in @(
    @{ Owned = $true; Listening = $true; Expected = '运行中' },
    @{ Owned = $true; Listening = $false; Expected = '启动中' },
    @{ Owned = $false; Listening = $true; Expected = '已复用其他服务' },
    @{ Owned = $false; Listening = $false; Expected = '已停止' }
)) {
    $text = Get-TrayStatusText $sample.Owned $sample.Listening 30142
    if ($text -notmatch $sample.Expected -or $text -notmatch '30142' -or $text.Length -gt 63) { throw 'Incorrect or overlong tray tooltip' }
}`);
});

test("PowerShell config validation matches the no-secrets/local-path contract", { skip: process.platform !== "win32" }, () => {
  powershell(`${load}
$valid = ${psQuote(JSON.stringify(config))} | ConvertFrom-Json
Assert-Config $valid
foreach ($bad in @('0', '65536', '"30141"')) {
    $candidate = ${psQuote(JSON.stringify(config))} | ConvertFrom-Json
    $candidate.port = $bad | ConvertFrom-Json
    $rejected = $false
    try { Assert-Config $candidate } catch { $rejected = $true }
    if (!$rejected) { throw 'Invalid port accepted' }
}
foreach ($bad in @('//example.com', '/?token=secret', '/%0a', '/\\example.com')) {
    $valid.browserPath = $bad
    $rejected = $false
    try { Assert-Config $valid } catch { $rejected = $true }
    if (!$rejected) { throw 'Unsafe browser path accepted' }
}`);
});

test("login startup remains hidden while desktop and Start Menu open the browser", { skip: process.platform !== "win32" }, () => {
  powershell(`${load}
$script:VbsPath = 'D:\\sm-pi-web\\scripts\\windows\\pi-web-tray.vbs'
$script:ConfigPath = 'C:\\Users\\example\\.pi\\agent\\pi-web-tray.json'
$links = Get-LinkPaths
foreach ($file in @($links.Desktop, $links.StartMenu)) {
    if ((Get-ShortcutArguments $file) -notmatch ' open$') { throw 'Desktop/Start Menu must open browser' }
}
if ((Get-ShortcutArguments $links.Startup) -notmatch ' start$') { throw 'Login must start without opening browser' }`);
});

test("ownership requires creation time, executable, exact command line and configured launcher", { skip: process.platform !== "win32" }, () => {
  powershell(`${load}
$config = ${psQuote(JSON.stringify(config))} | ConvertFrom-Json
$command = '"D:\\Program Files\\nodejs\\node.exe" "D:\\sm-pi-web\\bin\\pi-web.js" --no-open --port 30141 --hostname 127.0.0.1'
$current = [pscustomobject]@{ ProcessId = 42; CreationDate = [DateTime]::UtcNow; ExecutablePath = $config.nodePath; CommandLine = $command }
$record = [pscustomobject]@{ pid = 42; created = $current.CreationDate.ToUniversalTime().ToString('o'); commandLine = $command }
if (!(Test-ProcessIdentity $record $current $config)) { throw 'Valid ownership rejected' }
$unquoted = $command.Replace('"D:\\sm-pi-web\\bin\\pi-web.js"', 'D:\\sm-pi-web\\bin\\pi-web.js')
if (!(Test-LauncherCommand $unquoted 'D:\\sm-pi-web\\bin\\pi-web.js')) { throw 'Unquoted Node argument rejected' }
if (Test-LauncherCommand 'node D:\\sm-pi-web\\bin\\pi-web.js.other' 'D:\\sm-pi-web\\bin\\pi-web.js') { throw 'Launcher prefix collision accepted' }
$current.CreationDate = $current.CreationDate.AddSeconds(1)
if (Test-ProcessIdentity $record $current $config) { throw 'Recycled PID accepted' }
$record.created = $current.CreationDate.ToUniversalTime().ToString('o')
$current.ExecutablePath = 'D:\\other\\node.exe'
if (Test-ProcessIdentity $record $current $config) { throw 'Wrong executable accepted' }
$current.ExecutablePath = $config.nodePath
$current.CommandLine = 'node another-server.js'
if (Test-ProcessIdentity $record $current $config) { throw 'Wrong command accepted' }
$record.commandLine = $current.CommandLine
if (Test-ProcessIdentity $record $current $config) { throw 'Wrong launcher accepted' }
if (Test-ProcessIdentity $record $null $config) { throw 'Missing process accepted' }`);
});

test("production launch inherits log file handles with exact Node, launcher and flags", async () => {
  const opened = [];
  const closed = [];
  let unreferenced = false;
  const pid = await spawnLoggedLauncher(config, "D:\\agent", {
    open: (file, mode) => { assert.equal(mode, "w"); opened.push(file); return 20 + opened.length; },
    close: (fd) => closed.push(fd),
    launch: (node, args, options) => {
      assert.equal(node, config.nodePath);
      assert.deepEqual(args, [path.join(config.packageRoot, "bin", "pi-web.js"), "--no-open", "--port", "30141", "--hostname", "127.0.0.1"]);
      assert.deepEqual(options, { cwd: config.packageRoot, detached: true, windowsHide: true, stdio: ["ignore", 21, 22] });
      const child = Object.assign(new EventEmitter(), { pid: 42, unref: () => { unreferenced = true; } });
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });
  assert.equal(pid, 42);
  assert.equal(unreferenced, true);
  assert.deepEqual(opened, [path.join("D:\\agent", "pi-web-tray.stdout.log"), path.join("D:\\agent", "pi-web-tray.stderr.log")]);
  assert.deepEqual(closed, [21, 22]);
  const failureClosed = [];
  let failureFd = 30;
  await assert.rejects(spawnLoggedLauncher(config, "D:\\agent", {
    open: () => ++failureFd, close: (fd) => failureClosed.push(fd),
    launch: () => {
      const child = Object.assign(new EventEmitter(), { unref() {} });
      queueMicrotask(() => child.emit("error", new Error("spawn failed")));
      return child;
    },
  }), /spawn failed/);
  assert.deepEqual(failureClosed, [31, 32]);
});

test("verified launch result is recorded as the only owned process", { skip: process.platform !== "win32" }, () => {
  powershell(`${load}
$script:Config = ${psQuote(JSON.stringify(config))} | ConvertFrom-Json
$script:StdoutPath = 'D:\\agent\\pi-web-tray.stdout.log'
$script:StderrPath = 'D:\\agent\\pi-web-tray.stderr.log'
$script:StatePath = 'D:\\agent\\pi-web-tray-owner.json'
function Get-OwnedProcess { return $null }
function Test-PortOccupied { return $false }
function Test-ExistingLauncher { return $false }
function Assert-Config { param($Config, [switch]$RequireFiles); if (!$RequireFiles) { throw 'Production check missing' } }
function Start-Launcher { return 42 }
function Get-CimInstance {
    return [pscustomobject]@{ ProcessId = 42; CreationDate = [DateTime]::UtcNow; ExecutablePath = $script:Config.nodePath; CommandLine = 'node "D:\\sm-pi-web\\bin\\pi-web.js" --no-open --port 30141 --hostname 127.0.0.1' }
}
$script:recorded = $false
function Write-Json {
    param($File, $Value)
    if ($File -cne $script:StatePath -or $Value.pid -ne 42 -or !$Value.created -or !$Value.commandLine) { throw 'Invalid ownership record' }
    $script:recorded = $true
}
if ((Start-OwnedServer) -notmatch '服务已启动' -or !$script:recorded) { throw 'Ownership not saved' }`);
});

test("occupied port and stale ownership reuse/refuse without spawning or killing", { skip: process.platform !== "win32" }, () => {
  powershell(`${load}
function Get-OwnedProcess { return $null }
function Test-PortOccupied { return $true }
function Start-Launcher { throw 'MUST NOT LAUNCH' }
function Assert-Config { throw 'MUST NOT REQUIRE BUILD FOR REUSE' }
function Write-Json { throw 'MUST NOT WRITE OWNERSHIP FOR EXTERNAL SERVER' }
$message = Start-OwnedServer
if ($message -notmatch '已复用现有服务') { throw 'Expected external listener reuse' }
$message = Stop-OwnedServer
if ($message -notmatch '其他服务保持运行') { throw 'Expected safe stop refusal' }
# Same functions used by Restart: an external listener survives both operations.
Stop-OwnedServer | Out-Null
if ((Start-OwnedServer) -notmatch '已复用现有服务') { throw 'Unsafe restart' }
function Test-PortOccupied { return $false }
function Test-ExistingLauncher { return $true }
if ((Start-OwnedServer) -notmatch '已复用现有启动进程') { throw 'Duplicate launch during startup' }
$script:calls = 0
function Get-OwnedProcess {
    $script:calls++
    if ($script:calls -eq 1) { return [pscustomobject]@{ ProcessId = 42; CreationDate = [DateTime]::UtcNow } }
    return $null
}
$rejected = $false
try { Stop-OwnedServer } catch { $rejected = $_.Exception.Message -match '进程身份已变化' }
if (!$rejected) { throw 'Stop did not recheck process identity' }`);
});
