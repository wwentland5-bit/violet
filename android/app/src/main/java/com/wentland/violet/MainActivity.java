// ============================================================
// Violet for Android — native shell around the phone app that your
// computer (Windows, Mac or Linux) serves over Tailscale.
//
// Adds what a browser tab can't: a real app icon, the microphone
// without asking every time, photos, haptics, keeping the screen on
// while you control a computer, several computers with a switcher,
// opening from the QR code (violet://connect?...), and an update check.
//
// The web app talks to this file through the same bridge as the
// iPhone app: window.webkit.messageHandlers.violet.postMessage({...})
// ============================================================
package com.wentland.violet;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.text.InputType;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;

public class MainActivity extends Activity {
    private static final int BG = 0xFF100E1C, SURFACE = 0xFF1A1730, TEXT = 0xFFF4F4F6, MUTED = 0xFFA8A8B3, ACCENT = 0xFFB388FF, BAD = 0xFFFF8A8A;
    private static final int REQ_MIC = 1, REQ_FILE = 2;
    private static final String FEED = "https://api.github.com/repos/wwentland5-bit/violet/releases?per_page=30";

    private FrameLayout root;
    private WebView web;
    private View setupView, offlineView;
    private EditText addressField;
    private TextView setupStatus;
    private Button setupCancel;
    private PermissionRequest pendingMic;
    private ValueCallback<Uri[]> pendingFiles;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;

    // ---------------- Computers (same model as the iPhone app) ----------------

