package com.crammer.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;

import java.util.List;

/**
 * The home-screen widget: up to four coins with their live price and 24h change.
 * It can be resized freely; the layout (side by side, stacked, or a 2×2 grid) and the text sizes
 * follow whatever shape it is given.
 */
public class PriceWidgetProvider extends AppWidgetProvider {
    private static final int[] CELL = {R.id.cell1, R.id.cell2, R.id.cell3, R.id.cell4};
    private static final int[] SYM = {R.id.sym1, R.id.sym2, R.id.sym3, R.id.sym4};
    private static final int[] PCT = {R.id.pct1, R.id.pct2, R.id.pct3, R.id.pct4};
    private static final int[] PX = {R.id.px1, R.id.px2, R.id.px3, R.id.px4};
    private static final int UP = 0xFF16C784;
    private static final int DOWN = 0xFFEA3943;
    private static final int MUTED = 0xFF7D8796;
    private static final int AMBER = 0xFFFFA028;
    /** no price for this long = the stream is not running */
    private static final long STALE_MS = 15_000;

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) render(context, manager, id);
        PriceService.start(context);
        WatchdogJob.schedule(context);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        render(context, manager, id); // resized → re-fit layout and text
    }

    @Override
    public void onDeleted(Context context, int[] ids) {
        for (int id : ids) Prefs.remove(context, id);
        PriceService.start(context); // re-reads the coin list (and stops itself if none are left)
    }

    @Override
    public void onDisabled(Context context) {
        // This notice can arrive late — after a new widget was already added — so check what exists
        // right now instead of trusting it. (The service also stops itself when no coins are left.)
        if (Prefs.widgetIds(context).length > 0) {
            PriceService.start(context);
            return;
        }
        PriceService.stop(context);
        WatchdogJob.cancel(context);
    }

    static void renderAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (int id : Prefs.widgetIds(context)) render(context, manager, id);
    }

    static void render(Context context, AppWidgetManager manager, int id) {
        List<String> coins = Prefs.coins(context, id);
        int n = coins.size();

        // size in dp (portrait: narrowest width, tallest height)
        Bundle o = manager.getAppWidgetOptions(id);
        int w = Math.max(60, o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 160));
        int h = Math.max(40, o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 160));

        // what each cell will say (needed first: the layout is chosen by how big the text can be)
        String[] price = new String[n];
        double[] pct = new double[n];
        Prices.Quote[] quote = new Prices.Quote[n];
        int longest = 4;
        for (int i = 0; i < n; i++) {
            quote[i] = Prices.get(coins.get(i));
            pct[i] = Prices.pct(quote[i]);
            price[i] = quote[i] == null ? "…" : Prices.fmtPrice(quote[i].last);
            longest = Math.max(longest, price[i].length());
        }

        // Try every arrangement (side by side, stacked, 2×2) and keep the one that lets the price be biggest.
        boolean showFoot = h >= 90;
        float innerW = w - 12f;
        float innerH = h - 12f - (showFoot ? 14f : 0f);
        int[][] options = n <= 1 ? new int[][]{{1, 1, R.layout.widget_tall}}
                : n == 2 ? new int[][]{{2, 1, R.layout.widget_wide}, {1, 2, R.layout.widget_tall}}
                : new int[][]{{2, 2, R.layout.widget_grid}, {n, 1, R.layout.widget_wide}, {1, n, R.layout.widget_tall}};
        int layout = options[0][2];
        float cellW = 0;
        float pxSize = -1;
        for (int[] opt : options) {
            float cw = innerW / opt[0] - 14f;
            float ch = innerH / opt[1] - 8f;
            // limited by width (per character of the longest price) and by height
            float size = Math.min(cw / (longest * 0.60f), ch * 0.42f);
            if (size > pxSize + 0.5f) {
                pxSize = size;
                cellW = cw;
                layout = opt[2];
            }
        }
        pxSize = clamp(pxSize, 11f, 46f);
        float small = clamp(pxSize * 0.46f, 9f, 16f);
        boolean narrow = cellW < 92f; // not enough room for "▲ 1.27%" next to the coin name

        RemoteViews rv = new RemoteViews(context.getPackageName(), layout);
        long now = System.currentTimeMillis();
        boolean live = now - Prices.lastTick < STALE_MS;

        for (int i = 0; i < 4; i++) {
            if (i >= n) {
                rv.setViewVisibility(CELL[i], View.GONE);
                continue;
            }
            String coin = coins.get(i);
            String label = coin.startsWith("1000") ? coin.substring(4) : coin;
            boolean flat = Double.isNaN(pct[i]) || pct[i] == 0;

            rv.setViewVisibility(CELL[i], View.VISIBLE);
            rv.setInt(CELL[i], "setBackgroundResource", flat ? R.drawable.cell_flat : pct[i] > 0 ? R.drawable.cell_up : R.drawable.cell_down);
            rv.setTextViewText(SYM[i], label);
            rv.setTextViewTextSize(SYM[i], TypedValue.COMPLEX_UNIT_SP, clamp(small * 1.1f, 10f, 17f));
            rv.setTextViewText(PCT[i], narrow ? Prices.fmtPctShort(pct[i]) : Prices.fmtPct(pct[i]));
            rv.setTextColor(PCT[i], flat ? MUTED : pct[i] > 0 ? UP : DOWN);
            rv.setTextViewTextSize(PCT[i], TypedValue.COMPLEX_UNIT_SP, small);
            rv.setTextViewText(PX[i], price[i]);
            rv.setTextViewTextSize(PX[i], TypedValue.COMPLEX_UNIT_SP, pxSize);
            rv.setTextColor(PX[i], live || quote[i] == null ? 0xFFFFFFFF : 0xFFB8C0CC);
        }

        rv.setViewVisibility(R.id.body, n == 0 ? View.GONE : View.VISIBLE);
        rv.setViewVisibility(R.id.empty, n == 0 ? View.VISIBLE : View.GONE);
        rv.setViewVisibility(R.id.foot, showFoot && n > 0 ? View.VISIBLE : View.GONE);
        // The footer is a system-driven timer of how long ago the last price arrived. Android keeps it
        // counting even if this app is stopped, so a stale widget can never pass itself off as live.
        if (Prices.lastTick == 0) {
            rv.setChronometer(R.id.foot, SystemClock.elapsedRealtime(), "connecting… tap to open", false);
            rv.setTextColor(R.id.foot, AMBER);
        } else {
            long base = SystemClock.elapsedRealtime() - (now - Prices.lastTick);
            rv.setChronometer(R.id.foot, base, live ? "● LIVE · price %s ago" : "paused %s ago · tap to resume", true);
            rv.setTextColor(R.id.foot, live ? UP : AMBER);
        }

        // tap: with no coins yet → choose them; otherwise open the app (which also restarts the stream)
        Intent tap = n == 0
                ? new Intent(context, WidgetConfigActivity.class).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                : new Intent(context, MainActivity.class);
        tap.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        rv.setOnClickPendingIntent(android.R.id.background, PendingIntent.getActivity(context, id, tap, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));

        manager.updateAppWidget(id, rv);
    }

    private static float clamp(float v, float lo, float hi) {
        return Math.max(lo, Math.min(hi, v));
    }
}
