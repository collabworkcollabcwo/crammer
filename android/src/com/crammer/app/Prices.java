package com.crammer.app;

import java.text.DecimalFormat;
import java.text.DecimalFormatSymbols;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;

/** Latest live prices, shared between the stream (writer) and the widgets (readers). */
final class Prices {
    static final class Quote {
        volatile double last; // latest traded price
        volatile double open24; // price 24h ago, for the % change
        volatile long ts; // when `last` arrived (ms)
    }

    private static final ConcurrentHashMap<String, Quote> MAP = new ConcurrentHashMap<>();
    /** when anything last arrived — lets the widget say whether it is live */
    static volatile long lastTick;

    private Prices() {
    }

    static Quote get(String coin) {
        return MAP.get(coin);
    }

    private static Quote of(String coin) {
        Quote q = MAP.get(coin);
        if (q == null) {
            q = new Quote();
            Quote prev = MAP.putIfAbsent(coin, q);
            if (prev != null) q = prev;
        }
        return q;
    }

    static void setLast(String coin, double last) {
        if (!(last > 0)) return;
        Quote q = of(coin);
        q.last = last;
        q.ts = System.currentTimeMillis();
        lastTick = q.ts;
    }

    static void setOpen24(String coin, double open) {
        if (open > 0) of(coin).open24 = open;
    }

    /** % change over 24h, or NaN while the 24h reference hasn't arrived. */
    static double pct(Quote q) {
        return q == null || !(q.open24 > 0) || !(q.last > 0) ? Double.NaN : (q.last / q.open24 - 1) * 100;
    }

    /** 58,912.7 · 1,639.16 · 71.000 · 0.05816 · 0.000023450 — more decimals for smaller prices. */
    static String fmtPrice(double v) {
        if (!(v > 0)) return "…";
        String pattern = v >= 10_000 ? "#,##0.0" : v >= 100 ? "#,##0.00" : v >= 1 ? "0.000" : v >= 0.01 ? "0.00000" : v >= 0.0001 ? "0.0000000" : "0.000000000";
        return new DecimalFormat(pattern, DecimalFormatSymbols.getInstance(Locale.US)).format(v);
    }

    /** "+1.3%" — for cells too narrow for the arrow and two decimals. */
    static String fmtPctShort(double p) {
        if (Double.isNaN(p)) return "";
        return (p > 0 ? "+" : p < 0 ? "-" : "") + String.format(Locale.US, Math.abs(p) >= 100 ? "%.0f%%" : "%.1f%%", Math.abs(p));
    }

    static String fmtPct(double p) {
        if (Double.isNaN(p)) return "";
        return (p > 0 ? "▲ " : p < 0 ? "▼ " : "") + String.format(Locale.US, "%.2f%%", Math.abs(p));
    }
}
