package com.crammer.app;

import android.app.Activity;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetHostView;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.os.Bundle;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.Arrays;

/**
 * TEST BUILDS ONLY (not in the released APK). Hosts the real widget the way a launcher does, at several
 * sizes and coin counts at once, so layout and live updates can be checked on an emulator.
 * Needs: adb shell appwidget grantbind --package com.crammer.app --user 0
 * One widget with coins of your choice instead: am start -n com.crammer.app/.WidgetTestHost --es coins SOFI,BTC
 */
public class WidgetTestHost extends Activity {
    private AppWidgetHost host;

    // { width dp, height dp, coins }
    private static final Object[][] CASES = {
            {340, 190, "BTC,ETH,SOL,DOGE"}, // 2x2 grid
            {340, 70, "BTC,ETH,SOL,DOGE"}, // wide strip
            {340, 120, "BTC,ETH,SOL"}, // wide, three coins
            {170, 190, "BTC,ETH"}, // stacked pair
            {170, 110, "1000PEPE"}, // one coin, tiny price
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        host = new AppWidgetHost(this, 4242);
        host.deleteHost(); // forget ids from earlier runs
        AppWidgetManager mgr = AppWidgetManager.getInstance(this);
        ComponentName provider = new ComponentName(this, PriceWidgetProvider.class);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        col.setBackgroundColor(0xFF2B3A55);
        col.setPadding(0, dp(40), 0, dp(20));

        String own = getIntent().getStringExtra("coins");
        for (Object[] c : own == null ? CASES : new Object[][]{{340, 190, own}}) {
            int w = (Integer) c[0];
            int h = (Integer) c[1];
            int id = host.allocateAppWidgetId();
            boolean bound = mgr.bindAppWidgetIdIfAllowed(id, provider);
            Log.i("CrammerTest", "widget " + id + " " + w + "x" + h + " bound=" + bound);
            TextView label = new TextView(this);
            label.setText(w + " x " + h + " dp · " + c[2] + (bound ? "" : "  (NOT BOUND)"));
            label.setTextColor(0xFFFFFFFF);
            label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            label.setPadding(0, dp(10), 0, dp(4));
            col.addView(label);
            if (!bound) continue;
            Prefs.setCoins(this, id, Arrays.asList(((String) c[2]).split(",")));
            AppWidgetHostView view = host.createView(this, id, mgr.getAppWidgetInfo(id));
            view.updateAppWidgetSize(null, w, h, w, h);
            col.addView(view, new LinearLayout.LayoutParams(dp(w), dp(h)));
        }
        ScrollView scroll = new ScrollView(this);
        scroll.addView(col);
        setContentView(scroll);
        host.startListening();
        PriceWidgetProvider.renderAll(this);
        PriceService.start(this);
    }

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    @Override
    protected void onDestroy() {
        host.stopListening();
        super.onDestroy();
    }
}
