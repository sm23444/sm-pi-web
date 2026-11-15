Option Explicit
' Hidden WinForms host. Shortcuts call this script with config path and open/start.
Dim shell, fso, configPath, mode, scriptPath, powershellPath, command
If WScript.Arguments.Count <> 2 Then WScript.Quit 2
configPath = WScript.Arguments(0)
mode = WScript.Arguments(1)
If mode <> "open" And mode <> "start" Then WScript.Quit 2
If InStr(configPath, Chr(34)) > 0 Or InStr(configPath, vbCr) > 0 Or InStr(configPath, vbLf) > 0 Then WScript.Quit 2
Set fso = CreateObject("Scripting.FileSystemObject")
If Not fso.FileExists(configPath) Then WScript.Quit 2
scriptPath = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "pi-web-tray.ps1")
Set shell = CreateObject("WScript.Shell")
powershellPath = fso.BuildPath(shell.ExpandEnvironmentStrings("%SystemRoot%"), "System32\WindowsPowerShell\v1.0\powershell.exe")
command = Quote(powershellPath) & " -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File " & Quote(scriptPath) & " -Action tray -ConfigPath " & Quote(configPath)
If mode = "open" Then command = command & " -OpenBrowser"
' Shell.Run expands percent environment references even inside quoted arguments.
' Reject those paths instead of changing the user's environment.
If InStr(scriptPath, "%") > 0 Or InStr(configPath, "%") > 0 Or InStr(powershellPath, "%") > 0 Then
    WScript.Echo "Pi Web tray: script/config/Windows paths cannot contain percent signs."
    WScript.Quit 2
End If
shell.Run command, 0, False

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
