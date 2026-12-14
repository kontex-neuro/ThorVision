if(QT_KNOWN_POLICY_QTP0004)
    qt_policy(SET QTP0004 NEW)
endif()

qt_standard_project_setup(REQUIRES 6.7)

qt_add_executable(ThorVision
    src/main.cc
)
set(qml_files
    ui/main.qml
    ui/CameraList.qml
    ui/CameraCount.qml
    ui/RecordSettings.qml
    ui/Record.qml
    ui/XDAQStatus.qml
    ui/VideoLayout.qml
    ui/PreviewButtons.qml
    ui/VideoPreview.qml
    ui/SettingsView.qml
    ui/CameraNameEditor.qml
    ui/AlertDialog.qml
    ui/CustomDialogButton.qml
    ui/CustomComboBox.qml
    ui/CustomCheckBox.qml
    ui/CustomSpinBox.qml
    ui/CustomRecordButton.qml
    ui/D3D11GstVideoItem.qml
    ui/GLGstVideoItem.qml
    ui/Menu.qml
    ui/StatusDrawer.qml
    ui/StatusBar.qml
    ui/UpdateDialog.qml
    ui/UpdateProgress.qml
    ui/UpdateLogView.qml
    ui/UpdateBadge.qml
    ui/FrameLabPanel.qml
    ui/FrameLabButton.qml
    ui/FrameLabReading.qml
    ui/FrameLabProblemCard.qml
    ui/FrameLabConfirmCard.qml
    ui/FrameLabAnalysisOption.qml
    ui/FrameLabAreaEditor.qml
    ui/FrameLabToolsDialog.qml
    ui/FrameLabPromptPage.qml
    ui/FrameLabAnalysesPage.qml
    ui/FrameLabActivityPage.qml
    ui/FrameLabStarters.qml
)
set(qml_singletons
    ui/AppSettings.qml
    ui/AppFont.qml
    ui/Colour.qml
    ui/Bus.qml
)
set_source_files_properties(${qml_singletons} PROPERTIES 
    QT_QML_SINGLETON_TYPE TRUE
)
set(cpp_files
    src/CameraModel.h
    src/CameraModel.cc
    src/CameraItem.h
    src/CameraItem.cc
    src/Recorder.h
    src/Recorder.cc
    src/RecorderSettings.h
    src/Server.h
    src/Server.cc
    src/UpdateController.h
    src/UpdateController.cc
    src/DeviceUpdateSelection.h
    src/WebSocketClient.h
    src/WebSocketClient.cc
    src/HttpServer.h
    src/Stream.h
    src/Stream.cc
    src/Config.h
    src/Config.cc
    src/ExtensionClient.h
    src/ExtensionClient.cc
    src/ProcessedPreviewItem.h
    src/ProcessedPreviewItem.cc
    src/gateway/GatewayPolicy.h
    src/gateway/GatewayPolicy.cc
    src/gateway/Proposals.h
    src/gateway/Proposals.cc
    src/gateway/AgentActivity.h
    src/gateway/AgentActivity.cc
    src/gateway/DesktopStore.h
    src/gateway/DesktopStore.cc
    src/gateway/GatewayServer.h
    src/gateway/GatewayServer.cc
    src/gateway/ExtensionClientDevice.h
    src/gateway/QuickFrameSource.h
    src/gateway/QuickFrameSource.cc
)
set(resources
    ../resources/camera-connect.gif
    ../resources/camera-connected.svg
    ../resources/camera-icon.svg
    ../resources/change-name.svg
    ../resources/drawer.svg
    ../resources/open-folder.svg
    ../resources/select-folder.svg
    ../resources/preview-1.svg
    ../resources/preview-4.svg
    ../resources/preview-6.svg
    ../resources/preview-12.svg
    ../resources/start-record.svg
    ../resources/stop-record.svg
    ../resources/xdaq.svg
    ../resources/xdaq-connecting.gif
    ../resources/xdaq-connected.png
    ../resources/warning.svg
    ../resources/arrow-down.svg
    ../resources/spinbox-arrow-up.svg
    ../resources/spinbox-arrow-down.svg
    ../resources/checked.svg
    ../resources/license.svg
)

qt_add_qml_module(ThorVision
    URI App.Theme
    VERSION 0.1
    QML_FILES
        "${qml_files}"
        "${qml_singletons}"
    SOURCES
        "${cpp_files}"
    RESOURCES
        "${resources}"
)

set(output_name "ThorVision")
set(desktop_app_version "${PROJECT_VERSION}")

