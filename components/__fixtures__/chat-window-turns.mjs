const noop = () => {};

/** A completed transcript without starting a model, opening streams, or reading user files. */
export function useAgentSession() {
  const fixture = globalThis.__piWebTurnFixture ?? {};
  const messages = fixture.messages ?? [];
  const state = { isStreaming: Boolean(fixture.isStreaming), streamingMessage: null };
  return {
    loading: false, error: null, messages,
    activeToolResults: new Map(),
    entryIds: messages.map((_, index) => `entry-${index}`),
    messageKeys: messages.map((_, index) => `entry-${index}`),
    historyCursor: null, hasEarlierMessages: Boolean(fixture.hasEarlierMessages), earlierTurnCount: fixture.earlierTurnCount ?? 0,
    streamingStore: { getState: () => state, subscribe: () => noop },
    agentRunning: Boolean(fixture.agentRunning), bashRunning: false, pendingBash: null,
    modelNames: {}, modelList: [], modelError: null, missingCwd: null,
    modelScopeWarnings: [], isModelScopeActive: false, allModelList: [],
    modelThinkingLevels: {}, modelThinkingLevelMaps: {},
    toolPreset: "full", thinkingLevel: "high", retryInfo: null, contextUsage: null,
    forkingEntryId: null, isCompacting: false, compactError: null, compactResult: null,
    displayModel: null, modelSwitching: false, sessionStats: null,
    slashCommands: [], slashCommandsLoading: false,
    queuedMessages: { steering: [], followUp: [] },
    notices: [], extensionDialog: null, waitingExtensionDialogCount: 0,
    waitingCustomUis: [], longLivedCustomUis: [], webCardWaits: new Map(),
    extensionCustomUi: null, waitingExtensionCustomUiCount: 0,
    extensionStatuses: [], extensionWidgets: [],
    isAutoModelSelection: true, isAutoThinkingSelection: true,
    defaultModel: null, savedDefaultThinkingLevel: "high", agentPhase: null,
    isNew: false, editEntryId: null, showScrollToBottom: false,
    sessionIdRef: { current: "fixture-session" }, scrollContainerRef: { current: null },
    lastUserMsgRef: { current: null }, promptAnchorActive: false, activeLeafId: null,
    ...Object.fromEntries([
      "respondToExtensionUi", "sendExtensionCustomInput", "setNoticePaused", "addNotice",
      "handleSend", "handleAbort", "startSideChat", "handleFork", "handleEditContent", "cancelEdit",
      "handleModelChange", "handleCompact", "handleSteer", "handleFollowUp", "handlePromptWithStreamingBehavior",
      "handleAbortCompaction", "dismissCompactError", "handleRecallQueue", "handleBuiltinSlashCommand",
      "handleToolPresetChange", "handleThinkingLevelChange", "handleSetDefaultModel", "handleSetDefaultThinkingLevel",
      "loadSlashCommands", "loadAllModels", "scrollUserMsgToTop", "loadContext", "scrollToBottom", "scrollToMessage",
    ].map((name) => [name, noop])),
    ...fixture,
  };
}
