// ============================================================
// QuantowerBridge — Local HTTP Bridge for Web Integration
// ============================================================
// This C# strategy runs inside Quantower and exposes a local
// HTTP server so your webapp can auto-sync trading data.
//
// INSTALL:
//   1. Compile this file into a DLL (Quantower Algo / Visual Studio)
//   2. Copy the DLL to Quantower's Strategies folder
//   3. Start the strategy from Strategies Manager
//   4. Your webapp connects to http://localhost:8787 (or external via Tailscale)
//
// ENDPOINTS:
//   GET /status     → connection status + version
//   GET /accounts   → all accounts from all connections
//   GET /trades     → trade history (optional ?from=&to=)
//   GET /positions  → open positions with live P&L
//   GET /orders     → pending orders
//   GET /symbols    → tradeable instruments (autocomplete)
// ============================================================
//
// CORREÇÕES NESTA REVISÃO (contra a API real do Quantower, confirmada em
// https://api.quantower.com/docs/):
//   - Trade.GrossPnl (minúsculo) — não "GrossPnL"
//   - Trade não tem "TradeId" — usamos Trade.Id (herdado de TradingObject)
//   - Trade não tem "Swaps" — esse dado só existe em Position, não em Trade.
//     Mantemos o campo Swaps na TradeDto (sempre 0) para não quebrar o
//     contrato da API, mas isso é uma limitação real da plataforma, não bug.
//   - Connection não tem "TradingHours" nessa versão da API — TradingDay
//     passa a ser só a data calendário (UTC) do fill, sem ajuste de sessão.
//   - PositionState/FillData movidos para fora da classe QuantowerBridge
//     (eram private/nested, TradeDtoBuilder não conseguia enxergá-los)
//   - TradeDto tinha CalculatedGrossPnL e Swaps duplicados — removido
//   - StartNewPosition/AddEntryFill marcados como static
//   - Método local não pode mais se chamar "SHA1" (sombreava a classe
//     System.Security.Cryptography.SHA1) — renomeado para ComputeSha1Hash
//   - Bug de lógica: reversão automática nunca disparava porque o código
//     retornava a trade fechada antes de checar remainingQty — corrigido
//   - Bug de lógica: direção da posição revertida estava invertida — corrigido
//   - PositionState.Symbol nunca era preenchido em StartNewPosition — corrigido
//   - fillSequence estava hardcoded como 1 em vários lugares — corrigido
//   - BuildOrdersJson reconstruído (tinha sido colado cortado no meio)
// ============================================================

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using TradingPlatform.BusinessLayer;

namespace QuantowerBridge
{
    public class QuantowerBridge : Strategy
    {
        public QuantowerBridge() : base()
        {
            this.Name = "QuantowerBridge";
            // A versão aparece no próprio Strategies Manager (Properties), além do log e do /status.
            this.Description = $"Bridge de integração via HTTP API · v{BridgeVersion}";
        }

        // ── Configuration ──────────────────────────────────
        [InputParameter("HTTP Port", 10)]
        public int Port = 8787;

        [InputParameter("Allow External Access", 20)]
        public bool AllowExternal = false;

        private HttpListener _listener;
        private CancellationTokenSource _cts;
        private Thread _serverThread;
        // [PATCH B] Amostra SL/TP das posições abertas para saber o stop ativo no fechamento.
        private System.Threading.Timer _slTpTimer;
        // [PATCH B] Handlers do Core para capturar SL/TP na abertura e no fechamento.
        private static Action<Position> _onPositionAdded;
        private static Action<Position> _onPositionRemoved;
        private static Action<Order> _onOrderRemoved;

        // ── Bridge v2: autenticação + idempotência ─────────────────────────
        // X-Bridge-Token em TODAS as rotas (04-BRIDGE_V2_SPEC.md). Token gerado
        // localmente (GUID) no primeiro run e salvo em arquivo ao lado do executável.
        // Nunca hardcoded no .cs, nunca no repo.
        private static string _bridgeToken;
        private static readonly string _tokenPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "QuantowerBridge", "token.txt");

        // Cache de idempotência: clientOrderId -> resposta JSON original (reenvio
        // retorna a mesma resposta sem reenviar a ordem pro Quantower).
        private static readonly ConcurrentDictionary<string, IdempotentEntry> _idempotency = new();
        private const int IdempotencyMaxEntries = 200;
        private static readonly TimeSpan IdempotencyTtl = TimeSpan.FromMinutes(10);
        private static readonly object _idempotencyLock = new();

        private static readonly string[] EndpointsList = new[] { "/status", "/accounts", "/trades", "/positions", "/orders", "/symbols", "/quote", "/bar", "/history", "/health", "/stream", "/options/underlyings", "/options/expiries", "/options/chain", "/options/positions" };

        private static readonly JsonSerializerOptions JsonOptions = new()
        {
            WriteIndented = false,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.AllowNamedFloatingPointLiterals
        };

        // ── Lifecycle ──────────────────────────────────────
        protected override void OnCreated()
        {
            base.OnCreated();
            // Banner de versão JÁ no carregamento da estratégia: é assim que se confere,
            // depois de compilar no Visual Studio, qual DLL o Quantower realmente pegou.
            try { LogBridgeBanner("carregada pelo Quantower"); } catch { /* log é opcional */ }
        }

        protected override void OnRun()
        {
            try
            {
                LogBridgeBanner("iniciada");
                FileLog("OnRun() called");

                // ── Bridge v2: rotação manual de token ──────────────────────
                var args = Environment.GetCommandLineArgs();
                if (args.Any(a => string.Equals(a, "--rotate-token", StringComparison.OrdinalIgnoreCase)))
                {
                    string rotated = Guid.NewGuid().ToString("N");
                    File.WriteAllText(_tokenPath, rotated);
                    FileLog($"🔑 Token rotacionado (use-o no app para reparear).");
                    Log($"🔑 Bridge token rotacionado — repareie o app com o novo token.", StrategyLoggingLevel.Trading);
                    return;
                }

                // Carrega (ou gera) o token da bridge — nunca hardcoded.
                _bridgeToken = LoadOrCreateToken();
                FileLog($"🔑 Bridge token carregado (hash={TradeHelpers.ComputeSha1Hash(_bridgeToken).Substring(0, 8)}…).");

                _cts = new CancellationTokenSource();
                _listener = new HttpListener();

                bool started = false;

                if (AllowExternal)
                {
                    started = TryStartListener($"http://*:{Port}/");

                    if (!started)
                    {
                        TryReserveUrlAcl(Port);
                        started = TryStartListener($"http://*:{Port}/");
                    }

                    if (!started)
                        started = TryStartListener($"http://+:{Port}/");

                    if (!started)
                    {
                        Log($"⚠️ External access failed, falling back to localhost only", StrategyLoggingLevel.Trading);
                        started = TryStartListener($"http://localhost:{Port}/");
                    }
                }
                else
                {
                    started = TryStartListener($"http://localhost:{Port}/");
                }

                if (!started)
                {
                    Log($"❌ Failed to start HTTP listener on any prefix", StrategyLoggingLevel.Error);
                    return;
                }

                string msg = $"✅ QuantowerBridge started on port {Port} (External: {AllowExternal})";
                Log(msg, StrategyLoggingLevel.Trading);
                FileLog(msg);

                _serverThread = new Thread(ServerLoop)
                {
                    IsBackground = false,
                    Name = "QuantowerBridge-HTTP"
                };
                _serverThread.Start();

                // [PATCH B] Captura SL/TP no ciclo de vida da posição:
                //  - PositionAdded: registra o bracket inicial;
                //  - PositionRemoved: registra o bracket ATIVO no fechamento (o que importa p/ R).
                // O timer de 2s é só rede de segurança caso algum evento não dispare.
                if (_onPositionAdded == null)
                {
                    _onPositionAdded = pos =>
                    {
                        try { PositionSlTpStore.Upsert(pos, false); } catch { /* noop */ }
                        try { OcoStore.EnsureForPosition(pos); } catch { /* noop */ }
                    };
                    Core.Instance.PositionAdded += _onPositionAdded;
                }
                if (_onPositionRemoved == null)
                {
                    _onPositionRemoved = pos =>
                    {
                        try { PositionSlTpStore.Upsert(pos, true); } catch { /* noop */ }
                        try { OcoStore.OnPositionRemoved(pos?.Id); } catch { /* noop */ }
                    };
                    Core.Instance.PositionRemoved += _onPositionRemoved;
                }
                if (_onOrderRemoved == null)
                {
                    _onOrderRemoved = order => { try { OcoStore.OnOrderRemoved(order); } catch { /* noop */ } };
                    Core.Instance.OrderRemoved += _onOrderRemoved;
                }
                _slTpTimer = new System.Threading.Timer(
                    _ =>
                    {
                        try { PositionSlTpStore.Capture(); } catch { /* noop */ }
                        try { OcoStore.CaptureAll(); } catch { /* noop */ }
                    },
                    null, 2000, 2000);

                // Block OnRun until server stops (prevents strategy from auto-stopping)
                _serverThread.Join();
            }
            catch (Exception ex)
            {
                string em = $"❌ Failed to start bridge: {ex}";
                Log(em, StrategyLoggingLevel.Error);
                FileLog(em);
            }
        }

        private bool TryStartListener(string prefix)
        {
            try
            {
                _listener.Prefixes.Clear();
                _listener.Prefixes.Add(prefix);
                _listener.Start();
                Log($"🌐 Listening on: {prefix}", StrategyLoggingLevel.Trading);
                return true;
            }
            catch (HttpListenerException ex) when (ex.ErrorCode == 5 || ex.ErrorCode == 183)
            {
                // Access denied (5) or already exists (183) - try next prefix
                Log($"⚠️ Cannot bind {prefix}: {ex.Message}", StrategyLoggingLevel.Trading);
                return false;
            }
            catch (Exception ex)
            {
                Log($"⚠️ Error starting {prefix}: {ex.Message}", StrategyLoggingLevel.Trading);
                return false;
            }
        }

