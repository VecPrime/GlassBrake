!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.mp4\shell\GlassBrake.Premiere"
    DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.mkv\shell\GlassBrake.Premiere"
    DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.mov\shell\GlassBrake.Premiere"
    DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.webm\shell\GlassBrake.Premiere"
    DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.avi\shell\GlassBrake.Premiere"
    DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.flv\shell\GlassBrake.Premiere"
    DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.ts\shell\GlassBrake.Premiere"
    DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.m4v\shell\GlassBrake.Premiere"
    DeleteRegKey HKCU "Software\Classes\Directory\shell\GlassBrake.Premiere"
  ${EndIf}
!macroend
