package com.crammer.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * "Which coins would you like to add?" — shown when a widget is placed, and again whenever it is
 * reconfigured (long-press the widget → settings). Pick up to four from every coin on Binance futures.
 */
public class WidgetConfigActivity extends Activity {
    private static final int BG = 0xFF050608;
    private static final int PANEL = 0xFF10141A;
    private static final int LINE = 0xFF2A323D;
    private static final int TEXT = 0xFFEEF2F7;
    private static final int MUTED = 0xFF7D8796;
    private static final int ACCENT = 0xFFFFA028;
    private static final int UP = 0xFF16C784;
    private static final int DOWN = 0xFFEA3943;
    private static final String[] FALLBACK = {"BTC", "ETH", "SOL", "XRP", "BNB", "DOGE", "ADA", "AVAX", "LINK", "SUI", "HYPE", "TRX", "LTC", "DOT", "TON", "1000PEPE", "ZEC", "NEAR", "UNI", "AAVE"};

    private static final class Row {
        String coin;
        double last;
        double pct;
        double vol;
    }

    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private final List<String> picked = new ArrayList<>();
    private final List<Row> all = new ArrayList<>();
    private final List<Row> shown = new ArrayList<>();
    private String query = "";
    private LinearLayout chips;
    private Button save;
    private TextView status;
    private final BaseAdapter adapter = new CoinAdapter();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent in = getIntent();
        if (in != null && in.getExtras() != null) widgetId = in.getExtras().getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        // if the user backs out, the launcher must not add the widget
        setResult(RESULT_CANCELED, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId));
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }
        picked.addAll(Prefs.coins(this, widgetId));
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        setContentView(buildUi());
        refreshChips();
        for (String c : FALLBACK) {
            Row r = new Row();
            r.coin = c;
            all.add(r);
        }
        filter();
        loadCoins();
        // Android 13+ needs permission to show the small "live prices" notification the service runs under
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    /* ---------------- UI ---------------- */

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private GradientDrawable box(int fill, int stroke, float radiusDp) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(radiusDp));
        if (stroke != 0) d.setStroke(dp(1), stroke);
        return d;
    }

    private TextView text(String s, float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private View buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        root.setFitsSystemWindows(true);
        root.setPadding(dp(16), dp(14), dp(16), dp(12));

        root.addView(text("Which coins would you like to add?", 21, TEXT, true));
        TextView sub = text("Pick up to " + Prefs.MAX_COINS + ". The widget shows their live price, updated every second.", 13, MUTED, false);
        sub.setPadding(0, dp(4), 0, dp(10));
        root.addView(sub);

        chips = new LinearLayout(this);
        chips.setOrientation(LinearLayout.HORIZONTAL);
        chips.setMinimumHeight(dp(40));
        chips.setGravity(Gravity.CENTER_VERTICAL);
        root.addView(chips, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        EditText search = new EditText(this);
        search.setHint("Search — BTC, DOGE, PEPE…");
        search.setHintTextColor(MUTED);
        search.setTextColor(TEXT);
        search.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        search.setSingleLine(true);
        search.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        search.setBackground(box(PANEL, LINE, 12));
        search.setPadding(dp(14), dp(11), dp(14), dp(11));
        search.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {
            }

            @Override
            public void onTextChanged(CharSequence s, int a, int b, int c) {
                query = s.toString().trim().toUpperCase(Locale.US);
                filter();
            }

            @Override
            public void afterTextChanged(Editable s) {
            }
        });
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sp.topMargin = dp(8);
        root.addView(search, sp);

        status = text("Loading every coin…", 12, MUTED, false);
        status.setPadding(dp(2), dp(8), 0, dp(4));
        root.addView(status);

        ListView list = new ListView(this);
        list.setAdapter(adapter);
        list.setDivider(null);
        list.setCacheColorHint(0);
        list.setOnItemClickListener((parent, view, pos, id) -> toggle(shown.get(pos).coin));
        root.addView(list, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        save = new Button(this);
        save.setAllCaps(false);
        save.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        save.setTypeface(Typeface.DEFAULT_BOLD);
        save.setOnClickListener(v -> save());
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        bp.topMargin = dp(10);
        root.addView(save, bp);
        return root;
    }

    private void refreshChips() {
        chips.removeAllViews();
        if (picked.isEmpty()) {
            chips.addView(text("Tap coins below to add them", 13, MUTED, false));
        }
        for (final String c : picked) {
            TextView chip = text(label(c) + "  ✕", 14, 0xFF000000, true);
            chip.setBackground(box(ACCENT, 0, 20));
            chip.setPadding(dp(13), dp(7), dp(13), dp(7));
            chip.setOnClickListener(v -> toggle(c));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.rightMargin = dp(8);
            chips.addView(chip, lp);
        }
        boolean ok = !picked.isEmpty();
        save.setEnabled(ok);
        save.setText(ok ? "Add to widget  (" + picked.size() + "/" + Prefs.MAX_COINS + ")" : "Pick at least one coin");
        save.setTextColor(ok ? 0xFF000000 : MUTED);
        save.setBackground(box(ok ? ACCENT : PANEL, ok ? 0 : LINE, 14));
        adapter.notifyDataSetChanged();
    }

    private static String label(String coin) {
        return coin.startsWith("1000") ? coin.substring(4) : coin;
    }

    private void toggle(String coin) {
        if (picked.contains(coin)) picked.remove(coin);
        else if (picked.size() >= Prefs.MAX_COINS) {
            Toast.makeText(this, "Up to " + Prefs.MAX_COINS + " coins — remove one first", Toast.LENGTH_SHORT).show();
            return;
        } else picked.add(coin);
        refreshChips();
    }

    private void filter() {
        shown.clear();
        List<Row> prefix = new ArrayList<>();
        List<Row> rest = new ArrayList<>();
        for (Row r : all) {
            if (query.isEmpty() || r.coin.startsWith(query) || label(r.coin).startsWith(query)) prefix.add(r);
            else if (r.coin.contains(query)) rest.add(r);
        }
        shown.addAll(prefix);
        shown.addAll(rest);
        adapter.notifyDataSetChanged();
    }

    private final class CoinAdapter extends BaseAdapter {
        @Override
        public int getCount() {
            return shown.size();
        }

        @Override
        public Object getItem(int i) {
            return shown.get(i);
        }

        @Override
        public long getItemId(int i) {
            return i;
        }

        @Override
        public View getView(int i, View reuse, ViewGroup parent) {
            LinearLayout row = (LinearLayout) reuse;
            if (row == null) {
                row = new LinearLayout(WidgetConfigActivity.this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setPadding(dp(6), 0, dp(6), 0);
                row.setMinimumHeight(dp(54));
                TextView check = text("", 18, ACCENT, true);
                check.setWidth(dp(30));
                TextView sym = text("", 16, TEXT, true);
                TextView px = text("", 14, TEXT, false);
                px.setGravity(Gravity.END);
                px.setTypeface(Typeface.MONOSPACE);
                TextView pct = text("", 13, MUTED, true);
                pct.setGravity(Gravity.END);
                pct.setWidth(dp(84));
                row.addView(check);
                row.addView(sym, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                row.addView(px);
                row.addView(pct);
            }
            Row r = shown.get(i);
            boolean on = picked.contains(r.coin);
            ((TextView) row.getChildAt(0)).setText(on ? "✓" : "＋");
            ((TextView) row.getChildAt(0)).setTextColor(on ? ACCENT : 0xFF4A525E);
            ((TextView) row.getChildAt(1)).setText(label(r.coin));
            ((TextView) row.getChildAt(2)).setText(r.last > 0 ? Prices.fmtPrice(r.last) : "");
            TextView pct = (TextView) row.getChildAt(3);
            pct.setText(r.last > 0 ? Prices.fmtPct(r.pct) : "");
            pct.setTextColor(r.pct > 0 ? UP : r.pct < 0 ? DOWN : MUTED);
            row.setBackgroundColor(on ? 0x22FFA028 : 0);
            return row;
        }
    }

    /* ---------------- data ---------------- */

    /** Every USDT perpetual on Binance futures, most-traded first. Falls back to a short list offline. */
    private void loadCoins() {
        final Handler ui = new Handler(Looper.getMainLooper());
        new Thread(() -> {
            final List<Row> rows = new ArrayList<>();
            try {
                // Binance also lists stocks and commodities (NVDA, gold…) as futures; keep crypto only.
                // If that list can't be loaded, show everything rather than nothing.
                Set<String> crypto = new HashSet<>();
                try {
                    JSONArray syms = new JSONObject(get("https://fapi.binance.com/fapi/v1/exchangeInfo")).getJSONArray("symbols");
                    for (int i = 0; i < syms.length(); i++) {
                        JSONObject o = syms.getJSONObject(i);
                        if ("COIN".equals(o.optString("underlyingType")) && "PERPETUAL".equals(o.optString("contractType")) && "TRADING".equals(o.optString("status"))) {
                            crypto.add(o.optString("symbol"));
                        }
                    }
                } catch (Exception e) {
                    crypto.clear();
                }
                JSONArray arr = new JSONArray(get("https://fapi.binance.com/fapi/v1/ticker/24hr"));
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.getJSONObject(i);
                    String s = o.optString("symbol");
                    if (!s.endsWith("USDT")) continue;
                    if (!crypto.isEmpty() && !crypto.contains(s)) continue;
                    Row r = new Row();
                    r.coin = s.substring(0, s.length() - 4);
                    r.last = o.optDouble("lastPrice", 0);
                    r.pct = o.optDouble("priceChangePercent", 0);
                    r.vol = o.optDouble("quoteVolume", 0);
                    if (r.last > 0) rows.add(r);
                }
                Collections.sort(rows, (a, b) -> Double.compare(b.vol, a.vol));
            } catch (Exception e) {
                rows.clear();
            }
            ui.post(() -> {
                if (isFinishing()) return;
                if (rows.isEmpty()) {
                    status.setText("Couldn't load the full coin list — showing the main ones. Check your connection.");
                    return;
                }
                all.clear();
                all.addAll(rows);
                status.setText(rows.size() + " coins · most traded first");
                filter();
            });
        }, "crammer-coins").start();
    }

    private static String get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(12000);
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        try (InputStream is = c.getInputStream()) {
            byte[] b = new byte[32768];
            int n;
            while ((n = is.read(b)) > 0) buf.write(b, 0, n);
        } finally {
            c.disconnect();
        }
        return buf.toString("UTF-8");
    }

    /* ---------------- save ---------------- */

    private void save() {
        if (picked.isEmpty()) return;
        Prefs.setCoins(this, widgetId, picked);
        PriceWidgetProvider.render(this, AppWidgetManager.getInstance(this), widgetId);
        PriceService.start(this);
        WatchdogJob.schedule(this);
        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId));
        askForBackground();
    }

    /**
     * Android stops background apps to save battery, which would freeze the widget. Ask once for
     * unrestricted battery use so the price stream survives; the widget still works without it, but
     * may pause until the app is opened again.
     */
    private void askForBackground() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) {
            finish();
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("Keep prices live")
                .setMessage("To update every second, Crammer has to keep running in the background.\n\nOn the next screen choose Allow. Without it, Android may pause the widget until you open the app.")
                .setCancelable(false)
                .setPositiveButton("Allow", (d, w) -> {
                    try {
                        startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                    } catch (Exception e) {
                        Toast.makeText(this, "Open Settings → Apps → Crammer → Battery → Unrestricted", Toast.LENGTH_LONG).show();
                    }
                    finish();
                })
                .setNegativeButton("Not now", (d, w) -> finish())
                .show();
    }
}
