using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows;

namespace FacturacionPy;

public partial class App : Application
{
    /// <summary>
    /// Nombre del mutex de instancia única.
    /// </summary>
    /// <remarks>
    /// Va en el espacio de nombres local (por sesión de usuario), no en
    /// <c>Global\</c>: dos usuarios distintos de la misma máquina tienen cada uno
    /// su base y pueden trabajar a la vez.
    /// </remarks>
    private const string NombreMutex = "FacturacionPy.InstanciaUnica";

    private const string MensajeActivar = "FacturacionPy.Activar";

    private Mutex? unica;

    protected override void OnStartup(StartupEventArgs e)
    {
        // Dos instancias abrirían la misma base SQLite desde procesos distintos.
        // En vez de arriesgar eso, la segunda trae al frente la que ya está.
        unica = new Mutex(initiallyOwned: true, NombreMutex, out var esLaPrimera);
        if (!esLaPrimera)
        {
            PostMessage((IntPtr)HWND_BROADCAST, RegisterWindowMessage(MensajeActivar), IntPtr.Zero, IntPtr.Zero);
            Shutdown();
            return;
        }

        base.OnStartup(e);
    }

    protected override void OnExit(ExitEventArgs e)
    {
        unica?.Dispose();
        base.OnExit(e);
    }

    /// <summary>Mensaje con el que la segunda instancia despierta a la primera.</summary>
    internal static readonly uint MensajeDeActivacion = RegisterWindowMessage(MensajeActivar);

    private const int HWND_BROADCAST = 0xFFFF;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessage(string mensaje);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PostMessage(IntPtr ventana, uint mensaje, IntPtr wParam, IntPtr lParam);

    /// <summary>Abre una carpeta o un archivo con el Explorador de Windows.</summary>
    internal static void AbrirEnExplorador(string ruta)
    {
        Process.Start(new ProcessStartInfo { FileName = ruta, UseShellExecute = true });
    }
}
