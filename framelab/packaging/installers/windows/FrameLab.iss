; Windows installer for ThorVision FrameLab Agent (Inno Setup 6.3 or newer).
;
; Build it with build.ps1, which stages the files with stage.py and supplies these values:
;   AppVersion    product version, X.Y.Z
;   StageDir      folder written by stage.py: node\, setup\ and build-info.json
;   OutputDir     folder that receives the installer
;   LongestPath   length of the longest staged path, relative to StageDir
;   SignToolName  optional; name of the ISCC /S sign tool that signs the installer and uninstaller

#ifndef AppVersion
  #error AppVersion is not defined
#endif
#ifndef StageDir
  #error StageDir is not defined
#endif
#ifndef OutputDir
  #error OutputDir is not defined
#endif
#ifndef LongestPath
  #error LongestPath is not defined
#endif

#define AppName "ThorVision FrameLab Agent"
#define SetupName "FrameLab Setup"
#define NodeExe "{app}\node\node.exe"
#define SetupScript "{app}\setup\framelab-setup.mjs"

[Setup]
; Keep AppId unchanged in every release so that a new version upgrades the installed one.
AppId={{32444786-9C01-4BAF-A741-1A980E11B2E4}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=KonteX Neuroscience
AppCopyright=Copyright (C) 2026, KonteX Neuroscience
VersionInfoVersion={#AppVersion}
VersionInfoDescription={#AppName} Setup
; Per-user install: setup registers FrameLab in the current user's coding agent, and that
; registration records the path of the Node.js runtime installed here.
PrivilegesRequired=lowest
DefaultDirName={autopf}\FrameLab
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
OutputDir={#OutputDir}
OutputBaseFilename=FrameLab-Agent-{#AppVersion}-windows-x64
UninstallDisplayName={#AppName}
; Do not let Restart Manager close programs that use our files: an open coding agent runs node.exe
; as the FrameLab MCP server, and an unchanged node.exe is not replaced anyway (see [Files]).
CloseApplications=no
#ifdef SignToolName
SignTool={#SignToolName}
SignedUninstaller=yes
SignToolRetryCount=3
SignToolRetryDelay=15000
#endif

[InstallDelete]
; An upgrade must not leave files of the previous setup kit or npm behind.
Type: filesandordirs; Name: "{app}\setup"
Type: filesandordirs; Name: "{app}\node\node_modules"

[Files]
; A coding agent that is open keeps node.exe running as the FrameLab MCP server, so replace it only
; when its contents differ.
Source: "{#StageDir}\node\node.exe"; DestDir: "{app}\node"; Flags: replacesameversion
Source: "{#StageDir}\node\*"; Excludes: "\node.exe"; DestDir: "{app}\node"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\setup\*"; DestDir: "{app}\setup"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\build-info.json"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#SetupName}"; Filename: "{#NodeExe}"; Parameters: """{#SetupScript}"""; WorkingDir: "{app}\setup"; Comment: "Connect FrameLab to Codex or Claude Code"

[Run]
Filename: "{#NodeExe}"; Parameters: """{#SetupScript}"""; WorkingDir: "{app}\setup"; Description: "Open {#SetupName} to connect your coding agent"; Flags: postinstall nowait skipifsilent

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  // Windows opens at most 259 characters unless long paths are enabled.
  if Length(ExpandConstant('{app}')) + 1 + {#LongestPath} > 259 then
    Result := 'The install folder name is too long for FrameLab''s files. Go back and choose a folder with a shorter path.';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent then
    MsgBox('FrameLab Setup was removed from this folder.' + #13#10#13#10 +
      'The FrameLab entry in your Codex or Claude Code settings and the files in your .thorvision folder were kept. ' +
      'If you no longer use FrameLab, remove the "framelab" MCP server from your coding agent.',
      mbInformation, MB_OK);
end;