    /** "mypc.tail1234.ts.net" → "https://mypc.tail1234.ts.net/" (or null). */
    static String normalize(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) return null;
        if (!s.toLowerCase().startsWith("http://") && !s.toLowerCase().startsWith("https://")) s = "https://" + s;
        try {
            Uri u = Uri.parse(s);
            if (u.getHost() == null || u.getHost().isEmpty()) return null;
            String port = u.getPort() > 0 ? ":" + u.getPort() : "";
            return u.getScheme() + "://" + u.getHost() + port + "/";
        } catch (Exception e) { return null; }
    }

    private boolean widgetActive = false;
    private long widgetAt = 0;
    private JSONArray computers() {
        try { return new JSONArray(prefs.getString("computers", "[]")); } catch (Exception e) { return new JSONArray(); }
    }
    private void saveComputers(JSONArray a) { prefs.edit().putString("computers", a.toString()).apply(); }
    private String currentUrl() { return prefs.getString("current", null); }
    private JSONObject currentComputer() {
        JSONArray a = computers();
        for (int i = 0; i < a.length(); i++) { JSONObject c = a.optJSONObject(i); if (c != null && c.optString("url").equals(currentUrl())) return c; }
        return null;
    }
    /** Make this computer the open one (adds it to the list if new). */
    private void setCurrent(String url) {
        prefs.edit().putString("current", url).apply();
        JSONArray a = computers();
        for (int i = 0; i < a.length(); i++) if (url.equals(a.optJSONObject(i).optString("url"))) return;
        try {
            JSONObject c = new JSONObject();
            String host = Uri.parse(url).getHost();
            c.put("url", url); c.put("name", host == null ? "Computer" : host.split("\\.")[0]); c.put("os", "");
            a.put(c); saveComputers(a);
        } catch (Exception ignored) { }
    }
    private static String label(JSONObject c) {
        String os = c.optString("os");
        return os.isEmpty() ? c.optString("name") : c.optString("name") + " (" + os + ")";
    }

    // ---------------- Life cycle ----------------

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences("violet", MODE_PRIVATE);
        root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        setContentView(root);
        applyHideRecents();
        buildWeb();
        buildSetup();
        buildOffline();

        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
        }
        if (!handleLink(getIntent())) {
            if (currentUrl() != null) load(currentUrl(), null); else showSetup(false);
        }
        ui.postDelayed(() -> checkForUpdate(false), 4000);
        boolean hadUi = cachedUi() != null;
        refreshUi(!hadUi, () -> { if (!hadUi && currentUrl() != null && setupView.getVisibility() != View.VISIBLE) load(currentUrl(), null); });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleLink(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        lockIfNeeded();
        refreshUi(false, null);   // used the next time a computer opens
    }

    @Override
    public void onBackPressed() {
        if (setupView.getVisibility() == View.VISIBLE && currentUrl() != null) { showWebOnly(); return; }
        moveTaskToBack(true);   // keep Violet running, like closing an app
    }

    // ---------------- Web view ----------------

    private void buildWeb() {
        web = new WebView(this);
        web.setBackgroundColor(BG);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);                  // keeps your pairing
        s.setMediaPlaybackRequiresUserGesture(false);  // Violet's voice plays right away
        s.setAllowFileAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " VioletAndroid/" + BuildConfig.VERSION_NAME);

        web.addJavascriptInterface(new Bridge(), "VioletAndroid");
        // Same bridge shape as the iPhone app, ready before the page's own scripts run
        String shim = "window.VioletNative={version:'" + BuildConfig.VERSION_NAME + "',platform:'android',auth:true,offlineScreen:true};" +
                "window.webkit=window.webkit||{};window.webkit.messageHandlers={violet:{postMessage:function(m){VioletAndroid.post(JSON.stringify(m));}}};";
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web, shim, Collections.singleton("*"));
        }

        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) v.evaluateJavascript(shim, null);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                String cur = currentUrl();
                boolean same = cur != null && u.getHost() != null && u.getHost().equals(Uri.parse(cur).getHost());
                if (same) return false;
                openOutside(u);             // YouTube, articles, tel:, mailto: → their own apps
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) showOffline(String.valueOf(e.getDescription()));
            }
            @Override public void onPageFinished(WebView v, String url) { }
        });

        web.setWebChromeClient(new WebChromeClient() {
            // Microphone (Talk mode) and camera (Live camera): only for your computer's page
            @Override public void onPermissionRequest(PermissionRequest req) {
                ui.post(() -> {
                    String cur = currentUrl();
                    boolean mine = cur != null && req.getOrigin().getHost() != null && req.getOrigin().getHost().equals(Uri.parse(cur).getHost());
                    if (!mine) { req.deny(); return; }
                    java.util.List<String> need = new java.util.ArrayList<>();
                    for (String r : req.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO);
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA);
                    }
                    if (need.isEmpty()) { req.grant(req.getResources()); return; }
                    pendingMic = req;
                    requestPermissions(need.toArray(new String[0]), REQ_MIC);
                });
            }
            // Photo picker for sending pictures to Violet
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = cb;
                try { startActivityForResult(p.createIntent(), REQ_FILE); }
                catch (ActivityNotFoundException e) { pendingFiles = null; return false; }
                return true;
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    // ---------------- Newest phone screens from GitHub ----------------
    // Every release has violet-phone.html (the whole phone app in one file). We keep a
    // copy and show it ON TOP of the open computer (it counts as that computer's page),
    // so new phone screens don't wait for every computer to update.
    private static final String UI_SOURCE = "https://github.com/wwentland5-bit/violet/releases/latest/download/violet-phone.html";
    private boolean usingBundle = false;

    private java.io.File uiFile() { return new java.io.File(getFilesDir(), "violet-phone.html"); }

    static String uiVersion(String html) {
        int i = html.indexOf("name=\"violet-ui\" content=\"");
        if (i < 0) return "";
        int a = i + "name=\"violet-ui\" content=\"".length(), b = html.indexOf('"', a);
        return b < 0 ? "" : html.substring(a, b).replaceAll("[^0-9.]", "");
    }

    private String cachedUi() {
        try {
            byte[] d = java.nio.file.Files.readAllBytes(uiFile().toPath());
            String html = new String(d, java.nio.charset.StandardCharsets.UTF_8);
            return uiVersion(html).isEmpty() ? null : html;
        } catch (Exception e) { return null; }
    }

    /** Download newer phone screens (at most every 3 hours unless forced). */
    private void refreshUi(boolean force, Runnable whenNew) {
        long last = prefs.getLong("uiChecked", 0);
        if (!force && System.currentTimeMillis() - last < 3L * 3600 * 1000) return;
        prefs.edit().putLong("uiChecked", System.currentTimeMillis()).apply();
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(UI_SOURCE).openConnection();
                c.setInstanceFollowRedirects(true);
                c.setConnectTimeout(15000); c.setReadTimeout(20000);
                if (c.getResponseCode() != 200) return;
                String html = read(c);
                String v = uiVersion(html), old = cachedUi();
                if (v.isEmpty() || !html.contains("</html>") || html.length() > 4_000_000) return;
                if (old != null && newer(uiVersion(old), v)) return;
                java.io.File tmp = new java.io.File(getFilesDir(), "violet-phone.tmp");
                java.nio.file.Files.write(tmp.toPath(), html.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                if (tmp.renameTo(uiFile()) && whenNew != null) ui.post(whenNew);
            } catch (Exception ignored) { }
        }).start();
    }

    /** The computer's own Violet version (null = didn't answer, "" = too old to say). */
    private String probe(String base) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(base + "api/info").openConnection();
            c.setConnectTimeout(5000); c.setReadTimeout(5000);
            if (c.getResponseCode() == 200) {
                JSONObject j = new JSONObject(read(c));
                if ("Violet".equals(j.optString("app"))) { nameAt(base, j.optString("name"), j.optString("os")); return j.optString("version"); }
            }
            return "";
        } catch (Exception e) {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(base + "manifest.webmanifest").openConnection();
                c.setConnectTimeout(5000); c.setReadTimeout(5000);
                return c.getResponseCode() == 200 ? "" : null;
            } catch (Exception e2) { return null; }
        }
    }

    private void load(String base, String pairCode) {
        if (offlineScreen != null && offlineScreen.getVisibility() == View.VISIBLE) { ui.removeCallbacks(backCheck); offlineScreen.hide(); }
        setCurrent(base);
        String target = pairCode == null ? base : base + "?pair=" + pairCode;
        showWebOnly();
        String html = cachedUi();
        if (html == null) { usingBundle = false; web.loadUrl(target); return; }
        new Thread(() -> {
            String v = probe(base);
            ui.post(() -> {
                if (!base.equals(currentUrl())) return;          // switched meanwhile
                if (v == null) { showOffline("The computer didn't answer."); return; }
                if (!v.isEmpty() && newer(v, uiVersion(html))) { usingBundle = false; web.loadUrl(target); return; }
                usingBundle = true;
                web.loadDataWithBaseURL(target, html, "text/html", "utf-8", target);
            });
        }).start();
    }

    private void showWebOnly() {
        setupView.setVisibility(View.GONE);
        offlineView.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code == REQ_MIC && pendingMic != null) {
            boolean all = results.length > 0;
            for (int r : results) if (r != PackageManager.PERMISSION_GRANTED) all = false;
            if (all) pendingMic.grant(pendingMic.getResources());
            else pendingMic.deny();
            pendingMic = null;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code == AppLock.REQ_CONFIRM) { AppLock.keyguardResult(result); return; }
        if (code == REQ_FILE && pendingFiles != null) {
            pendingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            pendingFiles = null;
            return;
        }
        super.onActivityResult(code, result, data);
    }

    private void openOutside(Uri u) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
    }

    /** violet://connect?host=…&code=123456 (the QR code on your computer). */
    private boolean handleLink(Intent intent) {
        if (intent == null || intent.getData() == null || !"violet".equals(intent.getData().getScheme())) return false;
        Uri d = intent.getData();
        String base = normalize(d.getQueryParameter("host"));
        if (base == null) return false;
        String code = d.getQueryParameter("code");
        if (code != null) code = code.replaceAll("\\D", "");
        load(base, code != null && code.length() == 6 ? code : null);
        buzz("success");
        return true;
    }

    // ---------------- Bridge: messages from the web app ----------------

    private class Bridge {
        @JavascriptInterface
        public void post(String json) {
            ui.post(() -> {
                try {
                    JSONObject m = new JSONObject(json);
                    if (m.has("haptic")) buzz(m.optString("haptic"));
                    // Task progress → home screen widget (redraw when it starts/finishes, or every 5 s)
                    JSONObject task = m.optJSONObject("task");
                    if (task != null) {
                        boolean active = task.optBoolean("active");
                        task.put("updated", System.currentTimeMillis());
                        prefs.edit().putString("widget.task", task.toString()).apply();
                        if (active != widgetActive || System.currentTimeMillis() - widgetAt > 5000) {
                            widgetActive = active; widgetAt = System.currentTimeMillis();
                            VioletWidget.refresh(MainActivity.this);
                        }
                    }
                    if (m.has("progressMode")) { prefs.edit().putString("progressMode", m.optString("progressMode")).apply(); VioletWidget.refresh(MainActivity.this); }
                    if (m.has("keepAwake")) {
                        if (m.optBoolean("keepAwake")) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    }
                    if (m.optBoolean("changeAddress")) showSetup(currentUrl() != null);
                    if (m.optBoolean("openSettings")) showAppSettings();
                    if (m.optBoolean("reload") && currentUrl() != null) load(currentUrl(), null);
                    if (m.has("connection") && m.optBoolean("connection")) connectedAgain();
                    if (m.optBoolean("openOffline")) showOfflineViolet();
                    if (m.has("notesSynced")) prefs.edit().putLong("offline.syncedAt", prefs.getLong("offline.syncPending", System.currentTimeMillis())).apply();
                    JSONObject auth = m.optJSONObject("auth");
                    if (auth != null) {
                        int id = auth.optInt("id");
                        AppLock.Result answer = ok -> web.evaluateJavascript("window.__violetAuth && window.__violetAuth(" + id + "," + ok + ")", null);
                        if (!AppLock.risky(prefs)) answer.done(true);
                        else AppLock.confirmRisky(MainActivity.this, prefs, auth.optString("reason", "Confirm it's you"), answer);
                    }
                    if (m.has("askComputers")) {   // chat follows your phone: which other computers do I use?
                        JSONArray cs = computers(), urls = new JSONArray();
                        for (int i = 0; i < cs.length(); i++) { JSONObject c = cs.optJSONObject(i); if (c != null) urls.put(c.optString("url")); }
                        web.evaluateJavascript("window.__violetComputers && window.__violetComputers(" + urls + ")", null);
                    }
                    JSONObject info = m.optJSONObject("pcInfo");
                    if (info != null) nameCurrent(info.optString("name"), info.optString("os"));
                } catch (Exception ignored) { }
            });
        }
    }

    private void nameCurrent(String name, String os) { nameAt(currentUrl(), name, os); }

    private synchronized void nameAt(String url, String name, String os) {
        JSONArray a = computers();
        try {
            for (int i = 0; i < a.length(); i++) {
                JSONObject c = a.getJSONObject(i);
                if (c.optString("url").equals(url)) {
                    if (!name.isEmpty()) c.put("name", name.length() > 40 ? name.substring(0, 40) : name);
                    if (!os.isEmpty()) c.put("os", os);
                }
            }
            saveComputers(a);
        } catch (Exception ignored) { }
    }

    private void buzz(String kind) {
        int fx;
        switch (kind) {
            case "heavy": case "error": fx = HapticFeedbackConstants.LONG_PRESS; break;
            case "medium": fx = HapticFeedbackConstants.CONTEXT_CLICK; break;
            case "success": fx = Build.VERSION.SDK_INT >= 30 ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.CONTEXT_CLICK; break;
            default: fx = HapticFeedbackConstants.KEYBOARD_TAP;
        }
        if (!root.performHapticFeedback(fx, HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING)) {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null) v.vibrate(VibrationEffect.createOneShot(kind.equals("heavy") ? 40 : 12, VibrationEffect.DEFAULT_AMPLITUDE));
        }
    }

    // ---------------- The ⚙ menu ----------------

    private void showAppSettings() {
        JSONObject cur = currentComputer();
        String[] items = { "Your computers (" + computers().length() + ")", "Add a computer", "Offline Violet (no computer)", "Security", "Check for updates", "Reload" };
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Violet " + BuildConfig.VERSION_NAME + (cur != null ? " · " + label(cur) : "") + (usingBundle ? " · screens " + uiVersion(String.valueOf(cachedUi())) : ""))
                .setItems(items, (d, which) -> {
                    switch (which) {
                        case 0: showComputers(); break;
                        case 1: showSetup(true); break;
                        case 2: showOfflineViolet(); break;
                        case 3: showSecurity(); break;
                        case 4: checkForUpdate(true); refreshUi(true, () -> { if (currentUrl() != null) load(currentUrl(), null); }); break;
                        default: if (currentUrl() != null) load(currentUrl(), null);
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    // ---------------- Setup screen (add a computer) ----------------

    private GradientDrawable round(int color, int strokeColor) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color); g.setCornerRadius(dp(14));
        if (strokeColor != 0) g.setStroke(dp(1), strokeColor);
        return g;
    }
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private TextView text(String s, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(sp); t.setTextColor(color); t.setGravity(Gravity.CENTER);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }
    private Button button(String s, boolean primary) {
        Button b = new Button(this);
        b.setText(s); b.setAllCaps(false); b.setTextSize(17);
        b.setTextColor(primary ? 0xFF12081F : TEXT);
        b.setBackground(round(primary ? ACCENT : SURFACE, primary ? 0 : 0x22FFFFFF));
        return b;
    }

    private void buildSetup() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(28), dp(60), dp(28), dp(28));
        box.setGravity(Gravity.CENTER_HORIZONTAL);

        View orb = new View(this);
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{0xFFEEAAFF, 0xFF9659EB, 0xFF682CD4});
        g.setShape(GradientDrawable.OVAL);
        orb.setBackground(g);
        box.addView(orb, new LinearLayout.LayoutParams(dp(84), dp(84)));

        TextView title = text("Connect a computer", 26, TEXT, true);
        title.setPadding(0, dp(28), 0, dp(8));
        box.addView(title);
        box.addView(text("Easiest: on the computer open Violet → Settings → Phone & calls → Connect iPhone app, and scan the QR code with your camera. Or type its address (it ends in .ts.net). Windows, Mac and Linux all work. Tailscale must be on for this phone.", 15, MUTED, false));

        addressField = new EditText(this);
        addressField.setHint("yourpc.tail1234.ts.net");
        addressField.setHintTextColor(0x99A8A8B3);
        addressField.setTextColor(TEXT);
        addressField.setSingleLine(true);
        addressField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        addressField.setImeOptions(EditorInfo.IME_ACTION_GO);
        addressField.setBackground(round(SURFACE, 0x22FFFFFF));
        addressField.setPadding(dp(14), dp(12), dp(14), dp(12));
        addressField.setOnEditorActionListener((v, id, e) -> { tryConnect(); return true; });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        lp.topMargin = dp(26);
        box.addView(addressField, lp);

        Button connect = button("Connect", true);
        connect.setOnClickListener(v -> tryConnect());
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        bp.topMargin = dp(14);
        box.addView(connect, bp);

        setupCancel = button("Cancel", false);
        setupCancel.setOnClickListener(v -> showWebOnly());
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        cp.topMargin = dp(10);
        box.addView(setupCancel, cp);

        setupStatus = text("", 14, MUTED, false);
        setupStatus.setPadding(0, dp(14), 0, 0);
        box.addView(setupStatus);

        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(BG);
        sv.setFillViewport(true);
        sv.addView(box);
        setupView = sv;
        root.addView(setupView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setupView.setVisibility(View.GONE);
    }

    private void showSetup(boolean canCancel) {
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        addressField.setText("");
        setupStatus.setText("");
        setupCancel.setVisibility(canCancel ? View.VISIBLE : View.GONE);
        setupView.setVisibility(View.VISIBLE);
        setupView.bringToFront();
    }

    /** Check the address really is Violet before saving it. */
    private void tryConnect() {
        String base = normalize(addressField.getText().toString());
        if (base == null) { setupStatus.setTextColor(BAD); setupStatus.setText("Type your computer's address first, like yourpc.tail1234.ts.net"); return; }
        setupStatus.setTextColor(MUTED);
        setupStatus.setText("Checking " + Uri.parse(base).getHost() + "…");
        new Thread(() -> {
            String err = null;
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(base + "manifest.webmanifest").openConnection();
                c.setConnectTimeout(10000); c.setReadTimeout(10000);
                String body = read(c);
                if (c.getResponseCode() != 200 || !body.contains("Violet")) err = "Something answered, but it isn't Violet. Check the address in Violet's settings on the computer.";
            } catch (Exception e) {
                err = "Couldn't reach it (" + e.getClass().getSimpleName() + "). Is Tailscale on, and is Violet running on the computer?";
            }
            final String fe = err;
            ui.post(() -> {
                if (fe == null) load(base, null);
                else { setupStatus.setTextColor(BAD); setupStatus.setText(fe); buzz("error"); }
            });
        }).start();
    }

    // ---------------- Your computers (also the "can't reach it" screen) ----------------

    private ComputersScreen computersScreen;

    private void buildOffline() {
        computersScreen = new ComputersScreen(this, new ComputersScreen.Host() {
            @Override public JSONArray computers() { return MainActivity.this.computers(); }
            @Override public void saveComputers(JSONArray a) {
                MainActivity.this.saveComputers(a);
                // Removed the open one? Point at the first one left
                String cur = currentUrl(); boolean still = false;
                for (int i = 0; i < a.length(); i++) if (a.optJSONObject(i).optString("url").equals(cur)) still = true;
                if (!still) { if (a.length() > 0) prefs.edit().putString("current", a.optJSONObject(0).optString("url")).apply(); else prefs.edit().remove("current").apply(); }
            }
            @Override public String currentUrl() { return MainActivity.this.currentUrl(); }
            @Override public void open(String url) { computersScreen.setVisibility(View.GONE); load(url, null); }
            @Override public void addComputer() { showSetup(true); }
            @Override public void checkUpdates() { checkForUpdate(true); refreshUi(true, null); }
            @Override public void close() { computersScreen.setVisibility(View.GONE); if (currentUrl() == null) showSetup(false); }
            @Override public void offline() { showOfflineViolet(); }
        });
        offlineView = computersScreen;
        root.addView(offlineView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        offlineScreen = new OfflineScreen(this, new OfflineScreen.Host() {
            @Override public void close() { leaveOffline(); }
            @Override public void computers() { leaveOffline(); }
        });
        root.addView(offlineScreen, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    // ---------- Offline Violet ----------
    private OfflineScreen offlineScreen;
    private final Runnable backCheck = new Runnable() {
        @Override public void run() {
            if (offlineScreen.getVisibility() != View.VISIBLE || currentUrl() == null) return;
            final String base = currentUrl();
            new Thread(() -> { String v = probe(base); ui.post(() -> offlineScreen.setComputerBack(v != null)); }).start();
            ui.postDelayed(this, 10000);
        }
    };
    private void showOfflineViolet() {
        computersScreen.stop();
        computersScreen.setVisibility(View.GONE);
        offlineScreen.show();
        ui.removeCallbacks(backCheck);
        ui.post(backCheck);
    }
    private void leaveOffline() {
        ui.removeCallbacks(backCheck);
        offlineScreen.hide();
        if (computers().length() == 0) showSetup(false); else computersScreen.showBrowse();
    }

    /** The page says the computer answers again: copy offline notes, offer to send saved requests */
    private boolean queueAsked = false;
    private void connectedAgain() {
        JSONArray notes = OfflineScreen.unsynced(prefs);
        if (notes.length() > 0) {
            final long started = System.currentTimeMillis();
            web.evaluateJavascript("window.VioletApp && VioletApp.syncNotes ? VioletApp.syncNotes(" + notes + ").then(function(n){VioletAndroid.post(JSON.stringify({notesSynced:n}))}).catch(function(){}) : 0", null);
            prefs.edit().putLong("offline.syncPending", started).apply();
        }
        JSONArray q = OfflineScreen.queue(prefs);
        if (q.length() == 0 || queueAsked) return;
        queueAsked = true;
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < Math.min(5, q.length()); i++) sb.append("• ").append(q.optString(i)).append("\n");
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Send " + q.length() + " saved item" + (q.length() == 1 ? "" : "s") + " to your computer?")
                .setMessage(sb.toString().trim())
                .setNegativeButton("Later", (d, w) -> queueAsked = false)
                .setPositiveButton("Send", (d, w) -> {
                    web.evaluateJavascript("window.VioletApp && VioletApp.sendQueued ? (VioletApp.sendQueued(" + q + "), true) : false", (res) -> {
                        if ("true".equals(res)) OfflineScreen.clearQueue(prefs);
                        queueAsked = false;
                    });
                }).show();
    }

    private void showOffline(String why) {
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        computersScreen.showOffline(currentComputer(), why);
    }

    private void showComputers() { computersScreen.showBrowse(); }

    // ---------------- Lock (fingerprint / face / PIN) ----------------

    private View lockView;
    private long wentAway = 0;
    private boolean firstResume = true;

    @Override
    protected void onStop() { super.onStop(); if (!AppLock.busy) wentAway = System.currentTimeMillis(); }

    private void applyHideRecents() {
        if (AppLock.hideRecents(prefs)) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    private void lockIfNeeded() { lockIfNeeded(false); }
    private void lockIfNeeded(boolean force) {
        boolean first = firstResume || force;
        firstResume = false;
        if (!AppLock.onOpen(prefs) || lockView != null || AppLock.busy) return;
        if (!first && (wentAway == 0 || System.currentTimeMillis() - wentAway < AppLock.lockAfter(prefs) * 1000L)) return;
        wentAway = 0;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(BG);
        box.setClickable(true);
        box.addView(text("Violet is locked", 24, TEXT, true));
        Button unlock = button("Unlock", true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(220), dp(52));
        lp.topMargin = dp(26);
        box.addView(unlock, lp);
        Runnable ask = () -> AppLock.confirm(this, "Unlock Violet", ok -> { if (ok && lockView != null) { root.removeView(lockView); lockView = null; } });
        unlock.setOnClickListener(v -> ask.run());
        lockView = box;
        root.addView(box, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        ui.postDelayed(ask, 300);
    }

    private void showSecurity() {
        boolean risky = AppLock.risky(prefs), open = AppLock.onOpen(prefs);
        String[] items = {
            "Check before risky actions: " + (risky ? "On" : "Off"),
            "Lock Violet when it opens: " + (open ? "On" : "Off"),
            "Lock again: " + AppLock.afterLabel(AppLock.lockAfter(prefs)),
            "Lock now",
            "Remember check for 2 minutes: " + (AppLock.remember(prefs) ? "On" : "Off"),
            "Hide in Recent apps (blocks screenshots): " + (AppLock.hideRecents(prefs) ? "On" : "Off")
        };
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Security")
                .setMessage(null)
                .setItems(items, (d, which) -> {
                    if (which == 2) {
                        int[] opts = { 0, 60, 300, 900 };
                        String[] labels = new String[opts.length];
                        for (int i = 0; i < opts.length; i++) labels[i] = AppLock.afterLabel(opts[i]);
                        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert).setTitle("Lock Violet again")
                                .setItems(labels, (d2, w2) -> prefs.edit().putInt("lockAfter", opts[w2]).apply()).show();
                        return;
                    }
                    if (which == 3) { if (open) lockIfNeeded(true); else prefs.edit().putBoolean("lockOpen", true).apply(); if (!open) lockIfNeeded(true); return; }
                    if (which == 4) { prefs.edit().putBoolean("lockRemember", !AppLock.remember(prefs)).apply(); return; }
                    if (which == 5) { prefs.edit().putBoolean("lockHideRecents", !AppLock.hideRecents(prefs)).apply(); applyHideRecents(); return; }
                    String key = which == 0 ? "lockRisky" : "lockOpen";
                    boolean now = which == 0 ? risky : open;
                    // Turning protection off needs your fingerprint / PIN too
                    AppLock.confirm(this, now ? "Turn this protection off" : "Turn this protection on", ok -> { if (ok) prefs.edit().putBoolean(key, !now).apply(); });
                })
                .setNegativeButton("Done", null)
                .show();
    }

    // ---------------- Updates ----------------

    static boolean newer(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? safeInt(x[i]) : 0, q = i < y.length ? safeInt(y[i]) : 0;
            if (p != q) return p > q;
        }
        return false;
    }
    private static int safeInt(String s) { try { return Integer.parseInt(s.replaceAll("\\D", "")); } catch (Exception e) { return 0; } }
    private static String read(HttpURLConnection c) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream()))) {
            String line; while ((line = r.readLine()) != null) sb.append(line).append('\n');
        }
        return sb.toString();
    }

    /** Looks for a newer "android-v…" release and offers the APK. At most every 6 h unless asked. */
    private void checkForUpdate(boolean force) {
        long last = prefs.getLong("updateCheck", 0);
        if (!force && System.currentTimeMillis() - last < 6L * 3600 * 1000) return;
        prefs.edit().putLong("updateCheck", System.currentTimeMillis()).apply();
        new Thread(() -> {
            String version = null, apk = null, notes = "";
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(FEED).openConnection();
                c.setRequestProperty("Accept", "application/vnd.github+json");
                c.setConnectTimeout(10000); c.setReadTimeout(10000);
                JSONArray rels = new JSONArray(read(c));
                for (int i = 0; i < rels.length(); i++) {
                    JSONObject r = rels.getJSONObject(i);
                    String tag = r.optString("tag_name");
                    if (!tag.startsWith("android-v")) continue;
                    String v = tag.substring("android-v".length());
                    if (version != null && !newer(v, version)) continue;
                    JSONArray as = r.optJSONArray("assets");
                    for (int j = 0; as != null && j < as.length(); j++) {
                        String n = as.getJSONObject(j).optString("name");
                        if (n.endsWith(".apk")) { version = v; apk = as.getJSONObject(j).optString("browser_download_url"); notes = r.optString("body"); }
                    }
                }
            } catch (Exception e) {
                if (force) ui.post(() -> say("Couldn't check for updates right now."));
                return;
            }
            final String fv = version, fa = apk, fn = notes;
            ui.post(() -> {
                if (fv == null || !newer(fv, BuildConfig.VERSION_NAME)) { if (force) say("You're up to date (Violet " + BuildConfig.VERSION_NAME + ")."); return; }
                if (!force && fv.equals(prefs.getString("skipVersion", ""))) return;
                new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                        .setTitle("Violet " + fv + " is available")
                        .setMessage((fn.length() > 400 ? fn.substring(0, 400) + "…" : fn) + "\n\nYou have " + BuildConfig.VERSION_NAME + ". It installs over this one and keeps your computers.")
                        .setPositiveButton("Download", (d, w) -> openOutside(Uri.parse(fa)))
                        .setNeutralButton("Skip this version", (d, w) -> prefs.edit().putString("skipVersion", fv).apply())
                        .setNegativeButton("Later", null)
                        .show();
            });
        }).start();
    }

    private void say(String msg) {
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert).setMessage(msg).setPositiveButton("OK", null).show();
    }
}
