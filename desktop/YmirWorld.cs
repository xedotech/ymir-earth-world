using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("Ymir World")]
[assembly: System.Reflection.AssemblyProduct("Ymir World")]
[assembly: System.Reflection.AssemblyVersion("0.1.0.0")]

sealed class YmirWorld : Form
{
    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    readonly string profile;
    readonly bool smoke;
    readonly Label status = new Label();
    readonly WebView2 web = new WebView2();
    readonly Process server = new Process();
    readonly TaskCompletionSource<int> ready = new TaskCompletionSource<int>();
    bool started;
    bool closing;
    string origin;
    string secret;
    string LogPath { get { return Path.Combine(profile, "desktop.log"); } }

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool test = args.Length == 1 && args[0] == "--smoke-test";
        string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                      "Ymir World", test ? "Verification" : "Workspace");
        Directory.CreateDirectory(profile);
        using (var mutex = new System.Threading.Mutex(false, @"Local\YmirWorld." + (test ? "Test" : "Desktop")))
        {
            bool acquired;
            try { acquired = mutex.WaitOne(0); }
            catch (System.Threading.AbandonedMutexException) { acquired = true; }
            if (!acquired)
            {
                if (!test) MessageBox.Show("Ymir World is already running. Switch to its open window.", "Ymir World");
                return 2;
            }
            try { using (var window = new YmirWorld(profile, test)) Application.Run(window); }
            finally { mutex.ReleaseMutex(); }
        }
        return Environment.ExitCode;
    }

    YmirWorld(string path, bool test)
    {
        smoke = test;
        profile = path;
        Text = "Ymir World";
        ClientSize = new Size(1360, 820);
        MinimumSize = new Size(960, 640);
        StartPosition = FormStartPosition.CenterScreen;
        if (!smoke) WindowState = FormWindowState.Maximized;
        BackColor = Color.FromArgb(12, 21, 29);
        status.ForeColor = Color.FromArgb(233, 228, 209);
        status.TextAlign = ContentAlignment.MiddleCenter;
        status.Font = new Font("Segoe UI", 15);
        status.Dock = DockStyle.Fill;
        status.Text = "Ymir World\r\n\r\nStarting the local solvers and checking the ledger…";
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = BackColor;
        Controls.Add(web);
        Controls.Add(status);
        status.BringToFront();
        Shown += Start;
        FormClosing += delegate { closing = true; };
        FormClosed += Stop;
    }

    void Log(string text)
    {
        lock (server)
        {
            try { File.AppendAllText(LogPath, DateTime.UtcNow.ToString("o") + " " + text + Environment.NewLine); }
            catch (IOException) { }
        }
    }

    async void Start(object sender, EventArgs args)
    {
        try
        {
            Log("Starting local workspace");
            byte[] bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            secret = BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
            var info = new ProcessStartInfo(Path.Combine(root, "runtime", "python.exe"),
                "-I -u -X pycache_prefix=Bytecode \"" + Path.Combine(root, "server.py") + "\"" + (smoke ? " --smoke-test" : ""));
            info.WorkingDirectory = profile;
            info.UseShellExecute = false;
            info.RedirectStandardOutput = info.RedirectStandardError = info.RedirectStandardInput = true;
            info.CreateNoWindow = true;
            server.StartInfo = info;
            server.EnableRaisingEvents = true;
            server.OutputDataReceived += delegate(object o, DataReceivedEventArgs e) {
                int port;
                if (e.Data != null && e.Data.StartsWith("YMIR_STAGE ") && !closing)
                {
                    Log(e.Data);
                    BeginInvoke((Action)(() => status.Text = "Ymir World\r\n\r\n" + e.Data.Substring(11) + "…"));
                }
                if (e.Data != null && e.Data.StartsWith("YMIR_READY ") && Int32.TryParse(e.Data.Substring(11), out port))
                    ready.TrySetResult(port);
            };
            server.ErrorDataReceived += delegate(object o, DataReceivedEventArgs e) {
                if (!String.IsNullOrEmpty(e.Data)) Log(e.Data);
            };
            server.Exited += delegate {
                if (closing || IsDisposed) return;
                if (!ready.TrySetException(new Exception("Local service could not start. Check desktop.log and port 8876.")))
                    BeginInvoke((Action)(() => Fail("The local service stopped. Reopen Ymir World.")));
            };
            server.Start();
            started = true;
            server.BeginOutputReadLine();
            server.BeginErrorReadLine();
            server.StandardInput.WriteLine(secret);
            server.StandardInput.Flush();
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(profile, "WebView"));
            if (closing) return;
            await web.EnsureCoreWebView2Async(env);
            if (await Task.WhenAny(ready.Task, Task.Delay(420000)) != ready.Task)
                throw new TimeoutException("The solver service did not become ready within seven minutes.");
            int servicePort = await ready.Task;
            if (closing) return;
            origin = "http://127.0.0.1:" + servicePort;
            await Task.Run(() => CheckHealth());
            if (closing) return;
            var core = web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.PermissionRequested += (o,e) => e.State = CoreWebView2PermissionState.Deny;
            core.NavigationStarting += (o,e) => e.Cancel = !e.Uri.StartsWith(origin + "/", StringComparison.Ordinal);
            core.NewWindowRequested += delegate(object o, CoreWebView2NewWindowRequestedEventArgs e) {
                e.Handled = true;
                Uri uri;
                if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out uri) || !e.IsUserInitiated) return;
                if (e.Uri.StartsWith(origin + "/api/", StringComparison.Ordinal)) core.Navigate(e.Uri);
                else if (uri.Scheme == Uri.UriSchemeHttps) Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
            };
            var cookie = core.CookieManager.CreateCookie("ymir_desktop", secret, "127.0.0.1", "/");
            cookie.IsHttpOnly = true;
            cookie.SameSite = CoreWebView2CookieSameSiteKind.Strict;
            core.CookieManager.AddOrUpdateCookie(cookie);
            core.Navigate(origin + "/");
            status.Text = "Ymir World\r\n\r\nLoading the district…";
            for (int i = 0; i < 240 && !closing; i++)
            {
                await Task.Delay(500);
                if (closing) return;
                if (await core.ExecuteScriptAsync("!!document.querySelector('.app-shell')") != "true") continue;
                status.Hide();
                web.Focus();
                Log("Workspace rendered");
                if (smoke) await Inspect(core);
                return;
            }
            if (!closing) throw new Exception("The district interface did not load.");
        }
        catch (Exception ex) { if (!closing) Fail(ex.Message); }
    }

    void CheckHealth()
    {
        using (var client = new WebClient())
        {
            client.Proxy = null;
            bool refused = false;
            try { client.DownloadString(origin + "/api/health"); }
            catch (WebException error)
            {
                var response = error.Response as HttpWebResponse;
                refused = response != null && response.StatusCode == HttpStatusCode.Forbidden;
                if (response != null) response.Dispose();
            }
            if (!refused) throw new Exception("Desktop privacy check failed.");
            client.Headers[HttpRequestHeader.Cookie] = "ymir_desktop=" + secret;
            string health = client.DownloadString(origin + "/api/health");
            if (!health.Contains(@"""status"":""ok""")) throw new Exception("Health check failed.");
            Log("Unpaired client refused. Health " + health);
        }
    }

    async Task Inspect(CoreWebView2 core)
    {
        for (int i = 0; i < 120; i++)
        {
            await Task.Delay(500);
            if (closing) return;
            string result = await core.ExecuteScriptAsync(
                "!!(document.querySelector('canvas') && document.querySelector('[data-testid=btn-district-sf]')" +
                " && document.querySelector('[data-testid=microgrid-plans]')" +
                " && document.querySelector('[data-testid=district-environment]')?.textContent.includes('San Francisco')" +
                " && document.querySelector('[data-testid=run-calibration]')?.textContent.includes('Field calibration pending'))");
            if (result == "true")
            {
                await Task.Delay(2000);
                using (var stream = File.Create(Path.Combine(profile, "preview.png")))
                    await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
                Log("PASS WebView2 canvas, San Francisco district and calibration status");
                await core.ExecuteScriptAsync(
                    "document.querySelector('[data-testid=microgrid-plans] summary').click();" +
                    "document.querySelector('[data-testid=microgrid-plans] button[type=submit]').click()");
                for (int attempt = 0; attempt < 120; attempt++)
                {
                    await Task.Delay(500);
                    if (closing) return;
                    string path = await core.ExecuteScriptAsync(
                        "document.querySelector('[data-testid=microgrid-plan-result] a')?.getAttribute('href')");
                    if (path == null || !path.StartsWith("\"/api/proofpack/")) continue;
                    await Task.Run(() => VerifyProof(path.Trim('"')));
                    break;
                }
                if (!proofVerified) throw new Exception("No proof link appeared after comparison.");
                Close();
                return;
            }
        }
        Log(await core.ExecuteScriptAsync("document.body.innerText.slice(0,600)"));
        throw new Exception("Rendered view is missing one or more required controls.");
    }

    bool proofVerified;

    void VerifyProof(string path)
    {
        using (var client = new WebClient())
        {
            client.Proxy = null;
            client.Headers[HttpRequestHeader.Cookie] = "ymir_desktop=" + secret;
            byte[] proof = client.DownloadData(origin + path);
            client.Headers[HttpRequestHeader.ContentType] = "application/json";
            byte[] result = client.UploadData(origin + "/api/proofpack/verify", proof);
            string verdict = System.Text.Encoding.UTF8.GetString(result);
            if (!verdict.Contains(@"""verified"":true")) throw new Exception("Desktop proof replay failed.");
            File.WriteAllBytes(Path.Combine(profile, "comparison.json"), proof);
            proofVerified = true;
            Log("PASS Desktop comparison " + path + " " + verdict);
        }
    }

    void Fail(string reason)
    {
        if (closing) return;
        Environment.ExitCode = 1;
        Log("FAILED " + reason);
        if (!smoke) MessageBox.Show(this, reason + "\r\n\r\n" + LogPath, "Ymir World", MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }

    void Stop(object sender, FormClosedEventArgs e)
    {
        if (started && !server.HasExited)
        {
            try { server.StandardInput.Close(); } catch (IOException) { }
            if (!server.WaitForExit(12000) && !server.HasExited)
            {
                Log("Ending unresponsive bundled service");
                server.Kill();
                server.WaitForExit();
                Environment.ExitCode = 1;
            }
        }
        server.Dispose();
        Log("Window closed");
    }
}
