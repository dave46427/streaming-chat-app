$ErrorActionPreference = "Stop"
Set-Location "C:\Users\david\streaming-chat-app"

Copy-Item "server.js" "server.js.before-tiktok-login-kit.bak" -Force
Copy-Item "src\App.jsx" "src\App.jsx.before-tiktok-login-kit.bak" -Force

function Replace-Exact {
    param([string]$Path, [string]$Old, [string]$New, [string]$Label)
    $text = Get-Content $Path -Raw
    if (-not $text.Contains($Old)) {
        throw "Patch stopped: could not find $Label in $Path. Backups are untouched."
    }
    $text = $text.Replace($Old, $New)
    Set-Content -Path $Path -Value $text -Encoding utf8
    Write-Host "Patched: $Label" -ForegroundColor Green
}

$serverConstantsOld = @'
  const EULER_API_KEY = process.env.EULER_API_KEY || process.env.TIKTOK_SIGN_API_KEY || "";
'@
$serverConstantsNew = @'
  const EULER_API_KEY = process.env.EULER_API_KEY || process.env.TIKTOK_SIGN_API_KEY || "";
  const TIKTOK_CLIENT_KEY = String(process.env.TIKTOK_CLIENT_KEY || "").trim();
  const TIKTOK_CLIENT_SECRET = String(process.env.TIKTOK_CLIENT_SECRET || "").trim();
  const TIKTOK_REDIRECT_URI = process.env.TIKTOK_REDIRECT_URI ||
    "https://streaming-chat-app-production-dc88.up.railway.app/auth/tiktok/callback";
  const tiktokLoginStates = new Map();
  let tiktokAccount = {
    authorised: false,
    username: "",
    displayName: "",
    openId: "",
    accessToken: "",
    refreshToken: "",
    expiresAt: 0,
    error: "",
  };
'@
Replace-Exact "server.js" $serverConstantsOld $serverConstantsNew "TikTok Login Kit settings"

$sendJsonOld = @'
  function sendJson(socket, data) {  
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));  
  }
'@
$sendJsonNew = @'
  function sendJson(socket, data) {
    if (!socket) {
      broadcastJson(data);
      return;
    }
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
  }
'@
Replace-Exact "server.js" $sendJsonOld $sendJsonNew "server-wide TikTok status messages"

