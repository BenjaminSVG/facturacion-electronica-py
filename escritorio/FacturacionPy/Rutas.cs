using System;
using System.IO;

namespace FacturacionPy;

/// <summary>
/// Dónde está cada cosa, tanto en una instalación como corriendo desde el
/// repositorio durante el desarrollo.
/// </summary>
internal static class Rutas
{
    private const string Nombre = "FacturacionPy";

    /// <summary>Carpeta del ejecutable.</summary>
    internal static string Programa => AppContext.BaseDirectory;

    /// <summary>
    /// Carpeta de datos del usuario. La misma que calcula el servidor en
    /// <c>src/app/rutas.ts</c>: sobrevive a desinstalar y a actualizar.
    /// </summary>
    internal static string Datos
    {
        get
        {
            var carpeta = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                Nombre);
            Directory.CreateDirectory(carpeta);
            return carpeta;
        }
    }

    /// <summary>Carpeta del perfil del WebView2. Va con los datos, no con el programa.</summary>
    internal static string PerfilNavegador
    {
        get
        {
            var carpeta = Path.Combine(Datos, "navegador");
            Directory.CreateDirectory(carpeta);
            return carpeta;
        }
    }

    /// <summary>
    /// El <c>node.exe</c> que se empaqueta con la aplicación.
    /// </summary>
    /// <remarks>
    /// Se empaqueta en vez de usar el que tenga el usuario porque el servidor
    /// necesita Node 22 o superior (por <c>node:sqlite</c>) y ejecuta TypeScript
    /// directamente. Una versión vieja en el PATH fallaría de formas confusas.
    /// Corriendo desde el repositorio no está, y se cae al del PATH.
    /// </remarks>
    internal static string Node
    {
        get
        {
            var empaquetado = Path.Combine(Programa, "runtime", "node.exe");
            return File.Exists(empaquetado) ? empaquetado : "node";
        }
    }

    /// <summary>
    /// Carpeta que contiene <c>src/</c>, <c>demo/</c> y <c>schemas/</c>.
    /// </summary>
    /// <remarks>
    /// Instalada está en <c>app\</c>, junto al ejecutable. En desarrollo, el
    /// ejecutable queda en <c>escritorio\FacturacionPy\bin\...\</c>, así que se
    /// sube hasta encontrar la raíz del proyecto.
    /// </remarks>
    internal static string Aplicacion
    {
        get
        {
            var instalada = Path.Combine(Programa, "app");
            if (File.Exists(Path.Combine(instalada, "src", "app", "servidor.ts")))
            {
                return instalada;
            }

            var carpeta = new DirectoryInfo(Programa);
            while (carpeta is not null)
            {
                var candidata = Path.Combine(carpeta.FullName, "src", "app", "servidor.ts");
                if (File.Exists(candidata))
                {
                    return carpeta.FullName;
                }
                carpeta = carpeta.Parent;
            }

            throw new FileNotFoundException(
                "No se encontró el servidor de la aplicación (src/app/servidor.ts). " +
                "La instalación está incompleta.");
        }
    }
}
