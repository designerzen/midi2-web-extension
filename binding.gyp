{
  "targets": [{
    "target_name": "midi2-native",
    "sources": ["native/midi2-native.cc"],
    "conditions": [
      ["OS == 'win'", {"libraries": ["winmm.lib", "ole32.lib", "runtimeobject.lib", "cfgmgr32.lib", "uuid.lib"], "msvs_settings": {"VCCLCompilerTool": {"AdditionalOptions": ["/std:c++17", "/EHsc"], "PreprocessorDefinitions": ["_WIN32_WINNT=0x0A00"]}}}],
      ["OS == 'mac'", {"xcode_settings": {"CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0", "OTHER_CPLUSPLUSFLAGS": ["-fblocks"], "OTHER_LDFLAGS": ["-framework", "CoreMIDI", "-framework", "CoreFoundation"]}}],
      ["OS == 'linux'", {"cflags_cc": ["-std=c++17", "-pthread"], "libraries": ["-lasound", "-pthread"]}]
    ]
  }]
}