$oauthMarker = @'
  app.get(["/website", "/website.html"], (request, response, next) => {
'@
$oauthCode = @'
  function removeExpiredTikTokStates() {
    const now = Date.now();
    for (const [state, createdAt] of tiktokLoginStates.entries()) {
      if (now - createdAt > 10 * 60 * 1000) tiktokLoginStates.delete(state);
    }
  }

  async function readTikTokJson(url, options = {}) {
    const apiResponse = await fetch(url, options);
    const data = await apiResponse.json().catch(() => ({}));
    if (!apiResponse.ok || data?.error?.code) {
      const message = data?.error_description || data?.error?.message || data?.message || `TikTok returned HTTP ${apiResponse.status}.`;
      throw new Error(String(message));
    }
    return data;
  }

  app.get("/auth/tiktok", (request, response) => {
    if (!TIKTOK_CLIENT_KEY || !TIKTOK_CLIENT_SECRET) {
      return response.status(503).json({
        ok: false,
        error: "TikTok Login Kit is not configured. Add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET in Railway Variables.",
      });
    }
    removeExpiredTikTokStates();
    const state = crypto.randomBytes(32).toString("hex");
    tiktokLoginStates.set(state, Date.now());
    const loginUrl = new URL("https://www.tiktok.com/v2/auth/authorize/");
    loginUrl.searchParams.set("client_key", TIKTOK_CLIENT_KEY);
    loginUrl.searchParams.set("scope", "user.info.basic,user.info.profile");
    loginUrl.searchParams.set("response_type", "code");
    loginUrl.searchParams.set("redirect_uri", TIKTOK_REDIRECT_URI);
    loginUrl.searchParams.set("state", state);
    return response.redirect(loginUrl.toString());
  });

  app.get("/auth/tiktok/callback", async (request, response) => {
    const code = String(request.query.code || "");
    const state = String(request.query.state || "");
    const oauthError = String(request.query.error || "");
    const oauthErrorDescription = String(request.query.error_description || "");
    removeExpiredTikTokStates();
    if (oauthError) {
      const message = oauthErrorDescription || "TikTok login was cancelled.";
      tiktokAccount.error = message;
      return response.redirect(`/?tiktok=error&message=${encodeURIComponent(message)}`);
    }
    if (!state || !tiktokLoginStates.has(state)) {
      return response.redirect("/?tiktok=error&message=TikTok%20login%20could%20not%20be%20verified.%20Please%20try%20again.");
    }
    tiktokLoginStates.delete(state);
    if (!code) {
      return response.redirect("/?tiktok=error&message=TikTok%20did%20not%20return%20an%20authorization%20code.");
    }
    try {
      const tokenData = await readTikTokJson("https://open.tiktokapis.com/v2/oauth/token/", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: new URLSearchParams({
          client_key: TIKTOK_CLIENT_KEY,
          client_secret: TIKTOK_CLIENT_SECRET,
          code,
          grant_type: "authorization_code",
          redirect_uri: TIKTOK_REDIRECT_URI,
        }).toString(),
      });
      const accessToken = String(tokenData.access_token || "");
      if (!accessToken) throw new Error("TikTok did not return an access token.");
      const profileData = await readTikTokJson(
        "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username",
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const user = profileData?.data?.user || {};
      const username = cleanTikTokUsername(user.username);
      if (!username) {
        throw new Error("TikTok did not provide the account username. Approve the user.info.profile scope, then reconnect.");
      }
      tiktokAccount = {
        authorised: true,
        username,
        displayName: repairMojibake(user.display_name || username),
        openId: String(user.open_id || tokenData.open_id || ""),
        accessToken,
        refreshToken: String(tokenData.refresh_token || ""),
        expiresAt: Date.now() + Math.max(0, Number(tokenData.expires_in || 0)) * 1000,
        error: "",
      };
      await connectTikTok(null, username);
      return response.redirect("/?tiktok=connected");
    } catch (error) {
      const message = error instanceof Error ? error.message : "TikTok could not be connected.";
      console.error("TikTok OAuth error:", message);
      tiktokAccount.error = message;
      return response.redirect(`/?tiktok=error&message=${encodeURIComponent(message)}`);
    }
  });

  app.get("/api/tiktok/status", (request, response) => {
    response.json({
      ok: true,
      authorised: tiktokAccount.authorised,
      connected: tiktokConnected,
      username: tiktokAccount.username,
      displayName: tiktokAccount.displayName,
      status: tiktokConnected
        ? `Listening to @${tiktokAccount.username}'s TikTok LIVE`
        : tiktokAccount.authorised
          ? `TikTok connected as @${tiktokAccount.username}. Start a LIVE, then press CONNECT ALL.`
          : tiktokAccount.error || "Not connected",
    });
  });

  app.get(["/website", "/website.html"], (request, response, next) => {
'@
Replace-Exact "server.js" $oauthMarker $oauthCode "TikTok OAuth routes"

$appStateOld = '      const [tiktokUsername, setTiktokUsername] = useState(() => localStorage.getItem("tiktok_username") || ""); const [tiktokConnected, setTiktokConnected] = useState(false);'
$appStateNew = '      const [tiktokUsername, setTiktokUsername] = useState(""); const [tiktokConnected, setTiktokConnected] = useState(false);'
Replace-Exact "src\App.jsx" $appStateOld $appStateNew "TikTok account state"

$appSocketOld = @'
          const username = localStorage.getItem("tiktok_username");
          if (username && !tiktokManualDisconnectRef.current) {
            setTiktokStatus(`Auto-reconnecting to @${username}...`);
            socket.send(JSON.stringify({ type: "connect_tiktok", username }));
          }
'@
$appSocketNew = @'
          fetch("/api/tiktok/status", { cache: "no-store" })
            .then((response) => response.json())
            .then((data) => {
              if (data.username) setTiktokUsername(String(data.username));
              setTiktokConnected(Boolean(data.connected));
              setTiktokStatus(data.status || "Ready to connect");
            })
            .catch(() => setTiktokStatus("Ready to connect"));
'@
Replace-Exact "src\App.jsx" $appSocketOld $appSocketNew "automatic TikTok account status"

$appConnectOld = '    const connectTikTok = () => { tiktokManualDisconnectRef.current = false; const username = tiktokUsername.trim().replace(/^@/, ""); if (!username) return setTiktokStatus("Enter a TikTok username first."); if (!tiktokSocketRef.current || tiktokSocketRef.current.readyState !== WebSocket.OPEN) return setTiktokStatus("TikTok server is not ready. Try again in a moment."); localStorage.setItem("tiktok_username", username); setTiktokUsername(username); setTiktokStatus(`Connecting to @${username}...`); tiktokSocketRef.current.send(JSON.stringify({ type: "connect_tiktok", username })); };'
$appConnectNew = '    const connectTikTok = () => { tiktokManualDisconnectRef.current = false; sessionStorage.setItem("streambridge_setup_in_progress", "true"); sessionStorage.removeItem("streambridge_setup_complete"); setTiktokStatus("Opening TikTok sign-in..."); window.location.href = "/auth/tiktok"; };'
Replace-Exact "src\App.jsx" $appConnectOld $appConnectNew "one-click TikTok connection"

$appInputOld = '                  {!tiktokConnected && <input type="text" aria-label="TikTok username" placeholder="TikTok username" value={tiktokUsername} onChange={(event) => setTiktokUsername(cleanChatText(event.target.value).replace(/^@/, ""))} style={{ width: "100%", maxWidth: 300, marginTop: 10, padding: "11px 12px", borderRadius: 10, border: "1px solid rgba(148,163,184,.35)", background: "#070d1b", color: "white", boxSizing: "border-box" }} />}'
$appInputNew = '                  {tiktokUsername && <div style={{ color: "#86efac", fontSize: ".82rem", marginTop: 8 }}>Account: @{tiktokUsername}</div>}'
Replace-Exact "src\App.jsx" $appInputOld $appInputNew "remove TikTok username input"

$appSavedOld = '      const savedTikTokUsername = localStorage.getItem("tiktok_username") || "";'
$appSavedNew = '      const savedTikTokUsername = tiktokUsername || "";'
Replace-Exact "src\App.jsx" $appSavedOld $appSavedNew "Connect All TikTok account source"

npm run build
node --check server.js

git add server.js src/App.jsx
git commit -m "Replace manual TikTok username with Login Kit connection"
git push

Write-Host "TikTok Login Kit patch built, checked, committed and pushed." -ForegroundColor Cyan
Write-Host "Now add TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET and TIKTOK_REDIRECT_URI in Railway." -ForegroundColor Yellow
