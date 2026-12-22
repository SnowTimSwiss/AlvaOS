; AlvaOS for Windows, per user, as the app has always been installed (%LOCALAPPDATA%\AlvaOS, the
; uninstall entry "AlvaOS" in the user's registry), so that it updates the one that is there.
;   makensis /DVERSION=1.0.0 /DEXE=..\..\target\release\alvaos.exe /DOUTFILE=..\..\out\AlvaOS_1.0.0_x64-setup.exe installer.nsi
Unicode true
!include MUI2.nsh
!include FileFunc.nsh

!define APP "AlvaOS"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}"

Name "${APP}"
OutFile "${OUTFILE}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\${APP}"
InstallDirRegKey HKCU "Software\${APP}\${APP}" ""
SetCompressor /SOLID lzma

!define MUI_ICON "..\icons\icon.ico"
!define MUI_UNICON "..\icons\icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\alvaos.exe"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; A running app keeps its file open (and the one before would keep the ports): it is ended.
!macro CloseApp
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM alvaos.exe /FI "USERNAME eq %USERNAME%"'
  Pop $0
  Sleep 500
!macroend

Section
  !insertmacro CloseApp
  SetOutPath "$INSTDIR"
  File "/oname=alvaos.exe" "${EXE}"
  File "LICENCES.txt"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\alvaos.exe"
  CreateShortcut "$DESKTOP\${APP}.lnk" "$INSTDIR\alvaos.exe"
  WriteRegStr HKCU "Software\${APP}\${APP}" "" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\alvaos.exe$\""
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "AlvaOS"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTKEY}" "EstimatedSize" "$0"
  ; A silent install (an update) starts nothing.
SectionEnd

Section "Uninstall"
  !insertmacro CloseApp
  Delete "$INSTDIR\alvaos.exe"
  Delete "$INSTDIR\uninstall.exe"
  Delete "$INSTDIR\LICENCES.txt"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${APP}.lnk"
  Delete "$DESKTOP\${APP}.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP}"
  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegKey HKCU "Software\${APP}\${APP}"
  ; The settings and the key stay: signing out in the app removes the sign-in.
SectionEnd
