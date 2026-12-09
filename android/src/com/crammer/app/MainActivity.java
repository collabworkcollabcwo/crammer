package com.crammer.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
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

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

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
        // A web view multiplies every text size by the phone's "Font size" setting. The screens are laid
        // out for exact sizes, so the app keeps its own: 100% whatever the phone is set to.
        s.setTextZoom(100);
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
        if (state == null) checkForUpdate();
    }

    /* ---------------- updates ---------------- */

    private static final String RELEASES = "https://api.github.com/repos/collabworkcollabcwo/crammer/releases/latest";

    /**
     * Once per launch: is there a newer Crammer on GitHub? If so, offer it. The new APK is signed with the
     * same key, so Android installs it over this one (nothing to uninstall, settings and widgets stay).
     *
     * The app only points the browser at the download; the user installs it. It must stay that way: an
     * app from outside the Play Store that can install things itself (the REQUEST_INSTALL_PACKAGES or
     * UPDATE_PACKAGES_WITHOUT_USER_ACTION permission) is blocked by Google Play Protect as harmful.
     * Version 1.2 tried, and was.
     */
    private void checkForUpdate() {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(RELEASES).openConnection();
                c.setRequestProperty("Accept", "application/vnd.github+json");
                c.setRequestProperty("User-Agent", "Crammer-Android");
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                if (c.getResponseCode() != 200) return;
                StringBuilder body = new StringBuilder();
                try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), "UTF-8"))) {
                    String line;
                    while ((line = r.readLine()) != null) body.append(line);
                }
                JSONObject j = new JSONObject(body.toString());
                String latest = j.optString("tag_name", "").replaceFirst("^v", "");
                String mine = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                if (!isNewer(latest, mine)) return;
                String url = j.optString("html_url", "https://github.com/collabworkcollabcwo/crammer/releases/latest");
                JSONArray assets = j.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.getJSONObject(i);
                        if (a.optString("name").endsWith(".apk")) url = a.optString("browser_download_url", url);
                    }
                }
                final String download = url;
                runOnUiThread(() -> offerUpdate(latest, mine, download));
            } catch (Exception ignored) {
                // offline or GitHub unreachable: try again next launch
            }
        }).start();
    }

    private void offerUpdate(String latest, String mine, String url) {
        if (isFinishing() || isDestroyed()) return;
        new AlertDialog.Builder(this)
                .setTitle("Update available")
                .setMessage("Crammer " + latest + " is out (you have " + mine + ").\n\nTap Download, then open the file and tap Install. It updates this app in place: nothing to uninstall, your settings and widgets stay.")
                .setPositiveButton("Download", (d, w) -> {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) {
                        // no browser
                    }
                })
                .setNegativeButton("Later", null)
                .show();
    }

    /** "1.10" > "1.9" > "1.1" — compares the numbers part by part */
    static boolean isNewer(String latest, String mine) {
        if (latest == null || latest.isEmpty() || mine == null) return false;
        String[] a = latest.split("\\.");
        String[] b = mine.split("\\.");
        for (int i = 0; i < Math.max(a.length, b.length); i++) {
            int x = i < a.length ? num(a[i]) : 0;
            int y = i < b.length ? num(b[i]) : 0;
            if (x != y) return x > y;
        }
        return false;
    }

    private static int num(String s) {
        try {
            return Integer.parseInt(s.replaceAll("[^0-9]", ""));
        } catch (Exception e) {
            return 0;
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
