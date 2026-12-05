package com.crammer.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.util.Log;

/**
 * Android reports here how installing a new version of the app went (see Updater).
 * A successful update usually never gets here: Android closes the app to replace it. That case is
 * picked up by BootReceiver ("my package was replaced").
 */
public class UpdateReceiver extends BroadcastReceiver {
    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        int session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
        String version = intent.getStringExtra(Updater.EXTRA_VERSION);
        Log.i("Crammer", "update " + version + ": status " + status + " " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        if (version == null) return;
        switch (status) {
            case PackageInstaller.STATUS_SUCCESS:
                Updater.done(context);
                break;
            case PackageInstaller.STATUS_PENDING_USER_ACTION: {
                // Android wants the user to confirm (its own "Update this app?" prompt). That prompt can
                // only be opened while the app is on screen.
                Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null && MainActivity.visible) {
                    try {
                        context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                        break;
                    } catch (RuntimeException e) {
                        Log.w("Crammer", "could not show the update prompt: " + e);
                    }
                }
                Updater.askNextTime(context, version, session);
                break;
            }
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                // the user said no (or the try was dropped): offer it again the next time the app is opened
                break;
            default:
                // Android refused it: from now on this version is offered as a download in the browser
                Updater.setFailed(context, version);
                break;
        }
    }
}