set_target_properties(ThorVision 
    PROPERTIES 
        OUTPUT_NAME "${output_name}"
        AUTOMOC ON
        AUTORCC ON
        MACOSX_BUNDLE TRUE
        WIN32_EXECUTABLE TRUE
        RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
        INSTALL_RPATH "$ORIGIN;@executable_path/../Frameworks"
        MACOSX_BUNDLE_GUI_IDENTIFIER "com.KonteX.ThorVision"
        MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_SOURCE_DIR}/ThorVision.plist"
)

if(WIN32)
    enable_language("RC")
    set(WIN32_RESOURCES "${CMAKE_CURRENT_SOURCE_DIR}/resource.rc")
    target_sources(ThorVision PRIVATE "${WIN32_RESOURCES}")
elseif(APPLE)
    set(MACOSX_BUNDLE_ICON_FILE "xdaq-icon.icns")
    set(BUNDLE_ICON "${CMAKE_SOURCE_DIR}/resources/${MACOSX_BUNDLE_ICON_FILE}")
    set_source_files_properties("${BUNDLE_ICON}" PROPERTIES MACOSX_PACKAGE_LOCATION "Resources")
    target_sources(ThorVision PRIVATE "${BUNDLE_ICON}")
endif()

option(THORVISION_BUILD_UPDATER_CHECKS "Build non-GUI device update selection checks" OFF)
if(THORVISION_BUILD_UPDATER_CHECKS)
    add_executable(updater_selection_test tests/updater_selection_test.cc)
    target_include_directories(updater_selection_test PRIVATE src)
    target_compile_features(updater_selection_test PRIVATE cxx_std_23)
    target_link_libraries(updater_selection_test PRIVATE libxvc::xvc)
endif()

target_compile_features(ThorVision PRIVATE cxx_std_23)
target_compile_definitions(ThorVision PRIVATE THORVISION_DESKTOP_VERSION="${desktop_app_version}")
target_compile_options(ThorVision
    PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/W4>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-Wall -Wextra>
        $<$<AND:$<PLATFORM_ID:Darwin>,$<COMPILE_LANGUAGE:CXX>,$<CXX_COMPILER_ID:AppleClang,Clang>>:-fexperimental-library>
)

target_compile_options(ThorVision PUBLIC ${SANITIZER_COMPILE_FLAGS})
target_link_options(ThorVision PUBLIC ${SANITIZER_LINK_FLAGS})

target_link_libraries(ThorVision
    PRIVATE
        Qt6::Qml
        Qt6::Quick
        Qt6::QuickControls2
        Qt6::Svg
        Qt6::WebSockets
        Qt6::HttpServer
        Qt6::Concurrent
        PkgConfig::gstreamer
        spdlog::spdlog
        nlohmann_json::nlohmann_json
        nlohmann_json_schema_validator
        xdaqmetadata::xdaqmetadata
        libxvc::xvc
        oatpp::oatpp
)

install(
    TARGETS ThorVision
    BUNDLE DESTINATION "."
    RUNTIME DESTINATION "${CMAKE_INSTALL_BINDIR}"
)

qt_generate_deploy_qml_app_script(
    TARGET ThorVision
    OUTPUT_SCRIPT deploy_script
    NO_UNSUPPORTED_PLATFORM_ERROR
    NO_TRANSLATIONS
    NO_COMPILER_RUNTIME
    DEPLOY_USER_QML_MODULES_ON_UNSUPPORTED_PLATFORM
)
install(SCRIPT "${deploy_script}")

if(WIN32)
    set(gst_dir "C:/Program\ Files/gstreamer/1.0/msvc_x86_64" CACHE PATH "Path to gstreamer root")
    set(gst_lib_dir "${gst_dir}/lib")
elseif(APPLE)
    set(gst_dir "/Library/Frameworks/GStreamer.framework" CACHE PATH "Path to gstreamer root")
    set(gst_lib_dir "${gst_dir}/Libraries")
endif()

set(gst_plugin_dir "${gst_lib_dir}/gstreamer-1.0")

set(qt_plugin_dir "${CMAKE_SOURCE_DIR}/third_party/gstreamer-qt")
if(WIN32)
    set(qt_plugin gstqt6d3d11.dll)
    set(qt_plugin_sha256 4a51060df057cbf2e0d44708571a0d1ee901fbb3164b5e9ebeb7c394743499ff)
    set(qt_plugin_destination "plugins/gstreamer")
