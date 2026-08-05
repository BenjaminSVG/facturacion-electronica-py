using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using Microsoft.Web.WebView2.Core;

namespace FacturacionPy;

public partial class MainWindow : Window
{
    private const string UrlWebView2 =
        "https://developer.microsoft.com/microsoft-edge/webview2/";

    private ProcesoMotor? motor;
    private bool cerrando;

    /// <summary>Tamaño deseado en una pantalla que dé el espacio.</summary>
    private const double AnchoPreferido = 1280;
    private const double AltoPreferido = 820;

    public MainWindow()
    {
        InitializeComponent();
        AcomodarEnPantalla();
        Loaded += async (_, _) => await IniciarAsync();
        Closing += AlCerrar;

        // Atajos de teclado del menú Ver.
        InputBindings.Add(new KeyBinding(new AccionSimple(RecargarClick), Key.F5, ModifierKeys.None));
        InputBindings.Add(new KeyBinding(new AccionSimple(AcercarClick), Key.OemPlus, ModifierKeys.Control));
        InputBindings.Add(new KeyBinding(new AccionSimple(AlejarClick), Key.OemMinus, ModifierKeys.Control));
        InputBindings.Add(new KeyBinding(new AccionSimple(ZoomNormalClick), Key.D0, ModifierKeys.Control));
    }

    /// <summary>
    /// Dimensiona y ubica la ventana dentro del área útil de la pantalla.
    /// </summary>
    /// <remarks>
    /// Con un tamaño fijo de 1280x820, en una pantalla de 1366x768 la ventana
    /// quedaba más alta que el monitor: `CenterScreen` la centraba verticalmente
    /// y la barra de título terminaba por encima del borde visible, sin forma de
    /// agarrarla con el mouse. Acá el tamaño nunca supera el área disponible y
    /// la ventana queda entera adentro.
    ///
    /// `WorkArea` es el área del monitor primario descontando la barra de
    /// tareas, y viene en unidades independientes del dispositivo, que es lo que
    /// usan `Width` y `Left`.
    /// </remarks>
    private void AcomodarEnPantalla()
    {
        var area = SystemParameters.WorkArea;

        Width = Math.Min(AnchoPreferido, area.Width);
        Height = Math.Min(AltoPreferido, area.Height);

        // Si ni el mínimo entra, la ventana igual arranca pegada al borde
        // superior izquierdo en vez de salirse por arriba.
        Left = area.Left + Math.Max(0, (area.Width - Width) / 2);
        Top = area.Top + Math.Max(0, (area.Height - Height) / 2);

        // En una pantalla chica conviene arrancar maximizado: con 768 px de alto
        // y el aviso al pie, el espacio útil es poco.
        if (area.Height < AltoPreferido || area.Width < AnchoPreferido)
        {
            WindowState = WindowState.Maximized;
        }
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);

