[Setup]
AppId={{6E1B0C57-6C0B-4E0B-9C93-3B1D8F0A7F21}
AppName=Image to Text
AppVersion=1.0.0
DefaultDirName={localappdata}\Programs\Image to Text
DefaultGroupName=Image to Text
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=ImageToText-Setup
Compression=lzma2
SolidCompression=yes

[Files]
Source: "..\dist\Image to Text\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[InstallDelete]
Type: filesandordirs; Name: "{app}\_internal"

[Icons]
Name: "{autoprograms}\Image to Text"; Filename: "{app}\Image to Text.exe"
Name: "{autodesktop}\Image to Text"; Filename: "{app}\Image to Text.exe"

[Run]
Filename: "{app}\Image to Text.exe"; Description: "Open Image to Text"; Flags: postinstall nowait skipifsilent
