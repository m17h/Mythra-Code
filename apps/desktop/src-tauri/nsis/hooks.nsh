; Setup hooks for the Mythra Code shell (M7.3), wired in by tauri.conf.json
; `bundle.windows.nsis.installerHooks`. Tauri's template includes this file before its own
; defines, so everything here is a macro: ${BUNDLEID}, ${PRODUCTNAME} and ${MAINBINARYNAME} are
; known by the time a hook is inserted.
;
; Drain, then install (lifecycle.md §10.3): before any file is replaced or removed, a copy of the
; shell binary asks the running shell to quit and the engine to drain, and waits for the engine's
; verified exit (src-tauri/src/installer.rs). Nothing is ever killed. If the work doesn't finish
; in time, setup stops and says so; the files stay as they were. Then the old program files go.
;
; The user's data is never touched by install or uninstall: the data root (~/.mythra/code, or
; code-beta for the beta), the voice key in Credential Manager, and the Git refs in their projects.

!define MYTHRA_HELPER "$PLUGINSDIR\mythra-setup-helper.exe"
; Hard limits, in seconds: waiting for running work, and for a stopped engine to exit.
!define MYTHRA_WAIT_SECS 600
!define MYTHRA_STOP_SECS 90

; Show a failure and stop setup. In silent mode it goes to the console instead.
!macro MYTHRA_FAIL MSG
  ${If} ${Silent}
    !insertmacro WriteErrorToConsole "${MSG}$\n"
  ${Else}
    MessageBox MB_ICONSTOP|MB_OK "${MSG}"
  ${EndIf}
  Abort "${MSG}"
!macroend

; $0 = the helper's exit code, or nsExec's "error" or "timeout".
!macro MYTHRA_CHECK VERB
  ${If} $0 = 20
    !insertmacro MYTHRA_FAIL "${PRODUCTNAME} is still open. Quit it from its tray icon (right-click, Quit), then run ${VERB} again. Nothing was changed."
  ${ElseIf} $0 = 21
    !insertmacro MYTHRA_FAIL "The ${PRODUCTNAME} engine isn't answering, so setup can't stop it safely. Nothing was changed. Restarting Windows ends it."
  ${ElseIf} $0 = 22
    !insertmacro MYTHRA_FAIL "The ${PRODUCTNAME} engine is still working. Nothing was changed; it finishes its work and then exits on its own. Run ${VERB} again after that."
  ${ElseIf} $0 = 23
    !insertmacro MYTHRA_FAIL "Some ${PRODUCTNAME} program files are still in use. Nothing was changed. Try again in a minute."
  ${ElseIf} $0 != "0"
    !insertmacro MYTHRA_FAIL "Setup couldn't stop the ${PRODUCTNAME} engine (code $0). Nothing was changed."
  ${EndIf}
!macroend

; Run the helper's drain with mode $2 and limit $3; leaves the exit code in $0.
!macro MYTHRA_RUN_DRAIN
  IntOp $1 $3 + 60
  IntOp $1 $1 * 1000
  nsExec::ExecToLog /TIMEOUT=$1 '"${MYTHRA_HELPER}" --installer-drain "${BUNDLEID}" $2 $3 "$INSTDIR\${MAINBINARYNAME}.exe"'
  Pop $0
!macroend

