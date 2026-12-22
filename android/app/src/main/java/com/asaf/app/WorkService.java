package com.asaf.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/** Shows "Asaf is working" and keeps the app running while it is not on screen. */
public class WorkService extends Service {

    private static final String CHANNEL = "work";
    private PowerManager.WakeLock lock;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (Build.VERSION.SDK_INT >= 26) getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL, "Working in the background", NotificationManager.IMPORTANCE_LOW));
        ServiceCompat.startForeground(this, 1, new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_asaf)
            .setContentTitle("Asaf is working")
            .setContentText("You can use other apps. Asaf will tell you when it is done.")
            .setContentIntent(Device.openAsaf(this))
            .setOngoing(true)
            .build(), Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC : 0);
        if (lock == null) {
            lock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "asaf:work");
            lock.acquire(6 * 60 * 60 * 1000L);
        }
        return START_NOT_STICKY;
    }

    /** Android allows six hours of this a day. */
    @Override
    public void onTimeout(int startId, int type) {
        stopSelf();
    }

    /** Closing the app from the recent apps list stops the work, so the notice must go too. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (lock != null && lock.isHeld()) lock.release();
        lock = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
