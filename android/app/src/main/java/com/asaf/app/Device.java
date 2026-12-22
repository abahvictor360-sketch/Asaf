package com.asaf.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.AlarmClock;
import android.provider.CalendarContract;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Things tasks can do on the phone itself, and staying awake while work goes on. */
@CapacitorPlugin(name = "Device")
public class Device extends Plugin {

    static final String DONE = "done";

    private boolean askedToNotify = false;

    @PluginMethod
    public void work(PluginCall call) {
        Context c = getContext();
        Intent i = new Intent(c, WorkService.class);
        try {
            if (call.getBoolean("on", false)) {
                if (Build.VERSION.SDK_INT >= 33 && !askedToNotify && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    askedToNotify = true;
                    ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 71);
                }
                ContextCompat.startForegroundService(c, i);
            } else c.stopService(i);
            call.resolve();
        } catch (Exception e) {
            // Android refuses to start this while the app is in the background. Work still goes on for a while.
            call.reject("Android did not allow background work now.");
        }
    }

    @PluginMethod
    public void notify(PluginCall call) {
        Context c = getContext();
        NotificationManager m = c.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) m.createNotificationChannel(new NotificationChannel(DONE, "Finished work and questions", NotificationManager.IMPORTANCE_DEFAULT));
        m.notify(2, new NotificationCompat.Builder(c, DONE)
            .setSmallIcon(R.drawable.ic_stat_asaf)
            .setContentTitle(call.getString("title", "Asaf"))
            .setContentText(call.getString("text", ""))
            .setContentIntent(openAsaf(c))
            .setAutoCancel(true)
            .build());
        call.resolve();
    }

    static PendingIntent openAsaf(Context c) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void start(PluginCall call, Intent i, JSObject result, String problem) {
        try {
            getActivity().startActivity(i);
            call.resolve(result);
        } catch (ActivityNotFoundException | SecurityException e) {
            call.reject(problem);
        }
    }

    @PluginMethod
    public void open(PluginCall call) {
        Uri u = Uri.parse(call.getString("url", ""));
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        String action;
        switch (scheme) {
            case "http": case "https": case "geo": action = Intent.ACTION_VIEW; break;
            case "mailto": case "sms": action = Intent.ACTION_SENDTO; break;
            // Shows the number; the person presses call.
            case "tel": action = Intent.ACTION_DIAL; break;
            default: call.reject("This kind of link cannot be opened."); return;
        }
        start(call, new Intent(action, u), new JSObject(), "No app on this device can open that.");
    }

    @PluginMethod
    public void openApp(PluginCall call) {
        String want = call.getString("name", "").trim().toLowerCase(Locale.ROOT);
        PackageManager pm = getContext().getPackageManager();
        List<ResolveInfo> apps = pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0);
        ResolveInfo best = null;
        List<String> names = new ArrayList<>();
        for (ResolveInfo r : apps) {
            String label = r.loadLabel(pm).toString();
            String l = label.toLowerCase(Locale.ROOT);
            names.add(label);
            if (l.equals(want)) { best = r; break; }
            if (best == null && !want.isEmpty() && l.contains(want)) best = r;
        }
        if (best == null) {
            java.util.Collections.sort(names, String.CASE_INSENSITIVE_ORDER);
            call.reject("There is no app with that name. Installed: " + String.join(", ", names));
            return;
        }
        Intent i = pm.getLaunchIntentForPackage(best.activityInfo.packageName);
        if (i == null) { call.reject("This app cannot be opened."); return; }
        start(call, i, new JSObject().put("name", best.loadLabel(pm).toString()), "This app cannot be opened.");
    }

    @PluginMethod
    public void setAlarm(PluginCall call) {
        Intent i = new Intent(AlarmClock.ACTION_SET_ALARM)
            .putExtra(AlarmClock.EXTRA_HOUR, call.getInt("hour", 8))
            .putExtra(AlarmClock.EXTRA_MINUTES, call.getInt("minute", 0))
            .putExtra(AlarmClock.EXTRA_MESSAGE, call.getString("label", ""))
            .putExtra(AlarmClock.EXTRA_SKIP_UI, true);
        ArrayList<Integer> days = new ArrayList<>();
        JSArray list = call.getArray("days", new JSArray());
        for (int n = 0; n < list.length(); n++) days.add(list.optInt(n));
        if (!days.isEmpty()) i.putExtra(AlarmClock.EXTRA_DAYS, days);
        start(call, i, new JSObject(), "There is no clock app that can do this.");
    }

    @PluginMethod
    public void setTimer(PluginCall call) {
        Intent i = new Intent(AlarmClock.ACTION_SET_TIMER)
            .putExtra(AlarmClock.EXTRA_LENGTH, call.getInt("seconds", 60))
            .putExtra(AlarmClock.EXTRA_MESSAGE, call.getString("label", ""))
            .putExtra(AlarmClock.EXTRA_SKIP_UI, true);
        start(call, i, new JSObject(), "There is no clock app that can do this.");
    }

    @PluginMethod
    public void addEvent(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_INSERT, CalendarContract.Events.CONTENT_URI)
            .putExtra(CalendarContract.Events.TITLE, call.getString("title", ""))
            .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, time(call, "start"))
            .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, time(call, "end"))
            .putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, call.getBoolean("allDay", false))
            .putExtra(CalendarContract.Events.EVENT_LOCATION, call.getString("location", ""))
            .putExtra(CalendarContract.Events.DESCRIPTION, call.getString("notes", ""));
        start(call, i, new JSObject().put("saved", false), "There is no calendar app on this device.");
    }

    private static long time(PluginCall call, String key) {
        return (long) call.getData().optDouble(key, System.currentTimeMillis());
    }
}