        // La segunda instancia manda un mensaje para traer ésta al frente.
        if (PresentationSource.FromVisual(this) is HwndSource fuente)
        {
            fuente.AddHook(FiltrarMensajes);
        }
    }

    private IntPtr FiltrarMensajes(IntPtr ventana, int mensaje, IntPtr wParam, IntPtr lParam, ref bool manejado)
    {
        if ((uint)mensaje == App.MensajeDeActivacion)
        {
            if (WindowState == WindowState.Minimized)
            {
                WindowState = WindowState.Normal;
            }
            Activate();
            Topmost = true;
            Topmost = false;
            manejado = true;
        }
        return IntPtr.Zero;
    }

    private async Task IniciarAsync()
    {
        PanelError.Visibility = Visibility.Collapsed;
        PanelCarga.Visibility = Visibility.Visible;
        Navegador.Visibility = Visibility.Collapsed;
        BarraCarga.IsIndeterminate = true;

        try
        {
            TextoCarga.Text = "Comprobando el componente WebView2…";
            var version = ComprobarWebView2();

            TextoCarga.Text = "Iniciando el servidor de facturación…\n" +
                              "La primera vez puede tardar unos segundos: se genera el certificado de prueba.";

            motor = await ProcesoMotor.ArrancarAsync(TimeSpan.FromSeconds(90));

            TextoCarga.Text = "Cargando la interfaz…";

            // El perfil del navegador va a la carpeta de datos: en una carpeta de
            // programa puede no haber permiso de escritura.
            var entorno = await CoreWebView2Environment.CreateAsync(
                browserExecutableFolder: null,
                userDataFolder: Rutas.PerfilNavegador);
            await Navegador.EnsureCoreWebView2Async(entorno);

            var nucleo = Navegador.CoreWebView2;
            nucleo.Settings.AreDefaultContextMenusEnabled = true;
            nucleo.Settings.AreDevToolsEnabled = false;
            nucleo.Settings.IsStatusBarEnabled = false;
            nucleo.Settings.IsSwipeNavigationEnabled = false;

            // Es una aplicación, no un navegador: nada de abrir ventanas nuevas ni
            // de salir del servidor local.
            nucleo.NewWindowRequested += (_, evento) =>
            {
                evento.Handled = true;
                if (evento.Uri.StartsWith(motor.Url, StringComparison.OrdinalIgnoreCase))
                {
                    nucleo.Navigate(evento.Uri);
                }
            };

            nucleo.NavigationStarting += (_, evento) =>
            {
                if (!evento.Uri.StartsWith(motor.Url, StringComparison.OrdinalIgnoreCase) &&
                    !evento.Uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase) &&
                    !evento.Uri.StartsWith("blob:", StringComparison.OrdinalIgnoreCase))
                {
                    evento.Cancel = true;
                }
            };

            nucleo.Navigate(motor.Url);

            PanelCarga.Visibility = Visibility.Collapsed;
            Navegador.Visibility = Visibility.Visible;
            Title = $"Factura electrónica · Paraguay — WebView2 {version}";
        }
        catch (WebView2Ausente error)
        {
            MostrarError(
                "Falta el componente WebView2",
                error.Message,
                registro: string.Empty,
                ofrecerDescarga: true);
        }
        catch (Exception error)
        {
            MostrarError(
                "No se pudo iniciar la aplicación",
                error.Message,
                motor?.Salida ?? string.Empty,
                ofrecerDescarga: false);
        }
    }

    /// <summary>Se lanza cuando el runtime de WebView2 no está instalado.</summary>
    private sealed class WebView2Ausente(string mensaje) : Exception(mensaje);

    private static string ComprobarWebView2()
    {
        try
        {
            return CoreWebView2Environment.GetAvailableBrowserVersionString();
        }
        catch (WebView2RuntimeNotFoundException)
        {
            throw new WebView2Ausente(
                "Esta aplicación muestra su interfaz con Microsoft Edge WebView2, que no está " +
                "instalado en esta computadora. Viene de fábrica en Windows 11 y en Windows 10 " +
                "actualizado; si falta, se descarga gratis de Microsoft.");
        }
    }

    private void MostrarError(string titulo, string detalle, string registro, bool ofrecerDescarga)
    {
        BarraCarga.IsIndeterminate = false;
        PanelCarga.Visibility = Visibility.Collapsed;
        Navegador.Visibility = Visibility.Collapsed;
        PanelError.Visibility = Visibility.Visible;

        TituloError.Text = titulo;
        DetalleError.Text = detalle;
        RegistroError.Text = registro;
        RegistroError.Visibility = string.IsNullOrWhiteSpace(registro)
            ? Visibility.Collapsed
            : Visibility.Visible;
        BotonWebView.Visibility = ofrecerDescarga ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void ReintentarClick(object remitente, RoutedEventArgs evento)
    {
        motor?.Dispose();
        motor = null;
        await IniciarAsync();
    }

    private void DescargarWebViewClick(object remitente, RoutedEventArgs evento) =>
        App.AbrirEnExplorador(UrlWebView2);

    private void CopiarErrorClick(object remitente, RoutedEventArgs evento) =>
        Clipboard.SetText($"{TituloError.Text}\n\n{DetalleError.Text}\n\n{RegistroError.Text}");

    private void AlCerrar(object? remitente, System.ComponentModel.CancelEventArgs evento)
    {
        if (cerrando)
        {
            return;
        }
        cerrando = true;

        // Se mata al servidor antes de soltar la ventana, para que no quede un
        // node.exe con la base abierta.
        motor?.Dispose();
        motor = null;
    }

    // --- Menú -------------------------------------------------------------

    private void RespaldarClick(object remitente, RoutedEventArgs evento)
    {
        // El respaldo lo hace el servidor con VACUUM INTO, que es el único que
        // puede copiar la base de forma consistente mientras está abierta.
        if (Navegador.CoreWebView2 is null)
        {
            return;
        }

        var dialogo = new Microsoft.Win32.SaveFileDialog
        {
            Title = "Guardar respaldo de la base de datos",
            FileName = $"facturas-{DateTime.Now:yyyy-MM-dd}.db",
            Filter = "Base de datos SQLite (*.db)|*.db|Todos los archivos (*.*)|*.*",
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            OverwritePrompt = true,
        };

        if (dialogo.ShowDialog(this) != true)
        {
            return;
        }

        // `VACUUM INTO` exige que el destino no exista; si el usuario aceptó
        // pisarlo, se borra acá.
        try
        {
            if (File.Exists(dialogo.FileName))
            {
                File.Delete(dialogo.FileName);
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(this, $"No se pudo reemplazar el archivo:\n{error.Message}",
                "Respaldo", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        // Se delega en la página, que es la que tiene el token de sesión.
        var destino = System.Text.Json.JsonSerializer.Serialize(dialogo.FileName);
        Navegador.CoreWebView2.ExecuteScriptAsync(
            $"window.respaldarEn && window.respaldarEn({destino})");
    }

    private void AbrirCarpetaClick(object remitente, RoutedEventArgs evento) =>
        App.AbrirEnExplorador(Rutas.Datos);

    private void SalirClick(object remitente, RoutedEventArgs evento) => Close();

    private void RecargarClick(object remitente, RoutedEventArgs evento) =>
        Navegador.CoreWebView2?.Reload();

    private void AcercarClick(object remitente, RoutedEventArgs evento) =>
        Navegador.ZoomFactor = Math.Min(Navegador.ZoomFactor + 0.1, 2.5);

    private void AlejarClick(object remitente, RoutedEventArgs evento) =>
        Navegador.ZoomFactor = Math.Max(Navegador.ZoomFactor - 0.1, 0.5);

    private void ZoomNormalClick(object remitente, RoutedEventArgs evento) =>
        Navegador.ZoomFactor = 1.0;

    private void AcercaDeClick(object remitente, RoutedEventArgs evento)
    {
        var version = typeof(MainWindow).Assembly.GetName().Version?.ToString(3) ?? "0.1.0";
        MessageBox.Show(
            this,
            $"Factura electrónica · Paraguay {version}\n\n" +
            "Generación, firma y validación de Documentos Electrónicos según el\n" +
            "Manual Técnico SIFEN v150 y sus 27 Notas Técnicas.\n\n" +
            $"Base de datos:\n{Path.Combine(Rutas.Datos, "facturas.db")}\n\n" +
            "Proyecto de demostración. Certificado autofirmado y receptor simulado:\n" +
            "los documentos no tienen validez fiscal.",
            "Acerca de",
            MessageBoxButton.OK,
            MessageBoxImage.Information);
    }

    private void LicenciasClick(object remitente, RoutedEventArgs evento)
    {
        var archivo = Path.Combine(Rutas.Programa, "THIRD-PARTY-NOTICES.txt");
        if (File.Exists(archivo))
        {
            App.AbrirEnExplorador(archivo);
            return;
        }
        MessageBox.Show(this, "No se encontró el archivo de licencias.", "Licencias",
            MessageBoxButton.OK, MessageBoxImage.Warning);
    }

    /// <summary>Adaptador mínimo para colgar un handler de un <c>KeyBinding</c>.</summary>
    private sealed class AccionSimple(Action<object, RoutedEventArgs> accion) : ICommand
    {
        public event EventHandler? CanExecuteChanged { add { } remove { } }

        public bool CanExecute(object? parametro) => true;

        public void Execute(object? parametro) => accion(this, new RoutedEventArgs());
    }
}
