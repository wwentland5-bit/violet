// Violet for Android — "Your computers": every computer you've added, live.
//
// Each card shows the name (rename it to anything), OS, Violet version,
// online / asleep, and live stats (CPU, RAM, disk) for awake ones. It also
// lists Violet computers found on your Tailscale network. When the open
// computer can't be reached you land here: open another one, wake it, or
// wait — the app reconnects by itself when it comes back.
package com.wentland.violet;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

final class ComputersScreen extends ScrollView {
    interface Host {
        JSONArray computers();
        void saveComputers(JSONArray a);
        String currentUrl();
        void open(String url);          // switch to this computer
        void addComputer();             // the setup screen
        void checkUpdates();
        void close();                   // back to the open computer
        void offline();                 // Offline Violet
    }

    private static final int BG = 0xFF100E1C, SURFACE = 0xFF1A1730, TEXT = 0xFFF4F4F6, MUTED = 0xFFA8A8B3, ACCENT = 0xFFB388FF;

    static final class Status {
        int state = 0;                  // 0 checking, 1 online, 2 offline
        String name = "", os = "", version = "", stats = "";
        boolean old = false, waking = false;
        List<String> macs = new ArrayList<>();
    }

    private final Activity act;
    private final Host host;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final LinearLayout list;
    private final TextView banner;
    private final Button done;
    private final Map<String, Status> status = new HashMap<>();
    private final List<JSONObject> found = new ArrayList<>();
    private String waitingFor;          // offline mode: reopen this one when it answers
    private boolean running = false;

    ComputersScreen(Activity a, Host h) {
        super(a);
        act = a; host = h;
        setBackgroundColor(BG);
        setFillViewport(true);
        LinearLayout box = new LinearLayout(a);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(18), dp(40), dp(18), dp(28));

        LinearLayout header = new LinearLayout(a);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = label("Your computers", 26, TEXT, true);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        done = new Button(a);
        done.setText("Done"); done.setAllCaps(false); done.setTextColor(ACCENT); done.setBackgroundColor(0);
        done.setOnClickListener(v -> { stop(); host.close(); });
        header.addView(done);
        box.addView(header);

        banner = label("", 15, TEXT, false);
        banner.setPadding(dp(14), dp(12), dp(14), dp(12));
        banner.setBackground(round(0x8C4D1F33));
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        bp.topMargin = dp(14);
        box.addView(banner, bp);

        list = new LinearLayout(a);
        list.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(10);
        box.addView(list, lp);

