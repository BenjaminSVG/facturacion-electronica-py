using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace FacturacionPy;

/// <summary>
/// Lanza el servidor de la aplicación (Node) y lo mantiene atado a esta ventana.
/// </summary>
internal sealed partial class ProcesoMotor : IDisposable
{
    /// <summary>La línea que imprime el servidor cuando ya está escuchando.</summary>
    [GeneratedRegex(@"^LISTO (\d+)\s*$", RegexOptions.Multiline)]
    private static partial Regex LineaListo { get; }

    private readonly Process proceso;
    private readonly SafeJobHandle trabajo;
    private readonly StringBuilder salida = new();

    /// <summary>Puerto del loopback donde quedó escuchando el servidor.</summary>
    internal int Puerto { get; private set; }

    internal string Url => $"http://127.0.0.1:{Puerto}/";

    /// <summary>Todo lo que el servidor escribió, para poder mostrar un fallo.</summary>
    internal string Salida
    {
        get
        {
            lock (salida)
            {
                return salida.ToString();
            }
        }
    }

    private ProcesoMotor(Process proceso, SafeJobHandle trabajo)
    {
        this.proceso = proceso;
        this.trabajo = trabajo;
    }

    /// <summary>
    /// Arranca el servidor y espera a que informe su puerto.
    /// </summary>
    /// <param name="esperaMaxima">
    /// Tope de espera. El primer arranque genera un certificado RSA de 2048 bits,
    /// que en una máquina lenta puede tardar unos segundos.
    /// </param>
    internal static async Task<ProcesoMotor> ArrancarAsync(TimeSpan esperaMaxima)
    {
        var inicio = new ProcessStartInfo
        {
            FileName = Rutas.Node,
            WorkingDirectory = Rutas.Aplicacion,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };

        // El servidor son archivos .ts que Node ejecuta quitando los tipos: no
        // hay paso de compilación ni se distribuye el compilador.
        inicio.ArgumentList.Add("--experimental-strip-types");
        inicio.ArgumentList.Add("--disable-warning=ExperimentalWarning");
        inicio.ArgumentList.Add(Path.Combine("src", "app", "servidor.ts"));

        // Puerto 0: lo elige el sistema. Así dos instalaciones o una sesión de
        // desarrollo no se pelean por el 3000.
        inicio.Environment["PORT"] = "0";

        var proceso = new Process { StartInfo = inicio, EnableRaisingEvents = true };

        var listo = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        var acumulado = new StringBuilder();

        void Recibir(object _, DataReceivedEventArgs evento)
        {
            if (evento.Data is null)
            {
                return;
            }

            lock (acumulado)
            {
                acumulado.AppendLine(evento.Data);
            }

            var coincidencia = LineaListo.Match(evento.Data);
            if (coincidencia.Success && int.TryParse(coincidencia.Groups[1].Value, out var puerto))
            {
                listo.TrySetResult(puerto);
            }
        }

        proceso.OutputDataReceived += Recibir;
        proceso.ErrorDataReceived += Recibir;

        // Si el proceso muere antes de avisar el puerto, no tiene sentido esperar
        // al tope: se falla enseguida con lo que haya dicho.
        proceso.Exited += (_, _) => listo.TrySetException(
            new InvalidOperationException(
                $"El servidor terminó con código {proceso.ExitCode} antes de estar listo."));

        // El Job Object se crea y se asigna antes de que el hijo pueda crear
        // nietos, para que la cadena entera quede adentro.
        var trabajo = CrearTrabajoQueMataAlCerrar();

        proceso.Start();

        if (!AssignProcessToJobObject(trabajo.Handle, proceso.Handle))
        {
            // No es fatal: sin Job Object el proceso igual se mata al salir de
            // forma ordenada. Sólo se pierde la red de seguridad ante un cuelgue.
            Debug.WriteLine($"No se pudo asignar el Job Object: {Marshal.GetLastWin32Error()}");
        }

        proceso.BeginOutputReadLine();
        proceso.BeginErrorReadLine();

        var motor = new ProcesoMotor(proceso, trabajo);

        var vencimiento = Task.Delay(esperaMaxima);
        var terminada = await Task.WhenAny(listo.Task, vencimiento).ConfigureAwait(false);

        lock (motor.salida)
        {
            lock (acumulado)
            {
                motor.salida.Append(acumulado);
            }
        }

        if (terminada == vencimiento)
        {
            motor.Dispose();
            throw new TimeoutException(
                $"El servidor no respondió en {esperaMaxima.TotalSeconds:0} segundos.");
        }

        try
        {
            motor.Puerto = await listo.Task.ConfigureAwait(false);
        }
        catch
        {
            motor.Dispose();
            throw;
        }

        // A partir de acá lo que imprima el servidor se sigue acumulando, para
        // que un fallo posterior tenga contexto.
        proceso.OutputDataReceived -= Recibir;
        proceso.ErrorDataReceived -= Recibir;
        proceso.OutputDataReceived += motor.Acumular;
        proceso.ErrorDataReceived += motor.Acumular;

        return motor;
    }

