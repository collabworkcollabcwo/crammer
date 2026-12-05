package com.crammer.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;

/**
 * The app itself: the Crammer phone app, shown full-screen. Opening it also (re)starts the live
 * price stream for the widgets, since Android always allows that from the foreground.
 */
public class MainActivity extends Activity {
    private static final String HOME = "https://collabworkcollabcwo.github.io/crammer/?mobile=1";
    private static final int BG = 0xFF050608;
    /** true while the app is on screen: an update that would close it waits until it isn't (see Updater) */
    static volatile boolean visible;
    /** when the app last looked for a new version with the user in it (0: not since it was started) */
    private static long looked;
    /** a phone can keep the app open for days: look again this often, not only when it is started */
    private static final long LOOK_EVERY_MS = 6 * 3600_000L;
    private WebView web;
    /** the update dialog on screen, if any */
    private AlertDialog asking;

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
        String mine = myVersion();
        String before = Updater.updatedFrom(this, mine);
        if (before != null) Toast.makeText(this, "Crammer updated to " + mine, Toast.LENGTH_LONG).show();
    }

    /* ---------------- updates ---------------- */

    private String myVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "";
        }
    }

    /**
     * Is there a newer Crammer on GitHub? (Asked when the app is started, and every few hours if it is
     * kept open.) Where Android lets the app update itself (see Updater) the new version is downloaded
     * quietly and goes in when the app next leaves the screen. Otherwise the user is asked.
     */
    private void checkForUpdate() {
        new Thread(() -> {
            Updater.Found f = Updater.latest(this);
            if (f == null) return; // this is the newest, or offline: look again next launch
            if (Updater.canDoIt(this, f) && Updater.alone(this, f.version)) {
                if (Updater.fetch(this, f) != null) {
                    // it installs itself when the app leaves the screen (onStop); if that already happened, now
                    if (!visible) Updater.whenHidden(this);
                    return;
                }
                if (Updater.canDoIt(this, f)) return; // the download dropped: next launch
            }
            runOnUiThread(() -> {
                if (asking != null && asking.isShowing()) return; // already asking
                if (Updater.canDoIt(this, f)) offerUpdate(f);
                else offerDownload(f);
            });
        }, "crammer-update").start();
    }

    private void offerUpdate(Updater.Found f) {
        if (isFinishing() || isDestroyed()) return;
        asking = new AlertDialog.Builder(this)
                .setTitle("Update available")
                .setMessage("Crammer " + f.version + " is out (you have " + myVersion() + ").\n\nTap Update and it installs over this app: nothing to uninstall, your settings and widgets stay.")
                .setPositiveButton("Update", (d, w) -> startUpdate(f))
                .setNegativeButton("Later", null)
                .show();
    }

    /** The user tapped Update. Android only lets an app install anything once the user has allowed it to. */
    private void startUpdate(Updater.Found f) {
        if (Updater.allowed(this)) {
            runUpdate(f);
            return;
        }
        String after = Build.VERSION.SDK_INT >= 31
                ? "After that Crammer keeps itself up to date and you won't be asked again."
                : "You only do this once.";
        asking = new AlertDialog.Builder(this)
                .setTitle("One step first")
                .setMessage("Android needs your OK before Crammer can install its own updates.\n\nOn the next screen switch on \"Allow from this source\", then come back. " + after)
                .setPositiveButton("Open settings", (d, w) -> {
                    // remembered, because Android may close the app while that switch is flipped
                    Updater.setWant(this, f.version);
                    try {
                        startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                    } catch (Exception e) {
                        Updater.setWant(this, null);
                        offerDownload(f);
                    }
                })
                .setNegativeButton("Later", null)
                .show();
    }

    /** Download the new version and hand it to Android, with the user watching. */
    private void runUpdate(Updater.Found f) {
        Toast.makeText(this, "Getting the update…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            File apk = Updater.fetch(this, f);
            if (apk == null) {
                runOnUiThread(() -> {
                    if (!Updater.canDoIt(this, f)) offerDownload(f);
                    else Toast.makeText(this, "Couldn't get the update. Crammer will try again next time.", Toast.LENGTH_LONG).show();
                });
                return;
            }
            // on Android 12+ there is usually no prompt: the app simply closes while it is replaced. Say so first.
            if (Build.VERSION.SDK_INT >= 31) {
                runOnUiThread(() -> Toast.makeText(this, "Updating: Crammer closes for a moment. Open it again afterwards.", Toast.LENGTH_LONG).show());
                try {
                    Thread.sleep(1800);
                } catch (InterruptedException ignored) {
                    // carry on
                }
            }
            if (!Updater.install(this, apk, f.version)) runOnUiThread(() -> offerDownload(f));
        }, "crammer-update").start();
    }

    /** Back from the settings screen: if the user switched it on, carry on with the update they asked for. */
    private void continueUpdate() {
        new Thread(() -> {
            Updater.Found f = Updater.latest(this);
            if (f != null && Updater.canDoIt(this, f)) runOnUiThread(() -> runUpdate(f));
        }, "crammer-update").start();
    }

    /** The old way, for a version the app couldn't install itself: download it in the browser. */
    private void offerDownload(Updater.Found f) {
        if (isFinishing() || isDestroyed()) return;
        String url = f.apk.isEmpty() ? f.page : f.apk;
        asking = new AlertDialog.Builder(this)
                .setTitle("Update available")
                .setMessage("Crammer " + f.version + " is out (you have " + myVersion() + ").\n\nTap Download, then open the file and tap Install. It updates this app in place: nothing to uninstall, your settings and widgets stay.")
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

    @Override
    protected void onStart() {
        super.onStart();
        visible = true;
        long now = SystemClock.elapsedRealtime();
        // (an update the user already said yes to carries on in onResume instead)
        if (Updater.want(this) == null && (looked == 0 || now - looked > LOOK_EVERY_MS)) {
            looked = now;
            checkForUpdate();
        }
    }

    @Override
    protected void onStop() {
        visible = false;
        // a downloaded update goes in now that nobody is looking (not when the screen is only being rotated)
        if (!isChangingConfigurations()) Updater.whenHidden(this);
        super.onStop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        String want = Updater.want(this);
        if (want != null) {
            Updater.setWant(this, null);
            if (Updater.allowed(this)) continueUpdate();
        }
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
        if (asking != null) asking.dismiss();
        web.destroy();
        super.onDestroy();
    }
}
