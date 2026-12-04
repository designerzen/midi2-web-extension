; Removes the browser launcher registration on uninstall (not during upgrades).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\org.midi2bridge.launcher"
    DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\org.midi2bridge.launcher"
    DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\org.midi2bridge.launcher"
  ${endIf}
!macroend
