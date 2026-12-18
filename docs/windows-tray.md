# SM Pi Web for Windows

Extract the fork's ZIP to a writable folder and run **Pi Web.exe**. Keep the payload folder beside it. To add a desktop shortcut, right-click the EXE and choose **Send to → Desktop (create shortcut)**. The app starts on demand and includes Node.js.

The tray opens the browser at http://127.0.0.1:30142/ by default. Right-click to start, stop or restart the server, view logs or change the port. Stop leaves the tray running. Open or a second launch starts a stopped server. Changing ports restarts the server and interrupts active tasks. A busy port is rejected before the current server stops.

The port is stored in `%LOCALAPPDATA%\SM Pi Web\port.txt`. The app uses its own logs, remote-access settings and tray instance. Sessions and models still use the normal pi agent directory. Enable remote access from the tray only on a trusted network. The red dot announces an upstream release. Extract upstream downloads separately to keep your fork.

## Build this checkout

Use Git Bash with Node.js, npm, curl and the .NET SDK. From the repository root run

```bash
set -e
npm ci
npm run build
mkdir -p packaging/windows/out
archive=$(npm pack --silent --pack-destination packaging/windows/out)
PI_WEB_TARBALL="$PWD/packaging/windows/out/$archive" REQUIRE_LAUNCHER=1 bash packaging/windows/build-app.sh
```

The resulting `packaging/windows/out/Pi-Web-windows-x64.zip` contains your build. Without PI_WEB_TARBALL the upstream script fetches the public npm package. Quit the tray before replacing the installed folder with a new fork build.