elseif(APPLE)
    set(qt_plugin libgstqml6.dylib)
    set(qt_plugin_sha256 bbbfec99f433ddca14e47eff9785584fc1eb5d017c39a302670751cfb2d38e34)
    set(qt_plugin_destination "${output_name}.app/Contents/PlugIns/gstreamer")
endif()
if(qt_plugin)
    file(SHA256 "${qt_plugin_dir}/${qt_plugin}" actual_sha256)
    if(NOT actual_sha256 STREQUAL qt_plugin_sha256)
        message(FATAL_ERROR "Unexpected SHA-256 for ${qt_plugin}")
    endif()
    install(FILES "${qt_plugin_dir}/${qt_plugin}" "${qt_plugin_dir}/COPYING"
            DESTINATION "${qt_plugin_destination}")
endif()

if(WIN32)
    install(
        FILES "${CMAKE_BINARY_DIR}/xdaqmetadata.dll"
        DESTINATION "${CMAKE_INSTALL_BINDIR}"
    )
    
    set(gst_plugins
        "gstsrt.dll"               # https://gstreamer.freedesktop.org/documentation/srt/index.html?gi-language=c
        "gstcoreelements.dll"      # https://gstreamer.freedesktop.org/documentation/coreelements/index.html?gi-language=c
        "gstjpegformat.dll"        # https://gstreamer.freedesktop.org/documentation/jpegformat/index.html?gi-language=c
        "gstvideoparsersbad.dll"   # https://gstreamer.freedesktop.org/documentation/videoparsersbad/index.html?gi-language=c
        "gstjpeg.dll"              # https://gstreamer.freedesktop.org/documentation/jpeg/index.html?gi-language=c
        # "gstvideotestsrc.dll"      # https://gstreamer.freedesktop.org/documentation/videotestsrc/?gi-language=c
        "gstmultifile.dll"         # https://gstreamer.freedesktop.org/documentation/multifile/index.html?gi-language=c
        "gstmatroska.dll"          # https://gstreamer.freedesktop.org/documentation/matroska/index.html?gi-language=c
        # "gstvideoconvertscale.dll" # https://gstreamer.freedesktop.org/documentation/videoconvertscale/index.html?gi-language=c
        # "gstlibav.dll"             # https://gstreamer.freedesktop.org/documentation/libav/index.html?gi-language=c
        "gstdebugutilsbad.dll"     # https://gstreamer.freedesktop.org/documentation/debugutilsbad/index.html?gi-language=c
        # "gstqsv.dll"               # https://gstreamer.freedesktop.org/documentation/qsv/index.html?gi-language=c
        "gstd3d11.dll"             # https://gstreamer.freedesktop.org/documentation/d3d11/index.html?gi-language=c
        "gstvideorate.dll"          # https://gstreamer.freedesktop.org/documentation/videorate/index.html?gi-language=c
    )

    list(TRANSFORM gst_plugins PREPEND "${gst_plugin_dir}/")

    install(FILES ${gst_plugins} DESTINATION "plugins/gstreamer")

    install(CODE
        "execute_process(
            COMMAND ${Python3_EXECUTABLE} \"${CMAKE_SOURCE_DIR}/cmake/copy_gst_deps_windows.py\"
                    \"plugins/gstreamer\"
                    \"${gst_dir}\"
                    \"${CMAKE_INSTALL_BINDIR}\"
            WORKING_DIRECTORY \"\${CMAKE_INSTALL_PREFIX}\"
            RESULT_VARIABLE result
        )
        if(NOT result EQUAL 0)
            message(FATAL_ERROR \"copy_gst_deps_windows.py failed for ${plugin}\")
        endif()"
    )