; Before files change: ask how much is running, let the user choose, drain, wait.
; VERB is "setup" or "the uninstaller", for the messages.
!macro MYTHRA_DRAIN_ENGINE VERB ACTION
  Push $0
  Push $1
  Push $2
  Push $3
  nsExec::ExecToStack /TIMEOUT=30000 '"${MYTHRA_HELPER}" --installer-status "${BUNDLEID}"'
  Pop $0 ; the exit code (the number of running runs), or "error" / "timeout"
  Pop $1 ; its output, unused
  StrCpy $2 "stop"
  StrCpy $3 ${MYTHRA_STOP_SECS}
  ${If} $0 == "error"
  ${OrIf} $0 == "timeout"
    !insertmacro MYTHRA_FAIL "Setup couldn't check whether ${PRODUCTNAME} is running ($0). Nothing was changed."
  ${ElseIf} $0 = 201
    !insertmacro MYTHRA_FAIL "The ${PRODUCTNAME} engine isn't answering, so setup can't stop it safely. Nothing was changed. Restarting Windows ends it."
  ${ElseIf} $0 > 0
    ${If} $0 = 1
      StrCpy $1 "1 run is"
    ${Else}
      StrCpy $1 "$0 runs are"
    ${EndIf}
    ${If} ${Silent}
      ; Nobody to ask, and running work is never stopped without asking.
      !insertmacro MYTHRA_FAIL "${PRODUCTNAME}: $1 still working. Nothing was changed; run ${VERB} again when the work is done."
    ${EndIf}
    ; Escape and the close button give Cancel, the harmless choice. quirk: PLATFORM-022
    MessageBox MB_YESNOCANCEL|MB_ICONEXCLAMATION "${PRODUCTNAME}: $1 still working.$\n$\nYes: wait for the work to finish, then ${ACTION} (no new work starts; up to 10 minutes).$\nNo: stop the work now and ${ACTION}.$\nCancel: don't ${ACTION} now." IDYES mythra_wait IDNO mythra_drain
    ; Cancel: leave everything as it was. Exit code 1 tells the installer's reinstall page that
    ; the user cancelled the uninstaller.
    SetErrorLevel 1
    Quit
    mythra_wait:
    StrCpy $2 "wait"
    StrCpy $3 ${MYTHRA_WAIT_SECS}
  ${EndIf}
  mythra_drain:
  ${If} $2 == "wait"
    DetailPrint "Waiting for running work to finish (up to 10 minutes)..."
  ${Else}
    DetailPrint "Stopping the ${PRODUCTNAME} engine..."
  ${EndIf}
  !insertmacro MYTHRA_RUN_DRAIN
  ${If} $0 = 22
  ${AndIf} $2 == "wait"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "${PRODUCTNAME} is still working after 10 minutes.$\n$\nYes: stop the work now and ${ACTION}.$\nNo: don't ${ACTION} now (the engine finishes the work, then exits)." /SD IDNO IDNO mythra_checked
    StrCpy $2 "stop"
    StrCpy $3 ${MYTHRA_STOP_SECS}
    DetailPrint "Stopping the ${PRODUCTNAME} engine..."
    !insertmacro MYTHRA_RUN_DRAIN
  ${EndIf}
  mythra_checked:
  !insertmacro MYTHRA_CHECK "${VERB}"
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; Take the old program files away once nothing runs them, so setup writes new ones and never meets
; one that a scanner has open. quirk: PLATFORM-025, PLATFORM-041
; ALSO is one more file, quoted, or nothing.
!macro MYTHRA_CLEAR VERB ALSO
  Push $0
  nsExec::ExecToLog /TIMEOUT=60000 '"${MYTHRA_HELPER}" --installer-clear "${BUNDLEID}" "$INSTDIR\${MAINBINARYNAME}.exe" "$INSTDIR\mythra-node.exe" "$INSTDIR\mythra-spawn.exe" "$INSTDIR\engine" ${ALSO}'
  Pop $0
  !insertmacro MYTHRA_CHECK "${VERB}"
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; The new binary, so an older install that lacks the helper flags still gets drained.
  InitPluginsDir
  File "/oname=${MYTHRA_HELPER}" "${MAINBINARYSRCPATH}"
  !insertmacro MYTHRA_DRAIN_ENGINE "setup" "install"
  !insertmacro MYTHRA_CLEAR "setup" '"$INSTDIR\uninstall.exe"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; A copy, so the helper doesn't hold the installed shell binary it waits on.
  InitPluginsDir
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    CopyFiles /SILENT "$INSTDIR\${MAINBINARYNAME}.exe" "${MYTHRA_HELPER}"
    !insertmacro MYTHRA_DRAIN_ENGINE "the uninstaller" "uninstall"
    !insertmacro MYTHRA_CLEAR "the uninstaller" ""
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    !if "${BUNDLEID}" == "com.mythra.code.beta"
      DetailPrint "Kept your threads and settings in $PROFILE\.mythra\code-beta, and the voice key in Credential Manager."
    !else if "${BUNDLEID}" == "com.mythra.code.dev"
      DetailPrint "Kept your threads and settings in $PROFILE\.mythra\code-dev, and the voice key in Credential Manager."
    !else if "${BUNDLEID}" == "com.mythra.code.staging"
      DetailPrint "Kept the threads and settings in $PROFILE\.mythra\code-staging."
    !else
      DetailPrint "Kept your threads and settings in $PROFILE\.mythra\code, and the voice key in Credential Manager."
    !endif
  ${EndIf}
!macroend
