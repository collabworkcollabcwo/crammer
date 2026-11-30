package com.crammer.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import org.json.JSONObject;

import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Keeps the widgets live. Holds one WebSocket to Binance for every coin on any widget and redraws the
 * widgets once a second. Runs as a foreground service (that is what the small ongoing notification is),
 * because Android only lets foreground services stay connected in the background.
 * The stream is dropped while the screen is off and resumed the moment it turns on.
 */
public class PriceService extends Service {
    private static final String TAG = "Crammer";
    private static final String CHANNEL = "live_prices";
    private static final int NOTE_ID = 1;
    private static final String HOST = "fstream.binance.com";
    private static final long REDRAW_MS = 1000;

    private final Object lock = new Object();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final AtomicBoolean redrawQueued = new AtomicBoolean();
    private volatile boolean running;
    private volatile boolean screenOn = true;
    private volatile MiniWs ws;
    private volatile String key = "";
    private long lastRedraw;
    private Thread worker;

    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) {
                screenOn = false;
                closeSocket();
            } else {
                screenOn = true;
                wake();
            }
        }
    };

    /** Ask Android to run the service. Quietly does nothing if Android refuses a background start. */
    static void start(Context c) {
        Intent i = new Intent(c, PriceService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (RuntimeException e) {
            // Android 12+ blocks background starts unless battery use is unrestricted; the next
            // foreground moment (opening the app, tapping the widget) starts it instead.
            Log.w(TAG, "service start refused: " + e);
        }
    }

    static void stop(Context c) {
        c.stopService(new Intent(c, PriceService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        goForeground();
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        screenOn = pm == null || pm.isInteractive();
        IntentFilter f = new IntentFilter();
        f.addAction(Intent.ACTION_SCREEN_ON);
        f.addAction(Intent.ACTION_SCREEN_OFF);
        f.addAction(Intent.ACTION_USER_PRESENT);
        // screen on/off are system broadcasts; nothing outside the app needs to reach this receiver
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screen, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(screen, f);
        running = true;
        worker = new Thread(this::loop, "crammer-stream");
        worker.setDaemon(true);
        worker.start();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        goForeground();
        TreeSet<String> coins = Prefs.allCoins(this);
        if (coins.isEmpty()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        // the coin list may have changed → reconnect with the new set
        if (!keyOf(coins).equals(key)) closeSocket();
        wake();
        return START_STICKY;
    }

    private void goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Live prices", NotificationManager.IMPORTANCE_MIN);
            ch.setDescription("Keeps your Crammer price widget updating every second");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification n = b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Crammer")
                .setContentText("Live prices on your widget")
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(open)
                .build();
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(NOTE_ID, n);
        } catch (RuntimeException e) {
            Log.w(TAG, "could not enter foreground: " + e);
        }
    }

    private static String keyOf(TreeSet<String> coins) {
        StringBuilder sb = new StringBuilder();
        for (String c : coins) {
            if (sb.length() > 0) sb.append('/');
            String s = c.toLowerCase() + "usdt";
            // candle stream = the real last price, four times a second; mini ticker = the 24h reference
            sb.append(s).append("@kline_1m/").append(s).append("@miniTicker");
        }
        return sb.toString();
    }

    private void loop() {
        long backoff = 1000;
        while (running) {
            TreeSet<String> coins = Prefs.allCoins(this);
            if (coins.isEmpty()) {
                ui.post(this::stopSelf);
                return;
            }
            if (!screenOn) {
                pause(60_000);
                continue;
            }
            String k = keyOf(coins);
            key = k;
            MiniWs w = new MiniWs();
            ws = w;
            long connectedAt = 0;
            try {
                w.connect(HOST, "/market/stream?streams=" + k);
                connectedAt = System.currentTimeMillis();
                w.readLoop(this::onMessage);
            } catch (Exception e) {
                Log.d(TAG, "stream ended: " + e);
            } finally {
                w.close();
                ws = null;
            }
            if (!running) return;
            // a link that held for a while reconnects at once; repeated failures back off (max 15s)
            backoff = connectedAt > 0 && System.currentTimeMillis() - connectedAt > 10_000 ? 1000 : Math.min(15_000, backoff * 2);
            if (screenOn && k.equals(keyOf(Prefs.allCoins(this)))) pause(backoff);
        }
    }

    private void onMessage(String text) {
        try {
            JSONObject d = new JSONObject(text).optJSONObject("data");
            if (d == null) return;
            String sym = d.optString("s");
            if (!sym.endsWith("USDT")) return;
            String coin = sym.substring(0, sym.length() - 4);
            JSONObject k = d.optJSONObject("k");
            if (k != null) {
                Prices.setLast(coin, k.optDouble("c", 0));
            } else {
                Prices.setOpen24(coin, d.optDouble("o", 0));
                Prices.setLast(coin, d.optDouble("c", 0));
            }
            queueRedraw();
        } catch (Exception e) {
            // one malformed message is not worth dropping the stream for
        }
    }

    /** Redraw at most once a second, however fast prices arrive. */
    private void queueRedraw() {
        if (!redrawQueued.compareAndSet(false, true)) return;
        long wait = Math.max(0, REDRAW_MS - (System.currentTimeMillis() - lastRedraw));
        ui.postDelayed(() -> {
            redrawQueued.set(false);
            lastRedraw = System.currentTimeMillis();
            if (running) PriceWidgetProvider.renderAll(this);
        }, wait);
    }

    /**
     * Drops the current connection (the stream thread then reconnects or pauses as appropriate).
     * Always done on a background thread: this is called from the main thread (screen off, coin list
     * changed, shutdown) and Android crashes an app that touches the network there.
     */
    private void closeSocket() {
        final MiniWs w = ws;
        if (w == null) return;
        Thread t = new Thread(w::close, "crammer-close");
        t.setDaemon(true);
        t.start();
    }

    private void wake() {
        synchronized (lock) {
            lock.notifyAll();
        }
    }

    private void pause(long ms) {
        synchronized (lock) {
            try {
                lock.wait(ms);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        try {
            unregisterReceiver(screen);
        } catch (RuntimeException ignored) {
            // was never registered
        }
        closeSocket();
        wake();
        ui.removeCallbacksAndMessages(null);
        // show the widgets as paused rather than leaving a stale price looking live
        PriceWidgetProvider.renderAll(this);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
