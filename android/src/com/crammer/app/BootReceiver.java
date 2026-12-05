package com.crammer.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After a restart or an app update, bring the live stream back if there are widgets to feed. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        // a new version of the app has just gone in: nothing is left over from getting it there
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) Updater.done(context);
        if (Prefs.widgetIds(context).length == 0) return;
        PriceService.start(context);
        WatchdogJob.schedule(context);
    }
}