        private void TryReserveUrlAcl(int port)
        {
            try
            {
                var reserve = Process.Start(new ProcessStartInfo
                {
                    FileName = "netsh.exe",
                    Arguments = $"http add urlacl url=http://+:{port}/ user=Everyone",
                    Verb = "runas",
                    UseShellExecute = true,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
                reserve?.WaitForExit(3000);

                if (reserve?.ExitCode == 0)
                    Log($"🔐 URL ACL reserved for port {port}", StrategyLoggingLevel.Trading);
                else
                    Log($"⚠️ Could not reserve URL ACL (run Quantower as Admin for external access)", StrategyLoggingLevel.Trading);
            }
            catch (Exception ex)
            {
                Log($"⚠️ URL ACL reservation failed: {ex.Message}", StrategyLoggingLevel.Trading);
            }
        }

        protected override void OnStop()
        {
            try
            {
                _cts?.Cancel();
                _listener?.Stop();
                _listener?.Close();
                _slTpTimer?.Dispose();
                // [PATCH B] Desassina os eventos do Core (evita handler duplicado em restart).
                if (_onPositionAdded != null) { Core.Instance.PositionAdded -= _onPositionAdded; _onPositionAdded = null; }
                if (_onPositionRemoved != null) { Core.Instance.PositionRemoved -= _onPositionRemoved; _onPositionRemoved = null; }
                if (_onOrderRemoved != null) { Core.Instance.OrderRemoved -= _onOrderRemoved; _onOrderRemoved = null; }
                string m = "🛑 QuantowerBridge stopped";
                Log(m, StrategyLoggingLevel.Trading);
                FileLog(m);
            }
            catch { }
        }

        // ── File Logging (survives even if Quantower log fails) ──
        // [CORRIGIDO] internal (não private) para que TradeReconstructor e
        // TradeDtoBuilder, que agora vivem fora desta classe, possam logar aqui também.
        private static string _logPath;
        private static readonly object _logLock = new();
        private static string LogPath
        {
            get
            {
                if (_logPath == null)
                {
                    try
                    {
                        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QuantowerBridge");
                        Directory.CreateDirectory(dir);
                        _logPath = Path.Combine(dir, $"bridge_{DateTime.Now:yyyyMMdd}.log");
                    }
                    catch { _logPath = ""; }
                }
                return _logPath;
            }
        }

        internal static void FileLog(string message)
        {
            try
            {
                string line = $"[{DateTime.Now:HH:mm:ss}] {message}{Environment.NewLine}";
                lock (_logLock) { File.AppendAllText(LogPath, line); }
            }
            catch { }
        }

        // ── Bridge v2: token + idempotência helpers ─────────────────────────

        /// <summary>Carrega o token do arquivo de config ou gera um novo (GUID).</summary>
        private static string LoadOrCreateToken()
        {
            try
            {
                if (File.Exists(_tokenPath))
                {
                    string t = File.ReadAllText(_tokenPath).Trim();
                    if (!string.IsNullOrEmpty(t)) return t;
                }
                string newToken = Guid.NewGuid().ToString("N");
                Directory.CreateDirectory(Path.GetDirectoryName(_tokenPath));
                File.WriteAllText(_tokenPath, newToken);
                FileLog($"🔑 Token gerado e salvo em {_tokenPath}");
                return newToken;
            }
            catch (Exception ex)
            {
                FileLog($"⚠️ Não consegui salvar token: {ex.Message} — usando token efêmero");
                return Guid.NewGuid().ToString("N");
            }
        }

        /// <summary>Confere o header X-Bridge-Token contra o token atual.</summary>
        private static bool IsAuthorized(HttpListenerRequest request)
        {
            if (string.IsNullOrEmpty(_bridgeToken)) return false;
            string header = request.Headers["X-Bridge-Token"];
            if (!string.IsNullOrEmpty(header) && string.Equals(header.Trim(), _bridgeToken, StringComparison.Ordinal))
                return true;
            // SSE (EventSource) não permite header customizado → aceita o token na query.
            string q = request.QueryString["token"];
            return !string.IsNullOrEmpty(q) && string.Equals(q.Trim(), _bridgeToken, StringComparison.Ordinal);
        }

        /// <summary>Se clientOrderId já foi processado, retorna a resposta original (idempotência).</summary>
        private static bool TryGetIdempotent(string clientOrderId, out string json)
        {
            json = null;
            if (string.IsNullOrEmpty(clientOrderId)) return false;
            if (_idempotency.TryGetValue(clientOrderId, out var entry) &&
                (DateTime.UtcNow - entry.CreatedAt) <= IdempotencyTtl)
            {
                json = entry.ResponseJson;
                return true;
            }
            return false;
        }

        /// <summary>Guarda a resposta de um clientOrderId processado (com eviction).</summary>
        private static void RememberIdempotent(string clientOrderId, string responseJson)
        {
            if (string.IsNullOrEmpty(clientOrderId)) return;
            lock (_idempotencyLock)
            {
                if (_idempotency.Count >= IdempotencyMaxEntries)
                {
                    var oldest = _idempotency.OrderBy(kv => kv.Value.CreatedAt).First();
                    _idempotency.TryRemove(oldest.Key, out _);
                }
                _idempotency[clientOrderId] = new IdempotentEntry
                {
                    CreatedAt = DateTime.UtcNow,
                    ResponseJson = responseJson
                };
            }
        }

        private class IdempotentEntry
        {
            public DateTime CreatedAt;
            public string ResponseJson;
        }

        // ── HTTP Server Loop ───────────────────────────────
        private void ServerLoop()
        {
            while (!_cts.IsCancellationRequested)
            {
                FileLog("ServerLoop: waiting for requests");
                try
                {
                    while (!_cts.IsCancellationRequested && _listener.IsListening)
                    {
                        var context = _listener.GetContext();
                        Task.Run(() => HandleRequest(context));
                    }
                }
                catch (HttpListenerException ex) when (ex.ErrorCode == 995)
                {
                    FileLog($"ServerLoop: listener closed (995), stopping");
                    break;
                }
                catch (HttpListenerException ex)
                {
                    FileLog($"ServerLoop HttpListenerException: {ex.Message} (code={ex.ErrorCode}) — restarting in 2s");
                }
                catch (ObjectDisposedException)
                {
                    FileLog("ServerLoop: listener disposed, stopping");
                    break;
                }
                catch (Exception ex)
                {
                    string em = $"⚠️ ServerLoop error: {ex}";
                    Log(em, StrategyLoggingLevel.Error);
                    FileLog(em);
                }

                if (!_cts.IsCancellationRequested)
                    Thread.Sleep(2000);
            }
            FileLog("ServerLoop exited");
        }

        private void HandleRequest(HttpListenerContext context)
        {
            var request = context.Request;
            var response = context.Response;

            try
            {
                // ALWAYS set CORS headers first - before any other logic
                SetCorsHeaders(response);

                response.ContentType = "application/json; charset=utf-8";

                if (request.HttpMethod == "OPTIONS")
                {
                    response.StatusCode = 204;
                    response.Close();
                    return;
                }

                // ── Bridge v2: autenticação em TODAS as rotas (sem exceção) ──
                // Inclusive /positions/close, que hoje não pede nada.
                if (!IsAuthorized(request))
                {
                    response.StatusCode = 401;
                    byte[] err = Encoding.UTF8.GetBytes(ErrorJson("invalid_token", "Token de bridge inválido ou ausente (header X-Bridge-Token).", false));
                    response.ContentLength64 = err.Length;
                    response.OutputStream.Write(err, 0, err.Length);
                    return;
                }

                string path = request.Url?.AbsolutePath?.ToLower().TrimEnd('/') ?? "";

                // [STREAM] SSE: conexão longa que empurra posições/ordens (~1.5s).
                // Tratada ANTES do switch (não escreve um JSON único e dá return).
                if (path == "/stream")
                {
                    HandleStream(response);
                    return;
                }

                // Normalize path - preserve v2 sub-rotas (open/modify/close/place/cancel).
                if (path == "/positions/open" || path == "/positions/modify" || path == "/positions/close")
                {
                    // keep as-is
                }
                else if (path.StartsWith("/positions")) path = "/positions";
                else if (path == "/orders/place" || path == "/orders/cancel" || path == "/orders/modify")
                {
                    // keep as-is
                }
                else if (path.StartsWith("/orders")) path = "/orders";
                else if (path.StartsWith("/symbols")) path = "/symbols";
                else if (path.StartsWith("/quote")) path = "/quote";
                else if (path.StartsWith("/bar")) path = "/bar";
                else if (path.StartsWith("/history")) path = "/history";
                else if (path.StartsWith("/options/underlyings")) path = "/options/underlyings";
                else if (path.StartsWith("/options/expiries")) path = "/options/expiries";
                else if (path.StartsWith("/options/chain")) path = "/options/chain";
                else if (path.StartsWith("/options/positions")) path = "/options/positions";
                else if (path.StartsWith("/status")) path = "/status";
                else if (path.StartsWith("/accounts")) path = "/accounts";
                else if (path.StartsWith("/trades")) path = "/trades";
                else if (path.StartsWith("/health")) path = "/health";

                // Silently ignore common scanner/bot paths (no log, no 404)
                if (path == "/auth" || path == "/robots.txt" || path == "/.env" ||
                    path == "/favicon.ico" || path == "/wp-admin" || path == "/xmlrpc.php" ||
                    path == "/administrator" || path == "/.git/config" || path == "/aws.yml")
                {
                    response.StatusCode = 204;
                    response.Close();
                    return;
                }

                string json;

                switch (path)
                {
                    case "/status":
                        json = BuildStatusJson(Port);
                        break;
                    case "/accounts":
                        json = BuildAccountsJson();
                        break;
                    case "/trades":
                        json = BuildTradesJson(request.QueryString);
                        break;
                    case "/positions/close":
                        json = HandleClosePosition(request);
                        break;
                    case "/positions/open":
                        json = HandleOpenPosition(request);
                        break;
                    case "/positions/modify":
                        json = HandleModifyPosition(request);
                        break;
                    case "/orders/place":
                        json = HandlePlaceOrder(request);
                        break;
                    case "/orders/modify":
                        json = HandleModifyOrder(request);
                        break;
                    case "/orders/cancel":
                        json = HandleCancelOrder(request);
                        break;
                    case "/positions":
                        json = BuildPositionsJson();
                        break;
                    case "/orders":
                        json = BuildOrdersJson();
                        break;
                    case "/symbols":
                        json = BuildSymbolsJson(request.QueryString["q"]);
                        break;
                    case "/quote":
                        json = BuildQuoteJson(request.QueryString["symbol"]);
                        break;
                    case "/bar":
                        json = BuildBarJson(request.QueryString["symbol"], request.QueryString["period"], request.QueryString["limit"]);
                        break;
                    case "/history":
                        json = BuildHistoryJson(request.QueryString["symbol"], request.QueryString["period"], request.QueryString["limit"]);
                        break;
                    case "/options/underlyings":
                        json = BuildOptionUnderlyingsJson();
                        break;
                    case "/options/expiries":
                        json = BuildOptionExpiriesJson(request.QueryString["underlying"]);
                        break;
                    case "/options/chain":
                        json = BuildOptionChainJson(request.QueryString["underlying"], request.QueryString["expiry"], request.QueryString["depth"]);
                        break;
                    case "/options/positions":
                        json = BuildOptionPositionsJson();
                        break;
                    case "/health":
                        json = BuildHealthJson();
                        break;
                    default:
                        Log($"⚠️ 404 Not Found: {path}", StrategyLoggingLevel.Trading);
                        response.StatusCode = 404;
                        json = JsonSerializer.Serialize(new { error = "Unknown endpoint", endpoints = EndpointsList }, JsonOptions);
                        break;
                }

                byte[] buffer = Encoding.UTF8.GetBytes(json);
                response.ContentLength64 = buffer.Length;
                response.OutputStream.Write(buffer, 0, buffer.Length);
            }
            catch (Exception ex)
            {
                string em = $"❌ Request handling error: {ex}";
                Log(em, StrategyLoggingLevel.Error);
                FileLog(em);
                try
                {
                    SetCorsHeaders(response);
                    response.StatusCode = 500;
                    byte[] err = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { error = ex.Message }, JsonOptions));
                    response.ContentLength64 = err.Length;
                    response.ContentType = "application/json; charset=utf-8";
                    response.OutputStream.Write(err, 0, err.Length);
                }
                catch { }
            }
            finally
            {
                try { response.Close(); } catch { }
            }
        }

