package app.together;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.CookieManager;
import org.json.JSONArray;
import org.json.JSONObject;

/** Looks for new movie night invites about every 15 minutes, the most often Android allows, so it costs almost no battery. */
public class InviteCheck extends JobService {
  static void schedule(Context c) {
    JobScheduler s = c.getSystemService(JobScheduler.class);
    if (s.getPendingJob(1) != null) return;
    s.schedule(new JobInfo.Builder(1, new ComponentName(c, InviteCheck.class)).setPeriodic(15 * 60 * 1000L).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build());
  }
  @Override public boolean onStartJob(JobParameters p) {
    String server = Address.get(this), cookie = server.isEmpty() ? null : CookieManager.getInstance().getCookie(server);
    if (cookie == null || MainActivity.visible) return false;
    new Thread(() -> {
      try { check(server, cookie); } catch (Exception ignored) { /* offline: the next run tries again */ }
      jobFinished(p, false);
    }).start();
    return true;
  }
  @Override public boolean onStopJob(JobParameters p) { return false; }

  private void check(String server, String cookie) throws Exception {
    String body = Address.fetch(server + "/api/me", cookie);
    if (body == null) return;
    JSONArray list = new JSONObject(body).getJSONArray("notifications");
    SharedPreferences prefs = getSharedPreferences("app", MODE_PRIVATE);
    long last = prefs.getLong("noticed", 0), newest = last;
    for (int i = 0; i < list.length(); i++) {
      JSONObject n = list.getJSONObject(i);
      long at = n.getLong("at");
      newest = Math.max(newest, at);
      // Skip what's been read, already shown, or long past.
      if (n.getInt("seen") == 0 && at > last && at > System.currentTimeMillis() - 6 * 3600000L) show(n.getString("text"), n.isNull("roomId") ? "" : n.getString("roomId"));
    }
    prefs.edit().putLong("noticed", newest).apply();
  }
  private void show(String text, String room) {
    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
    NotificationManager nm = getSystemService(NotificationManager.class);
    nm.createNotificationChannel(new NotificationChannel("invites", "Movie night invites", NotificationManager.IMPORTANCE_HIGH));
    Intent open = new Intent(this, MainActivity.class).putExtra("room", room).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    PendingIntent tap = PendingIntent.getActivity(this, room.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    nm.notify(room.hashCode(), new Notification.Builder(this, "invites").setSmallIcon(R.drawable.ic_note).setColor(0xFFA78BFA)
      .setContentTitle("It's movie night").setContentText(text).setContentIntent(tap).setAutoCancel(true).build());
  }
}
