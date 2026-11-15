# Completed response metrics and turn totals

This fork keeps response metrics visible after streaming and adds one expandable summary below each finished turn. It uses Pi's existing recorded messages and cache notices, without model calls, cache warming, or changes to session-file formats.

## Response header

While streaming, the header retains Pi Web's existing token estimator and speed calculation. The visible `≈` distinguishes estimated tokens from recorded output usage.

After completion, the header shows actual `usage.output` and a **request average**:

```text
request average = recorded output tokens / (durationMs / 1000)
```

`durationMs` includes waiting for the first token and the delivery of this model response. Other requests and tool execution are not part of that response's rate. It is different from the live estimator, which starts when its first tokens are observed. Recorded output and duration allow the final average to survive a reload; old responses without valid duration retain their output count without a fabricated rate.

## Turn summary

The summary shows elapsed time, uncached input, output, and cache reads. Expand it to see exact token counts, cache writes, and estimated cost. It appears after a simple answer, a multi-step tool turn, or a completed thinking-only/error response, independently of the Process details fold.

Turn grouping follows Pi Web's existing transcript anchors: user messages, compaction summaries and background subagent completions. Duration uses its existing `getTurnDurationMs()` rules and Pi's saved timestamps. A running turn has no completed summary. A history page starting midway through a turn is marked **partial** and does not invent an anchor duration.

Usage is summed over original assistant responses, before the final response is split into thinking/process and answer views. A model request therefore counts once. Tool-result usage and the costs carried by separate cache-warming/summary notices are not added to these response totals. The summary is distinct from the whole-session statistics.

Missing token fields remain unavailable rather than becoming zeros. Explicit zero token counts remain zeros. Cost is the sum of positive recorded catalog estimates, not a provider invoice. A missing or zero catalog price cannot establish that a request was free, so incomplete cost is shown as unavailable.

The final response's old compact usage footer is hidden when this turn summary is shown. Earlier requests inside Process details retain their per-response usage for inspection.

## Cache notices

Pi Web's native cache and cost notices remain attached to their original messages, including the response just above the summary. **Settings → General → Show cache and cost notices** continues to control them. Detection thresholds, pricing, project overrides and caching behavior are unchanged. A possible cache miss is diagnostic evidence, not confirmation of an extra charge.

## Code block copy controls

Code fences provide one Copy button in the bottom row, including streaming fences and Mermaid's source view. The header keeps only the language label and any source/preview control. Copy uses `copyText(code)` and copies only the entire original code block. Visual wrapping and line numbers are not copied. The bottom row uses the existing code-action styles and theme tokens.

## Windows shell and terminal compatibility

The production launcher makes its exact Node executable's directory and the detected Git Bash directory available first on the server child's PATH. Git installations outside the default C: location are discovered through the installed `git.exe`. This prevents the SDK from accidentally selecting WSL Bash for MCP `!node ...` values when Git Bash is available. System/user PATH, Pi settings and SDK dependencies are not edited. Existing PowerShell tool and interactive-terminal selection are unchanged.

Windows PTY shutdown uses the supported signal-free `kill()` call, including force cleanup and a terminal closed before its connection is ready. The Unix signal fallback is not scheduled on Windows. This fixes the asynchronous `Signals not supported on windows.` error without changing the existing non-Windows branch.

## Run this fork

```powershell
cd D:\sm-pi-web
npm ci --include=dev
npm run build
node bin/pi-web.js --no-open --port 30142
```

The example uses port `30142` so it can run alongside an existing Pi Web on `30141`. If webpack reaches Node's default heap limit during compilation, run `node --max-old-space-size=8192 node_modules/next/dist/bin/next build --webpack` for that build. This sets memory for the build process only. Use the same Pi agent directory to browse existing sessions. Start a fresh conversation when comparing versions; simultaneous edits to one conversation from separate servers should be avoided.

For a desktop shortcut, tray controls and login startup, see [Windows tray](windows-tray.md). Updates to this checkout come from this fork and require a rebuild; an upstream npm release does not contain these custom changes.
