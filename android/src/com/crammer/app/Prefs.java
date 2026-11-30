package com.crammer.app;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;

import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;

/** Which coins each widget shows. Stored as "w_<widgetId>" → "BTC,ETH,SOL". */
final class Prefs {
    static final int MAX_COINS = 4;
    private static final String FILE = "crammer";

    private Prefs() {
    }

    private static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static List<String> coins(Context c, int widgetId) {
        List<String> out = new ArrayList<>();
        String s = sp(c).getString("w_" + widgetId, "");
        for (String p : s.split(",")) {
            String t = p.trim();
            if (!t.isEmpty() && out.size() < MAX_COINS && !out.contains(t)) out.add(t);
        }
        return out;
    }

    static void setCoins(Context c, int widgetId, List<String> coins) {
        StringBuilder sb = new StringBuilder();
        for (String coin : coins) {
            if (sb.length() > 0) sb.append(',');
            sb.append(coin);
        }
        sp(c).edit().putString("w_" + widgetId, sb.toString()).apply();
    }

    static void remove(Context c, int widgetId) {
        sp(c).edit().remove("w_" + widgetId).apply();
    }

    static int[] widgetIds(Context c) {
        return AppWidgetManager.getInstance(c).getAppWidgetIds(new ComponentName(c, PriceWidgetProvider.class));
    }

    /** Every coin shown on any widget — what the live stream needs to follow. Sorted, so it's a stable key. */
    static TreeSet<String> allCoins(Context c) {
        TreeSet<String> all = new TreeSet<>();
        for (int id : widgetIds(c)) all.addAll(coins(c, id));
        return all;
    }
}
