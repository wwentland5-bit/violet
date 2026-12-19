// Violet home screen widget (Android): what Violet is working on.
//
// It asks your computers directly (https://<computer>/api/progress over Tailscale;
// the computer only answers your own devices), so it updates even when the app is
// closed: every minute while Violet is working, otherwise every 30 minutes.
// The app also nudges it the moment a task starts or finishes.
package com.wentland.violet;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

public class VioletWidget extends AppWidgetProvider {
    static final String REFRESH = "com.wentland.violet.WIDGET_REFRESH";

    /** Ask every Violet widget on the home screen to redraw now */
    static void refresh(Context c) {
        Intent i = new Intent(c, VioletWidget.class).setAction(REFRESH);
        c.sendBroadcast(i);
    }

    @Override public void onReceive(Context c, Intent i) {
        super.onReceive(c, i);
        if (REFRESH.equals(i.getAction())) {
            AppWidgetManager m = AppWidgetManager.getInstance(c);
            onUpdate(c, m, m.getAppWidgetIds(new ComponentName(c, VioletWidget.class)));
        }
    }

    @Override public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        if (ids == null || ids.length == 0) return;
        final PendingResult async = goAsync();
        final Context app = c.getApplicationContext();
        new Thread(() -> {
            try { draw(app, m, ids, load(app)); }
            catch (Exception ignored) { }
            finally { async.finish(); }
        }).start();
    }

    /** Best answer: a computer that's working > what the app last shared > something that just finished */
    private static JSONObject load(Context c) {
        SharedPreferences p = c.getSharedPreferences("violet", Context.MODE_PRIVATE);
        JSONObject finished = null, appTask = null;
        try {
            JSONObject t = new JSONObject(p.getString("widget.task", "{}"));
            if (System.currentTimeMillis() - t.optLong("updated") < 600000) appTask = t;
        } catch (Exception ignored) { }
        try {
            JSONArray cs = new JSONArray(p.getString("computers", "[]"));
            for (int i = 0; i < Math.min(4, cs.length()); i++) {
                JSONObject comp = cs.optJSONObject(i); if (comp == null) continue;
                String url = comp.optString("url"); if (url.isEmpty()) continue;
                JSONObject j = get(url + (url.endsWith("/") ? "" : "/") + "api/progress");
                if (j == null) continue;
                String name = comp.optString("name", "");
                if (j.optBoolean("active")) { j.put("computer", name); return j; }
                JSONObject last = j.optJSONObject("last");
                if (last != null && System.currentTimeMillis() - last.optLong("finishedAt") < 900000
                        && (finished == null || last.optLong("finishedAt") > finished.optLong("finishedAt"))) finished = last;
            }
        } catch (Exception ignored) { }
        if (appTask != null && appTask.optBoolean("active")) return appTask;
        if (finished != null) { try { finished.put("done", true); } catch (Exception ignored) { } return finished; }
        return appTask != null && !appTask.optBoolean("active") ? withDone(appTask) : null;
    }
    private static JSONObject withDone(JSONObject t) { try { t.put("done", true); } catch (Exception ignored) { } return t; }

    private static JSONObject get(String u) {
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(u).openConnection();
            con.setConnectTimeout(4000); con.setReadTimeout(4000);
            if (con.getResponseCode() != 200) return null;
            InputStream in = con.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[4096]; int n;
            while ((n = in.read(b)) > 0 && out.size() < 65536) out.write(b, 0, n);
            return new JSONObject(out.toString("UTF-8"));
        } catch (Exception e) { return null; }
        finally { if (con != null) con.disconnect(); }
    }

    private static void draw(Context c, AppWidgetManager m, int[] ids, JSONObject t) {
        SharedPreferences p = c.getSharedPreferences("violet", Context.MODE_PRIVATE);
        boolean words = !"bar".equals(p.getString("progressMode", "words"));
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.violet_widget);
        boolean working = t != null && t.optBoolean("active");
        if (working) {
            int pct = Math.max(2, Math.min(100, t.optInt("percent")));
            int step = t.optInt("step"), of = t.optInt("of");
            v.setTextViewText(R.id.w_head, "Violet is working · " + pct + "%");
            v.setTextViewText(R.id.w_title, words ? t.optString("title", "Working…") : "Working…");
            v.setViewVisibility(R.id.w_bar, View.VISIBLE);
            v.setProgressBar(R.id.w_bar, 100, pct, false);
            String where = t.optString("computer", "");
            v.setTextViewText(R.id.w_label, words
                    ? t.optString("label", "") + (of > 0 ? " · step " + step + " of " + of : "") + (where.isEmpty() ? "" : " · " + where)
                    : (of > 0 ? "Step " + step + " of " + of : ""));
        } else if (t != null && t.optBoolean("done")) {
            boolean ok = t.optBoolean("ok", true);
            v.setTextViewText(R.id.w_head, ok ? "Violet · Done ✓" : "Violet · Stopped");
            v.setTextViewText(R.id.w_title, words ? t.optString("title", ok ? "Done" : "Stopped") : (ok ? "Done" : "Stopped"));
            v.setViewVisibility(R.id.w_bar, View.GONE);
            v.setTextViewText(R.id.w_label, "Tap to open Violet");
        } else {
            v.setTextViewText(R.id.w_head, "Violet");
            v.setTextViewText(R.id.w_title, "Tap to talk");
            v.setViewVisibility(R.id.w_bar, View.GONE);
            v.setTextViewText(R.id.w_label, "Shows progress while Violet works");
        }
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        v.setOnClickPendingIntent(R.id.w_root, PendingIntent.getActivity(c, 7, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        for (int id : ids) m.updateAppWidget(id, v);

        // While working: look again in a minute (the system may stretch this a little to save battery)
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        PendingIntent again = PendingIntent.getBroadcast(c, 8, new Intent(c, VioletWidget.class).setAction(REFRESH), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        if (working) am.set(AlarmManager.RTC, System.currentTimeMillis() + 60000, again);
        else am.cancel(again);
    }
}
