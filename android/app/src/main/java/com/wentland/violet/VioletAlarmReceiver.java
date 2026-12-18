// Shows the notification when an Offline Violet timer or reminder is due.
package com.wentland.violet;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** Shows the notification when a timer or reminder is due. */
public class VioletAlarmReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(OfflineScreen.CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(OfflineScreen.CHANNEL, "Timers and reminders", NotificationManager.IMPORTANCE_HIGH));
        }
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_IMMUTABLE);
        android.app.Notification n = new android.app.Notification.Builder(c, OfflineScreen.CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher).setContentTitle(i.getStringExtra("title")).setContentText(i.getStringExtra("body"))
                .setAutoCancel(true).setContentIntent(tap).build();
        nm.notify(i.getIntExtra("id", 1), n);
    }
}
