<#
.SYNOPSIS
  Arma la carga del instalador en `instalador\etapa\`.

.DESCRIPTION
  Deja lista una carpeta autosuficiente: la aplicación de escritorio con su
  runtime de .NET, el node.exe fijado, y el motor TypeScript con sus
  dependencias de producción. Nada de esto exige que el usuario final tenga
  instalado .NET, Node ni nada más.

  Corre en Windows y también en el runner de GitHub Actions.

.PARAMETER SoloContenido
  Salta `dotnet publish`. Sirve para rehacer la etapa rápido cuando sólo
  cambiaron archivos del motor.
#>
[CmdletBinding()]
param(
    [switch]$SoloContenido
)

$ErrorActionPreference = 'Stop'

# StrictMode queda en 2.0: con `Latest`, PowerShell 5.1 falla al invocar los
# shims .cmd de npm con un "No se encuentra la propiedad 'Statement'".
Set-StrictMode -Version 2.0

# La versión de Node se fija a propósito: el motor necesita 22 o superior por
# `node:sqlite`, y ejecuta TypeScript quitando los tipos. Una versión distinta
# de la probada puede fallar de formas difíciles de diagnosticar en la máquina
# de otro.
$VersionNode = '22.20.0'

$Raiz = Split-Path -Parent $PSScriptRoot
$Instalador = Join-Path $Raiz 'instalador'
$Etapa = Join-Path $Instalador 'etapa'
$Cache = Join-Path $Instalador '.cache'
$Proyecto = Join-Path $Raiz 'escritorio\FacturacionPy\FacturacionPy.csproj'

function Paso($mensaje) {
    Write-Host "==> $mensaje" -ForegroundColor Cyan
}

# --- 1. Limpiar la etapa -----------------------------------------------------

if (Test-Path $Etapa) {
    if ($SoloContenido) {
        # Se conserva lo publicado por .NET, que es justo lo que se pidió no
        # rehacer; se rehace sólo el motor.
        Paso 'Limpiando el motor de la etapa anterior'
        Remove-Item -Recurse -Force (Join-Path $Etapa 'app') -ErrorAction SilentlyContinue
        Remove-Item -Recurse -Force (Join-Path $Etapa 'runtime') -ErrorAction SilentlyContinue
    } else {
        Paso 'Limpiando la etapa anterior'
        Remove-Item -Recurse -Force $Etapa
    }
}
New-Item -ItemType Directory -Force -Path $Etapa | Out-Null
New-Item -ItemType Directory -Force -Path $Cache | Out-Null

# --- 2. Aplicación de escritorio --------------------------------------------

if (-not $SoloContenido) {
    Paso 'Compilando la aplicación de escritorio (self-contained win-x64)'
    dotnet publish $Proyecto -c Release -r win-x64 --self-contained true -o $Etapa
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish falló con código $LASTEXITCODE" }
}

if (-not (Test-Path (Join-Path $Etapa 'FacturacionPy.exe'))) {
    throw 'No se generó FacturacionPy.exe. Probá sin -SoloContenido.'
}

# --- 3. node.exe fijado ------------------------------------------------------

$Runtime = Join-Path $Etapa 'runtime'
New-Item -ItemType Directory -Force -Path $Runtime | Out-Null

$NodeZip = Join-Path $Cache "node-v$VersionNode-win-x64.zip"
if (-not (Test-Path $NodeZip)) {
    Paso "Descargando Node $VersionNode"
    $url = "https://nodejs.org/dist/v$VersionNode/node-v$VersionNode-win-x64.zip"
    Invoke-WebRequest -Uri $url -OutFile $NodeZip -UseBasicParsing
}

Paso 'Extrayendo node.exe'
$NodeTmp = Join-Path $Cache 'node-extraido'
if (Test-Path $NodeTmp) { Remove-Item -Recurse -Force $NodeTmp }
Expand-Archive -Path $NodeZip -DestinationPath $NodeTmp -Force
$NodeExe = Get-ChildItem -Path $NodeTmp -Filter 'node.exe' -Recurse | Select-Object -First 1
if ($null -eq $NodeExe) { throw 'No se encontró node.exe dentro del zip descargado.' }
Copy-Item $NodeExe.FullName (Join-Path $Runtime 'node.exe')

# Se comprueba que el node empaquetado es realmente el que se pidió: bajar el
# zip equivocado se nota acá y no en la máquina del usuario.
$reportada = & (Join-Path $Runtime 'node.exe') --version
if ($reportada.Trim() -ne "v$VersionNode") {
    throw "El node empaquetado dice ser $reportada y se esperaba v$VersionNode."
}
Write-Host "    node $reportada"

# --- 4. Motor TypeScript -----------------------------------------------------

$App = Join-Path $Etapa 'app'
New-Item -ItemType Directory -Force -Path $App | Out-Null

Paso 'Copiando el motor'
foreach ($carpeta in @('src', 'demo', 'schemas')) {
    Copy-Item (Join-Path $Raiz $carpeta) (Join-Path $App $carpeta) -Recurse -Force
}
foreach ($archivo in @('package.json', 'package-lock.json', 'LICENSE')) {
    $origen = Join-Path $Raiz $archivo
    if (Test-Path $origen) { Copy-Item $origen $App -Force }
}

Paso 'Instalando dependencias de producción'
Push-Location $App
try {
    # `--omit=dev` deja afuera tsx y TypeScript: no hacen falta porque Node
    # ejecuta los .ts directamente quitando los tipos.
    cmd /c 'npm ci --omit=dev --no-audit --no-fund'
    if ($LASTEXITCODE -ne 0) { throw "npm ci falló con código $LASTEXITCODE" }
} finally {
    Pop-Location
}

# --- 5. Comprobación de que la carga funciona --------------------------------

Paso 'Comprobando que el motor arranca desde la etapa'
$env:FACTURAPY_DATOS = Join-Path $Cache 'datos-prueba'
if (Test-Path $env:FACTURAPY_DATOS) { Remove-Item -Recurse -Force $env:FACTURAPY_DATOS }

$salida = Join-Path $Cache 'arranque.log'
$proceso = Start-Process -FilePath (Join-Path $Runtime 'node.exe') `
    -ArgumentList '--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'src\app\servidor.ts' `
    -WorkingDirectory $App -PassThru -NoNewWindow `
    -RedirectStandardOutput $salida -RedirectStandardError "$salida.err"

$listo = $false
foreach ($intento in 1..120) {
    Start-Sleep -Milliseconds 500
    if (Test-Path $salida) {
        $texto = Get-Content $salida -Raw -ErrorAction SilentlyContinue
        if ($texto -match 'LISTO (\d+)') {
            Write-Host "    el motor levantó en el puerto $($Matches[1])"
            $listo = $true
            break
        }
    }
    if ($proceso.HasExited) { break }
}

if (-not $proceso.HasExited) { Stop-Process -Id $proceso.Id -Force }
Remove-Item -Recurse -Force $env:FACTURAPY_DATOS -ErrorAction SilentlyContinue
Remove-Item Env:\FACTURAPY_DATOS

if (-not $listo) {
    Write-Host (Get-Content $salida -Raw -ErrorAction SilentlyContinue)
    Write-Host (Get-Content "$salida.err" -Raw -ErrorAction SilentlyContinue)
    throw 'El motor no arrancó desde la etapa. El instalador quedaría roto.'
}

# --- 6. Resumen --------------------------------------------------------------

$bytes = (Get-ChildItem $Etapa -Recurse -File | Measure-Object -Property Length -Sum).Sum
Paso ('Etapa lista: {0:N0} MB en {1}' -f ($bytes / 1MB), $Etapa)
