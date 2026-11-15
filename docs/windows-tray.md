# Windows desktop tray and login startup

The Windows tray provides a desktop shortcut, a Start Menu shortcut, and optional login startup. It uses Windows PowerShell 5.1 and a hidden VBScript launcher, with the package's Pi Web icon. It needs no native tray EXE, scheduled task, or additional Node installation.

The tray icon uses the original 512px artwork in a Windows ICO containing 16, 20, 24, 32, 40, 48, 64, 128 and 256px images. Windows chooses the appropriate size for the tray, desktop view and display scaling. Regenerate the asset with `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/windows/build-icon.ps1` if the source artwork changes.

The tray menu, status tooltip, operation notices and shortcut descriptions are in Simplified Chinese. The PowerShell script is saved as UTF-8 with a BOM so Windows PowerShell 5.1 reads Chinese literals correctly. Menu actions use stable internal IDs independently of their labels. The tooltip distinguishes running, starting, a reused external service, and stopped states, and includes the configured port.

## Install and run

Build the fork before installing the tray. Do not build over a running development server's `.next` directory.

```powershell
cd D:\sm-pi-web
npm run build
node bin/pi-web-tray.js install --node 'D:\Program Files\nodejs\node.exe'
node bin/pi-web-tray.js start
```

The default address is `http://127.0.0.1:30141`. If another Pi Web already serves that port, the tray reuses it; it does not replace the running version. To run this fork alongside it, install with a free port:

```powershell
node bin/pi-web-tray.js install --port 30142 --node 'D:\Program Files\nodejs\node.exe'
node bin/pi-web-tray.js start
```

Installation saves configuration and creates shortcuts. It does not start a server or run a build. `start` launches the tray without opening a browser. Double-click **Pi Web Tray** on the desktop to open the page. Windows login uses the Startup shortcut and starts in the background without opening a browser window.

Only one tray runs per configuration in a Windows login session. Repeated shortcuts reuse it. There is one login startup entry, in the current user's Startup folder.

## Controls

| Command | Behavior |
| --- | --- |
| `install` | Create configuration and shortcuts; login startup is enabled by default. |
| `start` | Start the hidden tray and start/reuse the server. |
| `open` | Start/reuse the tray and server, then open the page. |
| `stop` | Stop the server this tray started; keep the tray icon. |
| `restart` | Restart its server, or start one when the port is free. |
| `status` | Show tray/server state, address, login startup and file paths. |
| `uninstall` | Exit the tray, stop its server and remove shortcuts/configuration; retain logs. |
| `help` | Show command help. |

The right-click menu offers **打开网页、启动服务、停止服务、重启服务、查看日志、登录后自动启动** and **退出（停止本托盘启动的服务）**. Double-click the tray icon to open the page. Login autostart toggles the single Startup shortcut. Stop leaves the tray stopped until another Start/Open/Restart; Exit closes it and stops its server. The tray does not automatically restart a crashed server.

Stop, Restart and Exit can interrupt work on the server started by this tray. They leave an existing external server alone. Ownership is checked using the launcher's PID, creation time, executable and exact command line, independently of Pi Web's shared run records. An occupied port is never claimed by terminating its listener.

## Installation options and files

Only `install` accepts these options:

- `--root <package-root>`: defaults to the package containing the tray CLI.
- `--node <node.exe>`: defaults to the exact Node executable running the installer.
- `--port <port>`: defaults to `30141`.
- `--path </pathname>`: page pathname, defaults to `/`.
- `--no-autostart`: keep Desktop and Start Menu shortcuts without a login shortcut.

Exit the tray before reinstalling with a different root, Node path or port. Production `.next/BUILD_ID` must exist. Hostname remains `127.0.0.1`.

Runtime files live in the agent directory (`PI_CODING_AGENT_DIR`, otherwise `%USERPROFILE%\.pi\agent`):

- `pi-web-tray.json`: package root, Node path, port and browser pathname.
- `pi-web-tray-owner.json`: identity of the launcher started by this tray.
- `pi-web-tray.stdout.log` and `pi-web-tray.stderr.log`: server output, replaced at each start.
- `pi-web-tray.errors.log`: tray startup errors, when present.
- `pi-web-tray-exit`: transient uninstall signal.

Configuration stores no model credentials or environment snapshot. The production launcher retains its normal environment and session behavior. Output goes directly to log-file handles rather than PowerShell background callbacks.

## Verification

```powershell
node --test lib/windows-tray.test.mjs
node bin/pi-web-tray.js status
```

The automated checks parse the script with Windows PowerShell 5.1 and test configuration, startup arguments and process ownership without installing or stopping a server. A Windows smoke check should also cover shortcuts, repeated startup, tray controls and server shutdown. Login startup can be configured and its shortcut exercised without restarting Windows; an actual login remains a separate check.
