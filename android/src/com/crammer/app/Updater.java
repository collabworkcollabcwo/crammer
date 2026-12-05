package com.crammer.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;

/**
 * Keeps the app itself up to date. (The screens inside it are the website and are always current;
 * this is for the app around them: the widget, the icon, the permissions.)
 *
 * A new version is a release on GitHub with Crammer.apk attached. The app downloads it, checks it is
 * really a newer Crammer signed with the same key, and hands it to Android to install over this one:
 * nothing is uninstalled, settings and widgets stay.
 *
 *  - Android 12 and newer, once the user has allowed Crammer to install apps: it installs by itself.
 *    Installing closes the app, so that only happens while the app is not on screen.
 *  - Otherwise (the first time, or an older Android): the app asks, and Android shows its own
 *    "Update" prompt.
 *  - If the app can't install a version (Android refused it), that version is offered as a plain
 *    download in the browser instead, and not tried again.
 */
final class Updater {
    static final String RELEASES = "https://api.github.com/repos/collabworkcollabcwo/crammer/releases/latest";
    static final String EXTRA_VERSION = "version";
    private static final String TAG = "Crammer";
    private static final String FILE = "crammer_update";
    /** in the background, look for a new version at most this often */
    private static final long EVERY_MS = 12 * 3600_000L;
    /** the app is under 1 MB; anything huge is not it */
    private static final long MAX_BYTES = 40L * 1024 * 1024;

    private Updater() {
    }

    /** A newer version waiting on GitHub. */
    static final class Found {
        /** "1.3" */
        final String version;
        /** the APK itself; empty if the release has none attached */
        final String apk;
        /** the release's page, for the browser */
        final String page;

        Found(String version, String apk, String page) {
            this.version = version;
            this.apk = apk;
            this.page = page;
        }
    }

    /* ---------------- what is remembered ---------------- */

    private static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    private static void put(Context c, String key, String value) {
        if (value == null) sp(c).edit().remove(key).apply();
        else sp(c).edit().putString(key, value).apply();
    }

    /** the version the user tapped Update for, while they are away switching the permission on */
    static String want(Context c) {
        return sp(c).getString("want", null);
    }

    static void setWant(Context c, String version) {
        put(c, "want", version);
    }

    /** A version this app could not install itself: it is offered as a browser download instead. */
    static void setFailed(Context c, String version) {
        Log.w(TAG, "update " + version + " could not be installed by the app");
        sp(c).edit().putString("failed", version).remove("ready").apply();
        File[] old = dir(c).listFiles();
        if (old != null) for (File f : old) f.delete();
    }

    /** Can the app install this one itself? (It has an APK, and installing it hasn't already failed.) */
    static boolean canDoIt(Context c, Found f) {
        return !f.apk.isEmpty() && !f.version.equals(sp(c).getString("failed", null));
    }

    /** Has the user allowed Crammer to install apps ("Allow from this source")? */
    static boolean allowed(Context c) {
        return c.getPackageManager().canRequestPackageInstalls();
    }

    /** Can this version go in with nobody tapping anything? */
    static boolean alone(Context c, String version) {
        // "ask": Android wanted the user for this version after all (it decides, not the app)
        return Build.VERSION.SDK_INT >= 31 && allowed(c) && !version.equals(sp(c).getString("ask", null));
    }

    /** The version that ran before this one if the app has just been updated, otherwise null. */
    static String updatedFrom(Context c, String mine) {
        String ran = sp(c).getString("ran", null);
        if (mine.equals(ran)) return null;
        put(c, "ran", mine);
        return ran;
    }

    /** The app is up to date: forget everything about earlier updates and drop the downloaded file. */
    static void done(Context c) {
        sp(c).edit().remove("ready").remove("failed").remove("ask").remove("want").apply();
        File[] old = dir(c).listFiles();
        if (old != null) for (File f : old) f.delete();
    }

    /* ---------------- is there a newer version? ---------------- */

