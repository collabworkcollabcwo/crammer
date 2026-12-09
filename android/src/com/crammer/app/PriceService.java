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

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Keeps the widgets live. Holds one WebSocket to Binance for every coin on any widget and redraws the
 * widgets once a second. Runs as a foreground service (that is what the small ongoing notification is),
 * because Android only lets foreground services stay connected in the background.
 * The stream is dropped while the screen is off and resumed the moment it turns on.
 *
 * The stream only speaks when a coin trades, so each time it is opened the coins' current prices are
 * also asked for once (askPrices): the widget is right from the first second, not from each coin's next
 * trade.
 */
public class PriceService extends Service {
    private static final String TAG = "Crammer";
    private static final String CHANNEL = "live_prices";
    private static final int NOTE_ID = 1;
    private static final String HOST = "fstream.binance.com";
    private static final String REST = "https://fapi.binance.com";
    private static final long REDRAW_MS = 1000;
    /** the wait before connecting again after a failure: doubles with every failure in a row, up to the second number */
    private static final long RETRY_FIRST_MS = 500;
    private static final long RETRY_MAX_MS = 15_000;

    private final Object lock = new Object();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final AtomicBoolean redrawQueued = new AtomicBoolean();
    private volatile boolean running;
    private volatile boolean screenOn = true;
    private volatile MiniWs ws;
    /** the connection was closed from here (screen off, other coins, shutdown), not lost */
    private volatile boolean dropped;
    private volatile String key = "";
    private volatile long lastRedraw;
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
        long retry = RETRY_FIRST_MS;
        while (running) {
            TreeSet<String> coins = Prefs.allCoins(this);
            if (coins.isEmpty()) {
                ui.post(this::stopSelf);
                return;
            }
            if (!screenOn) {
                retry = RETRY_FIRST_MS;
                pause(60_000);
                continue;
            }
            String k = keyOf(coins);
            key = k;
            MiniWs w = new MiniWs();
            dropped = false;
            ws = w;
            long began = System.currentTimeMillis();
            long connectedAt = 0;
            try {
                Prices.newStream();
                askPrices(w, coins);
                w.connect(HOST, "/market/stream?streams=" + k);
                connectedAt = System.currentTimeMillis();
                Log.d(TAG, "stream connected in " + (connectedAt - began) + " ms");
                w.readLoop(this::onMessage);
            } catch (Exception e) {
                Log.d(TAG, "stream ended: " + e);
            } finally {
                w.close();
                ws = null;
            }
            if (!running) return;
            // Closed from here (the screen went off, the coins changed): that is not a failure. Carry on
            // at once, and the next real failure starts with the short wait again. Counting these as
            // failures made a few short looks at the phone push the wait up to its 15 seconds.
            if (dropped || !screenOn || !k.equals(keyOf(Prefs.allCoins(this)))) {
                retry = RETRY_FIRST_MS;
                continue;
            }
            // a link that held for a while and then broke also starts with the short wait
            if (connectedAt > 0 && System.currentTimeMillis() - connectedAt > 10_000) retry = RETRY_FIRST_MS;
            pause(retry);
            retry = Math.min(RETRY_MAX_MS, retry * 2);
        }
    }

    /**
     * Binance's feeds only speak when a coin trades: a busy coin within a quarter of a second, a quiet
     * one perhaps not for a minute. Until then the widget would show nothing for it or, after the screen
     * was off, its price from before. So every time the stream is opened each coin's current price is
     * asked for as well, once. That answer and the feed can arrive in either order; Prices.setLast keeps
     * the newer of the two.
     */
    private void askPrices(final MiniWs w, final TreeSet<String> coins) {
        Thread t = new Thread(() -> {
            long began = System.currentTimeMillis();
            int got = 0;
            for (String coin : coins) {
                try {
                    if (ws != w) return; // that connection is over; the next one asks again
                    JSONObject j = new JSONObject(get(REST + "/fapi/v1/ticker/24hr?symbol=" + coin + "USDT"));
                    if (ws != w) return;
                    Prices.setOpen24(coin, j.optDouble("openPrice", 0));
                    // closeTime: when the coin last traded, on the exchange's clock
                    Prices.setLast(coin, j.optDouble("lastPrice", 0), j.optLong("closeTime"));
                    got++;
                    queueRedraw();
                } catch (Exception e) {
                    Log.d(TAG, "no current price for " + coin + ": " + e);
                }
            }
            Log.d(TAG, "current prices: " + got + " of " + coins.size() + " in " + (System.currentTimeMillis() - began) + " ms");
        }, "crammer-prices");
        t.setDaemon(true);
        t.start();
    }

    /** A small GET: the answer is a few hundred bytes. The connection is left open for the next coin. */
    private static String get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(6000);
        c.setReadTimeout(6000);
        c.setRequestProperty("User-Agent", "Crammer");
        try (InputStream is = c.getInputStream()) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] b = new byte[2048];
            int n;
            while ((n = is.read(b)) > 0) buf.write(b, 0, n);
            return buf.toString("UTF-8");
        }
    }

    private void onMessage(String text) {
        try {
            JSONObject d = new JSONObject(text).optJSONObject("data");
            if (d == null) return;
            String sym = d.optString("s");
            if (!sym.endsWith("USDT")) return;
            String coin = sym.substring(0, sym.length() - 4);
            long at = d.optLong("E"); // the exchange's time for this message
            JSONObject k = d.optJSONObject("k");
            if (k != null) {
                Prices.setLast(coin, k.optDouble("c", 0), at);
            } else {
                Prices.setOpen24(coin, d.optDouble("o", 0));
                Prices.setLast(coin, d.optDouble("c", 0), at);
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
        dropped = true;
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
