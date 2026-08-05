; Instalador de Factura electrónica · Paraguay
;
; Instala por usuario, en %LOCALAPPDATA%\Programs, sin pedir administrador.
; La base de datos NO va acá: vive en %LOCALAPPDATA%\FacturacionPy y sobrevive a
; desinstalar y a actualizar.
;
; Se arma con:  iscc instalador\facturacionpy.iss

#define Nombre "Factura electronica Paraguay"
#define NombreCorto "FacturacionPy"
#define Version "0.1.0"
#define Autor "Proyecto de demostracion"
#define Ejecutable "FacturacionPy.exe"

[Setup]
; Este GUID identifica la aplicación entre versiones. No cambiarlo nunca: es lo
; que permite que una instalación nueva reemplace a la anterior en vez de
; convivir con ella.
AppId={{7B3F1C42-9D6E-4A18-B25C-0F8A4E3D71C9}
AppName={#Nombre}
AppVersion={#Version}
AppVerName={#Nombre} {#Version}
AppPublisher={#Autor}
VersionInfoVersion={#Version}

; Sin permisos de administrador: se instala en el perfil del usuario.
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
DefaultDirName={localappdata}\Programs\{#NombreCorto}
DisableDirPage=auto
DefaultGroupName={#Nombre}
DisableProgramGroupPage=yes

OutputDir=salida
OutputBaseFilename=FacturacionPy-Setup-{#Version}
SetupIconFile=..\escritorio\FacturacionPy\icono.ico
UninstallDisplayIcon={app}\{#Ejecutable}
UninstallDisplayName={#Nombre}

; LZMA con diccionario grande: la carga son ~235 MB y comprime bien.
Compression=lzma2/max
SolidCompression=yes

WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
LicenseFile=..\LICENSE
InfoBeforeFile=aviso.txt

[Languages]
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"

[Tasks]
; El acceso directo del escritorio va marcado: es lo que se pidió.
Name: "escritorio"; Description: "Crear un acceso directo en el escritorio"; GroupDescription: "Accesos directos:"

[Files]
Source: "etapa\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\THIRD-PARTY-NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#Nombre}"; Filename: "{app}\{#Ejecutable}"
Name: "{autodesktop}\{#Nombre}"; Filename: "{app}\{#Ejecutable}"; Tasks: escritorio

[Run]
Filename: "{app}\{#Ejecutable}"; Description: "Abrir {#Nombre}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; El perfil del navegador embebido es caché: se puede borrar sin preguntar.
Type: filesandordirs; Name: "{localappdata}\{#NombreCorto}\navegador"

[Code]

// El desinstalador NUNCA borra las facturas.
//
// Se probó ofrecer borrarlas y salió mal: con /SUPPRESSMSGBOXES, un desinstalar
// silencioso no respeta el botón por defecto del diálogo y contesta que sí,
// llevándose la base entera. Pero el problema de fondo no es ese default: un
// sistema de facturación no puede tener un camino en el que un clic de más
// destruya registros que además hay que conservar por obligación legal.
//
// Se informa dónde quedaron y se deja que el usuario decida, a mano, con los
// archivos a la vista.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  CarpetaDatos: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    CarpetaDatos := ExpandConstant('{localappdata}\{#NombreCorto}');
    if DirExists(CarpetaDatos) then
    begin
      // `SuppressibleMsgBox` sí respeta el silencio: en un desinstalar
      // desatendido no muestra nada y sigue de largo.
      SuppressibleMsgBox('Se desinstaló el programa.' + #13#10 + #13#10 +
                'Tus facturas y tu contraseña NO se borraron. Siguen en:' + #13#10 +
                CarpetaDatos + #13#10 + #13#10 +
                'Si reinstalás, vas a encontrar todo como estaba. Si querés ' +
                'borrarlas, hay que hacerlo a mano desde esa carpeta.',
                mbInformation, MB_OK, IDOK);
    end;
  end;
end;

// Una instalación sobre otra no puede pisar archivos en uso.
function InitializeSetup(): Boolean;
var
  Codigo: Integer;
begin
  Result := True;
  if CheckForMutexes('FacturacionPy.InstanciaUnica') then
  begin
    if MsgBox('{#Nombre} está abierto. Hay que cerrarlo para continuar.' + #13#10 + #13#10 +
              '¿Lo cierro ahora?', mbConfirmation, MB_YESNO) = IDYES then
    begin
      Exec('taskkill.exe', '/IM {#Ejecutable} /F', '', SW_HIDE, ewWaitUntilTerminated, Codigo);
      Sleep(1500);
    end
    else
    begin
      Result := False;
    end;
  end;
end;