    /** Asks GitHub. Null when this is the newest, or when GitHub can't be reached. */
    static Found latest(Context c) {
        try {
            HttpURLConnection h = open(RELEASES);
            h.setRequestProperty("Accept", "application/vnd.github+json");
            try {
                if (h.getResponseCode() != 200) return null;
                StringBuilder body = new StringBuilder();
                try (BufferedReader r = new BufferedReader(new InputStreamReader(h.getInputStream(), "UTF-8"))) {
                    String line;
                    while ((line = r.readLine()) != null) body.append(line);
                }
                JSONObject j = new JSONObject(body.toString());
                String version = j.optString("tag_name", "").replaceFirst("^v", "");
                if (!isNewer(version, mine(c).versionName)) {
                    done(c);
                    return null;
                }
                String apk = "";
                JSONArray assets = j.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.getJSONObject(i);
                        if (a.optString("name").endsWith(".apk")) apk = a.optString("browser_download_url", "");
                    }
                }
                return new Found(version, apk, j.optString("html_url", "https://github.com/collabworkcollabcwo/crammer/releases/latest"));
            } finally {
                h.disconnect();
            }
        } catch (Exception e) {
            return null; // offline or GitHub unreachable: look again next time
        }
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setRequestProperty("User-Agent", "Crammer-Android");
        h.setConnectTimeout(8000);
        h.setReadTimeout(15000);
        return h;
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

    /* ---------------- download and check ---------------- */

    private static File dir(Context c) {
        return new File(c.getCacheDir(), "update");
    }

    private static File fileFor(Context c, String version) {
        return new File(dir(c), "Crammer-" + version.replaceAll("[^0-9A-Za-z.]", "") + ".apk");
    }

    /**
     * Downloads the new version (once) and checks it. Returns the file, or null if it couldn't be
     * downloaded right now, or isn't what it should be (then the version is marked as failed).
     */
    static synchronized File fetch(Context c, Found f) {
        File apk = fileFor(c, f.version);
        if (apk.isFile() && f.version.equals(sp(c).getString("ready", null))) return apk;
        File d = dir(c);
        d.mkdirs();
        File[] old = d.listFiles();
        if (old != null) for (File o : old) o.delete();
        File part = new File(d, "download.part");
        try {
            HttpURLConnection h = open(f.apk);
            try {
                if (h.getResponseCode() != 200) return null;
                long total = 0;
                byte[] buf = new byte[32 * 1024];
                try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        total += n;
                        if (total > MAX_BYTES) throw new IllegalStateException("too big");
                        out.write(buf, 0, n);
                    }
                }
            } finally {
                h.disconnect();
            }
        } catch (Exception e) {
            part.delete();
            return null; // the connection dropped: next time
        }
        String wrong = wrong(c, part);
        if (wrong != null) {
            Log.w(TAG, "update " + f.version + " refused: " + wrong);
            part.delete();
            setFailed(c, f.version);
            return null;
        }
        if (!part.renameTo(apk)) return null;
        put(c, "ready", f.version);
        return apk;
    }

    private static PackageInfo mine(Context c) throws PackageManager.NameNotFoundException {
        return c.getPackageManager().getPackageInfo(c.getPackageName(), SIGNERS);
    }

    // both the new and the old way of asking who signed it: Android 9 only answers the old one for a file
    @SuppressWarnings("deprecation")
    private static final int SIGNERS = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES : PackageManager.GET_SIGNATURES;

    /** Why this file must not be installed; null if it is a newer Crammer signed with the same key. */
    private static String wrong(Context c, File file) {
        try {
            PackageInfo theirs = c.getPackageManager().getPackageArchiveInfo(file.getPath(), SIGNERS);
            PackageInfo ours = mine(c);
            if (theirs == null) return "not an app";
            if (!c.getPackageName().equals(theirs.packageName)) return "another app (" + theirs.packageName + ")";
            if (code(theirs) <= code(ours)) return "not newer (build " + code(theirs) + ", this is " + code(ours) + ")";
            Set<String> a = signers(ours);
            Set<String> b = signers(theirs);
            // where the signature of a file can't be read, Android still checks it when installing
            if (!a.isEmpty() && !b.isEmpty() && !a.equals(b)) return "signed with another key";
            return null;
        } catch (Exception e) {
            return "unreadable (" + e + ")";
        }
    }

    @SuppressWarnings("deprecation")
    private static long code(PackageInfo p) {
        return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
    }

    @SuppressWarnings("deprecation")
    private static Set<String> signers(PackageInfo p) {
        Set<String> out = new HashSet<>();
        Signature[] s = null;
        if (Build.VERSION.SDK_INT >= 28 && p.signingInfo != null) s = p.signingInfo.getApkContentsSigners();
        if (s == null || s.length == 0) s = p.signatures;
        if (s != null) for (Signature x : s) out.add(x.toCharsString());
        return out;
    }

    /* ---------------- install ---------------- */

    /**
     * Hands the checked file to Android. What happens next arrives at UpdateReceiver: Android either
     * installs it (and restarts the app), or wants the user to confirm, or refuses.
     * False if it couldn't even be handed over.
     */
    static synchronized boolean install(Context context, File apk, String version) {
        Context c = context.getApplicationContext();
        PackageInstaller installer = c.getPackageManager().getPackageInstaller();
        PackageInstaller.Session session = null;
        try {
            // an earlier try that never finished
            for (PackageInstaller.SessionInfo old : installer.getMySessions()) {
                try {
                    installer.abandonSession(old.getSessionId());
                } catch (RuntimeException ignored) {
                    // already gone
                }
            }
            PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            p.setAppPackageName(c.getPackageName());
            p.setSize(apk.length());
            // Android 12+: an app may update itself without a prompt (it still decides case by case)
            if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int id = installer.createSession(p);
            session = installer.openSession(id);
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("crammer.apk", 0, apk.length())) {
                byte[] buf = new byte[32 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                session.fsync(out);
            }
            Intent result = new Intent(c, UpdateReceiver.class).putExtra(EXTRA_VERSION, version);
            // mutable: Android adds the outcome to it
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(c, id, result, flags).getIntentSender());
            Log.i(TAG, "update " + version + " handed to Android");
            return true;
        } catch (Exception e) {
            Log.w(TAG, "update " + version + " could not be handed to Android: " + e);
            if (session != null) {
                try {
                    session.abandon();
                } catch (RuntimeException ignored) {
                    // nothing to abandon
                }
            }
            setFailed(c, version);
            return false;
        } finally {
            if (session != null) session.close();
        }
    }

    /** Android wants the user's OK for this version and nobody is looking: ask when the app is next opened. */
    static void askNextTime(Context c, String version, int sessionId) {
        put(c, "ask", version);
        try {
            c.getPackageManager().getPackageInstaller().abandonSession(sessionId);
        } catch (RuntimeException ignored) {
            // already gone
        }
    }

    /* ---------------- without the user ---------------- */

    /**
     * The app has just left the screen. If a new version is downloaded and may go in by itself, now
     * is the moment: installing closes the app, and nobody is looking at it.
     */
    static void whenHidden(Context context) {
        Context c = context.getApplicationContext();
        String ready = sp(c).getString("ready", null);
        if (ready == null || !alone(c, ready)) return;
        new Thread(() -> {
            try {
                Thread.sleep(1500); // not for a glance at another screen and straight back
            } catch (InterruptedException e) {
                return;
            }
            File apk = fileFor(c, ready);
            if (MainActivity.visible || !apk.isFile() || !alone(c, ready)) return;
            install(c, apk, ready);
        }, "crammer-update").start();
    }

    /** Is it time for a look from the background? (Only where an update can go in by itself.) */
    static boolean dueInBackground(Context c) {
        return Build.VERSION.SDK_INT >= 31 && !MainActivity.visible && allowed(c) && Math.abs(System.currentTimeMillis() - sp(c).getLong("checked", 0)) >= EVERY_MS;
    }

    /** From the background (the widgets keep the app alive): look, download, install. Takes a while: not for the main thread. */
    static void background(Context context) {
        Context c = context.getApplicationContext();
        sp(c).edit().putLong("checked", System.currentTimeMillis()).apply();
        Found f = latest(c);
        if (f == null || !canDoIt(c, f) || !alone(c, f.version)) return;
        File apk = fetch(c, f);
        if (apk != null && !MainActivity.visible) install(c, apk, f.version);
    }
}