        Button add = button("Add a computer");
        add.setOnClickListener(v -> host.addComputer());
        box.addView(add, buttonParams());
        Button off = button("Use Violet offline");
        off.setOnClickListener(v -> { stop(); host.offline(); });
        box.addView(off, buttonParams());
        Button upd = button("Check for app updates");
        upd.setOnClickListener(v -> host.checkUpdates());
        box.addView(upd, buttonParams());
        TextView hint = label("Tap a computer to open it, or to wake it when it's asleep. Press and hold to rename, remove or wake. Computers on your Tailscale account connect without a code.", 13, MUTED, false);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(dp(8), dp(14), dp(8), 0);
        box.addView(hint);
        addView(box);
        setVisibility(GONE);
    }

    // ---------------- helpers ----------------
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private TextView label(String s, int sp, int color, boolean bold) {
        TextView t = new TextView(act); t.setText(s); t.setTextSize(sp); t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }
    private GradientDrawable round(int color) { GradientDrawable g = new GradientDrawable(); g.setColor(color); g.setCornerRadius(dp(14)); return g; }
    private Button button(String s) {
        Button b = new Button(act); b.setText(s); b.setAllCaps(false); b.setTextColor(TEXT); b.setTextSize(16); b.setBackground(round(SURFACE));
        return b;
    }
    private LinearLayout.LayoutParams buttonParams() {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(50));
        p.topMargin = dp(10);
        return p;
    }
    private static String display(JSONObject c) {
        String nick = c.optString("nickname");
        return nick.isEmpty() ? c.optString("name") : nick;
    }
    private static List<String> macsOf(JSONObject c) {
        List<String> out = new ArrayList<>();
        JSONArray a = c.optJSONArray("macs");
        for (int i = 0; a != null && i < a.length(); i++) out.add(a.optString(i));
        return out;
    }

    // ---------------- showing ----------------
    void showBrowse() {
        waitingFor = null;
        banner.setVisibility(GONE);
        done.setVisibility(VISIBLE);
        start();
    }

    void showOffline(JSONObject current, String why) {
        waitingFor = host.currentUrl();
        String name = current == null ? "your computer" : display(current);
        banner.setText("Can't reach " + name + ". I'll reconnect by myself when it's back, or open another computer below.\n\nCheck that it's on with Violet running, and that Tailscale is on for this phone. (" + why + ")");
        banner.setVisibility(VISIBLE);
        done.setVisibility(GONE);
        start();
    }

    void stop() { running = false; ui.removeCallbacksAndMessages(null); }

    private void start() {
        setVisibility(VISIBLE);
        bringToFront();
        render();
        if (!running) { running = true; tick(); }
    }

    private void tick() {
        if (!running || getVisibility() != VISIBLE) { running = false; return; }
        refreshAll();
        ui.postDelayed(this::tick, 8000);
    }

    // ---------------- network ----------------
    private static String read(HttpURLConnection c) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream()))) {
            String line; while ((line = r.readLine()) != null) sb.append(line);
        }
        return sb.toString();
    }
    private static JSONObject getJson(String url) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(5000); c.setReadTimeout(6000);
            if (c.getResponseCode() != 200) return null;
            return new JSONObject(read(c));
        } catch (Exception e) { return null; }
    }
    private static boolean reachable(String url) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(5000); c.setReadTimeout(5000);
            return c.getResponseCode() == 200;
        } catch (Exception e) { return false; }
    }
    static String post(String url, JSONObject body) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(6000); c.setReadTimeout(8000);
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream o = c.getOutputStream()) { o.write(body.toString().getBytes("UTF-8")); }
            if (c.getResponseCode() == 200) return null;
            JSONObject j = new JSONObject(read(c));
            return j.optString("error", "That didn't work.");
        } catch (Exception e) { return e.getClass().getSimpleName(); }
    }

    private void refreshAll() {
        JSONArray all = host.computers();
        final boolean[] askedPeers = {false};
        for (int i = 0; i < all.length(); i++) {
            JSONObject c = all.optJSONObject(i);
            if (c == null) continue;
            final String url = c.optString("url");
            if (!status.containsKey(url)) status.put(url, new Status());
            new Thread(() -> {
                Status s = new Status();
                JSONObject info = getJson(url + "api/info");
                if (info != null && "Violet".equals(info.optString("app"))) {
                    s.state = 1; s.name = info.optString("name"); s.os = info.optString("os"); s.version = info.optString("version");
                    JSONObject w = info.optJSONObject("wake");
                    JSONArray m = w == null ? null : w.optJSONArray("macs");
                    for (int k = 0; m != null && k < m.length(); k++) s.macs.add(m.optString(k));
                    JSONObject st = getJson(url + "api/stats");
                    if (st != null) s.stats = st.optString("summary");
                } else if (reachable(url + "manifest.webmanifest")) { s.state = 1; s.old = true; }
                else s.state = 2;
                ui.post(() -> {
                    Status prev = status.get(url);
                    s.waking = prev != null && prev.waking && s.state != 1;
                    status.put(url, s);
                    if (s.state == 1) remember(url, s);
                    if (s.state == 1 && url.equals(waitingFor) && getVisibility() == VISIBLE) {
                        waitingFor = null; stop(); host.open(url); return;
                    }
                    if (s.state == 1 && !s.old && !askedPeers[0]) { askedPeers[0] = true; findPeers(url); }
                    render();
                });
            }).start();
        }
    }

    /** Save name / OS / version / wake addresses we just learned. */
    private void remember(String url, Status s) {
        JSONArray a = host.computers();
        try {
            for (int i = 0; i < a.length(); i++) {
                JSONObject c = a.getJSONObject(i);
                if (!c.optString("url").equals(url)) continue;
                if (!s.name.isEmpty()) c.put("name", s.name);
                if (!s.os.isEmpty()) c.put("os", s.os);
                if (!s.version.isEmpty()) c.put("version", s.version);
                if (!s.macs.isEmpty()) c.put("macs", new JSONArray(s.macs));
            }
            host.saveComputers(a);
        } catch (Exception ignored) { }
    }

    private void findPeers(String base) {
        new Thread(() -> {
            JSONObject j = getJson(base + "api/peers");
            List<JSONObject> out = new ArrayList<>();
            JSONArray peers = j == null ? null : j.optJSONArray("peers");
            JSONArray saved = host.computers();
            for (int i = 0; peers != null && i < peers.length(); i++) {
                JSONObject p = peers.optJSONObject(i);
                if (p == null || !p.optBoolean("online", true)) continue;
                String u = MainActivity.normalize(p.optString("url"));
                if (u == null) continue;
                boolean have = false;
                for (int k = 0; k < saved.length(); k++) if (u.equals(saved.optJSONObject(k).optString("url"))) have = true;
                if (have) continue;
                try { p.put("url", u); } catch (Exception ignored) { }
                out.add(p);
            }
            ui.post(() -> { found.clear(); found.addAll(out); render(); });
        }).start();
    }

    // ---------------- cards ----------------
    private String newest() {
        String best = "";
        JSONArray a = host.computers();
        for (int i = 0; i < a.length(); i++) {
            String v = a.optJSONObject(i).optString("version");
            if (!v.isEmpty() && (best.isEmpty() || MainActivity.newer(v, best))) best = v;
        }
        return best;
    }

    private void render() {
        list.removeAllViews();
        JSONArray all = host.computers();
        if (all.length() == 0) list.addView(card(0xFF888888, "No computers yet", "Tap \"Add a computer\" below.", null, null));
        String top = newest();
        for (int i = 0; i < all.length(); i++) {
            JSONObject c = all.optJSONObject(i);
            Status s = status.containsKey(c.optString("url")) ? status.get(c.optString("url")) : new Status();
            List<String> bits = new ArrayList<>();
            if (!c.optString("os").isEmpty()) bits.add(c.optString("os"));
            if (s.old) bits.add("old Violet, update it");
            else if (!c.optString("version").isEmpty()) bits.add("Violet " + c.optString("version") + (MainActivity.newer(top, c.optString("version")) ? " (update available)" : ""));
            boolean canWake = !macsOf(c).isEmpty();
            bits.add(s.waking ? "Waking up…" : s.state == 1 ? "Online" : s.state == 2 ? (canWake ? "Asleep · tap to wake" : "Offline") : "Checking…");
            String detail = String.join(" · ", bits) + (s.state == 1 && !s.stats.isEmpty() ? "\n" + s.stats : "");
            int dot = s.state == 1 ? 0xFF4CD964 : s.state == 2 ? 0xFFFF5A5F : 0xFF888888;
            boolean isOpen = c.optString("url").equals(host.currentUrl());
            final JSONObject fc = c;
            list.addView(card(dot, display(c) + (isOpen ? "  ✓" : ""), detail, v -> tapped(fc), v -> { options(fc); return true; }));
        }
        if (!found.isEmpty()) {
            TextView h = label("Found on your network", 13, MUTED, true);
            h.setPadding(dp(4), dp(18), 0, dp(4));
            list.addView(h);
            for (JSONObject p : found) {
                String d = p.optString("os") + (p.optString("version").isEmpty() ? "" : " · Violet " + p.optString("version")) + " · Online · tap to add";
                list.addView(card(0xFF4CD964, p.optString("name"), d, v -> addFound(p), null));
            }
        }
    }

    private View card(int dotColor, String title, String detail, View.OnClickListener tap, View.OnLongClickListener hold) {
        LinearLayout row = new LinearLayout(act);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(14), dp(12), dp(14), dp(12));
        row.setBackground(round(SURFACE));
        View dot = new View(act);
        GradientDrawable g = new GradientDrawable(); g.setShape(GradientDrawable.OVAL); g.setColor(dotColor);
        dot.setBackground(g);
        LinearLayout.LayoutParams dotP = new LinearLayout.LayoutParams(dp(10), dp(10));
        dotP.rightMargin = dp(12);
        row.addView(dot, dotP);
        LinearLayout texts = new LinearLayout(act);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.addView(label(title, 17, TEXT, true));
        TextView d = label(detail, 13, MUTED, false);
        texts.addView(d);
        row.addView(texts, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (tap != null) row.setOnClickListener(tap);
        if (hold != null) row.setOnLongClickListener(hold);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(8);
        row.setLayoutParams(lp);
        return row;
    }

    // ---------------- actions ----------------
    private AlertDialog.Builder dialog() { return new AlertDialog.Builder(act, android.R.style.Theme_DeviceDefault_Dialog_Alert); }

    private void tapped(JSONObject c) {
        String url = c.optString("url");
        Status s = status.get(url);
        if (s != null && s.state == 2 && !macsOf(c).isEmpty()) {
            dialog().setTitle(display(c) + " is asleep or off")
                    .setMessage("Wake it up? Another Violet computer on the same home network sends the wake-up signal.")
                    .setNegativeButton("Cancel", null)
                    .setPositiveButton("Wake it", (d, w) -> wake(c, true)).show();
            return;
        }
        stop();
        host.open(url);
    }

    private void options(JSONObject c) {
        String url = c.optString("url");
        Status s = status.get(url);
        boolean wakeable = s != null && s.state == 2 && !macsOf(c).isEmpty();
        String[] items = wakeable ? new String[]{"Rename", "Wake", "Remove"} : new String[]{"Rename", "Remove"};
        dialog().setTitle(display(c)).setItems(items, (d, which) -> {
            String pick = items[which];
            if (pick.equals("Rename")) rename(c);
            else if (pick.equals("Wake")) wake(c, false);
            else remove(c);
        }).setNegativeButton("Cancel", null).show();
    }

    private void rename(JSONObject c) {
        EditText f = new EditText(act);
        f.setText(c.optString("nickname"));
        f.setHint(c.optString("name"));
        f.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        f.setSingleLine(true);
        dialog().setTitle("Rename").setMessage("Call " + c.optString("name") + " anything you like. Leave it empty to use its real name.")
                .setView(f).setNegativeButton("Cancel", null)
                .setPositiveButton("Save", (d, w) -> {
                    JSONArray a = host.computers();
                    try {
                        for (int i = 0; i < a.length(); i++) {
                            JSONObject x = a.getJSONObject(i);
                            if (!x.optString("url").equals(c.optString("url"))) continue;
                            String t = f.getText().toString().trim();
                            if (t.isEmpty()) x.remove("nickname"); else x.put("nickname", t.length() > 40 ? t.substring(0, 40) : t);
                        }
                        host.saveComputers(a);
                    } catch (Exception ignored) { }
                    render();
                }).show();
    }

    private void remove(JSONObject c) {
        dialog().setTitle("Remove " + display(c) + "?").setMessage("You can add it again any time.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Remove", (d, w) -> {
                    JSONArray a = host.computers(), keep = new JSONArray();
                    for (int i = 0; i < a.length(); i++) if (!a.optJSONObject(i).optString("url").equals(c.optString("url"))) keep.put(a.optJSONObject(i));
                    host.saveComputers(keep);
                    render();
                    if (keep.length() == 0) host.addComputer();
                }).show();
    }

    private void addFound(JSONObject p) {
        JSONArray a = host.computers();
        try {
            JSONObject c = new JSONObject();
            c.put("url", p.optString("url")); c.put("name", p.optString("name")); c.put("os", p.optString("os"));
            if (!p.optString("version").isEmpty()) c.put("version", p.optString("version"));
            a.put(c);
            host.saveComputers(a);
        } catch (Exception ignored) { }
        found.remove(p);
        stop();
        host.open(p.optString("url"));
    }

    /** Every awake computer sends the wake-up signal. */
    private void wake(JSONObject c, boolean thenOpen) {
        String url = c.optString("url");
        List<String> relays = new ArrayList<>();
        JSONArray a = host.computers();
        for (int i = 0; i < a.length(); i++) {
            String u = a.optJSONObject(i).optString("url");
            Status s = status.get(u);
            if (!u.equals(url) && s != null && s.state == 1 && !s.old) relays.add(u);
        }
        if (relays.isEmpty()) {
            dialog().setTitle("No computer to send it")
                    .setMessage("Waking needs another computer with Violet 4.20 or newer that's on, on the same home network as " + display(c) + ". (Wake-on-LAN must also be turned on in its BIOS.)")
                    .setPositiveButton("OK", null).show();
            return;
        }
        Status s = status.get(url);
        if (s != null) s.waking = true;
        if (thenOpen) waitingFor = url;
        render();
        JSONObject body = new JSONObject();
        try { body.put("host", Uri.parse(url).getHost()); body.put("macs", new JSONArray(macsOf(c))); } catch (Exception ignored) { }
        new Thread(() -> {
            String err = null; boolean ok = false;
            for (String r : relays) { String e = post(r + "api/wake", body); if (e == null) ok = true; else err = e; }
            final boolean fok = ok; final String ferr = err;
            ui.post(() -> {
                if (!fok) {
                    Status st = status.get(url);
                    if (st != null) st.waking = false;
                    render();
                    dialog().setTitle("Couldn't send the wake-up signal").setMessage(ferr == null ? "Try again." : ferr).setPositiveButton("OK", null).show();
                }
            });
        }).start();
        ui.postDelayed(() -> { Status st = status.get(url); if (st != null && st.waking) { st.waking = false; render(); } }, 120000);
    }
}
