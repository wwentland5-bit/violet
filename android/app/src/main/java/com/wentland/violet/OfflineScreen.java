// Violet for Android — Offline Violet: works with NO computer connected.
//
// Android doesn't give apps a free built-in AI like Apple's, so this is
// "basic mode": it understands timers, reminders and notes, reads replies
// aloud, and saves anything that needs your computer. Saved items and notes
// go to your computer the next time you connect.
package com.wentland.violet;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.AlertDialog;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class OfflineScreen extends LinearLayout {
    interface Host { void close(); void computers(); }

    private static final int BG = 0xFF100E1C, SURFACE = 0xFF1A1730, TEXT = 0xFFF4F4F6, MUTED = 0xFFA8A8B3, ACCENT = 0xFFB388FF;
    static final String CHANNEL = "violet_timers";

    private final Activity act;
    private final Host host;
    private final SharedPreferences prefs;
    private final LinearLayout list;
    private final ScrollView scroll;
    private final EditText field;
    private final TextView sub, timerLine;
    private final Button speakBtn;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private TextToSpeech tts;
    private boolean computerBack = false;

    OfflineScreen(Activity a, Host h) {
        super(a);
        act = a; host = h;
        prefs = a.getSharedPreferences("violet", Context.MODE_PRIVATE);
        setOrientation(VERTICAL);
        setBackgroundColor(BG);
        setPadding(dp(16), dp(36), dp(16), dp(12));

        LinearLayout head = new LinearLayout(a);
        head.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout titles = new LinearLayout(a); titles.setOrientation(VERTICAL);
        titles.addView(label("Offline Violet", 22, TEXT, true));
        TextView st = label("● NOT CONNECTED · BASIC MODE", 12, 0xFFFFB74D, true);
        titles.addView(st);
        head.addView(titles, new LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        speakBtn = flat(""); speakBtn.setOnClickListener(v -> { prefs.edit().putBoolean("offline.speak", !speak()).apply(); refreshHeader(); if (!speak() && tts != null) tts.stop(); });
        head.addView(speakBtn);
        Button settings = flat("Settings"); settings.setOnClickListener(v -> showSettings());
        head.addView(settings);
        Button comps = flat("Computers"); comps.setOnClickListener(v -> host.computers());
        head.addView(comps);
        addView(head);

        sub = label("", 13, MUTED, false); sub.setPadding(0, dp(6), 0, 0);
        addView(sub);
        timerLine = label("", 14, TEXT, true); timerLine.setPadding(0, dp(6), 0, 0);
        addView(timerLine);

        list = new LinearLayout(a); list.setOrientation(VERTICAL);
        scroll = new ScrollView(a); scroll.addView(list);
        LayoutParams lp = new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1); lp.topMargin = dp(8);
        addView(scroll, lp);

        LinearLayout chips = new LinearLayout(a);
        String[][] ideas = { { "10 min timer", "Set a 10 minute timer" }, { "Remind me in 1 hour", "Remind me in 1 hour to check on this" }, { "My notes", "my notes" }, { "For my computer", "" } };
        for (String[] idea : ideas) {
            Button b = flat(idea[0]); b.setBackground(round(SURFACE, 999)); b.setTextSize(13);
            LayoutParams cp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(38)); cp.rightMargin = dp(8);
            b.setOnClickListener(v -> { if (idea[1].isEmpty()) showQueue(); else send(idea[1]); });
            chips.addView(b, cp);
        }
        HorizontalScrollView hs = new HorizontalScrollView(a); hs.setHorizontalScrollBarEnabled(false); hs.addView(chips);
        addView(hs);

        LinearLayout input = new LinearLayout(a); input.setGravity(Gravity.CENTER_VERTICAL);
        field = new EditText(a);
        field.setHint("Ask Violet offline…"); field.setHintTextColor(MUTED); field.setTextColor(TEXT); field.setSingleLine(true);
        field.setImeOptions(EditorInfo.IME_ACTION_SEND);
        field.setBackground(round(SURFACE, 22)); field.setPadding(dp(14), dp(10), dp(14), dp(10));
        field.setOnEditorActionListener((v, id, e) -> { send(field.getText().toString()); return true; });
        input.addView(field, new LayoutParams(0, dp(46), 1));
        Button go = flat("Send"); go.setTextColor(0xFF12081F); go.setBackground(round(ACCENT, 22));
        go.setOnClickListener(v -> send(field.getText().toString()));
        LayoutParams gp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(46)); gp.leftMargin = dp(8);
        input.addView(go, gp);
        LayoutParams ip = new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT); ip.topMargin = dp(8);
        addView(input, ip);
        setVisibility(GONE);
    }

    // ---------- helpers ----------
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private TextView label(String s, int sp, int color, boolean bold) {
        TextView t = new TextView(act); t.setText(s); t.setTextSize(sp); t.setTextColor(color); if (bold) t.setTypeface(Typeface.DEFAULT_BOLD); return t;
    }
    private Button flat(String s) { Button b = new Button(act); b.setText(s); b.setAllCaps(false); b.setTextColor(ACCENT); b.setBackgroundColor(0); return b; }
    private GradientDrawable round(int color, int r) { GradientDrawable g = new GradientDrawable(); g.setColor(color); g.setCornerRadius(dp(r)); return g; }
    private boolean speak() { return prefs.getBoolean("offline.speak", false); }
    private JSONArray arr(String key) { try { return new JSONArray(prefs.getString(key, "[]")); } catch (Exception e) { return new JSONArray(); } }
    private void putArr(String key, JSONArray a, int max) {
        JSONArray keep = new JSONArray();
        for (int i = Math.max(0, a.length() - max); i < a.length(); i++) keep.put(a.opt(i));
        prefs.edit().putString(key, keep.toString()).apply();
    }
    private void append(String key, JSONObject o, int max) { JSONArray a = arr(key); a.put(o); putArr(key, a, max); }
    private static JSONObject item(String k1, String v1, String k2, Object v2) { JSONObject o = new JSONObject(); try { o.put(k1, v1); o.put(k2, v2); } catch (Exception ignored) { } return o; }

    // ---------- showing ----------
    void show() {
        setVisibility(VISIBLE);
        bringToFront();
        if (tts == null) tts = new TextToSpeech(act, s -> { });
        computerBack = false;
        refreshHeader();
        reloadMessages();
        tick();
    }
    void hide() { setVisibility(GONE); ui.removeCallbacksAndMessages(null); if (tts != null) tts.stop(); }
    void setComputerBack(boolean back) { computerBack = back; refreshHeader(); }

    private void refreshHeader() {
        int q = arr("offline.queue").length();
        sub.setText(computerBack ? "Your computer is back. Tap Computers to switch" + (q > 0 ? " and send the " + q + " saved item" + (q == 1 ? "" : "s") : "") + "."
                : "No computer connected. I can do timers, reminders and notes" + (q > 0 ? ". " + q + " saved for your computer." : "."));
        sub.setTextColor(computerBack ? 0xFF4CD964 : MUTED);
        speakBtn.setText(speak() ? "🔊" : "🔈");
    }

    private void tick() {
        long next = Long.MAX_VALUE; String label = "";
        JSONArray t = arr("offline.timers"); int running = 0;
        for (int i = 0; i < t.length(); i++) {
            JSONObject o = t.optJSONObject(i); long end = o.optLong("endsAt");
            if (end > System.currentTimeMillis()) { running++; if (end < next) { next = end; label = o.optString("label"); } }
        }
        if (running == 0) timerLine.setVisibility(GONE);
        else {
            long left = (next - System.currentTimeMillis()) / 1000;
            timerLine.setText("⏱ " + label + "  " + String.format(Locale.US, "%d:%02d", left / 60, left % 60) + (running > 1 ? "  (+" + (running - 1) + " more)" : ""));
            timerLine.setVisibility(VISIBLE);
        }
        ui.postDelayed(this::tick, 1000);
    }

    private void reloadMessages() {
        list.removeAllViews();
        JSONArray m = arr("offline.messages");
        if (m.length() == 0) bubble("assistant", "Hi! You're not connected to a computer, but I can still set timers and reminders and take notes. Anything that needs your computer, I'll save and send when you connect.", false);
        for (int i = Math.max(0, m.length() - 60); i < m.length(); i++) { JSONObject o = m.optJSONObject(i); bubble(o.optString("role"), o.optString("text"), false); }
        scrollEnd();
    }

    private void bubble(String role, String text, boolean save) {
        TextView t = label(text, 16, role.equals("user") ? 0xFF12081F : TEXT, false);
        t.setBackground(round(role.equals("user") ? ACCENT : SURFACE, 16));
        t.setPadding(dp(12), dp(9), dp(12), dp(9));
        LinearLayout row = new LinearLayout(act);
        row.setGravity(role.equals("user") ? Gravity.END : Gravity.START);
        LayoutParams tp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        t.setMaxWidth((int) (getResources().getDisplayMetrics().widthPixels * 0.78));
        row.addView(t, tp);
        LayoutParams rp = new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT); rp.topMargin = dp(8);
        list.addView(row, rp);
        if (save) append("offline.messages", item("role", role, "text", text), 200);
    }
    private void scrollEnd() { scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN)); }

    // ---------- understanding (basic mode) ----------
    private void send(String raw) {
        String text = raw.trim();
        if (text.isEmpty()) return;
        field.setText("");
        bubble("user", text, true);
        String reply = handle(text);
        bubble("assistant", reply, true);
        refreshHeader(); scrollEnd();
        if (speak() && tts != null) tts.speak(reply, TextToSpeech.QUEUE_FLUSH, null, "violet");
    }

    private static long amount(String t) {
        Matcher m = Pattern.compile("(\\d+(?:\\.\\d+)?)\\s*(seconds?|secs?|s\\b|minutes?|mins?|m\\b|hours?|hrs?|h\\b)").matcher(t);
        if (!m.find()) return -1;
        double n = Double.parseDouble(m.group(1)); String u = m.group(2);
        return Math.round(u.startsWith("h") ? n * 3600 : u.startsWith("m") ? n * 60 : n);
    }

    private String handle(String raw) {
        String t = raw.toLowerCase(Locale.US);
        if (t.contains("timer")) {
            long secs = amount(t);
            if (secs > 0) { alarm("⏱ Timer", "Time's up!", System.currentTimeMillis() + secs * 1000); append("offline.timers", item("label", "Timer", "endsAt", System.currentTimeMillis() + secs * 1000), 20); return "Timer set for " + nice(secs) + "."; }
        }
        if (t.startsWith("remind me")) {
            Matcher w = Pattern.compile("\\bto\\b\\s+(.+)$").matcher(raw);
            String what = w.find() ? w.group(1).trim() : "Reminder";
            long when = -1;
            if (t.contains(" in ")) { long s = amount(t); if (s > 0) when = System.currentTimeMillis() + s * 1000; }
            Matcher at = Pattern.compile("at (\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?").matcher(t);
            if (when < 0 && at.find()) {
                int h = Integer.parseInt(at.group(1)), mi = at.group(2) == null ? 0 : Integer.parseInt(at.group(2));
                if ("pm".equals(at.group(3)) && h < 12) h += 12; if ("am".equals(at.group(3)) && h == 12) h = 0;
                Calendar c = Calendar.getInstance(); c.set(Calendar.HOUR_OF_DAY, h); c.set(Calendar.MINUTE, mi); c.set(Calendar.SECOND, 0);
                if (c.getTimeInMillis() < System.currentTimeMillis()) c.add(Calendar.DAY_OF_MONTH, 1);
                when = c.getTimeInMillis();
            }
            if (when > 0) {
                alarm("🔔 Violet", what, when);
                String nice = new SimpleDateFormat("h:mm a", Locale.US).format(new Date(when));
                append("offline.reminders", item("text", what + " (" + nice + ")", "at", System.currentTimeMillis()), 200);
                return "Okay, I'll remind you at " + nice + ": " + what;
            }
        }
        for (String p : new String[]{ "note:", "note ", "remember that ", "remember " }) {
            if (t.startsWith(p)) {
                String n = raw.substring(p.length()).trim();
                append("offline.notes", item("text", n, "at", System.currentTimeMillis()), 300);
                return "Saved to your notes.";
            }
        }
        if (t.contains("my notes") || t.equals("notes")) {
            JSONArray n = arr("offline.notes"); if (n.length() == 0) return "You don't have any notes yet.";
            StringBuilder sb = new StringBuilder("Your notes:");
            for (int i = Math.max(0, n.length() - 10); i < n.length(); i++) sb.append("\n• ").append(n.optJSONObject(i).optString("text"));
            return sb.toString();
        }
        JSONArray q = arr("offline.queue"); q.put(raw); putArr("offline.queue", q, 50);
        return "I can't do that without your computer, so I saved it. I'll send it when you connect (" + q.length() + " waiting).";
    }
    private static String nice(long s) { return s < 90 ? s + " seconds" : s < 5400 ? Math.round(s / 60.0) + " minutes" : String.format(Locale.US, "%.1f hours", s / 3600.0); }

    // ---------- notifications ----------
    private void alarm(String title, String body, long at) {
        if (Build.VERSION.SDK_INT >= 33 && act.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            act.requestPermissions(new String[]{ Manifest.permission.POST_NOTIFICATIONS }, 9);
        }
        NotificationManager nm = (NotificationManager) act.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Timers and reminders", NotificationManager.IMPORTANCE_HIGH));
        }
        int id = (int) (at % Integer.MAX_VALUE);
        Intent i = new Intent(act, VioletAlarmReceiver.class).putExtra("title", title).putExtra("body", body).putExtra("id", id);
        PendingIntent pi = PendingIntent.getBroadcast(act, id, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        AlarmManager am = (AlarmManager) act.getSystemService(Context.ALARM_SERVICE);
        if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        else am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        JSONArray ids = arr("offline.alarmIds"); ids.put(id); putArr("offline.alarmIds", ids, 100);
    }

    private void cancelAlarms() {
        AlarmManager am = (AlarmManager) act.getSystemService(Context.ALARM_SERVICE);
        JSONArray ids = arr("offline.alarmIds");
        for (int k = 0; k < ids.length(); k++) {
            int id = ids.optInt(k);
            PendingIntent pi = PendingIntent.getBroadcast(act, id, new Intent(act, VioletAlarmReceiver.class), PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
            if (pi != null) am.cancel(pi);
        }
        prefs.edit().putString("offline.alarmIds", "[]").putString("offline.timers", "[]").apply();
    }

    // ---------- settings ----------
    private AlertDialog.Builder dialog() { return new AlertDialog.Builder(act, android.R.style.Theme_DeviceDefault_Dialog_Alert); }

    private void showSettings() {
        String[] items = {
            "Read replies aloud: " + (speak() ? "On" : "Off"),
            "Notes (" + arr("offline.notes").length() + ")",
            "Saved for your computer (" + arr("offline.queue").length() + ")",
            "Cancel timers and reminders",
            "Clear offline chat",
            "Your computers"
        };
        dialog().setTitle("Offline settings").setItems(items, (d, w) -> {
            switch (w) {
                case 0: prefs.edit().putBoolean("offline.speak", !speak()).apply(); refreshHeader(); break;
                case 1: showNotes(); break;
                case 2: showQueue(); break;
                case 3: cancelAlarms(); refreshHeader(); break;
                case 4: prefs.edit().putString("offline.messages", "[]").apply(); reloadMessages(); break;
                default: host.computers();
            }
        }).setNegativeButton("Done", null).show();
    }

    private void showNotes() {
        JSONArray n = arr("offline.notes");
        StringBuilder sb = new StringBuilder();
        for (int i = Math.max(0, n.length() - 25); i < n.length(); i++) sb.append("• ").append(n.optJSONObject(i).optString("text")).append("\n");
        AlertDialog.Builder b = dialog().setTitle("Notes (" + n.length() + ")").setMessage(n.length() == 0 ? "No notes yet. Say \"note: …\"." : sb.toString().trim()).setPositiveButton("OK", null);
        if (n.length() > 0) b.setNeutralButton("Delete all", (d, w) -> prefs.edit().putString("offline.notes", "[]").apply());
        b.show();
    }

    private void showQueue() {
        JSONArray q = arr("offline.queue");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < q.length(); i++) sb.append(i + 1).append(". ").append(q.optString(i)).append("\n");
        AlertDialog.Builder b = dialog().setTitle("Saved for your computer").setMessage(q.length() == 0 ? "Nothing yet." : sb.toString().trim()).setPositiveButton("OK", null);
        if (q.length() > 0) b.setNeutralButton("Clear all", (d, w) -> { prefs.edit().putString("offline.queue", "[]").apply(); refreshHeader(); });
        b.show();
    }

    // ---------- for MainActivity: what to send when the computer is back ----------
    static JSONArray queue(SharedPreferences p) { try { return new JSONArray(p.getString("offline.queue", "[]")); } catch (Exception e) { return new JSONArray(); } }
    static void clearQueue(SharedPreferences p) { p.edit().putString("offline.queue", "[]").apply(); }
    /** Notes + reminders made since the last sync, as [{kind, text}] */
    static JSONArray unsynced(SharedPreferences p) {
        long since = p.getLong("offline.syncedAt", 0);
        JSONArray out = new JSONArray();
        for (String[] k : new String[][]{ { "offline.notes", "note" }, { "offline.reminders", "reminder" } }) {
            try {
                JSONArray a = new JSONArray(p.getString(k[0], "[]"));
                for (int i = 0; i < a.length(); i++) { JSONObject o = a.getJSONObject(i); if (o.optLong("at") > since) out.put(item("kind", k[1], "text", o.optString("text"))); }
            } catch (Exception ignored) { }
        }
        return out;
    }

}