elseif(APPLE)
    set(gst_plugins
        "libgstsrt.dylib"               # https://gstreamer.freedesktop.org/documentation/srt/index.html?gi-language=c
        "libgstcoreelements.dylib"      # https://gstreamer.freedesktop.org/documentation/coreelements/index.html?gi-language=c
        "libgstjpegformat.dylib"        # https://gstreamer.freedesktop.org/documentation/jpegformat/index.html?gi-language=c
        "libgstvideoparsersbad.dylib"   # https://gstreamer.freedesktop.org/documentation/videoparsersbad/index.html?gi-language=c
        "libgstjpeg.dylib"              # https://gstreamer.freedesktop.org/documentation/jpeg/index.html?gi-language=c
        "libgstapplemedia.dylib"        # https://gstreamer.freedesktop.org/documentation/applemedia/index.html?gi-language=c
        # "libgstvideotestsrc.dylib"      # https://gstreamer.freedesktop.org/documentation/videotestsrc/?gi-language=c
        "libgstmultifile.dylib"         # https://gstreamer.freedesktop.org/documentation/multifile/index.html?gi-language=c
        "libgstmatroska.dylib"          # https://gstreamer.freedesktop.org/documentation/matroska/index.html?gi-language=c
        # "libgstvideoconvertscale.dylib" # https://gstreamer.freedesktop.org/documentation/videoconvertscale/index.html?gi-language=c
        # "libgstlibav.dylib"             # https://gstreamer.freedesktop.org/documentation/libav/index.html?gi-language=c
        "libgstdebugutilsbad.dylib"     # https://gstreamer.freedesktop.org/documentation/debugutilsbad/index.html?gi-language=c
        "libgstopengl.dylib"            # https://gstreamer.freedesktop.org/documentation/opengl/index.html?gi-language=c
    )

    list(TRANSFORM gst_plugins PREPEND "${gst_plugin_dir}/")

    install(FILES ${gst_plugins} DESTINATION "${output_name}.app/Contents/PlugIns/gstreamer")

    install(CODE
        "execute_process(
            COMMAND ${Python3_EXECUTABLE} \"${CMAKE_SOURCE_DIR}/cmake/copy_patch_gst_deps.py\"
                    \"${output_name}.app/Contents/MacOS/${output_name}\"
                    \"${output_name}.app\"
            WORKING_DIRECTORY \"\${CMAKE_INSTALL_PREFIX}\"
            RESULT_VARIABLE result
        )
        if(NOT result EQUAL 0)
            message(FATAL_ERROR \"copy_patch_gst_deps.py failed for ${output_name}\")
        endif()"
    )

    install(CODE
        "execute_process(
            COMMAND ${Python3_EXECUTABLE} \"${CMAKE_SOURCE_DIR}/cmake/copy_patch_gst_deps.py\"
                    \"${output_name}.app/Contents/PlugIns/gstreamer\"
                    \"${output_name}.app\"
            WORKING_DIRECTORY \"\${CMAKE_INSTALL_PREFIX}\"
            RESULT_VARIABLE result
        )"
    )
endif()


option(THORVISION_BUILD_FRAMELAB_CHECKS "Build non-GUI FrameLab integration checks" OFF)
if(THORVISION_BUILD_FRAMELAB_CHECKS)
    add_executable(framelab_api_transport_test
        tests/framelab_api_transport_test.cc
        src/ExtensionClient.cc src/ExtensionClient.h
        src/CameraItem.cc src/CameraItem.h
        src/CameraModel.cc src/CameraModel.h
        src/Stream.cc src/Stream.h)
    set_target_properties(framelab_api_transport_test PROPERTIES AUTOMOC ON)
    target_compile_features(framelab_api_transport_test PRIVATE cxx_std_23)
    target_link_libraries(framelab_api_transport_test PRIVATE
        Qt6::Core Qt6::Quick Qt6::WebSockets Qt6::Concurrent
        PkgConfig::gstreamer PkgConfig::gstreamer-codecparsers
        spdlog::spdlog nlohmann_json::nlohmann_json xdaqmetadata::xdaqmetadata libxvc::xvc)
    add_executable(recording_filename_test tests/recording_filename_test.cc)
    target_include_directories(recording_filename_test PRIVATE src)
    target_compile_features(recording_filename_test PRIVATE cxx_std_23)
    target_link_libraries(recording_filename_test PRIVATE Qt6::Core)
    # Gateway policy, proposals and server against a fake device; no GStreamer or libxvc.
    add_executable(framelab_gateway_test
        tests/framelab_gateway_test.cc
        src/gateway/GatewayPolicy.cc src/gateway/GatewayPolicy.h
        src/gateway/Proposals.cc src/gateway/Proposals.h
        src/gateway/AgentActivity.cc src/gateway/AgentActivity.h
        src/gateway/DesktopStore.cc src/gateway/DesktopStore.h
        src/gateway/GatewayServer.cc src/gateway/GatewayServer.h)
    set_target_properties(framelab_gateway_test PROPERTIES AUTOMOC ON)
    target_compile_features(framelab_gateway_test PRIVATE cxx_std_23)
    target_link_libraries(framelab_gateway_test PRIVATE
        Qt6::Core Qt6::Network Qt6::HttpServer Qt6::WebSockets
        nlohmann_json::nlohmann_json spdlog::spdlog)
endif()