        private static void SetCorsHeaders(HttpListenerResponse response)
        {
            response.Headers.Add("Access-Control-Allow-Origin", "*");
            response.Headers.Add("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
            response.Headers.Add("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Bridge-Token");
            response.Headers.Add("Access-Control-Max-Age", "86400");
            // 04-BRIDGE_V2_SPEC.md: removemos Access-Control-Allow-Private-Network.
            // Esse header opt-in permitia que uma página pública acessasse o bridge
            // na rede privada — reintroduzir só depois do token, se necessário.
        }

        // ── [STREAM] SSE: empurra posições/ordens enquanto o cliente estiver conectado ──
        private void HandleStream(HttpListenerResponse response)
        {
            response.StatusCode = 200;
            response.ContentType = "text/event-stream; charset=utf-8";
            response.Headers.Add("Cache-Control", "no-cache");
            response.Headers.Add("X-Accel-Buffering", "no");
            response.SendChunked = true;
            var writer = new StreamWriter(response.OutputStream, new UTF8Encoding(false));
            try
            {
                writer.Write("retry: 3000\n\n");
                writer.Flush();
                while (!_cts.IsCancellationRequested)
                {
                    writer.Write("data: " + BuildStreamPayload() + "\n\n");
                    writer.Flush();
                    Thread.Sleep(1500);
                }
            }
            catch { /* cliente desconectou (normal) */ }
            finally { try { writer.Dispose(); } catch { } }
        }

        private static string BuildStreamPayload()
        {
            try
            {
                using var pDoc = JsonDocument.Parse(BuildPositionsJson());
                using var oDoc = JsonDocument.Parse(BuildOrdersJson());
                var obj = new
                {
                    positions = pDoc.RootElement.GetProperty("positions"),
                    orders = oDoc.RootElement.GetProperty("orders"),
                    timestamp = DateTime.UtcNow.ToString("O")
                };
                return JsonSerializer.Serialize(obj, JsonOptions);
            }
            catch
            {
                return "{\"positions\":[],\"orders\":[],\"timestamp\":\"" + DateTime.UtcNow.ToString("O") + "\"}";
            }
        }

        private static string HandleClosePosition(HttpListenerRequest request)
        {
            if (request.HttpMethod != "POST")
                return ErrorJson("method_not_allowed", "Use POST.", false);

            var closeRequest = ReadJson<ClosePositionRequest>(request);
            if (closeRequest == null || string.IsNullOrEmpty(closeRequest.Id))
                return ErrorJson("position_not_found", "Missing required field: id", false);
            if (TryGetIdempotent(closeRequest.ClientOrderId, out string cached)) return cached;

            try
            {
                var position = Core.Instance.Positions.FirstOrDefault(p => p.Id == closeRequest.Id);
                if (position == null)
                    return ErrorJson("position_not_found", $"Position not found: {closeRequest.Id}", false);

                var result = position.Close();
                if (!IsSuccess(result))
                    return ErrorJson("unknown", result?.Message ?? "Falha ao fechar posição", true);

                string successMsg = $"Position {closeRequest.Id} closed successfully";
                FileLog($"[CLOSE] {successMsg}");
                string resp = JsonSerializer.Serialize(new { success = true, platformPositionId = closeRequest.Id, message = successMsg }, JsonOptions);
                RememberIdempotent(closeRequest.ClientOrderId, resp);
                return resp;
            }
            catch (Exception ex)
            {
                FileLog($"[CLOSE] Error: {ex.Message}");
                return ErrorJson("quantower_disconnected", ex.Message, true);
            }
        }

        // ── Bridge v2: /positions/open ──────────────────────────────────────
        private static string HandleOpenPosition(HttpListenerRequest request)
        {
            if (request.HttpMethod != "POST")
                return ErrorJson("method_not_allowed", "Use POST.", false);

            var req = ReadJson<OpenPositionRequest>(request);
            if (req == null || string.IsNullOrEmpty(req.AccountId) || string.IsNullOrEmpty(req.Symbol) || req.Qty <= 0)
                return ErrorJson("invalid_request", "Missing required field: accountId, symbol, side, qty, clientOrderId", false);
            if (TryGetIdempotent(req.ClientOrderId, out string cached)) return cached;

            try
            {
                var account = Core.Instance.Accounts.FirstOrDefault(a => a.Id == req.AccountId);
                if (account == null) return ErrorJson("position_not_found", $"Account not found: {req.AccountId}", false);
                var symbol = Core.Instance.Symbols.FirstOrDefault(s => s.Name == req.Symbol);
                if (symbol == null) return ErrorJson("symbol_closed", $"Symbol not found: {req.Symbol}", false);
                var side = string.Equals(req.Side, "sell", StringComparison.OrdinalIgnoreCase) ? Side.Sell : Side.Buy;

                var orderParams = new PlaceOrderRequestParameters
                {
                    Account = account,
                    Symbol = symbol,
                    Side = side,
                    Quantity = req.Qty,
                    TimeInForce = TimeInForce.Day,
                    OrderTypeId = OrderType.Market,
                    StopLoss = req.Sl.HasValue ? SlTpHolder.CreateSL(req.Sl.Value, PriceMeasurement.Absolute) : null,
                    TakeProfit = req.Tp.HasValue ? SlTpHolder.CreateTP(req.Tp.Value, PriceMeasurement.Absolute) : null
                };
                var result = Core.Instance.PlaceOrder(orderParams);
                if (!IsSuccess(result))
                    return ErrorJson("unknown", result?.Message ?? "Falha ao abrir posição", true);

                string positionId = req.ClientOrderId;
                string resp = JsonSerializer.Serialize(new { success = true, platformPositionId = positionId, filledPrice = symbol.Ask, filledQty = req.Qty }, JsonOptions);
                RememberIdempotent(req.ClientOrderId, resp);
                FileLog($"[OPEN] {req.Symbol} {side} {req.Qty} @ {account.Id} sl={req.Sl} tp={req.Tp}");
                return resp;
            }
            catch (Exception ex)
            {
                FileLog($"[OPEN] Error: {ex.Message}");
                return ErrorJson("quantower_disconnected", ex.Message, true);
            }
        }

        // ── Bridge v2: /positions/modify (SL/TP) ────────────────────────────
        private static string HandleModifyPosition(HttpListenerRequest request)
        {
            if (request.HttpMethod != "POST")
                return ErrorJson("method_not_allowed", "Use POST.", false);

            var req = ReadJson<ModifyPositionRequest>(request);
            if (req == null || string.IsNullOrEmpty(req.PlatformPositionId))
                return ErrorJson("position_not_found", "Missing required field: platformPositionId", false);
            if (TryGetIdempotent(req.ClientOrderId, out string cached)) return cached;

            try
            {
                var position = Core.Instance.Positions.FirstOrDefault(p => p.Id == req.PlatformPositionId);
                if (position == null)
                    return ErrorJson("position_not_found", $"Position not found: {req.PlatformPositionId}", false);

                string slOrderId = position.StopLoss?.Id;
                string tpOrderId = position.TakeProfit?.Id;

                if (req.Sl.HasValue)
                {
                    if (position.StopLoss != null)
                    {
                        var res = Core.Instance.ModifyOrder(position.StopLoss, price: req.Sl.Value);
                        if (!IsSuccess(res)) return ErrorJson("unknown", res?.Message ?? "Falha ao modificar SL", true);
                        slOrderId = position.StopLoss.Id;
                    }
                    else
                    {
                        // [PATCH A] A posição não tinha SL: o Quantower não expõe setter de
                        // SL/TP em Position, então criamos uma ordem Stop de fechamento
                        // (lado oposto, quantidade da posição) que atua como Stop Loss.
                        var res = Core.Instance.PlaceOrder(new PlaceOrderRequestParameters
                        {
                            Account = position.Account,
                            Symbol = position.Symbol,
                            Side = position.Side == Side.Buy ? Side.Sell : Side.Buy,
                            Quantity = position.Quantity,
                            OrderTypeId = OrderType.Stop,
                            TriggerPrice = req.Sl.Value,
                            TimeInForce = TimeInForce.GTC
                        });
                        if (!IsSuccess(res)) return ErrorJson("unknown", res?.Message ?? "Falha ao criar SL", true);
                        slOrderId = res.OrderId;
                    }
                }
                if (req.Tp.HasValue)
                {
                    if (position.TakeProfit != null)
                    {
                        var res = Core.Instance.ModifyOrder(position.TakeProfit, price: req.Tp.Value);
                        if (!IsSuccess(res)) return ErrorJson("unknown", res?.Message ?? "Falha ao modificar TP", true);
                        tpOrderId = position.TakeProfit.Id;
                    }
                    else
                    {
                        // [PATCH A] Idem SL: cria ordem Limit de fechamento como Take Profit.
                        var res = Core.Instance.PlaceOrder(new PlaceOrderRequestParameters
                        {
                            Account = position.Account,
                            Symbol = position.Symbol,
                            Side = position.Side == Side.Buy ? Side.Sell : Side.Buy,
                            Quantity = position.Quantity,
                            OrderTypeId = OrderType.Limit,
                            Price = req.Tp.Value,
                            TimeInForce = TimeInForce.GTC
                        });
                        if (!IsSuccess(res)) return ErrorJson("unknown", res?.Message ?? "Falha ao criar TP", true);
                        tpOrderId = res.OrderId;
                    }
                }

                // Relê a posição: o Quantower pode preencher os IDs um instante depois.
                try
                {
                    var live = Core.Instance.Positions.FirstOrDefault(p => p.Id == position.Id);
                    if (live?.StopLoss != null) slOrderId = live.StopLoss.Id;
                    if (live?.TakeProfit != null) tpOrderId = live.TakeProfit.Id;
                }
                catch { }
                if (!string.IsNullOrEmpty(slOrderId) && !string.IsNullOrEmpty(tpOrderId))
                    OcoStore.Register(position.Id, slOrderId, tpOrderId);

                string resp = JsonSerializer.Serialize(new { success = true, platformPositionId = req.PlatformPositionId }, JsonOptions);
                RememberIdempotent(req.ClientOrderId, resp);
                FileLog($"[MODIFY] {req.PlatformPositionId} sl={req.Sl} tp={req.Tp}");
                return resp;
            }
            catch (Exception ex)
            {
                FileLog($"[MODIFY] Error: {ex.Message}");
                return ErrorJson("quantower_disconnected", ex.Message, true);
            }
        }

        // ── Bridge v2: /orders/place (limit/stop) ───────────────────────────
        private static string HandlePlaceOrder(HttpListenerRequest request)
        {
            if (request.HttpMethod != "POST")
                return ErrorJson("method_not_allowed", "Use POST.", false);

            var req = ReadJson<PlaceOrderRequest>(request);
            if (req == null || string.IsNullOrEmpty(req.AccountId) || string.IsNullOrEmpty(req.Symbol) || req.Qty <= 0)
                return ErrorJson("invalid_request", "Missing required field: accountId, symbol, side, qty, type, price, clientOrderId", false);
            if (TryGetIdempotent(req.ClientOrderId, out string cached)) return cached;

            try
            {
                var account = Core.Instance.Accounts.FirstOrDefault(a => a.Id == req.AccountId);
                if (account == null) return ErrorJson("position_not_found", $"Account not found: {req.AccountId}", false);
                var symbol = Core.Instance.Symbols.FirstOrDefault(s => s.Name == req.Symbol);
                if (symbol == null) return ErrorJson("symbol_closed", $"Symbol not found: {req.Symbol}", false);
                var side = string.Equals(req.Side, "sell", StringComparison.OrdinalIgnoreCase) ? Side.Sell : Side.Buy;
                bool isLimit = string.Equals(req.Type, "limit", StringComparison.OrdinalIgnoreCase);

                // Bracket de ordem PENDENTE: o Quantower trata o SL/TP como offset em TICKS
                // relativo ao preço da ordem (é o que o próprio gráfico envia: "Stop loss: 50 ticks").
                // Mandar preço ABSOLUTO aqui faz o holder virar "-1 tick" (SL a 1 tick da entrada,
                // às vezes no lado errado). Convertemos o preço absoluto do app para ticks.
                SlTpHolder slHolder = null;
                SlTpHolder tpHolder = null;
                if (req.Sl.HasValue || req.Tp.HasValue)
                {
                    double tick = 0;
                    try { tick = symbol.TickSize; } catch { }
                    if (!(tick > 0) || double.IsNaN(tick) || double.IsInfinity(tick))
                        return ErrorJson("invalid_request", "Symbol sem tick size: não é possível anexar SL/TP a uma ordem pendente.", false);

                    if (req.Sl.HasValue)
                    {
                        double dist = req.Sl.Value - req.Price;
                        if ((side == Side.Buy && dist >= 0) || (side == Side.Sell && dist <= 0))
                            return ErrorJson("invalid_request", $"SL {req.Sl.Value} está do lado errado do preço da ordem ({req.Price}).", false);
                        slHolder = SlTpHolder.CreateSL(Math.Round(Math.Abs(dist) / tick, 4), PriceMeasurement.Offset);
                    }
                    if (req.Tp.HasValue)
                    {
                        double dist = req.Tp.Value - req.Price;
                        if ((side == Side.Buy && dist <= 0) || (side == Side.Sell && dist >= 0))
                            return ErrorJson("invalid_request", $"TP {req.Tp.Value} está do lado errado do preço da ordem ({req.Price}).", false);
                        tpHolder = SlTpHolder.CreateTP(Math.Round(Math.Abs(dist) / tick, 4), PriceMeasurement.Offset);
                    }
                }

                var orderParams = new PlaceOrderRequestParameters
                {
                    Account = account,
                    Symbol = symbol,
                    Side = side,
                    Quantity = req.Qty,
                    TimeInForce = TimeInForce.Day,
                    OrderTypeId = isLimit ? OrderType.Limit : OrderType.Stop,
                    Price = isLimit ? req.Price : -1,
                    TriggerPrice = isLimit ? -1 : req.Price,
                    StopLoss = slHolder,
                    TakeProfit = tpHolder
                };
                var result = Core.Instance.PlaceOrder(orderParams);
                if (!IsSuccess(result))
                    return ErrorJson("unknown", result?.Message ?? "Falha ao colocar ordem", true);

                string resp = JsonSerializer.Serialize(new { success = true, platformOrderId = req.ClientOrderId }, JsonOptions);
                RememberIdempotent(req.ClientOrderId, resp);
                FileLog($"[ORDERS/PLACE] {req.Symbol} {side} {req.Qty} type={req.Type} price={req.Price} sl={req.Sl} tp={req.Tp}");
                return resp;
            }
            catch (Exception ex)
            {
                FileLog($"[ORDERS/PLACE] Error: {ex.Message}");
                return ErrorJson("quantower_disconnected", ex.Message, true);
            }
        }

        // ── Bridge v2: /orders/modify (preço e/ou SL/TP da ordem pendente) ───
        private static string HandleModifyOrder(HttpListenerRequest request)
        {
            if (request.HttpMethod != "POST")
                return ErrorJson("method_not_allowed", "Use POST.", false);

            var req = ReadJson<ModifyOrderRequest>(request);
            if (req == null || string.IsNullOrEmpty(req.PlatformOrderId))
                return ErrorJson("order_not_found", "Missing required field: platformOrderId", false);
            if (TryGetIdempotent(req.ClientOrderId, out string cached)) return cached;

            try
            {
                var order = Core.Instance.Orders.FirstOrDefault(o => o.Id == req.PlatformOrderId);
                if (order == null)
                    return ErrorJson("order_not_found", $"Order not found: {req.PlatformOrderId}", false);

                var symbol = order.Symbol;
                double tick = 0;
                try { tick = symbol?.TickSize ?? 0; } catch { }
                bool isBuy = order.Side == Side.Buy;
                double basePrice = req.TriggerPrice ?? req.Price
                    ?? (order.Price > 0 ? order.Price : order.TriggerPrice);

                var orderParams = new ModifyOrderRequestParameters(order);
                orderParams.OrderId = order.Id;
                if (req.Quantity.HasValue) orderParams.Quantity = req.Quantity.Value;
                if (req.Price.HasValue) orderParams.Price = req.Price.Value;
                if (req.TriggerPrice.HasValue) orderParams.TriggerPrice = req.TriggerPrice.Value;

                if (req.Sl.HasValue || req.Tp.HasValue)
                {
                    if (!(tick > 0) || double.IsNaN(tick) || double.IsInfinity(tick))
                        return ErrorJson("invalid_request", "Symbol sem tick size: não é possível anexar SL/TP a uma ordem pendente.", false);

                    if (req.Sl.HasValue)
                    {
                        double dist = req.Sl.Value - basePrice;
                        if ((isBuy && dist >= 0) || (!isBuy && dist <= 0))
                            return ErrorJson("invalid_request", $"SL {req.Sl.Value} está do lado errado do preço da ordem ({basePrice}).", false);
                        orderParams.StopLoss = SlTpHolder.CreateSL(Math.Round(Math.Abs(dist) / tick, 4), PriceMeasurement.Offset);
                    }
                    if (req.Tp.HasValue)
                    {
                        double dist = req.Tp.Value - basePrice;
                        if ((isBuy && dist <= 0) || (!isBuy && dist >= 0))
                            return ErrorJson("invalid_request", $"TP {req.Tp.Value} está do lado errado do preço da ordem ({basePrice}).", false);
                        orderParams.TakeProfit = SlTpHolder.CreateTP(Math.Round(Math.Abs(dist) / tick, 4), PriceMeasurement.Offset);
                    }
                }

                var result = Core.Instance.ModifyOrder(orderParams);
                if (!IsSuccess(result))
                    return ErrorJson("unknown", result?.Message ?? "Falha ao modificar ordem", true);

                string resp = JsonSerializer.Serialize(new { success = true, platformOrderId = order.Id }, JsonOptions);
                RememberIdempotent(req.ClientOrderId, resp);
                FileLog($"[ORDERS/MODIFY] {order.Id} price={req.Price} trigger={req.TriggerPrice} sl={req.Sl} tp={req.Tp} qty={req.Quantity}");
                return resp;
            }
            catch (Exception ex)
            {
                FileLog($"[ORDERS/MODIFY] Error: {ex.Message}");
                return ErrorJson("quantower_disconnected", ex.Message, true);
            }
        }

        // ── Bridge v2: /orders/cancel ───────────────────────────────────────
        private static string HandleCancelOrder(HttpListenerRequest request)
        {
            if (request.HttpMethod != "POST")
                return ErrorJson("method_not_allowed", "Use POST.", false);

            var req = ReadJson<CancelOrderRequest>(request);
            if (req == null || string.IsNullOrEmpty(req.PlatformOrderId))
                return ErrorJson("order_not_found", "Missing required field: platformOrderId", false);
            if (TryGetIdempotent(req.ClientOrderId, out string cached)) return cached;

            try
            {
                var order = Core.Instance.Orders.FirstOrDefault(o => o.Id == req.PlatformOrderId);
                if (order == null)
                    return ErrorJson("order_not_found", $"Order not found: {req.PlatformOrderId}", false);

                var result = order.Cancel();
                if (!IsSuccess(result))
                    return ErrorJson("unknown", result?.Message ?? "Falha ao cancelar ordem", true);

                string resp = JsonSerializer.Serialize(new { success = true }, JsonOptions);
                RememberIdempotent(req.ClientOrderId, resp);
                FileLog($"[ORDERS/CANCEL] {req.PlatformOrderId}");
                return resp;
            }
            catch (Exception ex)
            {
                FileLog($"[ORDERS/CANCEL] Error: {ex.Message}");
                return ErrorJson("quantower_disconnected", ex.Message, true);
            }
        }

        // ── Helpers de contrato de erro / JSON ──────────────────────────────
        private static bool IsSuccess(TradingOperationResult result)
        {
            return result != null &&
                string.Equals(result.Status.ToString(), "Success", StringComparison.OrdinalIgnoreCase);
        }

        private static string ErrorJson(string code, string message, bool retryable)
        {
            return JsonSerializer.Serialize(new
            {
                success = false,
                error = new { code, message, retryable }
            }, JsonOptions);
        }

        private static T ReadJson<T>(HttpListenerRequest request) where T : class
        {
            string body;
            using (var reader = new StreamReader(request.InputStream, request.ContentEncoding))
            {
                body = reader.ReadToEnd();
            }
            if (string.IsNullOrWhiteSpace(body)) return null;
            return JsonSerializer.Deserialize<T>(body, JsonOptions);
        }

        // ── Request DTOs (v2) ───────────────────────────────────────────────
        private class ClosePositionRequest
        {
            public string Id { get; set; }
            public string ClientOrderId { get; set; }
        }

        private class OpenPositionRequest
        {
            public string AccountId { get; set; }
            public string Symbol { get; set; }
            public string Side { get; set; }
            public double Qty { get; set; }
            public double? Sl { get; set; }
            public double? Tp { get; set; }
            public string Note { get; set; }
            public string ClientOrderId { get; set; }
        }

        private class ModifyPositionRequest
        {
            public string PlatformPositionId { get; set; }
            public double? Sl { get; set; }
            public double? Tp { get; set; }
            public string ClientOrderId { get; set; }
        }

        private class PlaceOrderRequest
        {
            public string AccountId { get; set; }
            public string Symbol { get; set; }
            public string Side { get; set; }
            public double Qty { get; set; }
            public string Type { get; set; }
            public double Price { get; set; }
            public double? Sl { get; set; }
            public double? Tp { get; set; }
            public string ClientOrderId { get; set; }
        }

        private class ModifyOrderRequest
        {
            public string PlatformOrderId { get; set; }
            public double? Quantity { get; set; }
            public double? Price { get; set; }
            public double? TriggerPrice { get; set; }
            public double? Sl { get; set; }
            public double? Tp { get; set; }
            public string ClientOrderId { get; set; }
        }

        private class CancelOrderRequest
        {
            public string PlatformOrderId { get; set; }
            public string ClientOrderId { get; set; }
        }

        // ── JSON Builders (using System.Text.Json) ───────────

        private static string BuildStatusJson(int port)
        {
            var connections = Core.Instance.Connections.Connected
                .Select(c => new { id = c.Id, name = c.Name })
                .ToArray();

            var tradesCount = Core.Instance.GetTrades(new TradesHistoryRequestParameters()).Count;

            var status = new
            {
                online = true,
                version = BridgeVersion,
                build = BuildIdentifier,
                platform = "quantower",
                port,
                timestamp = DateTime.UtcNow.ToString("O"),
                connectionsCount = connections.Length,
                connections,
                accountsCount = Core.Instance.Accounts.Length,
                positionsCount = Core.Instance.Positions.Length,
                tradesCount
            };

            return JsonSerializer.Serialize(status, JsonOptions);
        }

        // ── Bridge v2: versão + build para o handshake do cliente ───────────
        // 2.1.0: contractSize (valor do ponto) no /trades; SL/TP persistidos em disco.
        // 2.1.1: fee das ENTRADAS passa a ser contabilizada (antes ficava 0 e o netPnL
        //        ignorava metade das taxas — saldo da conta divergia da soma dos trades).
        // 2.1.3: /history (candles p/ gráfico); SL/TP de ordem pendente viram offset em
        //        TICKS (Absolute virava "-1 tick"); /positions lê o nível do stop em
        //        TriggerPrice (Price costuma ser 0/-1).
        // 2.1.4: /quote (cotação O(1) pra o candle em formação acompanhar o mercado) e
        //        tickSize em /quote, /positions, /orders e /symbols — o gráfico passa a
        //        mostrar SL/TP em TICKS + dinheiro e encaixar os níveis no tick real.
        // 2.1.5: /history manda `ticks` por candle + `volumeType`/`symbolType`; /quote manda
        //        `volumeType`/`symbolType`. O app detecta TICK VOLUME (forex/CFD/índice/
        //        metal) pelo próprio dado e pinta a VWAP de neon — sem depender do nome.
        // 2.1.6: candles com `TimeLeft` (início) e `GetHistory` SEM `toTime` (tempo real:
        //        inclui o candle em formação) + `/bar` (3 candles, poll de 250–800ms) pro
        //        gráfico ter WICK EXATA do agregador da plataforma, não amostra de preço.
        // 2.1.7: banner de versão/build no log (plataforma + arquivo) e `build` estável em
        //        /status e /health, derivado da DATA DO .dll compilado — pra conferir no VS
        //        se a DLL nova entrou.
        private const string BridgeVersion = "2.1.7";

        // `build` = versão + data do ARQUIVO .dll. Estável (não muda a cada request) e serve
        // de prova de qual binário está rodando. Sem a DLL acessível, cai no horário de carga.
        private static readonly string BuildIdentifier = ResolveBuildIdentifier();

        private static string ResolveBuildIdentifier()
        {
            try
            {
                var asm = System.Reflection.Assembly.GetExecutingAssembly();
                string loc = "";
                try { loc = asm.Location; } catch { }
                if (!string.IsNullOrEmpty(loc) && File.Exists(loc))
                    return $"{BridgeVersion}-{File.GetLastWriteTime(loc):yyyyMMddHHmm}";
            }
            catch { }
            return $"{BridgeVersion}-{DateTime.UtcNow:yyyyMMddHHmm}";
        }

        /// <summary>Caminho + data + versão do assembly carregado (prova da DLL em uso).</summary>
        private static string AssemblyBanner()
        {
            try
            {
                var asm = System.Reflection.Assembly.GetExecutingAssembly();
                string loc = "";
                string when = "?";
                string ver = "?";
                try { loc = asm.Location; } catch { }
                try { if (!string.IsNullOrEmpty(loc) && File.Exists(loc)) when = File.GetLastWriteTime(loc).ToString("yyyy-MM-dd HH:mm:ss"); } catch { }
                try { ver = asm.GetName().Version?.ToString() ?? "?"; } catch { }
                return $"dll: {loc} · assembly v{ver} · arquivo de {when}";
            }
            catch { return "dll: (indisponível)"; }
        }

        /// <summary>
        /// Banner de versão no log do Quantower (painel de logs) e no arquivo. Use isto pra
        /// saber, depois de compilar no Visual Studio, qual build o Quantower carregou.
        /// </summary>
        private void LogBridgeBanner(string when)
        {
            string head = $"🧩 QuantowerBridge v{BridgeVersion} · build {BuildIdentifier} · {when}";
            FileLog(new string('=', 72));
            FileLog(head);
            FileLog($"   {AssemblyBanner()}");
            FileLog($"   rotas: {string.Join(", ", EndpointsList)}");
            FileLog($"   log: {LogPath}");
            FileLog(new string('=', 72));
            try { Log(head, StrategyLoggingLevel.Trading); } catch { /* sem log da plataforma */ }
        }

        private static string BuildHealthJson()
        {
            return JsonSerializer.Serialize(new
            {
                status = "ok",
                timestamp = DateTime.UtcNow.ToString("O"),
                version = BridgeVersion,
                build = BuildIdentifier
            }, JsonOptions);
        }

        private static string BuildAccountsJson()
        {
            var accounts = new List<object>();

            foreach (Account acc in Core.Instance.Accounts)
            {
                string connName = "";
                try
                {
                    var conn = Core.Instance.Connections.Connected
                        .FirstOrDefault(c => c.Id == acc.ConnectionId);
                    connName = conn?.Name ?? "";
                }
                catch { }

                accounts.Add(new
                {
                    id = acc.Id,
                    name = acc.Name,
                    balance = acc.Balance,
                    currency = acc.AccountCurrency?.Name ?? "USD",
                    connectionId = acc.ConnectionId,
                    connectionName = connName
                });
            }

            var result = new
            {
                accounts,
                count = accounts.Count,
                timestamp = DateTime.UtcNow.ToString("O")
            };

            return JsonSerializer.Serialize(result, JsonOptions);
        }

        // ═══════════════════════════════════════════════════════════════
        // /trades — usa TradeReconstructor (definido fora desta classe)
        // ═══════════════════════════════════════════════════════════════

        private static string BuildTradesJson(System.Collections.Specialized.NameValueCollection query)
        {
            DateTime? fromDate = null;
            DateTime? toDate = null;

            if (!string.IsNullOrEmpty(query["from"]))
                if (DateTime.TryParse(query["from"], out DateTime f)) fromDate = f;

            if (!string.IsNullOrEmpty(query["to"]))
                if (DateTime.TryParse(query["to"], out DateTime t)) toDate = t;

            DateTime from = fromDate ?? DateTime.UtcNow.AddDays(-30);
            DateTime to = toDate ?? DateTime.UtcNow;

            var allFills = Core.Instance.GetTrades(new TradesHistoryRequestParameters { From = from, To = to })
                .Where(t => !string.IsNullOrEmpty(t.PositionId))
                .OrderBy(t => t.DateTime)
                .ThenBy(t => t.OrderId)
                .ThenBy(t => t.Id)
                .ToList();

            // TradingDay calculado 1x por fill + agrupamento por AccountId + Symbol (sem TradingDay)
            var fillsWithDay = allFills.Select(f => new
            {
                Fill = f,
                TradingDay = TradeHelpers.GetTradingDay(f)
            }).ToList();

            var groups = fillsWithDay
                .GroupBy(x => new
                {
                    AccountId = x.Fill.Account?.Id ?? "",
                    Symbol = x.Fill.Symbol?.Name ?? ""
                });

            var allTrades = new List<TradeDto>();

            foreach (var group in groups)
            {
                var fillsWithDayInGroup = group
                    .OrderBy(x => x.Fill.DateTime)
                    .ThenBy(x => x.Fill.OrderId)
                    .ThenBy(x => x.Fill.Id)
                    .Select(x => (Fill: x.Fill, TradingDay: x.TradingDay))
                    .ToList();

                var trades = TradeReconstructor.ReconstructTrades(fillsWithDayInGroup);
                allTrades.AddRange(trades);
            }

            // Fills "externos" (trade aberto/fechado com o Quantower desligado) chegam do
            // histórico do broker SEM `GrossPnl` (0). Reconstrói o PnL em dinheiro antes de
            // serializar, senão o app grava resultado ≈ só a fee → mismatch saldo × trades.
            RepairMissingGross(allTrades);

            var jsonTrades = allTrades.Select(t => new
            {
                id = t.Id,
                symbol = t.Symbol,
                side = t.Side,
                quantity = t.Quantity,
                entryPrice = t.EntryPrice,
                exitPrice = t.ExitPrice,
                entryDateTime = t.EntryDateTime,
                exitDateTime = t.ExitDateTime,
                tradingDay = t.TradingDay,
                grossPnl = t.GrossPnL,
                calculatedGrossPnL = t.CalculatedGrossPnL,
                netPnl = t.NetPnL,
                // Valor do PONTO (contract size) inferido: dinheiro / pontos. O app usa
                // para o R (e como fallback de PnL). Ver ComputeContractSize.
                contractSize = ComputeContractSize(t.GrossPnL, t.CalculatedGrossPnL, t.Quantity),
                fee = t.Fee,
                swaps = t.Swaps,
                positionId = t.PositionId,
                accountId = t.AccountId,
                accountName = t.AccountName,
                connectionId = t.ConnectionId,
                connectionName = t.ConnectionName,
                platformTradeId = t.PlatformTradeId,
                entryCount = t.EntryCount,
                exitCount = t.ExitCount,
                scaleInCount = t.ScaleInCount,
                partialExitCount = t.PartialExitCount,
                fillSequence = t.FillSequence,
                averageEntry = t.AverageEntry,
                averageExit = t.AverageExit,
                risk = t.Risk,
                reward = t.Reward,
                stopPrice = t.StopPrice,
                takePrice = t.TakePrice,
                // [PATCH C] MAE/MFE em $ (excursão adversa/favorável sobre os fills).
                mae = t.Mae,
                mfe = t.Mfe,
                holdingSeconds = t.HoldingSeconds,
                maxScaleIn = t.MaxScaleIn,
                firstOrderId = t.FirstOrderId,
                lastOrderId = t.LastOrderId,
                firstTradeId = t.FirstTradeId,
                lastTradeId = t.LastTradeId
            }).ToList();

            return JsonSerializer.Serialize(new
            {
                trades = jsonTrades,
                count = jsonTrades.Count,
                timestamp = DateTime.UtcNow.ToString("O")
            }, JsonOptions);
        }

        /**
         * VALOR DO PONTO (contract size / multiplier) do contrato.
         * A API do Quantower não expõe o multiplicador direto: ele sai da razão entre o
         * PnL em DINHEIRO que a plataforma calculou (`GrossPnl`) e o PnL em PONTOS do
         * nosso cálculo (`CalculatedGrossPnL` = (avgExit-avgEntry) * qty * sinal).
         * MNQ -> 2, MES -> 5, NQ -> 20, ES -> 50. Snap no inteiro próximo (1.9998 -> 2).
         * Retorna 0 quando não dá para inferir (o app deriva do mesmo jeito).
         */
        private static decimal ComputeContractSize(decimal grossPnl, decimal calculatedGrossPnL, decimal qty)
        {
            if (qty == 0 || Math.Abs(calculatedGrossPnL) < 0.0000001m) return 0m;
            var m = Math.Abs(grossPnl / calculatedGrossPnL);
            if (m <= 0) return 0m;
            var rounded = Math.Round(m);
            return Math.Abs(m - rounded) < 0.02m ? rounded : Math.Round(m, 4);
        }

        /**
         * Reconstrói o `GrossPnL` dos trades que a plataforma devolveu com gross = 0.
         * Acontece quando o fill veio do histórico do broker (posição aberta/fechada com o
         * Quantower fechado): o broker não calcula o PnL, então `fill.GrossPnl` vem 0 e o
         * `netPnl` calculado fica ≈ só a fee. Aqui inferimos o multiplicador do contrato
         * pelos outros trades do MESMO símbolo (que têm gross válido) e aplicamos sobre o
         * PnL em PONTOS (`CalculatedGrossPnL`), refazendo `GrossPnL` e `NetPnL`.
         *
         * Não toca em breakeven real (CalculatedGrossPnL == 0) nem em trade que já tem PnL.
         * Também NÃO mexe no `NetPnL` quando não há amostra de multiplicador (fica como veio).
         */
        private static void RepairMissingGross(List<TradeDto> trades)
        {
            // 1) Multiplicador inferido por símbolo (primeira amostra válida).
            var multiplierBySymbol = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
            foreach (var t in trades)
            {
                if (t.GrossPnL == 0 || t.CalculatedGrossPnL == 0) continue;
                var m = ComputeContractSize(t.GrossPnL, t.CalculatedGrossPnL, t.Quantity);
                if (m > 0 && !multiplierBySymbol.ContainsKey(t.Symbol)) multiplierBySymbol[t.Symbol] = m;
            }

            // 2) Aplica nos trades sem gross.
            foreach (var t in trades)
            {
                if (t.GrossPnL != 0) continue;          // já tem PnL da plataforma
                if (t.CalculatedGrossPnL == 0) continue; // sem movimento de preço (breakeven real)
                if (!multiplierBySymbol.TryGetValue(t.Symbol, out var m) || m <= 0) continue;

                var repairedGross = Math.Round(t.CalculatedGrossPnL * m, 2);
                t.GrossPnL = repairedGross;
                t.NetPnL = Math.Round(repairedGross - t.Fee - t.Swaps, 2);
                QuantowerBridge.FileLog($"[REPAIR] GrossPnl ausente (fill externo): Symbol={t.Symbol} Calculated={t.CalculatedGrossPnL:F2} Mult={m} => Gross={t.GrossPnL:F2} Net={t.NetPnL:F2}");
            }
        }

        private static string BuildPositionsJson()
        {
            // [PATCH B] Atualiza o registro de SL/TP a cada leitura de /positions.
            try { PositionSlTpStore.Capture(); } catch { /* noop */ }

            var positions = new List<object>();

            foreach (Position pos in Core.Instance.Positions)
            {
                string connName = "";
                string symbol = "";
                string side = "";
                string accountId = "";
                string accountName = "";

                try
                {
                    var conn = Core.Instance.Connections.Connected
                        .FirstOrDefault(c => c.Id == pos.ConnectionId);
                    connName = conn?.Name ?? "";
                    symbol = pos.Symbol?.Name ?? "";
                    side = pos.Side.ToString();

                    if (pos.Account != null)
                    {
                        accountId = pos.Account.Id ?? "";
                        accountName = pos.Account.Name ?? "";
                    }

                    if (pos.OpenPrice == 0 || pos.OpenTime == DateTime.MinValue)
                    {
                        FileLog($"[POSITIONS] WARNING: OpenPrice={pos.OpenPrice} OpenTime={pos.OpenTime} for {pos.Id}");
                    }

                    FileLog($"[POSITIONS] {pos.Id}: accountId={accountId}, accountName={accountName}, symbol={symbol}, side={side}");
                }
                catch (Exception ex)
                {
                    FileLog($"[POSITIONS] Error for {pos.Id}: {ex.Message}");
                }

                double grossPnl = pos.GrossPnL?.Value ?? 0;
                double fee = pos.Fee?.Value ?? 0;
                double swaps = pos.Swaps?.Value ?? 0;
                // Tick do instrumento: o gráfico do app usa pra encaixar SL/TP e mostrar
                // a distância em TICKS + o dinheiro da posição (igual ao Quantower).
                double tickSize = 0;
                try { tickSize = pos.Symbol?.TickSize ?? 0; } catch { }
                // Fee/Swap sao CUSTO: no fallback subtrai em modulo (a plataforma as vezes
                // reporta valor negativo e `gross + fee` aumentava o lucro).
                double netPnl = pos.NetPnL?.Value ?? (grossPnl - Math.Abs(fee) - Math.Abs(swaps));

                positions.Add(new
                {
                    id = pos.Id,
                    symbol,
                    side,
                    quantity = pos.Quantity,
                    openPrice = pos.OpenPrice,
                    currentPrice = pos.CurrentPrice,
                    openTime = pos.OpenTime.ToString("O"),
                    grossPnl = grossPnl,
                    netPnl = netPnl,
                    fee = fee,
                    swaps = swaps,
                    accountId,
                    accountName,
                    connectionId = pos.ConnectionId ?? "",
                    connectionName = connName,
                    // SL/TP atuais (usados pela tela de posições ao vivo). Null se não houver.
                    // O stop costuma ter Price 0/-1 e o nível real em TriggerPrice.
                    sl = TradeHelpers.OrderLevel(pos.StopLoss),
                    tp = TradeHelpers.OrderLevel(pos.TakeProfit),
                    tickSize = tickSize > 0 ? tickSize : (double?)null,
                    isLive = true
                });
            }

            var result = new
            {
                positions,
                count = positions.Count,
                timestamp = DateTime.UtcNow.ToString("O")
            };

            return JsonSerializer.Serialize(result, JsonOptions);
        }

        // ── Opções (F3) ───────────────────────────────────────────────────────
        // Greegas/IV/OI vêm DIRETO do Symbol (confirmado em api.quantower.com/docs/
        // TradingPlatform.BusinessLayer.Symbol.html: IV, Delta, Gamma, Theta, Vega, Rho,
        // OpenInterest, ExpirationDate, Root, Underlier, LotSize).
        // O strike/right NÃO é derivado aqui: o bridge manda o `symbol` cru e o APP deriva
        // (parseOptionSymbol) — assim uma variação de nomenclatura se corrige no app, sem
        // recompilar o bridge. VALIDAR AO VIVO: a unidade do multiplicador (`LotSize`).
        // O nome do membro do enum `SymbolType` varia por versão do Quantower (e a doc do
        // enum está fora do ar). Por isso NÃO referenciamos `SymbolType.Option` — comparamos
        // o TEXTO do enum ("Option"/"Options"/"VanillaOption"…) e, se inconclusivo, caímos num
        // heurístico por nome (contrato C/P). Assim compila em qualquer versão.
        private static bool IsOptionSymbol(Symbol s)
        {
            try
            {
                if (s == null) return false;
                var t = s.SymbolType.ToString();
                if (t.IndexOf("option", StringComparison.OrdinalIgnoreCase) >= 0) return true;
                // Fallback: derivado com vencimento + underlier E nome com padrão C/P.
                if (s.ExpirationDate == default(DateTime)) return false;
                bool hasUnderlier = !string.IsNullOrEmpty(s.Root) || !string.IsNullOrEmpty(s.UnderlierId) || s.Underlier != null;
                if (!hasUnderlier) return false;
                var name = (s.Name ?? "").ToUpperInvariant();
                return System.Text.RegularExpressions.Regex.IsMatch(name, @"\d\s*[CP]\b|\b[CP]\s*\d");
            }
            catch { return false; }
        }

        private static double? SafeD(double v)
        {
            if (double.IsNaN(v) || double.IsInfinity(v)) return null;
            if (v == double.MinValue) return null; // Utils.Const.DOUBLE_UNDEFINED
            return v;
        }

        private static string OptionUnderlyingOf(Symbol s)
        {
            if (s == null) return "";
            if (!string.IsNullOrEmpty(s.Root)) return s.Root;
            if (!string.IsNullOrEmpty(s.UnderlierId)) return s.UnderlierId;
            return s.Underlier?.Name ?? "";
        }

        private static bool OptionMatchesUnderlying(Symbol s, string u)
        {
            if (string.IsNullOrEmpty(u)) return true;
            var root = OptionUnderlyingOf(s).ToUpperInvariant();
            if (root == u) return true;
            return (s.Name ?? "").ToUpperInvariant().StartsWith(u);
        }

        private static string BuildOptionUnderlyingsJson()
        {
            var map = new Dictionary<string, int>();
            try
            {
                foreach (var s in Core.Instance.Symbols)
                {
                    if (!IsOptionSymbol(s)) continue;
                    var u = OptionUnderlyingOf(s).ToUpperInvariant();
                    if (string.IsNullOrEmpty(u)) continue;
                    map[u] = (map.TryGetValue(u, out var c) ? c : 0) + 1;
                }
            }
            catch (Exception ex) { FileLog($"[OPTIONS] underlyings erro: {ex.Message}"); }
            var underlyings = map.OrderByDescending(kv => kv.Value)
                .Select(kv => new { underlying = kv.Key, count = kv.Value })
                .ToList();
            return JsonSerializer.Serialize(new { underlyings, count = underlyings.Count }, JsonOptions);
        }

        private static string BuildOptionExpiriesJson(string underlying)
        {
            string u = (underlying ?? "").Trim().ToUpperInvariant();
            var expiries = new List<object>();
            var seen = new HashSet<string>();
            try
            {
                foreach (var s in Core.Instance.Symbols)
                {
                    if (!IsOptionSymbol(s) || !OptionMatchesUnderlying(s, u)) continue;
                    var d = s.ExpirationDate;
                    if (d == default(DateTime) || d.Date < DateTime.UtcNow.Date) continue;
                    var key = d.ToString("yyyy-MM-dd");
                    if (seen.Add(key)) expiries.Add(new { expiry = key, eod = false });
                }
            }
            catch (Exception ex) { FileLog($"[OPTIONS] expiries erro: {ex.Message}"); }
            return JsonSerializer.Serialize(new { underlying = u, expiries, count = expiries.Count }, JsonOptions);
        }

        private static string BuildOptionChainJson(string underlying, string expiry, string depthStr)
        {
            string u = (underlying ?? "").Trim().ToUpperInvariant();
            int depth = int.TryParse(depthStr, out var d0) && d0 > 0 ? d0 : 15;
            DateTime? exp = null;
            if (DateTime.TryParse(expiry, CultureInfo.InvariantCulture, DateTimeStyles.None, out var pd)) exp = pd.Date;

            double spot = 0;
            try
            {
                var under = Core.Instance.Symbols.FirstOrDefault(s => (s.Name ?? "").ToUpperInvariant() == u)
                    ?? Core.Instance.Symbols.FirstOrDefault(s => !IsOptionSymbol(s) && OptionUnderlyingOf(s).ToUpperInvariant() == u);
                if (under != null) spot = under.Last;
            }
            catch { /* noop */ }

            var quotes = new List<object>();
            try
            {
                foreach (var s in Core.Instance.Symbols)
                {
                    if (!IsOptionSymbol(s) || !OptionMatchesUnderlying(s, u)) continue;
                    if (exp.HasValue && s.ExpirationDate.Date != exp.Value) continue;
                    quotes.Add(new
                    {
                        symbol = s.Name,
                        root = OptionUnderlyingOf(s),
                        expiry = s.ExpirationDate.ToString("yyyy-MM-dd"),
                        expiryTime = s.ExpirationDate.ToString("O"),
                        bid = SafeD(s.Bid),
                        ask = SafeD(s.Ask),
                        last = SafeD(s.Last),
                        iv = SafeD(s.IV),
                        oi = SafeD(s.OpenInterest),
                        volume = SafeD(s.Volume),
                        greeks = new
                        {
                            delta = SafeD(s.Delta),
                            gamma = SafeD(s.Gamma),
                            theta = SafeD(s.Theta),
                            vega = SafeD(s.Vega),
                            rho = SafeD(s.Rho)
                        },
                        multiplier = s.LotSize > 0 ? s.LotSize : 1,
                        at = DateTime.UtcNow.ToString("O")
                    });
                }
            }
            catch (Exception ex) { FileLog($"[OPTIONS] chain erro: {ex.Message}"); }

            // depth é aplicado no APP após derivar o strike do nome (aqui devolvemos a série).
            return JsonSerializer.Serialize(new
            {
                underlying = u,
                expiry = exp?.ToString("yyyy-MM-dd") ?? (expiry ?? ""),
                spot,
                quotes,
                count = quotes.Count,
                timestamp = DateTime.UtcNow.ToString("O")
            }, JsonOptions);
        }

        private static string BuildOptionPositionsJson()
        {
            var positions = new List<object>();
            try
            {
                foreach (Position pos in Core.Instance.Positions)
                {
                    var s = pos.Symbol;
                    if (!IsOptionSymbol(s)) continue;
                    bool isBuy = string.Equals(pos.Side.ToString(), "Buy", StringComparison.OrdinalIgnoreCase);
                    positions.Add(new
                    {
                        platformPositionId = pos.Id,
                        accountId = pos.Account?.Id ?? "",
                        underlying = OptionUnderlyingOf(s),
                        symbol = s.Name,
                        expiry = s.ExpirationDate.ToString("yyyy-MM-dd"),
                        expiryTime = s.ExpirationDate.ToString("O"),
                        qty = (isBuy ? 1 : -1) * pos.Quantity,
                        avgPrice = pos.OpenPrice,
                        multiplier = s.LotSize > 0 ? s.LotSize : 1,
                        iv = SafeD(s.IV),
                        greeks = new
                        {
                            delta = SafeD(s.Delta),
                            gamma = SafeD(s.Gamma),
                            theta = SafeD(s.Theta),
                            vega = SafeD(s.Vega),
                            rho = SafeD(s.Rho)
                        },
                        marketPrice = SafeD(pos.CurrentPrice),
                        unrealizedPnl = SafeD(pos.NetPnL?.Value ?? 0)
                    });
                }
            }
            catch (Exception ex) { FileLog($"[OPTIONS] positions erro: {ex.Message}"); }
            return JsonSerializer.Serialize(new { positions, count = positions.Count, timestamp = DateTime.UtcNow.ToString("O") }, JsonOptions);
        }

        // ── /symbols: lista de instrumentos para autocomplete no ticket de ordem ──
        // Só símbolos negociáveis (fora opções). `q` filtra por nome. Cap em 2000 no
        // modo "tudo" para não trafegar uma lista gigante pelo Funnel/celular.
        private static string BuildSymbolsJson(string query)
        {
            var list = new List<object>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            string q = (query ?? "").Trim().ToUpperInvariant();
            try
            {
                foreach (var s in Core.Instance.Symbols)
                {
                    if (IsOptionSymbol(s)) continue;
                    string name = s.Name ?? "";
                    if (string.IsNullOrEmpty(name)) continue;
                    if (q.Length > 0 && name.ToUpperInvariant().IndexOf(q, StringComparison.Ordinal) < 0) continue;
                    if (!seen.Add(name)) continue;
                    list.Add(new
                    {
                        symbol = name,
                        last = SafeD(s.Last),
                        bid = SafeD(s.Bid),
                        ask = SafeD(s.Ask),
                        lotSize = s.LotSize > 0 ? s.LotSize : 1,
                        tickSize = s.TickSize > 0 ? SafeD(s.TickSize) : null
                    });
                    if (q.Length == 0 && list.Count >= 2000) break;
                }
            }
            catch (Exception ex) { FileLog($"[SYMBOLS] erro: {ex.Message}"); }
            return JsonSerializer.Serialize(new { symbols = list, count = list.Count, timestamp = DateTime.UtcNow.ToString("O") }, JsonOptions);
        }

        // ── /quote: cotação de UM símbolo (barato) ─────────────────────────────
        // O gráfico de gestão pede o preço a cada ~1s pra o candle em formação acompanhar
        // o mercado. Varrer `/symbols` pra achar um nome custa caro dentro do Quantower;
        // aqui é O(1) e devolve `tickSize` (usado no SL/TP em ticks + dinheiro).
        private static string BuildQuoteJson(string symbolName)
        {
            string sym = (symbolName ?? "").Trim();
            if (sym.Length == 0)
                return ErrorJson("invalid_request", "Missing required field: symbol", false);

            try
            {
                var symbol = Core.Instance.Symbols.FirstOrDefault(s => string.Equals(s.Name, sym, StringComparison.OrdinalIgnoreCase));
                if (symbol == null)
                    return ErrorJson("symbol_not_found", $"Symbol not found: {sym}", false);

                double tick = 0;
                try { tick = symbol.TickSize; } catch { }

                return JsonSerializer.Serialize(new
                {
                    symbol = symbol.Name ?? sym,
                    last = SafeD(symbol.Last) ?? 0,
                    bid = SafeD(symbol.Bid) ?? 0,
                    ask = SafeD(symbol.Ask) ?? 0,
                    tickSize = tick > 0 ? (double?)tick : null,
                    volumeType = SafeVolumeType(symbol),
                    symbolType = SafeSymbolType(symbol),
                    timestamp = DateTime.UtcNow.ToString("O")
                }, JsonOptions);
            }
            catch (Exception ex)
            {
                FileLog($"[QUOTE] {sym}: {ex.Message}");
                return ErrorJson("quantower_disconnected", ex.Message, true);
            }
        }

        // ── Natureza do volume: Real × Tick ────────────────────────────────────
        // `Symbol.VolumeType` (enum SymbolVolumeType) responde exatamente "este feed tem
        // volume de contratos ou contagem de ticks?". Lido por REFLEXÃO de propósito: o
        // arquivo compila em qualquer build do Quantower (se o membro não existir, devolve
        // "") e não dependemos do nome dos membros do enum — devolvemos o TEXTO.
        private static string SafeVolumeType(Symbol symbol)
        {
            try
            {
                var prop = symbol?.GetType().GetProperty("VolumeType");
                var value = prop?.GetValue(symbol);
                return value?.ToString() ?? "";
            }
            catch { return ""; }
        }

        private static string SafeSymbolType(Symbol symbol)
        {
            try { return symbol?.SymbolType.ToString() ?? ""; } catch { return ""; }
        }

        // ── /history: candles para o gráfico de gerenciamento da posição ──────
        // `period` = 1m|5m|15m|30m|1h|4h|1d; `limit` = nº de candles (20..1500).
        // Usa o histórico do próprio Quantower (mesma fonte do gráfico dele).
        private static Period ParseHistoryPeriod(string text)
        {
            switch ((text ?? "").Trim().ToLowerInvariant())
            {
                case "1m": return Period.MIN1;
                case "15m": return Period.MIN15;
                case "30m": return Period.MIN30;
                case "1h": return Period.HOUR1;
                case "4h": return Period.HOUR4;
                case "1d": return Period.DAY1;
                default: return Period.MIN5;
            }
        }

        // ── Construção de candles (compartilhada por /history e /bar) ─────────
        // IMPORTANTE: `Symbol.GetHistory(period, from)` é chamado SEM `toTime`. Com o
        // limite direito (`to = UtcNow`) a plataforma devolve um intervalo FECHADO e o
        // candle EM FORMAÇÃO fica de fora — o app tinha que "inventar" o candle amostrando
        // o último preço, e as wicks saíam erradas/atrasadas. Sem `to`, o Quantower entrega
        // dados em tempo real (doc oficial), incluindo o candle aberto, com o high/low
        // agregado de TODOS os ticks.
        // `time` = `TimeLeft` (INÍCIO do candle), que é o que o lightweight-charts espera.
        private static List<object> BuildCandles(Symbol symbol, Period period, int limit, out DateTime lastLeft)
        {
            var bars = new List<object>();
            lastLeft = DateTime.MinValue;
            DateTime from = DateTime.UtcNow - TimeSpan.FromTicks(period.Duration.Ticks * (long)limit * 2L);

            try
            {
                var history = symbol.GetHistory(period, from);
                try
                {
                    if (history != null)
                    {
                        var all = new List<HistoryItemBar>();
                        foreach (var item in history)
                        {
                            if (item is HistoryItemBar b && b.TimeLeft != DateTime.MinValue) all.Add(b);
                        }
                        // A coleção do Quantower vem do mais novo pro mais antigo.
                        all.Sort((a, b) => a.TimeLeft.CompareTo(b.TimeLeft));
                        int start = Math.Max(0, all.Count - limit);
                        DateTime lastTime = DateTime.MinValue;
                        for (int i = start; i < all.Count; i++)
                        {
                            var b = all[i];
                            if (b.TimeLeft <= lastTime) continue;
                            lastTime = b.TimeLeft;
                            lastLeft = b.TimeLeft;
                            bars.Add(new
                            {
                                time = b.TimeLeft.ToString("O"),
                                open = b.Open,
                                high = b.High,
                                low = b.Low,
                                close = b.Close,
                                volume = b.Volume,
                                // Nº de ticks do candle. Se `volume == ticks`, o feed manda
                                // TICK VOLUME (forex/CFD/índice) — o app detecta sem nome.
                                ticks = b.Ticks
                            });
                        }
                    }
                }
                finally
                {
                    history?.Dispose();
                }
            }
            catch (Exception ex)
            {
                FileLog($"[BARS] {symbol?.Name} {period}: {ex.Message}");
            }
            return bars;
        }

        private static string BuildHistoryJson(string symbolName, string periodText, string limitText)
        {
            string sym = (symbolName ?? "").Trim();
            var period = ParseHistoryPeriod(periodText);
            int limit = 300;
            int.TryParse(limitText, out limit);
            if (limit < 20) limit = 20;
            if (limit > 1500) limit = 1500;

            var symbol = Core.Instance.Symbols.FirstOrDefault(s => string.Equals(s.Name, sym, StringComparison.OrdinalIgnoreCase));
            if (symbol == null)
                return ErrorJson("symbol_closed", $"Symbol not found: {sym}", false);

            DateTime lastLeft;
            var bars = BuildCandles(symbol, period, limit, out lastLeft);
            return JsonSerializer.Serialize(new
            {
                symbol = sym,
                period = (periodText ?? "5m").Trim().ToLowerInvariant(),
                count = bars.Count,
                volumeType = SafeVolumeType(symbol),
                symbolType = SafeSymbolType(symbol),
                bars,
                timestamp = DateTime.UtcNow.ToString("O")
            }, JsonOptions);
        }

        // ── /bar: candle EM FORMAÇÃO + os últimos fechados (poll curto do app) ──
        // Resposta mínima (3 candles por padrão). É o que permite o app atualizar o candle
        // atual a cada 250–800ms com o OHLC REAL da plataforma, sem baixar 300 candles por
        // poll e sem amostrar o preço (wick amostrada é wick errada).
        private static string BuildBarJson(string symbolName, string periodText, string limitText)
        {
            string sym = (symbolName ?? "").Trim();
            var period = ParseHistoryPeriod(periodText);
            int limit = 3;
            int.TryParse(limitText, out limit);
            if (limit < 1) limit = 1;
            if (limit > 20) limit = 20;

            var symbol = Core.Instance.Symbols.FirstOrDefault(s => string.Equals(s.Name, sym, StringComparison.OrdinalIgnoreCase));
            if (symbol == null)
                return ErrorJson("symbol_closed", $"Symbol not found: {sym}", false);

            DateTime lastLeft;
            var bars = BuildCandles(symbol, period, limit, out lastLeft);
            double tick = 0;
            try { tick = symbol.TickSize; } catch { }
            // `forming`: a última barra ainda não fechou → o OHLC dela é autoritativo.
            bool forming = bars.Count > 0
                && lastLeft != DateTime.MinValue
                && lastLeft + period.Duration > DateTime.UtcNow;

            return JsonSerializer.Serialize(new
            {
                symbol = sym,
                period = (periodText ?? "1m").Trim().ToLowerInvariant(),
                count = bars.Count,
                volumeType = SafeVolumeType(symbol),
                symbolType = SafeSymbolType(symbol),
                tickSize = tick > 0 ? (double?)tick : null,
                forming,
                bars,
                timestamp = DateTime.UtcNow.ToString("O")
            }, JsonOptions);
        }

        // [RECONSTRUÍDO] este método tinha sido colado cortado no meio,
        // faltando o corpo do foreach, a variável "result" e a chave de fechamento.
        private static string BuildOrdersJson()
        {
            var orders = new List<object>();

            foreach (Order order in Core.Instance.Orders)
            {
                string connName = "";
                string symbol = "";
                string side = "";
                string accountId = "";
                string accountName = "";

                try
                {
                    var conn = Core.Instance.Connections.Connected
                        .FirstOrDefault(c => c.Id == order.ConnectionId);
                    connName = conn?.Name ?? "";
                    symbol = order.Symbol?.Name ?? "";
                    side = order.Side.ToString();
                    if (order.Account != null)
                    {
                        accountId = order.Account.Id ?? "";
                        accountName = order.Account.Name ?? "";
                    }
                }
                catch { }

                double orderPrice = order.Price > 0 ? order.Price : order.TriggerPrice;
                double tick = 0;
                try { tick = order.Symbol?.TickSize ?? 0; } catch { }
                bool isBuy = string.Equals(side, "Buy", StringComparison.OrdinalIgnoreCase);

                orders.Add(new
                {
                    id = order.Id,
                    symbol,
                    side,
                    quantity = order.TotalQuantity,
                    filledQuantity = order.FilledQuantity,
                    remainingQuantity = order.RemainingQuantity,
                    // Limit/stop-limit usam Price; stop usa TriggerPrice (Price fica 0/-1).
                    price = order.Price,
                    triggerPrice = order.TriggerPrice,
                    // SL/TP pendurados na ordem (bracket/OCO) em preço absoluto.
                    sl = TradeHelpers.HolderPrice(order.StopLoss, orderPrice, isBuy, true, tick),
                    tp = TradeHelpers.HolderPrice(order.TakeProfit, orderPrice, isBuy, false, tick),
                    // Tick do instrumento (gráfico: SL/TP em ticks + dinheiro).
                    tickSize = tick > 0 ? tick : (double?)null,
                    orderTypeId = order.OrderTypeId,
                    orderType = order.OrderType.ToString(),
                    status = order.Status.ToString(),
                    positionId = order.PositionId ?? "",
                    accountId,
                    accountName,
                    connectionId = order.ConnectionId ?? "",
                    connectionName = connName
                });
            }

            var result = new
            {
                orders,
                count = orders.Count,
                timestamp = DateTime.UtcNow.ToString("O")
            };

            return JsonSerializer.Serialize(result, JsonOptions);
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // TIPOS DE RECONSTRUÇÃO DE TRADES
    // [CORRIGIDO] Movidos para fora da classe QuantowerBridge (nível de
    // namespace) para que TradeReconstructor e TradeDtoBuilder consigam
    // enxergá-los sem ambiguidade de tipo aninhado.
    // ═══════════════════════════════════════════════════════════════

    internal class FillData
    {
        public decimal Qty, Price;
        public DateTime Time;
        public decimal Fee, Swap, GrossPnL;
        public bool IsExit;
        public int Sequence;
        public string OrderId, TradeId;
    }

    internal class PositionState
    {
        public string Symbol, AccountId, AccountName, PositionId, ConnectionId, ConnectionName;
        public string Direction = "";
        public DateTime OpenTime;
        public DateTime? ExitTime;
        public DateTime TradingDay;
        public decimal NetQty = 0;

        public List<FillData> Entries = new(), Exits = new();

        // AllFills guarda a sequência cronológica completa (entries + exits
        // intercalados na ordem real de execução). Existe especificamente para
        // alimentar os futuros widgets de MAE (Maximum Adverse Excursion) e
        // MFE (Maximum Favorable Excursion) na Dashboard, que precisam do
        // histórico de fills de cada trade. Não é redundante para esse propósito:
        // Entries e Exits sozinhos perdem a ordem de intercalação entre os dois grupos.
        public List<FillData> AllFills = new();

        public int FillSequence = 0;
        public bool HasEntries => Entries.Count > 0;
        public string FirstOrderId, LastOrderId, FirstTradeId, LastTradeId;

        // [PATCH B] SL/TP capturados na abertura da posição (a Position pode não
        // existir mais quando a trade é reconstruída). Alimentam stopPrice/takePrice
        // do TradeDto para o app calcular R.
        public decimal? StopPrice, TakePrice;
    }

    // ═══════════════════════════════════════════════════════════════
    // HELPERS COMPARTILHADOS
    // [CORRIGIDO] NormalizeFee e GetTradingDay viviam dentro de TradeDtoBuilder
    // mas eram chamados de QuantowerBridge — movidos para uma classe
    // compartilhada. SHA1 renomeado para ComputeSha1Hash para não sombrear
    // System.Security.Cryptography.SHA1.
    // ═══════════════════════════════════════════════════════════════

    internal static class TradeHelpers
    {
        // [CORRIGIDO] Connection não expõe TradingHours nesta versão da API do
        // Quantower. TradingDay vira simplesmente a data calendário (UTC) do
        // fill — sem ajuste por horário de sessão. Isso é uma limitação real
        // da API disponível, não um bug: se no futuro a API expuser sessão de
        // pregão por símbolo/conexão, este é o único lugar a atualizar.
        internal static DateTime GetTradingDay(Trade fill)
        {
            return fill.DateTime.Date;
        }

        // Convenção adotada: fee sempre NEGATIVA (representa custo).
        // Trata null (alguns brokers não retornam PnLItem.Value).
        // [CORRIGIDO] PnLItem.Value é double, não decimal (confirmado pelo erro de build
        // "não é possível converter de double? para decimal?" — mesma convenção já usada
        // em BuildPositionsJson: double fee = pos.Fee?.Value ?? 0). A conversão pra decimal
        // acontece aqui dentro, uma única vez, em vez de exigir cast em cada call site.
        internal static decimal NormalizeFee(double? raw)
        {
            var value = (decimal)(raw ?? 0);
            return value > 0 ? -value : value;
        }

        internal static string ComputeSha1Hash(string input)
        {
            using var sha1 = SHA1.Create();
            var hash = sha1.ComputeHash(Encoding.UTF8.GetBytes(input));
            return BitConverter.ToString(hash).Replace("-", "").ToLower();
        }

        /** Nível real de uma ordem de SL/TP: stop tem o nível em TriggerPrice (Price fica 0/-1). */
        internal static double? OrderLevel(Order order)
        {
            if (order == null) return null;
            try
            {
                if (order.Price > 0 && !double.IsNaN(order.Price) && !double.IsInfinity(order.Price))
                    return order.Price;
                if (order.TriggerPrice > 0 && !double.IsNaN(order.TriggerPrice) && !double.IsInfinity(order.TriggerPrice))
                    return order.TriggerPrice;
            }
            catch { }
            return null;
        }

        /**
         * Preço absoluto do SL/TP pendurado em uma ordem pendente (SlTpHolder).
         * `PriceMeasurement.Offset` é em TICKS relativo ao preço da ordem.
         */
        internal static double? HolderPrice(SlTpHolder holder, double orderPrice, bool isBuy, bool isStopLoss, double tick)
        {
            if (holder == null) return null;
            try
            {
                double raw = holder.Price;
                if (double.IsNaN(raw) || double.IsInfinity(raw)) return null;
                if (holder.PriceMeasurement != PriceMeasurement.Offset)
                    return raw > 0 ? raw : (double?)null;

                double t = tick > 0 && !double.IsNaN(tick) && !double.IsInfinity(tick) ? tick : 1.0;
                double sign = isStopLoss ? (isBuy ? -1.0 : 1.0) : (isBuy ? 1.0 : -1.0);
                double price = raw > 0
                    ? orderPrice + sign * raw * t
                    : orderPrice + raw * t;
                return price > 0 ? price : (double?)null;
            }
            catch { return null; }
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // [PATCH B] POSITION SL/TP STORE
    // Guarda o último SL/TP visto de cada posição aberta. Como o SL/TP pode
    // ser alterado durante a operação, o valor é amostrado continuamente
    // (timer de 2s + a cada /positions) e lido quando a trade fecha — assim o
    // R usa o stop realmente ativo no fechamento, e não o da abertura.
    // ═══════════════════════════════════════════════════════════════

    internal static class PositionSlTpStore
    {
        private sealed class Entry
        {
            public decimal? Sl, Tp;
            public DateTime SeenAt;
        }

        private static readonly object _lock = new();
        private static readonly Dictionary<string, Entry> _map = new();
        // [PERSIST] SL/TP sobrevivem a restart da strategy: sem isso, um trade fechado
        // depois de reiniciar o bridge ficava sem stop -> o app não conseguia o R.
        private static readonly string _storePath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "QuantowerBridge", "sl-tp.json");
        private static bool _loaded;
        private static DateTime _lastSave = DateTime.MinValue;

        private sealed class PersistEntry
        {
            public decimal? Sl { get; set; }
            public decimal? Tp { get; set; }
            public DateTime SeenAt { get; set; }
        }

        private static void EnsureLoaded()
        {
            if (_loaded) return;
            _loaded = true;
            try
            {
                if (!File.Exists(_storePath)) return;
                var data = JsonSerializer.Deserialize<Dictionary<string, PersistEntry>>(File.ReadAllText(_storePath));
                if (data == null) return;
                lock (_lock)
                {
                    foreach (var kv in data)
                    {
                        if ((DateTime.UtcNow - kv.Value.SeenAt).TotalDays > 30) continue;
                        _map[kv.Key] = new Entry { Sl = kv.Value.Sl, Tp = kv.Value.Tp, SeenAt = kv.Value.SeenAt };
                    }
                }
            }
            catch { /* arquivo inválido: começa vazio */ }
        }

        private static void Save()
        {
            var now = DateTime.UtcNow;
            if ((now - _lastSave).TotalSeconds < 2) return; // I/O no máximo a cada 2s
            _lastSave = now;
            try
            {
                var dir = Path.GetDirectoryName(_storePath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                Dictionary<string, PersistEntry> data;
                lock (_lock)
                {
                    data = _map.ToDictionary(
                        kv => kv.Key,
                        kv => new PersistEntry { Sl = kv.Value.Sl, Tp = kv.Value.Tp, SeenAt = kv.Value.SeenAt });
                }
                File.WriteAllText(_storePath, JsonSerializer.Serialize(data));
            }
            catch { /* não crítico */ }
        }

        /** Amostra SL/TP das posições abertas. Limpa entradas não vistas há > 24h. */
        internal static void Capture()
        {
            EnsureLoaded();
            var now = DateTime.UtcNow;
            foreach (var pos in Core.Instance.Positions)
            {
                Upsert(pos, false);
            }

            if (_map.Count > 500)
            {
                lock (_lock)
                {
                    var stale = _map.Where(kv => (now - kv.Value.SeenAt).TotalHours > 24)
                                    .Select(kv => kv.Key).ToList();
                    foreach (var id in stale) _map.Remove(id);
                }
            }
            Save();
        }

        /**
         * Grava o SL/TP de UMA posição. Usado no evento PositionRemoved (fechamento):
         * assim o R usa o stop que estava ativo no fechamento, mesmo que o SL/TP tenha
         * sido movido durante a operação. `preserveOnNull` evita apagar um valor bom
         * quando a posição removida já vem sem os brackets.
         */
        internal static void Upsert(Position pos, bool preserveOnNull)
        {
            if (pos == null || string.IsNullOrEmpty(pos.Id)) return;
            EnsureLoaded();
            try
            {
                decimal? sl = (decimal?)TradeHelpers.OrderLevel(pos.StopLoss);
                decimal? tp = (decimal?)TradeHelpers.OrderLevel(pos.TakeProfit);
                lock (_lock)
                {
                    if (preserveOnNull && _map.TryGetValue(pos.Id, out var prev))
                    {
                        sl = sl ?? prev.Sl;
                        tp = tp ?? prev.Tp;
                    }
                    _map[pos.Id] = new Entry { Sl = sl, Tp = tp, SeenAt = DateTime.UtcNow };
                }
                Save();
            }
            catch { /* posição/servidor instável — mantém o último valor */ }
        }

        internal static bool TryGet(string positionId, out decimal? sl, out decimal? tp)
        {
            sl = null;
            tp = null;
            if (string.IsNullOrEmpty(positionId)) return false;
            EnsureLoaded();
            lock (_lock)
            {
                if (_map.TryGetValue(positionId, out var e)) { sl = e.Sl; tp = e.Tp; return true; }
            }
            return false;
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // OCO (One-Cancels-Other) para SL/TP de posições
    // ═══════════════════════════════════════════════════════════════
    // Quando o bridge cria SL/TP como ordens separadas (posição que não tinha
    // bracket nativo), elas NÃO são OCO por conta do broker: se o stop bate, o
    // take-profit continua vivo e pode abrir posição contrária. Aqui ligamos as
    // duas ordens e cancelamos a irmã quando uma é executada ou a posição fecha.

    internal static class OcoStore
    {
        private static readonly object _lock = new object();
        private static readonly Dictionary<string, string> _sibling = new Dictionary<string, string>(StringComparer.Ordinal);
        private static readonly Dictionary<string, HashSet<string>> _byPosition = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);

        internal static void Register(string positionId, string a, string b)
        {
            if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b) || string.Equals(a, b, StringComparison.Ordinal)) return;
            lock (_lock)
            {
                _sibling[a] = b;
                _sibling[b] = a;
                if (!string.IsNullOrEmpty(positionId))
                {
                    if (!_byPosition.TryGetValue(positionId, out var set))
                    {
                        set = new HashSet<string>(StringComparer.Ordinal);
                        _byPosition[positionId] = set;
                    }
                    set.Add(a);
                    set.Add(b);
                }
            }
        }

        internal static void EnsureForPosition(Position pos)
        {
            if (pos?.StopLoss == null || pos.TakeProfit == null) return;
            Register(pos.Id, pos.StopLoss.Id, pos.TakeProfit.Id);
        }

        internal static void CaptureAll()
        {
            try
            {
                foreach (var p in Core.Instance.Positions) EnsureForPosition(p);
            }
            catch { }
        }

        internal static void OnOrderRemoved(Order removed)
        {
            if (removed == null) return;
            bool filled = removed.Status == OrderStatus.Filled;

            string siblingId = null;
            lock (_lock)
            {
                if (_sibling.TryGetValue(removed.Id, out siblingId))
                {
                    _sibling.Remove(removed.Id);
                    if (!string.IsNullOrEmpty(siblingId)) _sibling.Remove(siblingId);
                    foreach (var set in _byPosition.Values)
                    {
                        set.Remove(removed.Id);
                        if (!string.IsNullOrEmpty(siblingId)) set.Remove(siblingId);
                    }
                }
            }
            if (!filled || string.IsNullOrEmpty(siblingId)) return;

            try
            {
                var sib = Core.Instance.Orders.FirstOrDefault(o => o.Id == siblingId);
                if (sib != null && IsWorking(sib)) sib.Cancel();
            }
            catch { }
        }

        internal static void OnPositionRemoved(string positionId)
        {
            if (string.IsNullOrEmpty(positionId)) return;
            HashSet<string> ids;
            lock (_lock)
            {
                if (!_byPosition.TryGetValue(positionId, out ids)) return;
                _byPosition.Remove(positionId);
                foreach (var id in ids) _sibling.Remove(id);
            }
            foreach (var id in ids)
            {
                try
                {
                    var o = Core.Instance.Orders.FirstOrDefault(x => x.Id == id);
                    if (o != null && IsWorking(o)) o.Cancel();
                }
                catch { }
            }
        }

        private static bool IsWorking(Order o)
        {
            if (o == null) return false;
            switch (o.Status)
            {
                case OrderStatus.Opened:
                case OrderStatus.PartiallyFilled:
                    return true;
                default:
                    return false;
            }
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // TRADE RECONSTRUCTOR
    // ═══════════════════════════════════════════════════════════════

    internal static class TradeReconstructor
    {
        internal static List<TradeDto> ReconstructTrades(List<(Trade Fill, DateTime TradingDay)> fills)
        {
            var trades = new List<TradeDto>();
            var current = new PositionState();
            int fillSequence = 0;

            foreach (var (fill, tradingDay) in fills)
            {
                fillSequence++;

                if (current.HasEntries && current.PositionId != fill.PositionId)
                {
                    QuantowerBridge.FileLog($"[RECON] WARNING: PositionId changed mid-trade: was={current.PositionId} now={fill.PositionId} Symbol={fill.Symbol?.Name}");
                }

                // [CORRIGIDO] passa o fillSequence real, não mais hardcoded como 1
                var (nextState, closedTrades) = ApplyFill(current, fill, tradingDay, fillSequence);

                foreach (var closed in closedTrades)
                {
                    // [CORRIGIDO] propriedades corretas da TradeDto (Side/EntryPrice/ExitPrice/HoldingSeconds
                    // — a TradeDto não tem Direction, AvgEntryPrice, AvgExitPrice nem Duration)
                    QuantowerBridge.FileLog($"[RECON] Trade Closed: Symbol={closed.Symbol} Dir={closed.Side} TradingDay={closed.TradingDay} Entries={closed.EntryCount} Exits={closed.ExitCount} AvgEntry={closed.EntryPrice:F2} AvgExit={closed.ExitPrice:F2} Gross={closed.GrossPnL:F2} CalcGross={closed.CalculatedGrossPnL:F2} Fee={closed.Fee:F2} Net={closed.NetPnL:F2} HoldingSec={closed.HoldingSeconds:F0}");

                    if (Math.Abs(closed.GrossPnL - closed.CalculatedGrossPnL) > 0.01m)
                    {
                        QuantowerBridge.FileLog($"[AUDIT] WARNING: GrossPnL diverge do calculado. Symbol={closed.Symbol} Reported={closed.GrossPnL:F2} Calculated={closed.CalculatedGrossPnL:F2} Diff={(closed.GrossPnL - closed.CalculatedGrossPnL):F2}");
                    }

                    trades.Add(closed);
                }

                current = nextState;
            }
            return trades;
        }

        private static (PositionState, List<TradeDto>) ApplyFill(
            PositionState current,
            Trade fill,
            DateTime tradingDay,
            int sequence)
        {
            var noClosedTrades = new List<TradeDto>();
            var isBuy = fill.Side == Side.Buy;
            var qty = (decimal)fill.Quantity;
            var price = (decimal)fill.Price;
            var time = fill.DateTime;
            // Fee do fill SEMPRE capturada (entrada E saída). Brokers de futuros cobram
            // comissão POR EXECUÇÃO (os dois lados). Antes a fee das entradas era
            // descartada e o `netPnL` saía maior que o saldo real: num dia com gross
            // 380,50 e fees 153,00 o correto é 227,50, mas o app mostrava 304 (= só as
            // fees de saída, 76,50). Ver AddEntryFill e TradeDtoBuilder.
            var fillFee = TradeHelpers.NormalizeFee(fill.Fee?.Value);

            if (current.NetQty == 0)
            {
                var fresh = StartNewPosition(fill, tradingDay);
                fresh = AddEntryFill(fresh, qty, price, time, sequence, fill.OrderId, fill.Id, fillFee);
                fresh.NetQty = isBuy ? qty : -qty;
                return (fresh, noClosedTrades);
            }

            var oldNetQty = current.NetQty;
            bool positionIsLong = oldNetQty > 0;
            bool fillReducesPosition = positionIsLong ? !isBuy : isBuy;

            current.LastOrderId = fill.OrderId;
            current.LastTradeId = fill.Id;

            if (!fillReducesPosition)
            {
                // Scale-in: mesmo lado, só aumenta a posição
                var scaled = AddEntryFill(current, qty, price, time, sequence, fill.OrderId, fill.Id, fillFee);
                scaled.NetQty += isBuy ? qty : -qty;
                return (scaled, noClosedTrades);
            }

            // Fill reduz ou fecha a posição
            var closeQty = Math.Min(Math.Abs(oldNetQty), qty);
            var remainingQty = qty - closeQty;

            // Fee rateada por contrato quando o fill FECHA e REVERTE (remainingQty > 0):
            // a parte que fecha vira fee de saída; a que abre a reversão vira fee de
            // entrada. Num fechamento total (remainingQty == 0) coincide com a fillFee.
            var feePerUnit = qty != 0 ? fillFee / qty : 0m;
            var exitFee = Math.Round(feePerUnit * closeQty, 8);
            var remainingFee = fillFee - exitFee;
            var grossPnL = (decimal)(fill.GrossPnl?.Value ?? 0); // [CORRIGIDO] GrossPnl minúsculo — API real do Trade
            // [CORRIGIDO] Trade não expõe Swap/Swaps na API real — só Position tem.
            // Mantemos o campo por compatibilidade de schema, sempre 0 no nível de fill.
            var swap = 0m;

            var exitFill = new FillData
            {
                Qty = closeQty,
                Price = price,
                Time = time,
                Fee = exitFee,
                Swap = swap,
                GrossPnL = grossPnL,
                IsExit = true,
                Sequence = sequence,
                OrderId = fill.OrderId,
                TradeId = fill.Id
            };
            current.Exits.Add(exitFill);
            current.AllFills.Add(exitFill);
            current.ExitTime = time;
            current.NetQty = positionIsLong ? oldNetQty - closeQty : oldNetQty + closeQty;
            current.FillSequence = sequence;

            if (current.NetQty == 0)
            {
                // [CORRIGIDO] bug de lógica: antes o código retornava aqui dentro do
                // "if (current.HasEntries)" e NUNCA chegava a checar remainingQty,
                // então a reversão automática nunca disparava. Agora primeiro
                // coletamos a trade fechada, depois checamos se sobra quantidade.
                var closedTrades = new List<TradeDto>();
                if (current.HasEntries)
                {
                    closedTrades.Add(TradeDtoBuilder.BuildTradeDto(current));
                }

                if (remainingQty > 0)
                {
                    // [CORRIGIDO] direção estava invertida (isBuy ? "SHORT" : "LONG").
                    // Um fill de BUY que reverte uma SHORT deve abrir uma LONG, e vice-versa.
                    var reversed = StartNewPosition(fill, tradingDay);
                    reversed.Direction = isBuy ? "LONG" : "SHORT";
                    reversed = AddEntryFill(reversed, remainingQty, price, time, sequence, fill.OrderId, fill.Id, remainingFee);
                    reversed.NetQty = isBuy ? remainingQty : -remainingQty;

                    QuantowerBridge.FileLog($"[RECON] REVERSÃO: Symbol={fill.Symbol?.Name} Closed={current.Direction} New={reversed.Direction} RemainingQty={remainingQty}");
                    return (reversed, closedTrades);
                }

                return (new PositionState(), closedTrades);
            }

            // Partial exit — posição continua aberta no mesmo sentido
            return (current, noClosedTrades);
        }

        // [CORRIGIDO] static — antes causava "referência de objeto necessária"
        // por ser chamado de dentro de métodos estáticos.
        // [CORRIGIDO] agora recebe e preenche Symbol e TradingDay, que faltavam.
        private static PositionState StartNewPosition(Trade fill, DateTime tradingDay)
        {
            var isBuy = fill.Side == Side.Buy;

            // [PATCH B] Captura SL/TP vivos. Fallback: o valor autoritativo é lido
            // do PositionSlTpStore no fechamento (SL/TP podem mudar durante o trade).
            decimal? stopPrice = null;
            decimal? takePrice = null;
            try
            {
                var livePos = Core.Instance.Positions.FirstOrDefault(p => p.Id == fill.PositionId);
                stopPrice = (decimal?)TradeHelpers.OrderLevel(livePos?.StopLoss);
                takePrice = (decimal?)TradeHelpers.OrderLevel(livePos?.TakeProfit);
            }
            catch { /* posição já encerrada — R fica n/a */ }

            return new PositionState
            {
                Direction = isBuy ? "LONG" : "SHORT",
                Symbol = fill.Symbol?.Name ?? "",
                OpenTime = fill.DateTime,
                AccountId = fill.Account?.Id ?? "",
                AccountName = fill.Account?.Name ?? "",
                PositionId = fill.PositionId,
                ConnectionId = fill.ConnectionId ?? "",
                ConnectionName = Core.Instance.Connections.Connected.FirstOrDefault(c => c.Id == fill.ConnectionId)?.Name ?? "",
                TradingDay = tradingDay,
                FirstOrderId = fill.OrderId,
                LastOrderId = fill.OrderId,
                FirstTradeId = fill.Id,
                LastTradeId = fill.Id,
                StopPrice = stopPrice,
                TakePrice = takePrice
            };
        }

        // [CORRIGIDO] entradas TAMBÉM carregam fee: a comissão é cobrada por execução
        // (entrada e saída). Antes o parâmetro não existia e a fee era fixada em 0,
        // fazendo o netPnL ignorar metade das taxas e divergir do saldo da conta.
        // O total final soma entradas + saídas em TradeDtoBuilder.
        private static PositionState AddEntryFill(PositionState state, decimal qty, decimal price, DateTime time, int sequence, string orderId, string tradeId, decimal fee)
        {
            var entry = new FillData
            {
                Qty = qty,
                Price = price,
                Time = time,
                Fee = fee,
                Swap = 0,
                GrossPnL = 0,
                IsExit = false,
                Sequence = sequence,
                OrderId = orderId,
                TradeId = tradeId
            };
            state.Entries.Add(entry);
            state.AllFills.Add(entry);
            state.FillSequence = sequence;
            state.LastOrderId = orderId;
            state.LastTradeId = tradeId;
            return state;
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // TRADE DTO
    // [CORRIGIDO] CalculatedGrossPnL e Swaps estavam declarados duas vezes,
    // causando todos os erros de "ambiguidade" e "já contém definição".
    // ═══════════════════════════════════════════════════════════════

    public class TradeDto
    {
        public string Id { get; set; }
        public string Symbol { get; set; }
        public string Side { get; set; }
        public decimal Quantity { get; set; }
        public decimal EntryPrice { get; set; }
        public decimal ExitPrice { get; set; }
        public string EntryDateTime { get; set; }
        public string ExitDateTime { get; set; }
        public string TradingDay { get; set; }
        public decimal GrossPnL { get; set; }
        public decimal CalculatedGrossPnL { get; set; }
        public decimal NetPnL { get; set; }
        public decimal Fee { get; set; }
        public decimal Swaps { get; set; } // sempre 0 — ver comentário em ApplyFill sobre Trade não ter Swaps
        public string PositionId { get; set; }
        public string AccountId { get; set; }
        public string AccountName { get; set; }
        public string ConnectionId { get; set; }
        public string ConnectionName { get; set; }
        public string PlatformTradeId { get; set; }
        public int EntryCount { get; set; }
        public int ExitCount { get; set; }
        public int ScaleInCount { get; set; }
        public int PartialExitCount { get; set; }
        public int FillSequence { get; set; }
        public decimal AverageEntry { get; set; }
        public decimal AverageExit { get; set; }
        public decimal Risk { get; set; }
        public decimal Reward { get; set; }
        // [PATCH B] Stop/take por unidade (preço). O app usa stopPrice para calcular R.
        public decimal? StopPrice { get; set; }
        public decimal? TakePrice { get; set; }
        // [PATCH C] MAE/MFE reais em $ (excursão máxima adversa/favorável sobre os fills).
        // Mae <= 0, Mfe >= 0; null quando não há fills.
        public decimal? Mae { get; set; }
        public decimal? Mfe { get; set; }
        public double HoldingSeconds { get; set; }
        public int MaxScaleIn { get; set; }
        public string FirstOrderId { get; set; }
        public string LastOrderId { get; set; }
        public string FirstTradeId { get; set; }
        public string LastTradeId { get; set; }
    }

    // ═══════════════════════════════════════════════════════════════
    // TRADE DTO BUILDER
    // ═══════════════════════════════════════════════════════════════

    internal static class TradeDtoBuilder
    {
        internal static TradeDto BuildTradeDto(PositionState closedState)
        {
            var entries = closedState.Entries;
            var exits = closedState.Exits;

            // Single-pass: cada soma calculada uma única vez e reutilizada
            var entryQty = entries.Sum(e => e.Qty);
            var entryNotional = entries.Sum(e => e.Price * e.Qty);
            var exitQty = exits.Sum(e => e.Qty);
            var exitNotional = exits.Sum(e => e.Price * e.Qty);

            var avgEntry = entryQty > 0 ? entryNotional / entryQty : 0;
            var avgExit = exitQty > 0 ? exitNotional / exitQty : 0;

            var grossPnL = exits.Sum(e => e.GrossPnL);
            // [CORRIGIDO] Fees somadas de ENTRADAS + SAÍDAS e SEMPRE como CUSTO (Math.Abs):
            // algumas conexões reportam Fee/Swap NEGATIVOS, e aí `gross - fee` virava
            // `gross + |fee|` (o prejuízo ficava menor do que é). Fee é custo, sempre soma.
            var totalFees = entries.Sum(e => Math.Abs(e.Fee)) + exits.Sum(e => Math.Abs(e.Fee));
            var totalSwaps = entries.Sum(e => Math.Abs(e.Swap)) + exits.Sum(e => Math.Abs(e.Swap));
            var netPnL = grossPnL - totalFees - totalSwaps;

            var directionSign = closedState.Direction == "LONG" ? 1 : -1;
            var calculatedGrossPnL = (avgExit - avgEntry) * entryQty * directionSign;

            // [PATCH C] MAE/MFE em $: excursão sobre TODOS os fills (entradas + saídas),
            // medida a partir do preço médio de entrada, na direção do trade. Mesma
            // convenção do proxy do app (`maeMfe`): Mfe >= 0, Mae <= 0. Null sem fills.
            decimal? mae = null;
            decimal? mfe = null;
            if (entryQty > 0 && closedState.AllFills.Count > 0)
            {
                decimal maxFav = 0m, maxAdv = 0m;
                foreach (var f in closedState.AllFills)
                {
                    var signed = (f.Price - avgEntry) * directionSign * entryQty;
                    if (signed > maxFav) maxFav = signed;
                    if (signed < maxAdv) maxAdv = signed;
                }
                mfe = Math.Round(maxFav, 2);
                mae = Math.Round(maxAdv, 2);
            }

            var idInput = $"{closedState.AccountId}|{closedState.Symbol}|{closedState.OpenTime:O}|{closedState.ExitTime:O}|{closedState.FirstOrderId}";
            var platformTradeId = "qt_" + TradeHelpers.ComputeSha1Hash(idInput);

            var holdingSeconds = closedState.ExitTime.HasValue
                ? (closedState.ExitTime.Value - closedState.OpenTime).TotalSeconds
                : 0;

            // [PATCH B] SL/TP ativos no fechamento (registro contínuo). Sobrepõe o
            // valor capturado na abertura, pois o usuário pode ter movido o SL/TP.
            decimal? stopPrice = closedState.StopPrice;
            decimal? takePrice = closedState.TakePrice;
            if (PositionSlTpStore.TryGet(closedState.PositionId, out var regSl, out var regTp))
            {
                stopPrice = regSl;
                takePrice = regTp;
            }

            return new TradeDto
            {
                Id = closedState.PositionId,
                Symbol = closedState.Symbol,
                Side = closedState.Direction,
                Quantity = entryQty,
                EntryPrice = Math.Round(avgEntry, 6),
                ExitPrice = Math.Round(avgExit, 6),
                EntryDateTime = closedState.OpenTime.ToString("O"),
                ExitDateTime = closedState.ExitTime?.ToString("O"),
                TradingDay = closedState.TradingDay.ToString("yyyy-MM-dd"),
                GrossPnL = Math.Round(grossPnL, 2),
                CalculatedGrossPnL = Math.Round(calculatedGrossPnL, 2),
                NetPnL = Math.Round(netPnL, 2),
                Fee = Math.Round(totalFees, 2),
                Swaps = Math.Round(totalSwaps, 2),
                PositionId = closedState.PositionId,
                AccountId = closedState.AccountId,
                AccountName = closedState.AccountName,
                ConnectionId = closedState.ConnectionId,
                ConnectionName = closedState.ConnectionName,
                PlatformTradeId = platformTradeId,
                EntryCount = entries.Count,
                ExitCount = exits.Count,
                ScaleInCount = Math.Max(0, entries.Count - 1),
                PartialExitCount = Math.Max(0, exits.Count - 1),
                FillSequence = closedState.FillSequence,
                AverageEntry = Math.Round(avgEntry, 6),
                AverageExit = Math.Round(avgExit, 6),
                Risk = 0,
                Reward = 0,
                StopPrice = stopPrice,
                TakePrice = takePrice,
                Mae = mae,
                Mfe = mfe,
                HoldingSeconds = holdingSeconds,
                MaxScaleIn = Math.Max(0, entries.Count - 1),
                FirstOrderId = closedState.FirstOrderId,
                LastOrderId = closedState.LastOrderId,
                FirstTradeId = closedState.FirstTradeId,
                LastTradeId = closedState.LastTradeId
            };
        }
    }
}