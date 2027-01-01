package app.stormusic;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground dataSync service keeping offline downloads and Spotify library/playlist
 * synchronization alive reliably while the app is minimized or the screen is locked.
 */
public final class BackgroundSyncService extends Service {
    private static final String CHANNEL_ID = "stormusic_sync";
    private static final int NOTIFICATION_ID = 4107;
    private static final long POLL_INTERVAL_MS = 1500L;
    private static final long WAKE_LOCK_TIMEOUT_MS = 15 * 60 * 1000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService statusExecutor = Executors.newSingleThreadExecutor();
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private Notification lastNotification;
    private boolean polling;
    private boolean destroyed;

    static void ensureRunning(Context context) {
        if (context == null) return;
        Context app = context.getApplicationContext();
        Intent intent = new Intent(app, BackgroundSyncService.class);
        try {
            ContextCompat.startForegroundService(app, intent);
        } catch (Exception ignored) {
            // Android 12+ may restrict background FGS starts if triggered when app is already hidden;
            // Python workers still continue in-process whenever the app is active.
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        createChannel();
        acquireLocks();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = lastNotification != null
                ? lastNotification
                : buildNotification("Sincronizando Stormusic", "Preparando em segundo plano…", 0, 0, true);
        lastNotification = notification;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        if (!polling) {
            polling = true;
            mainHandler.post(pollTick);
        }
        return START_NOT_STICKY;
    }

    @Override public void onTimeout(int startId, int fgsType) {
        // Android 15 (API 35) dataSync FGS timeout compliance: release cleanly without crashing.
        stopGracefully();
    }

    @Override public IBinder onBind(Intent intent) {
        return null;
    }

    private final Runnable pollTick = new Runnable() {
        @Override public void run() {
            if (destroyed) return;
            statusExecutor.execute(() -> {
                JSONObject status = LocalEngine.backgroundStatus(getApplicationContext());
                mainHandler.post(() -> {
                    if (destroyed) return;
                    if (status == null || !status.optBoolean("active", false)) {
                        stopGracefully();
                        return;
                    }
                    refreshWakeLock();
                    updateNotification(status);
                    mainHandler.postDelayed(pollTick, POLL_INTERVAL_MS);
                });
            });
        }
    };

    private void updateNotification(JSONObject s) {
        boolean dlRunning = s.optBoolean("downloadsRunning", false);
        int dlDone = s.optInt("downloadsDone", 0);
        int dlTotal = s.optInt("downloadsTotal", 0);
        boolean spRunning = s.optBoolean("spotifyRunning", false);
        boolean spBackoff = s.optBoolean("spotifyBackingOff", false);
        int spDone = s.optInt("spotifyDone", 0);
        int spTotal = s.optInt("spotifyTotal", 0);

        String title;
        String detail;
        int progress = 0;
        int max = 0;
        boolean indeterminate = true;

        if (dlRunning && (spRunning || spBackoff)) {
            title = "Stormusic em segundo plano";
            detail = "Baixando " + dlDone + "/" + Math.max(dlDone, dlTotal)
                    + " • Spotify " + spDone + "/" + Math.max(spDone, spTotal);
            max = Math.max(dlDone, dlTotal) + Math.max(spDone, spTotal);
            progress = dlDone + spDone;
            indeterminate = max <= 0;
        } else if (dlRunning) {
            title = "Baixando músicas offline";
            detail = dlTotal > 0 ? (dlDone + " de " + dlTotal + " faixas") : "Baixando em segundo plano…";
            max = dlTotal;
            progress = Math.min(dlDone, dlTotal);
            indeterminate = dlTotal <= 0;
        } else {
            title = "Sincronizando Spotify";
            detail = spBackoff
                    ? "Aguardando rede para continuar (" + spDone + "/" + Math.max(spDone, spTotal) + ")"
                    : (spTotal > 0 ? (spDone + " de " + spTotal + " faixas") : "Sincronizando em segundo plano…");
            max = spTotal;
            progress = Math.min(spDone, spTotal);
            indeterminate = spBackoff || spTotal <= 0;
        }

        Notification notification = buildNotification(title, detail, progress, max, indeterminate);
        lastNotification = notification;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, notification);
        }
    }

    private Notification buildNotification(String title, String content, int progress, int max, boolean indeterminate) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(
                this, 0, openIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_music)
                .setContentTitle(title)
                .setContentText(content)
                .setContentIntent(tap)
                .setOngoing(true)
                .setOnlyAlertOnce(true);
        if (max > 0 || indeterminate) {
            builder.setProgress(Math.max(0, max), Math.max(0, progress), indeterminate);
        }
        return builder.build();
    }

    private void createChannel() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Downloads e sincronização",
                NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Mantém downloads offline e sincronização do Spotify ativos em segundo plano.");
        channel.setShowBadge(false);
        nm.createNotificationChannel(channel);
    }

    private void acquireLocks() {
        try {
            PowerManager pm = getSystemService(PowerManager.class);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Stormusic:BackgroundSync");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
            }
        } catch (Exception ignored) { }
        try {
            WifiManager wm = getApplicationContext().getSystemService(WifiManager.class);
            if (wm != null) {
                int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                        : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifiLock = wm.createWifiLock(mode, "Stormusic:BackgroundWifi");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }
        } catch (Exception ignored) { }
    }

    private void refreshWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
            }
        } catch (Exception ignored) { }
    }

    private void releaseLocks() {
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) { }
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) { }
    }

    private void stopGracefully() {
        polling = false;
        mainHandler.removeCallbacks(pollTick);
        releaseLocks();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        destroyed = true;
        polling = false;
        mainHandler.removeCallbacks(pollTick);
        releaseLocks();
        statusExecutor.shutdownNow();
        super.onDestroy();
    }
}
