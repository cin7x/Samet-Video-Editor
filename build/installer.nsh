; Custom NSIS hooks for Samet — add a "Samet ile aç" right-click verb to media files.
; SHCTX resolves to HKLM for per-machine installs and HKCU for per-user (our case,
; perMachine:false), so this works without admin and uninstalls cleanly.

!macro SametRegVerb ext
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${ext}\shell\SametEdit" "" "Samet ile aç"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${ext}\shell\SametEdit" "Icon" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${ext}\shell\SametEdit\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

!macro SametUnregVerb ext
  DeleteRegKey SHCTX "Software\Classes\SystemFileAssociations\.${ext}\shell\SametEdit"
!macroend

!macro customInstall
  !insertmacro SametRegVerb "mp4"
  !insertmacro SametRegVerb "mov"
  !insertmacro SametRegVerb "mkv"
  !insertmacro SametRegVerb "webm"
  !insertmacro SametRegVerb "avi"
  !insertmacro SametRegVerb "m4v"
  !insertmacro SametRegVerb "png"
  !insertmacro SametRegVerb "jpg"
  !insertmacro SametRegVerb "jpeg"
  !insertmacro SametRegVerb "gif"
  !insertmacro SametRegVerb "webp"
  !insertmacro SametRegVerb "bmp"
  !insertmacro SametRegVerb "mp3"
  !insertmacro SametRegVerb "wav"
  !insertmacro SametRegVerb "aac"
  !insertmacro SametRegVerb "m4a"
  !insertmacro SametRegVerb "ogg"
  !insertmacro SametRegVerb "flac"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'  ; refresh shell
!macroend

!macro customUnInstall
  !insertmacro SametUnregVerb "mp4"
  !insertmacro SametUnregVerb "mov"
  !insertmacro SametUnregVerb "mkv"
  !insertmacro SametUnregVerb "webm"
  !insertmacro SametUnregVerb "avi"
  !insertmacro SametUnregVerb "m4v"
  !insertmacro SametUnregVerb "png"
  !insertmacro SametUnregVerb "jpg"
  !insertmacro SametUnregVerb "jpeg"
  !insertmacro SametUnregVerb "gif"
  !insertmacro SametUnregVerb "webp"
  !insertmacro SametUnregVerb "bmp"
  !insertmacro SametUnregVerb "mp3"
  !insertmacro SametUnregVerb "wav"
  !insertmacro SametUnregVerb "aac"
  !insertmacro SametUnregVerb "m4a"
  !insertmacro SametUnregVerb "ogg"
  !insertmacro SametUnregVerb "flac"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
