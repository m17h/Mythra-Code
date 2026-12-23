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
; The user's data stays: the data root (~/.mythra/code, or code-beta for the beta) and the folders
; beside it, their API keys in Credential Manager, and the Git refs in their projects. Only when they
; tick the uninstaller's box and then say yes does it delete 2.0's own, except those refs. Mythra Code
; 1.x's data always stays. The release has 1.x's identifier, and Tauri's own version of that box
; deletes the folders named after it, so it never gets to run. quirk: PLATFORM-043

!define MYTHRA_HELPER "$PLUGINSDIR\mythra-setup-helper.exe"
; Hard limits, in seconds: waiting for running work, for a stopped engine to exit, and for the user's
; data to be deleted, which takes minutes when many threads have worktrees.
!define MYTHRA_WAIT_SECS 600
!define MYTHRA_STOP_SECS 90
!define MYTHRA_ERASE_SECS 3600

; 1 when the user wants their data deleted too.
Var MythraErase

; What the messages call this build, and where its data is (paths.rs). English.nsh inserts this, because
; Tauri includes that file after its own defines and before the hooks.
!macro MYTHRA_NAMES
  !if "${BUNDLEID}" == "com.kiwi.harness"
    ; Its product name is 1.x's too.
    !define MYTHRA_NAME "Mythra Code 2"
    !define MYTHRA_DATA "$PROFILE\.mythra\code"
  !else
    !searchparse "${BUNDLEID}" "com.mythra.code." MYTHRA_BUILD
    !define MYTHRA_NAME "${PRODUCTNAME}"
    !define MYTHRA_DATA "$PROFILE\.mythra\code-${MYTHRA_BUILD}"
  !endif
!macroend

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

; Node's runtime is most of the app. Windows keeps it compressed (91 MB in 34) and unpacks it as it's
; read, for about a second and a half more of setup. Where that isn't possible (a drive that isn't
; NTFS), the file stays as it is, so the result doesn't matter.
!macro NSIS_HOOK_POSTINSTALL
  Push $0
  DetailPrint "Compressing the engine's runtime..."
  nsExec::Exec /TIMEOUT=60000 '"$SYSDIR\compact.exe" /c /a /i /q /exe:lzx "$INSTDIR\mythra-node.exe"'
  Pop $0 ; compact's exit code, unused
  Pop $0
!macroend

; The box was ticked: say what that deletes, and ask. With /DELETEAPPDATA and no page to see the box
; on, the switch is the answer. An update never deletes data.
!macro MYTHRA_CONFIRM_ERASE
  ${If} $MythraErase = 1
  ${AndIf} $UpdateMode <> 1
  ${AndIf} $PassiveMode <> 1
  ${AndIfNot} ${Silent}
    ; Escape and the close button give Cancel, the harmless choice. quirk: PLATFORM-022
    MessageBox MB_YESNOCANCEL|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Delete your ${MYTHRA_NAME} data too?$\n$\nThat deletes your threads and settings, your saved API keys, the accounts you added, and Mythra's copies of your projects, with any changes in them that nobody kept. You can't undo it.$\n$\nYour own project folders stay, and so does everything from Mythra Code 1.x.$\n$\nYes: uninstall and delete the data.$\nNo: uninstall and keep the data.$\nCancel: don't uninstall now." IDYES mythra_erase IDNO mythra_keep
    SetErrorLevel 1
    Quit
    mythra_keep:
    StrCpy $MythraErase 0
    mythra_erase:
  ${EndIf}
!macroend

; Delete 2.0's own data (src-tauri/src/erase.rs). Never with NSIS's RMDir /r, which deletes what links
; point to: an added account's folder has links into the user's ~/.claude.
!macro MYTHRA_ERASE
  Push $0
  Push $1
  DetailPrint "Deleting your ${MYTHRA_NAME} data..."
  ; There's no helper when somebody deleted the program by hand.
  StrCpy $0 "no helper"
  ${If} ${FileExists} "${MYTHRA_HELPER}"
    IntOp $1 ${MYTHRA_ERASE_SECS} * 1000
    nsExec::ExecToLog /TIMEOUT=$1 '"${MYTHRA_HELPER}" --installer-erase "${BUNDLEID}"'
    Pop $0
  ${EndIf}
  ; What the installer itself remembers: the folder it installed into.
  DeleteRegKey HKCU "${MANUPRODUCTKEY}"
  DeleteRegKey /ifempty HKCU "${MANUKEY}"
  ; 1.x never had the beta's identifier: that folder is the beta's own, and gone.
  !if "${BUNDLEID}" != "com.mythra.code.beta"
    ${If} ${FileExists} "$APPDATA\${BUNDLEID}\*.*"
      DetailPrint "Kept Mythra Code 1.x's data: $APPDATA\${BUNDLEID}"
    ${EndIf}
    ${If} ${FileExists} "$LOCALAPPDATA\${BUNDLEID}\*.*"
      DetailPrint "Kept Mythra Code 1.x's data: $LOCALAPPDATA\${BUNDLEID}"
    ${EndIf}
  !endif
  ${If} $0 != "0"
    DetailPrint "Some of your ${MYTHRA_NAME} data is left (code $0)."
    ${If} ${Silent}
      !insertmacro WriteErrorToConsole "${PRODUCTNAME} is uninstalled, but some of its data is left in $PROFILE\.mythra (code $0).$\n"
    ${Else}
      MessageBox MB_ICONEXCLAMATION|MB_OK "${PRODUCTNAME} is uninstalled, but some of your ${MYTHRA_NAME} data couldn't be deleted. A program may have it open.$\n$\nShow details says what's left. You can delete it yourself later."
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !ifndef MYTHRA_NAME
    !error "the box still has Tauri's text: nsis.customLanguageFiles must name nsis/English.nsh"
  !endif
  ; First of all, take over the box (and /DELETEAPPDATA): Tauri's own cleanup never runs.
  StrCpy $MythraErase $DeleteAppDataCheckboxState
  StrCpy $DeleteAppDataCheckboxState 0
  !insertmacro MYTHRA_CONFIRM_ERASE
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
    ${If} $MythraErase = 1
      !insertmacro MYTHRA_ERASE
    ${Else}
      DetailPrint "Kept your threads and settings: ${MYTHRA_DATA}"
      DetailPrint "Kept your API keys in Credential Manager"
    ${EndIf}
  ${EndIf}
!macroend
