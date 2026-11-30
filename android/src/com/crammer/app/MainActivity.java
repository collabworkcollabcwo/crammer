package com.crammer.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * The app itself: the Crammer phone app, shown full-screen. Opening it also (re)starts the live
 * price stream for the widgets, since Android always allows that from the foreground.
 */
public class MainActivity extends Activity {
    private static final String HOME = "https://collabworkcollabcwo.github.io/crammer/?mobile=1";
    private static final int BG = 0xFF050608;
    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);

        web = new WebView(this);
        web.setBackgroundColor(BG);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true); // the app is a web app; it needs scripts and local storage
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String host = u.getHost();
                if (host != null && host.endsWith("github.io")) return false;
                // anything else opens in the browser, not inside the app
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) {
                    // no browser available
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) return;
                String page = "<html><body style='background:#050608;color:#c9d1dc;font-family:sans-serif;text-align:center;padding:70px 24px'>"
                        + "<h2 style='color:#ffa028'>No connection</h2><p>Crammer needs the internet for live prices.</p>"
                        + "<p><a href='" + HOME + "' style='display:inline-block;margin-top:18px;padding:12px 26px;border-radius:12px;background:#ffa028;color:#000;font-weight:bold;text-decoration:none'>Try again</a></p>"
                        + "</body></html>";
                view.loadDataWithBaseURL(HOME, page, "text/html", "UTF-8", null);
            }
        });
        setContentView(web);
        if (state == null) web.loadUrl(HOME);
        else web.restoreState(state);

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (Prefs.widgetIds(this).length > 0) {
            PriceService.start(this);
            WatchdogJob.schedule(this);
        }
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}