    private void Acumular(object remitente, DataReceivedEventArgs evento)
    {
        if (evento.Data is null)
        {
            return;
        }

        lock (salida)
        {
            salida.AppendLine(evento.Data);
            // No hace falta guardar el registro entero de una sesión larga.
            if (salida.Length > 64 * 1024)
            {
                salida.Remove(0, salida.Length - 32 * 1024);
            }
        }
    }

    public void Dispose()
    {
        try
        {
            if (!proceso.HasExited)
            {
                // `entireProcessTree` alcanza en la salida ordenada; el Job
                // Object es el respaldo para cuando esto no llega a correr.
                proceso.Kill(entireProcessTree: true);
                proceso.WaitForExit(5000);
            }
        }
        catch (InvalidOperationException)
        {
            // Ya había terminado por su cuenta.
        }
        finally
        {
            proceso.Dispose();
            // Cerrar el Job mata lo que quede adentro.
            trabajo.Dispose();
        }
    }

    // --- Job Object -------------------------------------------------------
    //
    // Sin esto, un cierre forzado de la aplicación (Administrador de tareas, un
    // cuelgue) deja un node.exe corriendo con la base abierta, y el siguiente
    // arranque se encuentra el archivo tomado. Con el Job Object, Windows mata
    // al hijo cuando se cierra el último manejador, pase lo que pase.

    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JobObjectLimitKillOnJobClose = 0x2000;

    private static SafeJobHandle CrearTrabajoQueMataAlCerrar()
    {
        var manejador = CreateJobObject(IntPtr.Zero, null);
        if (manejador == IntPtr.Zero)
        {
            throw new InvalidOperationException(
                $"No se pudo crear el Job Object: {Marshal.GetLastWin32Error()}");
        }

        var limites = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            BasicLimitInformation = new JOBOBJECT_BASIC_LIMIT_INFORMATION
            {
                LimitFlags = JobObjectLimitKillOnJobClose,
            },
        };

        var tamano = Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>();
        var puntero = Marshal.AllocHGlobal(tamano);
        try
        {
            Marshal.StructureToPtr(limites, puntero, fDeleteOld: false);
            if (!SetInformationJobObject(
                    manejador, JobObjectExtendedLimitInformation, puntero, (uint)tamano))
            {
                throw new InvalidOperationException(
                    $"No se pudo configurar el Job Object: {Marshal.GetLastWin32Error()}");
            }
        }
        finally
        {
            Marshal.FreeHGlobal(puntero);
        }

        return new SafeJobHandle(manejador);
    }

    private sealed class SafeJobHandle(IntPtr manejador) : IDisposable
    {
        internal IntPtr Handle { get; private set; } = manejador;

        public void Dispose()
        {
            if (Handle != IntPtr.Zero)
            {
                CloseHandle(Handle);
                Handle = IntPtr.Zero;
            }
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        internal long PerProcessUserTimeLimit;
        internal long PerJobUserTimeLimit;
        internal uint LimitFlags;
        internal nuint MinimumWorkingSetSize;
        internal nuint MaximumWorkingSetSize;
        internal uint ActiveProcessLimit;
        internal nuint Affinity;
        internal uint PriorityClass;
        internal uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        internal ulong ReadOperationCount;
        internal ulong WriteOperationCount;
        internal ulong OtherOperationCount;
        internal ulong ReadTransferCount;
        internal ulong WriteTransferCount;
        internal ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        internal JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        internal IO_COUNTERS IoInfo;
        internal nuint ProcessMemoryLimit;
        internal nuint JobMemoryLimit;
        internal nuint PeakProcessMemoryUsed;
        internal nuint PeakJobMemoryUsed;
    }

    // Se usa DllImport y no LibraryImport a propósito: el generador de
    // LibraryImport exige <AllowUnsafeBlocks> en todo el ensamblado, y no vale
    // la pena bajar esa garantía en todo el proyecto por cuatro llamadas.

    [DllImport("kernel32.dll", EntryPoint = "CreateJobObjectW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr atributos, string? nombre);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetInformationJobObject(
        IntPtr trabajo, int claseDeInformacion, IntPtr informacion, uint largo);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AssignProcessToJobObject(IntPtr trabajo, IntPtr proceso);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr manejador);
}
